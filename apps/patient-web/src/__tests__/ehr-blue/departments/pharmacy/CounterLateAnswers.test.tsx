import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../../../kasuwa/toast'
import { Sell } from '../../../../ehr-blue/departments/pharmacy/Sell'
import { Sales } from '../../../../ehr-blue/departments/pharmacy/Sales'
import { PaymentStep } from '../../../../ehr-blue/departments/pharmacy/pointOfCare'
import { summaryOf } from '../../../../ehr-blue/departments/pharmacy/pocFields'
import type { Bill, CatalogueItem, CommerceResult, Payment } from '../../../../ehr-blue/departments/commerce/api'
import { DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, ok, refused, settingsOf } from '../commerce/billingFixtures'

/**
 * Slow and lost answers at the counter: an answer about one customer's sale never changes the next one's, a page never
 * says it doesn't know once the bill was read, and a keyboard user is never left at the top of the page.
 * Every person, sale and drug here is fictional.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined, rest: '' }))
const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../../../ehr-blue/frame/pageContext', () => ({ useBluePage: () => ({ rest: session.rest }) }))

const PHARMACIST = ['billing.catalogue.read', 'billing.bill.read', 'billing.bill.create', 'billing.payment.record', 'billing.shift.own',
  'pharmacy.stock.read', 'pharmacy.walk-in.create', 'pharmacy.dispensing.create', 'pharmacy.work-item.read']
const as = (permissions: string[]) => { session.facility = fakeFacility(permissions, { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['pharmacist'] }) }
const PARACETAMOL: CatalogueItem = { id: 'cat-para', kind: 'drug', name: 'Paracetamol', strength: '500 mg', form: 'tablet', prescriptionOnly: false,
  prices: { cashKobo: 20000, hmo: [] }, stockKept: false, active: true, version: 1 }

const cash = (patch: Partial<Payment> = {}): Payment => ({ id: 'pay-c', method: 'cash', amountKobo: 20000, reference: null, receivedBy: 'Demo Scientist',
  receivedAt: '2026-11-26T09:05:00Z', voided: false, status: 'recorded', receiptNumber: 'R-2026-000601', ...patch })
const transfer = (patch: Partial<Payment> = {}) => cash({ id: 'pay-t', method: 'transfer', reference: 'TRF-0042', status: 'pending_check', ...patch })
/** The number of the sale each test makes first: attempts are kept by bill while the page is open. */
let first = 0
const sale = (patch: Partial<Bill> = {}) => billOf({ id: `sale-${first}`, number: 'B-000600', source: 'pharmacy', status: 'unpaid', counter: true,
  displayName: 'First Customer', patient: null, visit: null, lines: [{ id: 'line-para', catalogueItemId: 'cat-para', name: 'Paracetamol 500 mg', kind: 'drug', quantity: 1,
    unitKobo: 20000, totalKobo: 20000, workItemId: null, origin: 'counter', cancelled: false }],
  totalKobo: 20000, paidKobo: 0, hmoCoveredKobo: 0, dueKobo: 20000, payments: [], hmoCovers: [], receiptNumber: null, version: 1, ...patch })
const second = (patch: Partial<Bill> = {}) => sale({ id: 'sale-next', number: 'B-000601', displayName: 'Second Customer', ...patch })
const paid = (patch: Partial<Bill> = {}) => sale({ status: 'paid', paidKobo: 20000, dueKobo: 0, payments: [cash()], version: 2, ...patch })
const part = (patch: Partial<Bill> = {}) => sale({ status: 'part_paid', paidKobo: 5000, dueKobo: 15000, payments: [cash({ amountKobo: 5000 })], version: 2, ...patch })
const waiting = (patch: Partial<Bill> = {}) => sale({ status: 'paid', dueKobo: 0, pendingCheckKobo: 20000, payments: [transfer()], version: 2, ...patch })
const lost = () => refused('NETWORK_ERROR', 'Couldn’t reach Health ID. Check the connection and try again.', 0)

/** An answer that comes only when it is let go. */
function late<T>() {
  let come!: (value: T) => void
  const answer = new Promise<T>(resolve => { come = resolve })
  return { answer, come: (value: T) => act(async () => { come(value); await answer }) }
}
const drawer = () => screen.findByRole('dialog')
/** Presses a button as a person does: it has the focus first, which a click made by a test does not give it. */
const press = (button: HTMLElement) => { button.focus(); fireEvent.click(button) }
const closeDrawer = (name = 'Close') => press(within(screen.getByRole('dialog')).getAllByRole('button', { name }).at(-1)!)
/** Adds Paracetamol and makes the sale. */
async function makeSale(pressed = /Take payment/) {
  fireEvent.click(await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ }))
  fireEvent.click((await screen.findAllByRole('button', { name: pressed }))[0]!)
}
/** Where the keyboard is, once anything that moves it later has had its turn. */
async function focused() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  return document.activeElement
}

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  first += 1
  as(PHARMACIST)
  session.rest = ''
  commerceApi.paymentSettings = async () => ok(settingsOf({ methods: ['cash'], wherePaid: 'both' }))
  commerceApi.catalogueItems = async () => ok({ items: [PARACETAMOL], nextPage: null })
  commerceApi.stock = async () => ok({ items: [], nextPage: null })
  commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: sale() })
})

describe('Check again answering after the next customer’s sale was started', () => {
  /** Customer 1's Check again is still on its way as customer 2's sale is made. */
  async function nextWhileChecking(leave: string) {
    const slow = late<CommerceResult<Bill>>()
    let checking = false
    commerceApi.bill = (async (_facility: string, id: string) => id === 'sale-next' ? ok(second()) : checking ? slow.answer : ok(sale())) as never
    commerceApi.recordPayment = vi.fn(async () => ok(second({ ...paid(), id: 'sale-next', number: 'B-000601' })))
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Amount to pay')
    closeDrawer('Cancel')
    checking = true
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    fireEvent.click(screen.getByRole('button', { name: leave }))
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: second() })
    await makeSale()
    await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ })
    return slow
  }

  it.each([['unpaid', () => sale()], ['part paid', () => part()], ['paid', () => paid()]])(
    'keeps the next customer’s sale and records their cash on it when the first turns out %s', async (_state, answer) => {
      const slow = await nextWhileChecking('Start again')
      await slow.come(ok(answer()))
      const open = await drawer()
      expect(open.textContent).toContain('Second Customer · Bill B-000601')
      expect(document.body.textContent).not.toContain('B-000600')
      fireEvent.click(within(open).getByRole('button', { name: /^Take payment ₦200\.00/ }))
      await waitFor(() => expect(commerceApi.recordPayment).toHaveBeenCalledTimes(1))
      expect(vi.mocked(commerceApi.recordPayment!).mock.calls[0]![1]).toBe('sale-next')
    })

  it('never puts an older reading over what was recorded since on the same sale', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ methods: ['cash'], wherePaid: 'both' }))
    const slow = late<CommerceResult<Bill>>()
    let next: () => Promise<CommerceResult<Bill>> = async () => ok(sale())
    commerceApi.bill = (() => next()) as never
    commerceApi.recordPayment = async () => ok(part())
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Amount to pay')
    closeDrawer('Cancel')
    next = () => slow.answer
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    next = async () => ok(sale())
    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
    fireEvent.change(await screen.findByLabelText('Amount to pay'), { target: { value: '50' } })
    fireEvent.click(within(await drawer()).getByRole('button', { name: /^Take payment ₦50\.00/ }))
    fireEvent.click(await within(await drawer()).findByRole('button', { name: 'Done' }))
    expect(await screen.findByText('Part paid. ₦150.00 still due.')).toBeTruthy()
    await slow.come(ok(sale()))
    expect(screen.getByText('Part paid. ₦150.00 still due.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Not paid yet')
    expect(document.body.textContent).toContain('Due (of ₦200.00)₦150.00')
  })
})

describe('Check again answering while something is open over the payment step', () => {
  /** Check again pressed, its answer held. */
  async function checkSlowly() {
    const slow = late<CommerceResult<Bill>>()
    const read = commerceApi.bill!
    commerceApi.bill = (() => slow.answer) as never
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    commerceApi.bill = read
    return slow
  }

  it.each([['the old unpaid bill', () => sale()], ['the paid bill', () => paid()]])(
    'keeps Change to give on screen when it answers %s, until Done', async (_what, answer) => {
      let bill = sale()
      commerceApi.bill = async () => ok(bill)
      commerceApi.recordPayment = async () => { bill = paid(); return ok(bill) }
      renderDept(<Sell />)
      await makeSale()
      await screen.findByLabelText('Amount to pay')
      closeDrawer('Cancel')
      const slow = await checkSlowly()
      fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
      fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '1000' } })
      fireEvent.click(within(await drawer()).getByRole('button', { name: /^Take payment ₦200\.00/ }))
      await screen.findByRole('dialog', { name: 'Paid' })
      await slow.come(ok(answer()))
      expect((await screen.findByRole('dialog', { name: 'Paid' })).textContent).toContain('Change to give: ₦800.00')
      expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
      fireEvent.click(within(await drawer()).getByRole('button', { name: 'Done' }))
      expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
    })

  it('does not move on under the question that Start again asks, and does once that is cancelled', async () => {
    let bill: Bill | null = sale()
    commerceApi.bill = async () => bill ? ok(bill) : lost()
    commerceApi.recordPayment = async () => { bill = null; return lost() }
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Amount to pay')
    fireEvent.click(within(await drawer()).getByRole('button', { name: /^Take payment ₦200\.00/ }))
    await screen.findByText(/We don’t know yet if this payment was saved/)
    closeDrawer()
    const slow = await checkSlowly()
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    const sheet = await screen.findByRole('dialog', { name: 'Start again?' })
    await slow.come(ok(paid()))
    expect(screen.getByRole('dialog', { name: 'Start again?' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
  })
})

describe('Check again answering under the Bill follows question', () => {
  it.each([['paid', () => paid(), true], ['waiting for check', () => waiting(), false]] as const)(
    'keeps the question when the bill turns out %s, and goes on once it is cancelled', async (_what, answer, cleared) => {
      commerceApi.bill = async () => ok(sale())
      const onCleared = vi.fn()
      renderDept(<><h1 id="step" tabIndex={-1}>Step</h1><PaymentStep facilityId={DEMO_PHARMACY_ID} summary={summaryOf(sale())} settings={settingsOf()}
        permissions={['billing.payment.record', 'billing.bill.defer']} subject={null} verb="dispense" headingId="step-payment" onCleared={onCleared} /></>)
      const slow = late<CommerceResult<Bill>>()
      await screen.findByRole('button', { name: 'Bill follows' })
      commerceApi.bill = (() => slow.answer) as never
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      fireEvent.click(screen.getByRole('button', { name: 'Bill follows' }))
      const sheet = await screen.findByRole('dialog', { name: 'Serve now, bill follows' })
      await slow.come(ok(answer()))
      expect(screen.getByRole('dialog', { name: 'Serve now, bill follows' })).toBeTruthy()
      expect(onCleared).not.toHaveBeenCalled()
      fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
      if (cleared) await waitFor(() => expect(onCleared).toHaveBeenCalledTimes(1))
      else expect(await screen.findByText('Not confirmed yet.')).toBeTruthy()
    })
})

describe('a hand-over whose answer was lost', () => {
  const handed = () => paid({ version: 3, handedOverAt: '2026-11-26T09:10:00Z' })
  const UNKNOWN = 'We don’t know yet if this was recorded'
  let bill: Bill | null = paid()
  beforeEach(() => {
    bill = paid()
    session.rest = `sale-${first}`
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: paid() })
    commerceApi.bill = async () => bill ? ok(bill) : lost()
  })
  const places = [['Sell', async () => { renderDept(<Sell />); await makeSale() }], ['the sale’s page', async () => { renderDept(<Sales />) }]] as const
  const hand = async () => fireEvent.click(await screen.findByRole('button', { name: 'Handed over' }))

  it.each(places)('is finished on %s when the sale, read again, shows it', async (_where, open) => {
    const handOver = vi.fn(async () => { bill = handed(); return lost() })
    commerceApi.handOverSale = handOver
    await open()
    await hand()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull())
    expect(document.body.textContent).not.toMatch(/Not recorded|Not handed over yet|Couldn’t reach/)
    expect(handOver).toHaveBeenCalledTimes(1)
  })

  it.each(places)('is not known on %s while the sale can’t be read, and the next press is the same request', async (_where, open) => {
    const handOver = vi.fn(async (..._args: unknown[]) => { bill = null; return lost() as CommerceResult<{ handedOverAt: string; bill: Bill }> })
    commerceApi.handOverSale = handOver
    await open()
    await hand()
    const said = (await screen.findByText(UNKNOWN)).closest('[data-intent]')!
    expect(said.textContent).toContain('Press Handed over again: it won’t be done twice.')
    expect(document.body.textContent).not.toMatch(/Not recorded|Not handed over yet/)
    handOver.mockImplementation(async () => ok({ handedOverAt: '2026-11-26T09:10:00Z', bill: handed() }))
    await hand()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull())
    expect(handOver.mock.calls[1]).toEqual(handOver.mock.calls[0])
  })
})

describe('the receipt of a sale with a refunded payment', () => {
  it('is asked for the payment whose money is kept, on the sale’s page and once it is handed over', async () => {
    const kept = cash({ id: 'pay-kept', receivedBy: 'Sade Till', receiptNumber: 'R-2026-000602' })
    const bill = paid({ receiptNumber: 'R-2026-000602', payments: [kept,
      cash({ id: 'pay-back', receivedBy: 'Uche Orderpharm', receiptNumber: 'R-2026-000603', voided: true, voidReason: 'Refund: Fictional' })] })
    commerceApi.bill = async () => ok(bill)
    const receipt = vi.fn(async (..._args: unknown[]) => lost())
    commerceApi.receipt = receipt
    session.rest = `sale-${first}`
    const { unmount } = renderDept(<Sales />)
    await waitFor(() => expect(receipt).toHaveBeenCalled())
    expect(receipt.mock.calls.at(-1)![3]).toBe('pay-kept')
    unmount()
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill })
    commerceApi.handOverSale = async () => ok({ handedOverAt: '2026-11-26T09:10:00Z', bill: { ...bill, version: 3, handedOverAt: '2026-11-26T09:10:00Z' } })
    renderDept(<Sell />)
    await makeSale()
    fireEvent.click(await screen.findByRole('button', { name: 'Handed over' }))
    await screen.findByText('Sale complete')
    await waitFor(() => expect(receipt).toHaveBeenCalledTimes(2))
    expect(receipt.mock.calls.at(-1)![3]).toBe('pay-kept')
  })
})

describe('a payment nobody knew the end of, once the bill is read', () => {
  const NOTE = /We don’t know yet if the last payment was saved/
  let online = true
  let bill = sale()
  beforeEach(() => {
    online = true; bill = sale()
    commerceApi.bill = async () => online ? ok(bill) : lost()
    commerceApi.recordPayment = vi.fn(async () => { online = false; bill = part(); return lost() })
  })
  /** ₦50.00 in cash with its answer lost and the bill unreadable, then the drawer closed. */
  async function loseIt() {
    fireEvent.change(await screen.findByLabelText('Amount to pay'), { target: { value: '50' } })
    fireEvent.click(within(await drawer()).getByRole('button', { name: /^Take payment ₦50\.00/ }))
    await screen.findByText(/We don’t know yet if this payment was saved/)
    closeDrawer()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText(NOTE)).toBeTruthy()
  }

  it('says so no more in Sell when Check again shows the payment, and takes only the rest', async () => {
    renderDept(<Sell />)
    await makeSale()
    await loseIt()
    online = true
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('Part paid. ₦150.00 still due.')).toBeTruthy()
    expect(screen.queryByText(NOTE)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
    expect(await within(await drawer()).findByRole('button', { name: /^Take payment ₦150\.00/ })).toBeTruthy()
  })

  it('nor when Check again shows it was not saved', async () => {
    renderDept(<Sell />)
    await makeSale()
    await loseIt()
    online = true; bill = sale()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('Not paid yet. ₦200.00 still due.')).toBeTruthy()
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it('but still says so when the reading was asked for before the payment was sent', async () => {
    const slow = late<CommerceResult<Bill>>()
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Amount to pay')
    closeDrawer('Cancel')
    const read = commerceApi.bill!
    commerceApi.bill = (() => slow.answer) as never
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    commerceApi.bill = read
    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
    await loseIt()
    await slow.come(ok(sale()))
    expect(screen.getByText(NOTE)).toBeTruthy()
  })

  it('says so no more on the sale’s page opened afresh', async () => {
    session.rest = `sale-${first}`
    const { unmount } = renderDept(<Sales />)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment/ }))
    await loseIt()
    unmount()
    online = true
    renderDept(<Sales />)
    expect(await screen.findByRole('button', { name: /^Take payment ₦150\.00/ })).toBeTruthy()
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it('asks before Start again leaves a sale whose payment may have been saved', async () => {
    renderDept(<Sell />)
    await makeSale()
    await loseIt()
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    const sheet = await screen.findByRole('dialog', { name: 'Start again?' })
    expect(sheet.textContent).toContain('may have been saved')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Start again?' })).getByRole('button', { name: 'Start again' }))
    expect(await screen.findByText('Tap a drug to add it.')).toBeTruthy()
  })
})

describe('a refund whose answer was lost', () => {
  const back = () => sale({ payments: [cash({ voided: true, voidReason: 'Refund: Customer brought it back', voidedBy: 'Demo Scientist' })], version: 3 })
  let online = true
  let bill = paid()
  beforeEach(() => {
    as([...PHARMACIST, 'billing.payment.void'])
    session.rest = `sale-${first}`
    online = true; bill = paid()
    commerceApi.bill = async () => online ? ok(bill) : lost()
  })
  async function refund() {
    fireEvent.click(await screen.findByRole('button', { name: 'Refund' }))
    const sheet = await screen.findByRole('dialog', { name: 'Refund' })
    fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'Customer brought it back' } })
    fireEvent.click(within(sheet).getByRole('button', { name: /^Refund ₦/ }))
    return sheet
  }

  it('never says "Not refunded" while the sale can’t be read: it isn’t known, and pressing again is safe', async () => {
    commerceApi.voidPayment = vi.fn(async () => { online = false; bill = back(); return lost() })
    renderDept(<Sales />)
    const sheet = await refund()
    expect(await within(sheet).findByText('We don’t know yet if the refund was saved')).toBeTruthy()
    expect(sheet.textContent).toContain('it won’t be done twice')
    expect(sheet.textContent).not.toContain('Not refunded')
  })

  it('says it was saved once the sale shows it, and the keyboard goes to the sale', async () => {
    commerceApi.voidPayment = async () => { bill = back(); return lost() }
    renderDept(<ToastProvider><Sales /></ToastProvider>)
    await refund()
    expect(await screen.findByText('The refund was saved')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((await focused())?.id).toBe('sale-title')
  })
})

describe('where the keyboard goes as a payment drawer closes', () => {
  beforeEach(() => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ methods: ['transfer'], wherePaid: 'both' }))
    let bill = sale()
    commerceApi.bill = async () => ok(bill)
    commerceApi.recordPayment = async () => { bill = waiting(); return ok(bill) }
  })
  async function payByTransfer() {
    fireEvent.change(await screen.findByLabelText('Transfer reference'), { target: { value: 'TRF-0042' } })
    fireEvent.click(within(await drawer()).getByRole('button', { name: /^Take payment ₦200\.00/ }))
    const open = await screen.findByRole('dialog', { name: 'Waiting for check' })
    press(within(open).getByRole('button', { name: 'Done' }))
  }

  it('to the Pay page when the first one is closed without paying', async () => {
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Transfer reference')
    closeDrawer('Cancel')
    expect((await focused())?.id).toBe('sell-pay-title')
  })

  it('to the Pay page when the first one leaves a transfer waiting', async () => {
    renderDept(<Sell />)
    await makeSale()
    await payByTransfer()
    expect((await focused())?.id).toBe('sell-pay-title')
  })

  it('to the payment step when its own drawer leaves a transfer waiting', async () => {
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Transfer reference')
    closeDrawer('Cancel')
    const take = await screen.findByRole('button', { name: 'Take payment' })
    press(take)
    await payByTransfer()
    expect((await focused())?.id).toBe('sell-payment')
  })

  it('to the payment step when Check again finds a transfer waiting', async () => {
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Transfer reference')
    closeDrawer('Cancel')
    commerceApi.bill = async () => ok(waiting())
    const check = await screen.findByRole('button', { name: 'Check again' })
    press(check)
    await screen.findByRole('heading', { name: 'Waiting for check' })
    expect((await focused())?.id).toBe('sell-payment')
  })

  it('to the sale once it is paid in full on its own page', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ methods: ['cash'] }))
    let bill = sale()
    commerceApi.bill = async () => ok(bill)
    commerceApi.recordPayment = async () => { bill = paid(); return ok(bill) }
    session.rest = `sale-${first}`
    renderDept(<Sales />)
    const take = await screen.findByRole('button', { name: /^Take payment/ })
    press(take)
    fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
    press(await within(await screen.findByRole('dialog', { name: 'Paid' })).findByRole('button', { name: 'Done' }))
    await screen.findByRole('button', { name: 'Handed over' })
    expect((await focused())?.id).toBe('sale-title')
  })
})

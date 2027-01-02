import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ToastProvider } from '../../../../kasuwa/toast'
import { Sell } from '../../../../ehr-blue/departments/pharmacy/Sell'
import { Sales } from '../../../../ehr-blue/departments/pharmacy/Sales'
import { PaymentStep } from '../../../../ehr-blue/departments/pharmacy/pointOfCare'
import { summaryOf } from '../../../../ehr-blue/departments/pharmacy/pocFields'
import type { Bill, CatalogueItem, CommerceResult, Payment, ReceiptData } from '../../../../ehr-blue/departments/commerce/api'
import { DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, letPaidBeRead, off, ok, readThenDone, refused, settingsOf } from '../commerce/billingFixtures'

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
const tooMany = () => refused('RATE_LIMITED', 'Too many tries. Wait a minute, then try again.', 429)
const lost = () => refused('NETWORK_ERROR', 'Couldn’t reach Health ID. Check the connection and try again.', 0)

const receiptOf = (bill: Bill, issuedBy: string): ReceiptData => ({ receiptNumber: 'R-2026-000601', facility: { name: 'Demo Pharmacy' }, bill, payment: bill.payments[0]!,
  issuedAt: '2026-11-26T09:06:00Z', issuedBy })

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
    fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦50\.00/ }))
    await readThenDone()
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
      fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
      await screen.findByRole('dialog', { name: 'Paid' })
      await slow.come(ok(answer()))
      expect((await screen.findByRole('dialog', { name: 'Paid' })).textContent).toContain('Change to give: ₦800.00')
      expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
      await readThenDone()
      expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
    })

  it('does not move on when it was asked for before a payment nobody knows the end of: Check again then shows it', async () => {
    commerceApi.bill = async () => ok(sale())
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Amount to pay')
    closeDrawer('Cancel')
    const slow = await checkSlowly()
    let online = true
    let bill = sale()
    commerceApi.bill = async () => online ? ok(bill) : lost()
    commerceApi.recordPayment = async () => { online = false; bill = paid(); return lost() }
    commerceApi.receipt = async () => ok(receiptOf(paid(), 'Demo Scientist'))
    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
    fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '1000' } })
    fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
    await screen.findByText(/We don’t know yet if this payment was saved/)
    closeDrawer()
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    const sheet = await screen.findByRole('dialog', { name: 'Start again?' })
    await slow.come(ok(paid()))
    expect(screen.getByRole('dialog', { name: 'Start again?' })).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
    online = true
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    expect(await within(await drawer()).findByText(/Change to give/)).toBeTruthy()
    await readThenDone()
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

describe('a payment just answered whose receipt is slow', () => {
  it.each([
    ['Sell', async () => { renderDept(<Sell />); await makeSale() }],
    ['the sale’s page', async () => { session.rest = `sale-${first}`; renderDept(<Sales />); fireEvent.click(await screen.findByRole('button', { name: /^Take payment/ })) }],
  ])('on %s: Handed over comes only once Paid and the change to give were shown', async (_where, open) => {
    commerceApi.bill = async () => ok(sale())
    const answer = late<CommerceResult<Bill>>()
    commerceApi.recordPayment = (() => answer.answer) as never
    commerceApi.receipt = (() => new Promise(() => undefined)) as never
    await open()
    fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '1000' } })
    fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
    await answer.come(ok(paid()))
    expect(screen.getByRole('dialog', { name: 'Paid' }).textContent).toContain('Change to give: ₦800.00')
    // A second press on Take payment lands on Done: nobody has read the change yet.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('dialog', { name: 'Paid' })).toBeTruthy()
    letPaidBeRead()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
  })
})

describe('a sale handed over', () => {
  it('is said once, and the keyboard goes on from the sale’s title: the button is gone', async () => {
    session.rest = `sale-${first}`
    commerceApi.bill = async () => ok(paid())
    commerceApi.handOverSale = async () => ok({ handedOverAt: '2026-11-26T09:10:00Z', bill: paid({ version: 3, handedOverAt: '2026-11-26T09:10:00Z' }) })
    renderDept(<ToastProvider><Sales /></ToastProvider>)
    const hand = await screen.findByRole('button', { name: 'Handed over' })
    hand.focus()
    fireEvent.click(hand)
    expect((await screen.findByText('Bill B-000600', { selector: '[role=status] *' })).closest('[role=status]')!.textContent).toContain('Handed over')
    await waitFor(() => expect(document.activeElement?.id).toBe('sale-title'))
  })
})

describe('what a search of the sales found', () => {
  it('is said, with how many sales, once the typing stops', async () => {
    session.rest = ''
    commerceApi.bills = async (...args: never[]) => ok({ items: (args[1] as unknown as { q?: string }).q ? [second()] : [sale(), second()], nextPage: null })
    renderDept(<Sales />)
    await screen.findByText('First Customer')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'second' } })
    expect(await screen.findByText('1 sale', { selector: '[role=status]' })).toBeTruthy()
  })
})

describe('what a search on Sell found', () => {
  const said = (words: string | RegExp) => screen.findByText(words, { selector: '[role=status]' })

  it('is said once the typing stops, and not again as the item is added and the box is empty', async () => {
    commerceApi.catalogueItems = async (...args: never[]) => ok({ items: (args[1] as unknown as { q?: string }).q === 'zzz' ? [] : [PARACETAMOL], nextPage: null })
    renderDept(<Sell />)
    await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ })
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(await said('Nothing called “zzz”')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'para' } })
    expect(await said('1 item')).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(await said(/^Added Paracetamol 500 mg/)).toBeTruthy()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1000)) })
    expect(screen.queryByText('1 item', { selector: '[role=status]' })).toBeNull()
  })
})

describe('a search on Sell answered by Enter', () => {
  it('is answered in the same words as the search itself, and once', async () => {
    const other = { ...PARACETAMOL, id: 'item-para-2', name: 'Paracetamol syrup', strength: null }
    commerceApi.catalogueItems = async (...args: never[]) => ok({ items: (args[1] as unknown as { q?: string }).q === 'zzz' ? [] : [PARACETAMOL, other], nextPage: null })
    renderDept(<Sell />)
    await screen.findByRole('button', { name: /^Add: Paracetamol syrup/ })
    const search = screen.getByRole('searchbox')
    const heard = () => screen.getAllByRole('status').map(line => line.textContent).filter(Boolean)
    fireEvent.change(search, { target: { value: 'para' } })
    await waitFor(() => expect(heard()).toEqual(['2 items']), { timeout: 3000 })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(heard()).toEqual(['2 items. Tap the one you want.', '2 items'])
    // Enter at once: the answer to it is the only one.
    fireEvent.change(search, { target: { value: 'zzz' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(heard()).toEqual(['Nothing called “zzz”']))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1000)) })
    expect(heard()).toEqual(['Nothing called “zzz”'])
    expect(screen.getByText('Nothing called “zzz”', { selector: 'h2, h3, p:not([role])' })).toBeTruthy()
  })

  it('leaves it to the list to say that it couldn’t be read', async () => {
    commerceApi.catalogueItems = async (...args: never[]) => (args[1] as unknown as { q?: string }).q === 'qq' ? { ok: false, error: 'Try again in a minute.' } : ok({ items: [PARACETAMOL], nextPage: null })
    renderDept(<Sell />)
    await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ })
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'qq' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect((await screen.findByRole('alert')).textContent).toContain('Try again in a minute.')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1000)) })
    expect(screen.getAllByText(/Try again in a minute\./)).toHaveLength(1)
    expect(screen.getAllByRole('status').map(line => line.textContent).filter(Boolean)).toEqual([])
  })
})

describe('See basket, on a small screen', () => {
  it('takes the keyboard to the basket’s own title', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    onTestFinished(() => { Reflect.deleteProperty(Element.prototype, 'scrollIntoView') })
    renderDept(<Sell />)
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ }))
    fireEvent.click(await screen.findByRole('link', { name: /See basket$/ }))
    expect(document.activeElement?.textContent).toBe('Basket')
    expect(document.activeElement!.closest('h2')).toBeTruthy()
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

  it.each(places)('is still not known on %s when the second press is refused before the server looked at it', async (_where, open) => {
    const handOver = vi.fn().mockImplementationOnce(async () => { bill = null; return lost() }).mockImplementationOnce(async () => tooMany())
      .mockImplementationOnce(async () => off()).mockImplementation(async () => refused('OUT_OF_STOCK', 'Not enough in stock.', 409))
    commerceApi.handOverSale = handOver
    await open()
    await hand()
    await screen.findByText(UNKNOWN)
    for (const reason of [/Too many tries/, /This isn’t set up for your facility/]) {
      await hand()
      const said = (await screen.findByText(reason)).closest('[data-intent]')!
      expect(said.textContent).toContain(UNKNOWN)
      expect(said.textContent).toContain('Press Handed over again: it won’t be done twice.')
      expect(document.body.textContent).not.toMatch(/Not recorded|Not handed over yet|nothing was saved/)
    }
    // The server's own check of that request settles it.
    await hand()
    expect(await screen.findByText(/Not enough in stock/)).toBeTruthy()
    expect(screen.queryByText(UNKNOWN)).toBeNull()
    for (const again of handOver.mock.calls) expect(again).toEqual(handOver.mock.calls[0])
  })

  it('is settled on the sale’s page once the sale is read again, changed and not handed over', async () => {
    const slow = late<CommerceResult<Bill>>()
    const handOver = vi.fn().mockImplementationOnce(async () => {
      // The reading at once after it fails; the one that follows does not.
      commerceApi.bill = vi.fn().mockImplementationOnce(async () => lost()).mockImplementation(() => slow.answer)
      return lost()
    }).mockImplementation(async () => ok({ handedOverAt: '2026-11-26T09:10:00Z', bill: handed() }))
    commerceApi.handOverSale = handOver
    renderDept(<Sales />)
    await hand()
    await screen.findByText(UNKNOWN)
    await slow.come(ok(paid({ version: 3 })))
    expect(screen.queryByText(UNKNOWN)).toBeNull()
    expect(screen.getByText('Not handed over yet')).toBeTruthy()
    await hand()
    await waitFor(() => expect(handOver).toHaveBeenCalledTimes(2))
    expect(handOver.mock.calls[1]![3]).toBe(3)
    expect(handOver.mock.calls[1]![2]).not.toBe(handOver.mock.calls[0]![2])
  })
})

describe('a slow reading of a sale changed meanwhile', () => {
  const refunded = () => sale({ payments: [cash({ voided: true, voidReason: 'Refund: Customer brought it back', voidedBy: 'Demo Scientist' })], version: 3 })
  beforeEach(() => { as([...PHARMACIST, 'billing.payment.void']); session.rest = `sale-${first}` })

  it.each([['its answer was lost', lost], ['the sale had changed', () => refused('VERSION_CONFLICT', 'Changed.', 412)]] as const)(
    'never puts the paid sale back over a refund, after a hand over when %s', async (_why, answer) => {
      const slow = late<CommerceResult<Bill>>()
      commerceApi.bill = async () => ok(paid())
      commerceApi.handOverSale = async () => { commerceApi.bill = (() => slow.answer) as never; return answer() }
      commerceApi.voidPayment = async () => ok(refunded())
      renderDept(<Sales />)
      fireEvent.click(await screen.findByRole('button', { name: 'Handed over' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Refund' }))
      const sheet = await screen.findByRole('dialog', { name: 'Refund' })
      fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'Customer brought it back' } })
      fireEvent.click(within(sheet).getByRole('button', { name: /^Refund ₦/ }))
      const state = () => document.getElementById('sale-title')!.closest('header, div')!.parentElement!.textContent
      await waitFor(() => expect(state()).toContain('Refunded'))
      await slow.come(ok(paid()))
      expect(state()).toContain('Refunded')
      expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
      expect(screen.queryByText('We don’t know yet if this was recorded')).toBeNull()
    })

  it('never puts the whole amount back over a part payment on a prescription', async () => {
    const slow = late<CommerceResult<Bill>>()
    commerceApi.bill = vi.fn().mockImplementationOnce(() => slow.answer).mockImplementation(async () => ok(sale({ counter: false })))
    commerceApi.recordPayment = async () => ok(part({ counter: false }))
    renderDept(<PaymentStep facilityId={DEMO_PHARMACY_ID} summary={summaryOf(sale())} settings={settingsOf({ methods: ['cash'] })}
      permissions={PHARMACIST} subject={null} verb="dispense" headingId="step-payment" onCleared={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Take payment' }))
    fireEvent.change(await screen.findByLabelText('Amount to pay'), { target: { value: '50' } })
    fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦50\.00/ }))
    await readThenDone()
    expect(await screen.findByText('Part paid. ₦150.00 still due.')).toBeTruthy()
    await slow.come(ok(sale({ counter: false })))
    expect(screen.getByText('Amount due').parentElement!.textContent).toContain('₦150.00')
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
    fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦50\.00/ }))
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
    await readThenDone()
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
    expect(await within(await drawer()).findByText(/It was not saved. The payment is not on the bill/)).toBeTruthy()
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  describe('and Check again on the Pay page', () => {
    /** ₦200.00 due, ₦1,000.00 given, the answer lost and the bill unreadable, the drawer closed; then the connection is back. */
    async function checkAfter(by: string) {
      commerceApi.recordPayment = vi.fn(async () => { online = false; bill = paid({ payments: [cash({ receivedBy: by })] }); return lost() })
      commerceApi.receipt = async () => ok(receiptOf(bill, 'Demo Scientist'))
      renderDept(<Sell />)
      await makeSale()
      fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '1000' } })
      fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
      await screen.findByText(/We don’t know yet if this payment was saved/)
      closeDrawer()
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      online = true
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      const open = await screen.findByRole('dialog', { name: 'Paid' })
      expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
      return open
    }
    const done = async () => {
      await readThenDone()
      expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
      expect(commerceApi.recordPayment).toHaveBeenCalledTimes(1)
    }

    it('shows the change to give before the items are handed over', async () => {
      const open = await checkAfter('Demo Scientist')
      expect(open.textContent).toContain('Change to give: ₦800.00')
      await done()
    })

    it('says that a colleague took it, and to give the cash back', async () => {
      const open = await checkAfter('Sade Till')
      expect(open.textContent).toContain('was recorded by Sade Till')
      expect(open.textContent).toContain('Give the cash back')
      expect(open.textContent).not.toContain('Change to give: ₦800.00')
      await done()
    })

    /** ₦1,000.00 given for ₦200.00 and the answer lost; the bill then holds what `after` says and can be read, or not. */
    async function payLost(after: () => Bill, readable = false) {
      commerceApi.recordPayment = vi.fn(async () => { online = readable; bill = after(); return lost() })
      fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '1000' } })
      fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
    }
    /** The payment is on the bill, and its receipt takes a while. */
    function slowReceipt(by: string) {
      const slow = late<unknown>()
      const receipt = vi.fn(() => slow.answer)
      commerceApi.receipt = receipt
      const taken = paid({ payments: [cash({ receivedBy: by })] })
      return { taken, receipt, come: () => slow.come(ok(receiptOf(taken, 'Demo Scientist'))) }
    }
    const stillPay = () => {
      expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
      expect(document.getElementById('sell-pay-title')).toBeTruthy()
    }

    it.each([['the change to give', 'Demo Scientist', /Change to give: ₦800\.00/], ['whose it was', 'Sade Till', /recorded by Sade Till.*Give the cash back/]] as const)(
      'stays when the drawer is closed before the receipt came, and then shows %s', async (_what, by, words) => {
        const { taken, receipt, come } = slowReceipt(by)
        renderDept(<Sell />)
        await makeSale()
        await payLost(() => taken)
        await screen.findByText(/We don’t know yet if this payment was saved/)
        online = true
        // In the drawer the sale opened, then in the one Check again opens.
        fireEvent.click(await within(await drawer()).findByRole('button', { name: /Check the bill again/ }))
        for (const looked of [1, 2]) {
          await waitFor(() => expect(receipt).toHaveBeenCalledTimes(looked))
          closeDrawer()
          stillPay()
          expect(screen.getByText(NOTE)).toBeTruthy()
          fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
        }
        await come()
        const open = await screen.findByRole('dialog', { name: 'Paid' })
        expect(open.textContent).toMatch(words)
        stillPay()
        await done()
      })

    it('stays too when a second press found it and the drawer was closed before the receipt came', async () => {
      const { taken, receipt, come } = slowReceipt('Demo Scientist')
      renderDept(<Sell />)
      await makeSale()
      await payLost(() => sale(), true)
      await screen.findByText(/It was not saved/)
      commerceApi.recordPayment = async () => { bill = taken; return refused('VERSION_CONFLICT', 'Changed.', 412) }
      fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
      await waitFor(() => expect(receipt).toHaveBeenCalledTimes(1))
      closeDrawer()
      stillPay()
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      await come()
      expect((await screen.findByRole('dialog', { name: 'Paid' })).textContent).toContain('Change to give: ₦800.00')
    })

    it('shows the change to give for a payment that landed after "It was not saved"', async () => {
      commerceApi.receipt = async () => ok(receiptOf(paid(), 'Demo Scientist'))
      renderDept(<Sell />)
      await makeSale()
      await payLost(() => sale(), true)
      await screen.findByText(/It was not saved/)
      closeDrawer('Cancel')
      expect(screen.queryByText(NOTE)).toBeNull()
      bill = paid()
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      const open = await screen.findByRole('dialog', { name: 'Paid' })
      expect(open.textContent).toContain('Change to give: ₦800.00')
      await done()
    })

    it('nor does an earlier check go past one that landed after "It was not saved"', async () => {
      commerceApi.receipt = async () => ok(receiptOf(paid(), 'Demo Scientist'))
      renderDept(<Sell />)
      await makeSale()
      await screen.findByLabelText('Amount to pay')
      closeDrawer('Cancel')
      const slow = late<CommerceResult<Bill>>()
      const read = commerceApi.bill!
      commerceApi.bill = (() => slow.answer) as never
      fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
      commerceApi.bill = read
      fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
      await payLost(() => sale(), true)
      await screen.findByText(/It was not saved/)
      closeDrawer('Cancel')
      bill = paid()
      await slow.come(ok(paid()))
      stillPay()
      fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
      expect((await screen.findByRole('dialog', { name: 'Paid' })).textContent).toContain('Change to give: ₦800.00')
    })

    it('still doesn’t know while the bill can’t be read', async () => {
      renderDept(<Sell />)
      await makeSale()
      await loseIt()
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      expect(await within(await drawer()).findByText(/We don’t know yet if this payment was saved/)).toBeTruthy()
      closeDrawer()
      expect(await screen.findByText(NOTE)).toBeTruthy()
    })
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

  describe('and Start again after "It was not saved"', () => {
    /** ₦1,000.00 given for ₦200.00: no good answer, and the bill read then doesn't hold it. The drawer is closed. */
    async function notSaved() {
      commerceApi.recordPayment = vi.fn(async () => lost())
      commerceApi.receipt = async () => ok(receiptOf(paid(), 'Demo Scientist'))
      renderDept(<Sell />)
      await makeSale()
      fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '1000' } })
      fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
      await screen.findByText(/It was not saved/)
      closeDrawer('Cancel')
    }
    const startAgain = () => fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    const NOT_THERE = 'The last payment is not on the bill yet. It may still arrive.'
    const emptied = () => screen.queryByText('Tap a drug to add it.') !== null

    it('shows it as paid, with the change to give, where the payment has landed since', async () => {
      await notSaved()
      bill = paid()
      startAgain()
      const open = await screen.findByRole('dialog', { name: 'Paid' })
      expect(open.textContent).toContain('Change to give: ₦800.00')
      expect(screen.queryByRole('dialog', { name: 'Start again?' })).toBeNull()
      await readThenDone()
      expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
      expect(emptied()).toBe(false)
    })

    it('asks first where it has not: it may still arrive, and a new sale would take the money twice', async () => {
      await notSaved()
      startAgain()
      const sheet = await screen.findByRole('dialog', { name: 'Start again?' })
      expect(await within(sheet).findByText('The last payment is not on Bill B-000600 yet, but it may still arrive. If you take the money again on a new sale, it is taken twice.')).toBeTruthy()
      expect(emptied()).toBe(false)
      fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
      expect(document.getElementById('sell-pay-title')).toBeTruthy()
      expect(screen.getByText(NOT_THERE)).toBeTruthy()
      startAgain()
      await screen.findByText(/it may still arrive/)
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Start again' }))
      await waitFor(() => expect(emptied()).toBe(true))
    })

    it('asks too where the bill can’t be read, and starts nothing while it is being read', async () => {
      await notSaved()
      const slow = late<CommerceResult<Bill>>()
      commerceApi.bill = (() => slow.answer) as never
      startAgain()
      const sheet = await screen.findByRole('dialog', { name: 'Start again?' })
      expect(sheet.textContent).toContain('Checking Bill B-000600')
      fireEvent.click(within(sheet).getByRole('button', { name: 'Start again' }))
      expect(emptied()).toBe(false)
      await slow.come(lost())
      expect(sheet.textContent).toContain('We couldn’t check Bill B-000600. The last payment may have been saved, or may still arrive.')
    })

    it('does nothing more once it was cancelled, whatever the bill then says', async () => {
      await notSaved()
      const slow = late<CommerceResult<Bill>>()
      commerceApi.bill = (() => slow.answer) as never
      startAgain()
      fireEvent.click(within(await screen.findByRole('dialog', { name: 'Start again?' })).getByRole('button', { name: 'Cancel' }))
      await slow.come(ok(sale({ version: 2 })))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(emptied()).toBe(false)
    })

    it('says that theirs was not saved and goes back, and keeps the sale, where a colleague took it another way meanwhile', async () => {
      await notSaved()
      bill = paid({ payments: [transfer({ status: 'confirmed', receivedBy: 'Sade Till' })] })
      startAgain()
      const open = await screen.findByRole('dialog', { name: 'Take payment' })
      expect(await within(open).findByText('Your payment was not saved')).toBeTruthy()
      expect(open.textContent).toContain('This bill is already paid. If you took money for it too, give it back.')
      expect(open.textContent).not.toContain('Nothing to pay')
      expect(open.textContent).not.toMatch(/Send it again|Change to give/)
      expect(emptied()).toBe(false)
    })

    it('says what the check found when Take payment is pressed after Cancel, and on the page until it lands', async () => {
      await notSaved()
      online = false
      fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
      await within(await drawer()).findByText(/We don’t know yet if this payment was saved/)
      closeDrawer()
      online = true
      startAgain()
      await screen.findByText(/it may still arrive/)
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
      expect(screen.getByText(NOT_THERE)).toBeTruthy()
      expect(screen.queryByText(NOTE)).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
      expect(await within(await drawer()).findByText(/It was not saved. The payment is not on the bill/)).toBeTruthy()
      closeDrawer('Cancel')
      bill = paid()
      startAgain()
      const open = await screen.findByRole('dialog', { name: 'Paid' })
      expect(open.textContent).toContain('Change to give: ₦800.00')
      expect(screen.queryByText(NOT_THERE)).toBeNull()
    })

    it('asks too where the bill has changed since: that payment was not saved, and what is still due', async () => {
      await notSaved()
      bill = part({ payments: [transfer({ method: 'pos', amountKobo: 5000, status: 'recorded', receivedBy: 'Sade Till' })] })
      startAgain()
      const sheet = await screen.findByRole('dialog', { name: 'Start again?' })
      expect(await within(sheet).findByText('The last payment was not saved. Bill B-000600 has changed: ₦150.00 is still due.')).toBeTruthy()
      expect(sheet.textContent).not.toMatch(/may still arrive|To check again/)
      expect(emptied()).toBe(false)
      fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
      // The page shows the bill as read.
      expect(screen.getAllByText('₦150.00').length).toBeGreaterThan(0)
      expect(screen.queryByText(NOT_THERE)).toBeNull()
      startAgain()
      await waitFor(() => expect(emptied()).toBe(true))
    })
  })

  it.each([['no payment was sent', async () => { closeDrawer('Cancel') }], ['the payment was refused', async () => {
    commerceApi.recordPayment = async () => refused('TILL_DAY_NOT_OPEN', 'Open your day first.', 409)
    fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
    await screen.findByText('Open your day first.')
    closeDrawer('Cancel')
  }]])('Start again asks nothing and reads nothing where %s', async (_what, before) => {
    const reads = vi.fn(async () => ok(sale()))
    commerceApi.bill = reads
    renderDept(<Sell />)
    await makeSale()
    await screen.findByLabelText('Amount to pay')
    await before()
    const asked = reads.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    expect(await screen.findByText('Tap a drug to add it.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(reads.mock.calls.length).toBe(asked)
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

  it('nor when the second press is refused before the server looked at it, and the press after is the same request', async () => {
    const send = vi.fn().mockImplementationOnce(async () => { online = false; return lost() }).mockImplementationOnce(async () => tooMany()).mockImplementation(async () => ok(back()))
    commerceApi.voidPayment = send
    renderDept(<Sales />)
    const sheet = await refund()
    await within(sheet).findByText('We don’t know yet if the refund was saved')
    const again = () => fireEvent.click(within(sheet).getByRole('button', { name: /^Refund ₦/ }))
    again()
    expect((await within(sheet).findByText(/Too many tries/)).closest('[data-intent]')!.textContent).toContain('We don’t know yet if the refund was saved')
    expect(sheet.textContent).not.toContain('Not refunded')
    again()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    expect(send.mock.calls[2]).toEqual(send.mock.calls[0])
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
    fireEvent.click(await within(await drawer()).findByRole('button', { name: /^Take payment ₦200\.00/ }))
    await screen.findByRole('dialog', { name: 'Waiting for check' })
    await readThenDone()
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
    await readThenDone()
    await screen.findByRole('button', { name: 'Handed over' })
    expect((await focused())?.id).toBe('sale-title')
  })
})

import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Sell } from '../../../../ehr-blue/departments/pharmacy/Sell'
import { Sales } from '../../../../ehr-blue/departments/pharmacy/Sales'
import { ReceiveStock } from '../../../../ehr-blue/departments/pharmacy/ReceiveStock'
import { checkOutside, EMPTY_OUTSIDE, normalizePhone } from '../../../../ehr-blue/departments/pharmacy/walkIn'
import { counterPageListed, financeListedHere } from '../../../../ehr-blue/departments/commerce/page'
import { pharmacyPages } from '../../../../ehr-blue/departments/pharmacy/page'
import type { StaffSession } from '../../../../staff/api'
import type { Bill, CatalogueItem, Payment } from '../../../../ehr-blue/departments/commerce/api'
import { DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, ok, readThenDone, refused, settingsOf } from '../commerce/billingFixtures'

/**
 * A pharmacy's day at the counter: a transfer nobody has confirmed never opens the hand-over, a refunded sale is never
 * asked for again, Payments is in the menu of whoever confirms transfers, and each box takes what Health ID takes.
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
  'pharmacy.stock.read', 'pharmacy.stock.manage', 'pharmacy.walk-in.create', 'pharmacy.dispensing.create', 'pharmacy.work-item.read']
const ADMIN = [...PHARMACIST, 'workforce.manage', 'billing.bill.adjust', 'billing.payment.confirm', 'billing.payment.void', 'billing.settings.manage']
const as = (permissions: string[]) => { session.facility = fakeFacility(permissions, { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['pharmacist'] }) }

const PARACETAMOL: CatalogueItem = { id: 'cat-para', kind: 'drug', name: 'Paracetamol', strength: '500 mg', form: 'tablet', prescriptionOnly: false,
  prices: { cashKobo: 20000, hmo: [] }, stockKept: false, active: true, version: 1 }
const CIPRO: CatalogueItem = { ...PARACETAMOL, id: 'cat-cipro', name: 'Ciprofloxacin', prescriptionOnly: true, stockKept: true }
const payment = (patch: Partial<Payment> = {}): Payment => ({ id: 'pay-1', method: 'transfer', amountKobo: 20000, reference: 'TRF-0042', receivedBy: 'Ade Pharmacist',
  receivedAt: '2026-11-26T09:05:00Z', voided: false, status: 'pending_check', receiptNumber: 'R-2026-000601', ...patch })
const sale = (patch: Partial<Bill> = {}) => billOf({ id: 'sale-1', number: 'B-000600', source: 'pharmacy', status: 'unpaid', counter: true,
  patient: null, visit: null, lines: [{ id: 'line-para', catalogueItemId: 'cat-para', name: 'Paracetamol 500 mg', kind: 'drug', quantity: 1,
    unitKobo: 20000, totalKobo: 20000, workItemId: null, origin: 'counter', cancelled: false }],
  totalKobo: 20000, paidKobo: 0, hmoCoveredKobo: 0, dueKobo: 20000, payments: [], hmoCovers: [], receiptNumber: null, version: 1, ...patch })
const waiting = () => sale({ status: 'paid', dueKobo: 0, pendingCheckKobo: 20000, payments: [payment()], receiptNumber: 'R-2026-000601', version: 2 })
const confirmed = () => sale({ status: 'paid', dueKobo: 0, paidKobo: 20000, payments: [payment({ status: 'confirmed' })], receiptNumber: 'R-2026-000601', version: 3 })
/** The drawer's own Close at its foot (its × says Close too). */
const closeDrawer = () => fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' }).at(-1)!)
const refunded = (patch: Partial<Bill> = {}) => sale({ payments: [payment({ method: 'cash', status: 'recorded', reference: null, voided: true, voidReason: 'Refund: Customer brought it back' })], version: 4, ...patch })

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  as(PHARMACIST)
  session.rest = ''
  commerceApi.paymentSettings = async () => ok(settingsOf({ methods: ['transfer'], wherePaid: 'counter' }))
  commerceApi.catalogueItems = async () => ok({ items: [PARACETAMOL], nextPage: null })
  commerceApi.stock = async () => ok({ items: [], nextPage: null })
})

/** A payment window that an earlier test closed keeps presses by hand off the page behind it for half a second: until that is over. */
const pressesHeard = () => waitFor(() => {
  const heard = vi.fn()
  document.body.addEventListener('click', heard, { once: true })
  fireEvent.click(document.body, { detail: 1 })
  document.body.removeEventListener('click', heard)
  expect(heard).toHaveBeenCalled()
})

describe('a counter sale paid by a transfer nobody has confirmed yet', () => {
  it('does not open the hand-over: it waits, says who confirms and not to give the items, and goes on once confirmed', async () => {
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: sale() })
    let bill = sale()
    commerceApi.bill = async () => ok(bill)
    commerceApi.recordPayment = async () => { bill = waiting(); return ok(bill) }
    renderDept(<Sell />)
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ }))
    fireEvent.click((await screen.findAllByRole('button', { name: /Take payment/ }))[0]!)
    fireEvent.change(await screen.findByLabelText('Transfer reference'), { target: { value: 'TRF-0042' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Take payment ₦200\.00/ }))
    const drawer = await screen.findByRole('dialog', { name: 'Waiting for check' })
    expect(drawer.textContent).toContain('Don’t give the items yet')
    await readThenDone()
    const step = await screen.findByRole('heading', { name: 'Waiting for check' })
    expect(step).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Take payment' })).toBeNull()
    expect(document.body.textContent).toContain('An administrator or a billing officer')
    expect(document.body.textContent).toContain('Don’t give the items yet')
    expect(screen.getByRole('button', { name: 'New sale' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('Not confirmed yet.')).toBeTruthy()
    bill = confirmed()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
  })

  it('is "Waiting for check" in the sales list, and apart from what was taken', async () => {
    commerceApi.bills = async () => ok({ items: [waiting()], nextPage: null })
    renderDept(<Sales />)
    const card = (await screen.findByRole('link', { name: /Paracetamol/ }))
    expect(card.textContent).toContain('Waiting for check')
    expect(card.textContent).not.toMatch(/\bPaid\b/)
    expect(document.body.textContent).toContain('₦0.00 taken')
    expect(document.body.textContent).toContain('₦200.00 waiting for check')
  })

  it('names who pays in the sales list where it is not the customer', async () => {
    const hmo = { kind: 'hmo' as const, facility: null, hmo: { id: 'hmo-1', name: 'Demo HMO', reference: 'AUTH-77' } }
    commerceApi.bills = async () => ok({ items: [{ ...waiting(), payer: hmo }, { ...waiting(), id: 'sale-2', payer: { kind: 'patient', facility: null, hmo: null } }, { ...waiting(), id: 'sale-3' }], nextPage: null })
    renderDept(<Sales />)
    const cards = await screen.findAllByRole('link', { name: /Paracetamol/ })
    expect(cards.map(card => /Who pays: Demo HMO/.test(card.textContent!))).toEqual([true, false, false])
    expect(document.body.textContent!.match(/Who pays/g)).toHaveLength(1)
  })

  it('on the sale’s page says to wait, and never to give the items', async () => {
    session.rest = 'sale-1'
    commerceApi.bill = async () => ok(waiting())
    const { unmount } = renderDept(<Sales />)
    expect((await screen.findAllByText('Waiting for check')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
    expect(document.body.textContent).not.toContain('Give the customer their items')
    expect(document.body.textContent).toContain('Don’t give the items yet')
    expect(screen.queryByRole('link', { name: 'Open in Payments' })).toBeNull()
    unmount()
    as(ADMIN)
    renderDept(<Sales />, { route: '/provider/pharmacy/sales/sale-1' })
    expect((await screen.findByRole('link', { name: 'Open in Payments' })).getAttribute('href')).toBe('/provider/pharmacy/payments?bill=sale-1')
  })

  it('once confirmed, the sale’s page hands it over as before', async () => {
    session.rest = 'sale-1'
    commerceApi.bill = async () => ok(confirmed())
    renderDept(<Sales />)
    expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
  })
})

describe('the Pay page and what was already recorded', () => {
  /** Adds Paracetamol and makes the sale; the first payment drawer opens where the counter takes payment. */
  async function toPay(pressed: RegExp) {
    renderDept(<Sell />)
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ }))
    fireEvent.click((await screen.findAllByRole('button', { name: pressed }))[0]!)
  }
  const cash = (patch: Partial<Payment> = {}) => payment({ id: 'pay-c', method: 'cash', reference: null, status: 'recorded', ...patch })

  it('shows a transfer the cashier took as waiting, never as still due, and lets the next customer be served', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ wherePaid: 'cashier' }))
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: sale() })
    let bill = sale()
    commerceApi.bill = async () => ok(bill)
    await toPay(/Send to cashier/)
    expect(await screen.findByText('Amount due', { selector: 'span' })).toBeTruthy()
    bill = waiting()
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    expect(await screen.findByRole('heading', { name: 'Waiting for check' })).toBeTruthy()
    expect(await screen.findByText('Not confirmed yet.')).toBeTruthy()
    expect(screen.getByText('Transfer waiting for check').nextSibling!.textContent).toBe('₦200.00')
    expect(screen.getByText('Amount due').parentElement!.textContent).toBe('Amount due₦0.00')
    expect(screen.getByRole('button', { name: 'New sale' })).toBeTruthy()
    expect(document.body.textContent).toContain('You can serve the next customer now')
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull()
  })

  it('takes a part paid at the cashier off what is due, and still says what the check found', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ wherePaid: 'cashier' }))
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: sale() })
    let bill = sale()
    commerceApi.bill = async () => ok(bill)
    await toPay(/Send to cashier/)
    const check = await screen.findByRole('button', { name: 'Check again' })
    bill = sale({ status: 'part_paid', paidKobo: 5000, dueKobo: 15000, payments: [cash({ amountKobo: 5000 })], version: 2 })
    fireEvent.click(check)
    expect(await screen.findByText('Part paid. ₦150.00 still due.')).toBeTruthy()
    expect(screen.getByText('(of', { exact: false }).parentElement!.parentElement!.textContent).toBe('Due (of ₦200.00)₦150.00')
    expect(document.body.textContent).not.toContain('Unpaid ₦200.00')
  })

  it('shows the rest paid in cash after a part by transfer, once the drawer closes', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ methods: ['cash', 'transfer'], wherePaid: 'counter' }))
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: sale() })
    const half = payment({ amountKobo: 5000 })
    let bill = sale()
    commerceApi.bill = async () => ok(bill)
    await toPay(/Take payment/)
    // Closed without paying, then taken from the payment step's own button. Until the bill is read, the drawer's button says "Close".
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Cancel' }))
    bill = sale({ status: 'part_paid', dueKobo: 15000, pendingCheckKobo: 5000, payments: [half], version: 2 })
    commerceApi.recordPayment = async () => {
      bill = sale({ status: 'paid', dueKobo: 0, paidKobo: 15000, pendingCheckKobo: 5000, payments: [half, cash({ amountKobo: 15000 })], version: 3 })
      return ok(bill)
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Take payment' }))
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: /^Take payment ₦150\.00/ }))
    await readThenDone()
    expect(await screen.findByRole('button', { name: 'New sale' })).toBeTruthy()
    expect(document.body.textContent).toContain('Paid₦150.00')
    expect(document.body.textContent).toContain('Due (of ₦200.00)₦0.00')
  })
})

describe('a payment saved while its answer was lost, and the drawer closed', () => {
  const lost = () => refused('NETWORK_ERROR', 'Couldn’t reach Health ID. Check the connection and try again.', 0)
  const paid = () => sale({ status: 'paid', paidKobo: 20000, dueKobo: 0, version: 2, receiptNumber: 'R-2026-000601',
    payments: [payment({ method: 'cash', reference: null, status: 'recorded', receivedBy: 'Demo Scientist' })] })
  let online = true
  let bill = sale()
  beforeEach(() => {
    online = true; bill = sale()
    commerceApi.paymentSettings = async () => ok(settingsOf({ methods: ['cash'], wherePaid: 'counter' }))
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: sale() })
    commerceApi.bill = async () => online ? ok(bill) : lost()
    commerceApi.recordPayment = vi.fn(async () => { online = false; bill = paid(); return lost() })
    commerceApi.receipt = async () => ok({ receiptNumber: 'R-2026-000601', facility: { name: 'Demo Pharmacy' }, bill, payment: bill.payments[0], issuedAt: '2026-11-26T09:06:00Z', issuedBy: 'Demo Scientist' })
  })
  /** Takes the cash with the answer lost and the bill unreadable, then closes the drawer. */
  async function loseIt() {
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: /^Take payment ₦200\.00/ }))
    await screen.findByText(/We don’t know yet if this payment was saved/)
    closeDrawer()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }

  it('in Sell: says it isn’t known, never asks for the money again blind, and goes on to Hand over once the bill is read', async () => {
    renderDept(<Sell />)
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ }))
    fireEvent.click((await screen.findAllByRole('button', { name: /Take payment/ }))[0]!)
    await loseIt()
    expect(screen.getByText(/We don’t know yet if the last payment was saved/).closest('[role]')!.textContent).toContain('Don’t take the money again')
    // Still no connection: opened again, it still doesn't know, and offers no amount.
    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }))
    expect(await screen.findByText(/We don’t know yet if this payment was saved/)).toBeTruthy()
    expect(screen.queryByLabelText('Amount to pay')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check the bill again' }).getAttribute('aria-disabled')).toBeNull())
    closeDrawer()
    online = true
    fireEvent.click(await screen.findByRole('button', { name: 'Take payment' }))
    const drawer = await screen.findByRole('dialog', { name: 'Paid' })
    expect(within(drawer).getByText('The payment was saved')).toBeTruthy()
    await readThenDone()
    expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
    expect(commerceApi.recordPayment).toHaveBeenCalledTimes(1)
  })

  it('on the sale’s page: the same, and the page then says Paid', async () => {
    session.rest = 'sale-1'
    renderDept(<Sales />)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment/ }))
    await loseIt()
    expect(screen.getByText(/We don’t know yet if the last payment was saved/)).toBeTruthy()
    online = true
    fireEvent.click(screen.getByRole('button', { name: /^Take payment/ }))
    await readThenDone()
    expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
    expect(screen.queryByText(/We don’t know yet/)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Take payment/ })).toBeNull()
  })

  it('a bill someone else took the payment for is passed on when the drawer is closed', async () => {
    renderDept(<Sell />)
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ }))
    bill = paid()
    fireEvent.click((await screen.findAllByRole('button', { name: /Take payment/ }))[0]!)
    expect(await screen.findByText('This bill is already paid.')).toBeTruthy()
    closeDrawer()
    expect(await screen.findByRole('button', { name: 'Handed over' })).toBeTruthy()
  })
})

describe('a counter sale that was refunded', () => {
  it('and then cancelled asks for nothing: the receipt keeps that the money was given back', async () => {
    session.rest = 'sale-1'
    commerceApi.bill = async () => ok(refunded({ status: 'void', version: 5 }))
    renderDept(<Sales />)
    expect((await screen.findAllByText('Cancelled')).length).toBeGreaterThan(0)
    const paper = document.querySelector('[data-receipt-print]')!
    expect(paper.textContent).not.toContain('Still to pay')
    expect(paper.textContent).toContain('The money was given back.')
  })

  it('says nothing is owed, asks for nothing, and points to Cancel bill', async () => {
    as(ADMIN)
    session.rest = 'sale-1'
    commerceApi.bill = async () => ok(refunded())
    renderDept(<Sales />, { route: '/provider/pharmacy/sales/sale-1' })
    expect(await screen.findByText(/Don’t ask for payment again/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Take payment/ })).toBeNull()
    expect(document.body.textContent).toContain('Cancel bill')
    expect(document.body.textContent).not.toMatch(/Still to pay|Unpaid/)
    expect(screen.getByRole('link', { name: 'Open in Payments' }).getAttribute('href')).toBe('/provider/pharmacy/payments?bill=sale-1')
  })

  it('reads the sale again when the refund is refused because it changed, and sends the next press anew', async () => {
    as(ADMIN)
    session.rest = 'sale-1'
    let version = 3
    commerceApi.bill = async () => ok({ ...confirmed(), version })
    const voidPayment = vi.fn().mockImplementationOnce(async () => { version = 5; return refused('VERSION_CONFLICT', 'Someone else changed this. Reload it and try again.', 412) })
      .mockImplementation(async () => ok(refunded({ version: 6 })))
    commerceApi.voidPayment = voidPayment
    renderDept(<Sales />)
    fireEvent.click(await screen.findByRole('button', { name: 'Refund' }))
    const sheet = await screen.findByRole('dialog', { name: 'Refund' })
    fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'Customer brought the pack back' } })
    fireEvent.click(within(sheet).getByRole('button', { name: /^Refund ₦/ }))
    expect(await within(sheet).findByText(/has been read again/)).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: /^Refund ₦/ }))
    await waitFor(() => expect(voidPayment).toHaveBeenCalledTimes(2))
    expect(voidPayment.mock.calls.map(call => call[4])).toEqual([3, 5])
    expect(voidPayment.mock.calls[1]![5]).not.toBe(voidPayment.mock.calls[0]![5])
  })

  it('never turns to the sale’s other payment when the refund was saved but its answer was lost', async () => {
    as(ADMIN)
    session.rest = 'sale-1'
    const cash = (patch: Partial<Payment>) => payment({ method: 'cash', status: 'recorded', reference: null, amountKobo: 10000, ...patch })
    let saved = false
    commerceApi.bill = async () => ok(sale(saved
      ? { status: 'part_paid', paidKobo: 10000, dueKobo: 10000, version: 4, payments: [cash({ voided: true, voidReason: 'Refund: Customer brought it back' }), cash({ id: 'pay-2' })] }
      : { status: 'paid', paidKobo: 20000, dueKobo: 0, version: 3, payments: [cash({}), cash({ id: 'pay-2' })] }))
    const voidPayment = vi.fn(async () => { saved = true; return refused('NETWORK_ERROR', 'Couldn’t reach Health ID.', 0) })
    commerceApi.voidPayment = voidPayment
    renderDept(<Sales />)
    fireEvent.click(await screen.findByRole('button', { name: 'Refund' }))
    const sheet = await screen.findByRole('dialog', { name: 'Refund' })
    fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'Customer brought the pack back' } })
    fireEvent.click(within(sheet).getByRole('button', { name: /^Refund ₦/ }))
    // The sale, read again, shows the refund; the sheet is gone, so no second press refunds the other payment.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Refund' })).toBeNull())
    expect(screen.getByRole('list', { name: 'Refunds' }).textContent).toContain('100.00')
    expect(voidPayment).toHaveBeenCalledTimes(1)
  })
})

describe('Payments in the pharmacy’s menu', () => {
  const at = (permissions: string[], host = 'pharmacy.healthidentitydirectory.com') => {
    const jsdom = (globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }).jsdom
    jsdom.reconfigure({ url: `https://${host}/provider` })
    const facility = fakeFacility(permissions, { id: DEMO_PHARMACY_ID })
    return { actor: { facility, facilities: [facility], permissions } } as unknown as StaffSession
  }
  const entry = () => pharmacyPages.find(page => page.path === 'pharmacy/payments')

  it('is listed for whoever confirms transfers, next to Sales & receipts', () => {
    const page = entry()
    expect(page).toMatchObject({ label: 'Payments', permission: 'billing.bill.read' })
    expect(page!.listed!(at(ADMIN))).toBe(true)
    expect(page!.listed!(at(PHARMACIST))).toBe(false)
    const paths = pharmacyPages.map(entry => entry.path)
    expect(paths.indexOf('pharmacy/payments')).toBe(paths.indexOf('pharmacy/sales/*') + 1)
  })

  it('is never listed twice: not where Finance lists Payments already', () => {
    const officer = at(['billing.bill.read', 'billing.payment.confirm'])
    expect(financeListedHere(officer)).toBe(true)
    expect(counterPageListed(officer)).toBe(false)
    expect(entry()!.listed!(officer)).toBe(false)
    expect(entry()!.listed!(at(ADMIN, 'ehr.healthidentitydirectory.com'))).toBe(false)
  })
})

describe('what each box takes', () => {
  it.each([
    ['0803 123 4567', '+2348031234567'], ['8031234567', '+2348031234567'], ['+234 0803 123 4567', '+2348031234567'],
    ['2348031234567', '+2348031234567'], ['00 234 803 123 4567', '+2348031234567'], ['+44 20 7946 0958', '+442079460958'],
  ])('sends the phone %s as %s', (typed, sent) => { expect(normalizePhone(typed)).toBe(sent) })

  it.each([
    [{ prescriberName: 'A' }, 'prescriberName'], [{ prescriberName: 'A'.repeat(121) }, 'prescriberName'],
    [{ prescriberName: 'Dr Test', facilityName: 'B'.repeat(121) }, 'facilityName'],
    [{ prescriberName: 'Dr Test', writtenOn: '2026-11-27' }, 'writtenOn'], [{ prescriberName: 'Dr Test', writtenOn: '12026-11-01' }, 'writtenOn'],
  ])('refuses %o in the box it is in', (patch, field) => {
    expect(Object.keys(checkOutside({ ...EMPTY_OUTSIDE, ...patch }, true, '2026-11-26'))).toEqual([field])
  })

  it('refuses a paper prescription dated in the future, and adds nothing to the basket', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [CIPRO], nextPage: null })
    renderDept(<Sell />)
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Ciprofloxacin/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Doctor’s prescription' })
    expect(within(sheet).getByLabelText('Prescriber’s name')).toHaveProperty('maxLength', 120)
    expect(within(sheet).getByLabelText(/^Hospital or clinic/)).toHaveProperty('maxLength', 120)
    fireEvent.change(within(sheet).getByLabelText('Prescriber’s name'), { target: { value: 'Dr Test Prescriber' } })
    fireEvent.change(within(sheet).getByLabelText(/^Date written/), { target: { value: '2099-01-01' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add to basket' }))
    expect(await within(sheet).findByText('The date can’t be after today.')).toBeTruthy()
    // Typed by half, it is not taken for a paper without a date.
    const written = within(sheet).getByLabelText(/^Date written/)
    fireEvent.change(written, { target: { value: '' } })
    Object.defineProperty(written, 'validity', { configurable: true, value: { badInput: true } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add to basket' }))
    expect(await within(sheet).findByText('Type the date as written, with a four-digit year.')).toBeTruthy()
    expect(screen.getByText('Tap a drug to add it.')).toBeTruthy()
  })

  it.each([['a tap', 1], ['a screen reader or a voice command', 0]])(
    'sends a press by %s back to a quantity typed as "2,5", which says it is still 1, and the next sells that', async (_how, detail) => {
      await pressesHeard()
      const walkIn = vi.fn(async (..._args: unknown[]) => ok({ workItemIds: [], bill: sale() }))
      commerceApi.pharmacyWalkIn = walkIn
      commerceApi.bill = async () => ok(sale())
      const now = performance.now.bind(performance)
      let later = 0
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + later)
      document.elementFromPoint = () => null
      try {
        renderDept(<Sell />)
        const add = await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ })
        fireEvent.click(add)
        const box = await screen.findByLabelText('Quantity: Paracetamol 500 mg')
        for (const key of '2,5') fireEvent.change(box, { target: { value: (box as HTMLInputElement).value.replace(/^1$/, '') + key } })
        expect(box).toHaveProperty('value', '2,5')
        for (const pay of screen.getAllByRole('button', { name: /Take payment/ })) {
          fireEvent.click(pay, { detail })
          expect(walkIn).not.toHaveBeenCalled()
          expect(document.activeElement).toBe(box)
        }
        expect(screen.getByText('“2,5” is not a whole number, so this is still 1.')).toBeTruthy()
        later += 1000
        fireEvent.click(screen.getAllByRole('button', { name: /Take payment/ })[0]!, { detail })
        await waitFor(() => expect(walkIn).toHaveBeenCalled())
        expect((walkIn.mock.calls[0]![1] as { items: unknown }).items).toEqual([{ catalogueItemId: 'cat-para', quantity: 1 }])
      } finally { clock.mockRestore(); Reflect.deleteProperty(document, 'elementFromPoint') }
    })

  it('takes an item out, or goes to the search, with the first tap while a quantity is not a number', async () => {
    renderDept(<Sell />)
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ }))
    const box = await screen.findByLabelText('Quantity: Paracetamol 500 mg')
    fireEvent.change(box, { target: { value: '2,5' } })
    const remove = screen.getByRole('button', { name: 'Remove Paracetamol 500 mg' })
    expect(fireEvent.mouseDown(screen.getByRole('searchbox'), { detail: 1 })).toBe(true)
    fireEvent.mouseDown(remove, { detail: 1 }); fireEvent.mouseUp(remove, { detail: 1 }); fireEvent.click(remove, { detail: 1 })
    expect(screen.queryByLabelText('Quantity: Paracetamol 500 mg')).toBeNull()
    expect(screen.getByText('Tap a drug to add it.')).toBeTruthy()
  })

  it('marks a phone number that can’t be one before the sale is sent', async () => {
    const walkIn = vi.fn()
    commerceApi.pharmacyWalkIn = walkIn
    renderDept(<Sell />)
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Paracetamol 500 mg/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add customer' }))
    const phone = await screen.findByLabelText('Phone')
    fireEvent.change(phone, { target: { value: '0803' } })
    fireEvent.click((await screen.findAllByRole('button', { name: /Take payment/ }))[0]!)
    expect(await screen.findByText('Type a phone number like 0803 123 4567, or leave it empty.')).toBeTruthy()
    expect(screen.getByLabelText('Phone').getAttribute('aria-invalid')).toBe('true')
    expect(walkIn).not.toHaveBeenCalled()
  })

  it('keeps a delivery to the server’s limits, and marks the box it names', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [CIPRO], nextPage: null })
    const receive = vi.fn(async (..._args: unknown[]) => refused('VALIDATION_FAILED', 'x', 400, 'supplier'))
    commerceApi.receiveStock = receive
    renderDept(<ReceiveStock />)
    expect(screen.getByLabelText(/^Supplier/)).toHaveProperty('maxLength', 120)
    expect(screen.getByLabelText(/^Invoice number/)).toHaveProperty('maxLength', 60)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'cipro' } })
    fireEvent.click(await screen.findByRole('button', { name: /Ciprofloxacin/ }))
    fireEvent.change(screen.getByLabelText('Batch number'), { target: { value: 'CIP-0042' } })
    fireEvent.change(screen.getByLabelText('Expiry date'), { target: { value: '2030-01-31' } })
    // As typed.
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2,5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save stock received' }))
    expect(await screen.findByText('Type how many, as a whole number up to 1,000,000.')).toBeTruthy()
    expect(screen.getByLabelText('Quantity')).toHaveProperty('value', '2,5')
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '\u200e100\u200e' } })
    fireEvent.change(screen.getByLabelText(/^Cost each/), { target: { value: '2,5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save stock received' }))
    expect(await screen.findByText('Write thousands like 1,250 and kobo after a point, like 1,250.50.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/^Cost each/), { target: { value: '1000000.01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save stock received' }))
    expect(await screen.findByText('The most an item can cost is ₦1,000,000.00.')).toBeTruthy()
    expect(receive).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(/^Cost each/), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save stock received' }))
    await waitFor(() => expect(screen.getByLabelText(/^Supplier/).getAttribute('aria-invalid')).toBe('true'))
    expect(screen.getByLabelText(/^Invoice number/).getAttribute('aria-invalid')).toBe('true')
  })
})

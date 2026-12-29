import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BillActions } from '../../../../ehr-blue/departments/commerce/BillActions'
import { Payments } from '../../../../ehr-blue/departments/commerce/Payments'
import { TakePayment, type TakePaymentBill } from '../../../../ehr-blue/departments/commerce/TakePayment'
import { Receipt } from '../../../../ehr-blue/departments/commerce/Receipt'
import { BillBadge } from '../../../../ehr-blue/departments/commerce/BillBadge'
import type { Bill, CatalogueItem, Payment } from '../../../../ehr-blue/departments/commerce/api'
import { unansweredOn } from '../../../../ehr-blue/departments/commerce/unanswered'
import { startStaffSessionGeneration } from '../../../../staff/session'
import { DEMO_HOSPITAL_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, ok, refused, settingsOf, unpaidBill } from './billingFixtures'

/**
 * Money recorded but not yet confirmed (a transfer waiting for its check) is never called paid; a counter sale whose
 * payment was given back is never asked for again; and a payment whose answer was lost is looked for on the bill before
 * another amount can be sent. Every person, bill and code here is fictional.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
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

const CASHIER = ['billing.catalogue.read', 'billing.bill.read', 'billing.bill.create', 'billing.payment.record', 'billing.shift.own']
const OFFICER = [...CASHIER, 'billing.bill.adjust', 'billing.payment.confirm', 'billing.payment.void']
const as = (permissions: string[]) => { session.facility = fakeFacility(permissions, { id: DEMO_HOSPITAL_ID, name: 'Demo Hospital', roles: ['cashier'] }) }

const transfer = (patch: Partial<Payment> = {}): Payment => ({ id: 'pay-t', method: 'transfer', amountKobo: 650000, reference: 'TRF-0042', receivedBy: 'Bola Cashier',
  receivedAt: '2026-11-26T09:05:00.000Z', voided: false, status: 'pending_check', receiptNumber: 'R-2026-000777', ...patch })
/** What the server answers once the whole bill is recorded as a transfer: status paid, nothing due, nothing paid yet. */
const waiting = (patch: Partial<Bill> = {}) => unpaidBill({ status: 'paid', dueKobo: 0, pendingCheckKobo: 650000, payments: [transfer()], receiptNumber: 'R-2026-000777', version: 6, ...patch })
/** A counter sale whose one payment was given back: the server says unpaid, the whole total due. */
const refundedSale = (patch: Partial<Bill> = {}) => unpaidBill({ id: 'sale-1', number: 'B-000700', source: 'pharmacy', counter: true, patient: null, visit: null, displayName: 'Counter sale',
  payments: [transfer({ id: 'pay-r', method: 'cash', reference: null, status: 'recorded', voided: true, voidReason: 'Refund: Customer brought it back', voidedBy: 'Ola Officer' })], version: 7, ...patch })

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  as(CASHIER)
  commerceApi.paymentSettings = async () => ok(settingsOf())
})

describe('a transfer waiting for its check', () => {
  it('is never "Paid" after it is recorded: the drawer says it waits, and who can confirm it', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = async () => ok(waiting())
    commerceApi.receipt = async () => ok({ receiptNumber: 'R-2026-000777', facility: { name: 'Demo Hospital' }, bill: waiting(), payment: transfer(), issuedAt: '2026-11-26T09:05:00Z', issuedBy: 'Bola Cashier' })
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    fireEvent.click(await screen.findByRole('radio', { name: /^Transfer/ }))
    fireEvent.change(screen.getByLabelText('Transfer reference'), { target: { value: 'TRF-0042' } })
    fireEvent.click(screen.getByRole('button', { name: /^Take payment ₦6,500\.00/ }))
    const drawer = await screen.findByRole('dialog', { name: 'Waiting for check' })
    expect(within(drawer).getByRole('heading', { name: 'Not paid yet: ₦6,500.00 is waiting for check' })).toBeTruthy()
    expect(drawer.textContent).toContain('An administrator or a billing officer')
    expect(drawer.textContent).toContain('not the person who recorded it')
    expect(drawer.textContent).not.toMatch(/Paid in full|\bPaid\b/)
  })

  it('says how much waits beside cash that was taken, and does not call the bill paid', async () => {
    const both = unpaidBill({ status: 'paid', dueKobo: 0, paidKobo: 250000, pendingCheckKobo: 400000, version: 7,
      payments: [transfer({ amountKobo: 400000 }), transfer({ id: 'pay-c', method: 'cash', amountKobo: 250000, reference: null, status: 'recorded' })] })
    commerceApi.bill = async () => ok(unpaidBill({ status: 'part_paid', dueKobo: 250000, pendingCheckKobo: 400000, payments: [transfer({ amountKobo: 400000 })] }))
    commerceApi.recordPayment = async () => ok(both)
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment ₦2,500\.00/ }))
    const drawer = await screen.findByRole('dialog', { name: 'Payment recorded' })
    expect(within(drawer).getByRole('heading', { name: 'Not paid yet: ₦4,000.00 is waiting for check' })).toBeTruthy()
    expect(within(drawer).queryByText('Paid in full')).toBeNull()
  })

  it('opened again on a bill that only waits: nothing to take, and never "already paid"', async () => {
    commerceApi.bill = async () => ok(waiting())
    renderDept(<TakePayment open bill={waiting()} onClose={() => undefined} />)
    expect(await screen.findByText(/An administrator or a billing officer/)).toBeTruthy()
    expect(screen.queryByText('This bill is already paid.')).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('prints a receipt that says "Waiting for check", with nothing as paid or received', () => {
    renderDept(<Receipt bill={waiting()} receipt={{ receiptNumber: 'R-2026-000777', facility: { name: 'Demo Hospital' }, bill: waiting(), payment: transfer(),
      issuedAt: '2026-11-26T09:05:00Z', issuedBy: 'Bola Cashier' }} />)
    const paper = document.querySelector('[data-receipt-print]')!
    expect(paper.textContent).toContain('Waiting for check₦6,500.00')
    expect(paper.textContent).toContain('Recorded by Bola Cashier')
    expect(paper.textContent).not.toMatch(/Paid(?!₦0\.00)/)
    expect(paper.textContent).not.toContain('Received by')
  })

  it('calls a part payment recorded, never "Paid", while something is still due', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = async () => ok(unpaidBill({ status: 'part_paid', paidKobo: 200000, dueKobo: 450000, version: 6,
      payments: [transfer({ method: 'cash', amountKobo: 200000, reference: null, status: 'recorded' })] }))
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    fireEvent.change(await screen.findByLabelText('Amount to pay'), { target: { value: '2000' } })
    fireEvent.click(screen.getByRole('button', { name: /^Take payment ₦2,000\.00/ }))
    expect(await screen.findByRole('dialog', { name: 'Payment recorded' })).toBeTruthy()
  })

  it('prints who took the money, not who is printing the receipt', () => {
    const taken = transfer({ method: 'cash', reference: null, status: 'recorded', receivedBy: 'Sade Till' })
    const bill = unpaidBill({ status: 'paid', dueKobo: 0, paidKobo: 650000, payments: [taken], receiptNumber: 'R-2026-000777' })
    renderDept(<Receipt bill={bill} receipt={{ receiptNumber: 'R-2026-000777', facility: { name: 'Demo Hospital' }, bill, payment: taken,
      issuedAt: '2026-11-26T09:05:00Z', issuedBy: 'Tunde Second' }} />)
    const paper = document.querySelector('[data-receipt-print]')!
    expect(paper.textContent).toContain('Received by Sade Till')
    expect(paper.textContent).not.toContain('Tunde Second')
  })

  it('is "Waiting for check" on the pharmacy and lab lists too, and never "Part paid" when only part is recorded', () => {
    const { rerender } = renderDept(<BillBadge bill={{ billId: 'b', status: 'paid', dueKobo: 0, pendingCheckKobo: 650000 }} />)
    expect(document.body.textContent).toBe('Waiting for check')
    rerender(<BillBadge bill={{ billId: 'b', status: 'part_paid', dueKobo: 150000, pendingCheckKobo: 500000 }} />)
    expect(document.body.textContent).not.toMatch(/paid/i)
    expect(document.body.textContent).toContain('₦1,500.00')
  })

  it('stays out of the Paid tab, and its card says what waits', async () => {
    const paid = billOf({ id: 'bill-paid', number: 'B-000001', status: 'paid', dueKobo: 0, patient: { patientId: 'p', displayName: 'Chidi Paid' } })
    commerceApi.bills = async () => ok({ items: [waiting(), paid], nextPage: null })
    renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('button', { name: /^Paid/ }))
    expect(await screen.findByText('Chidi Paid')).toBeTruthy()
    expect(screen.queryByText('Ada Test')).toBeNull()
    expect(screen.getByRole('button', { name: /^Paid/ }).textContent).toBe('Paid1')
    fireEvent.click(screen.getByRole('button', { name: /^Waiting for check/ }))
    const card = (await screen.findByText('Ada Test')).closest('li')!
    expect(card.textContent).toContain('Waiting for check₦6,500.00')
    expect(card.textContent).not.toMatch(/\bPaid\b/)
  })

  it('tells whoever opens the bill who confirms it, and how, to someone who can', async () => {
    commerceApi.bills = async () => ok({ items: [waiting()], nextPage: null })
    commerceApi.bill = async () => ok(waiting())
    const { unmount } = renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('button', { name: /^Waiting for check/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open bill' }))
    expect((await screen.findByRole('dialog')).textContent).toContain('An administrator or a billing officer')
    unmount()
    as(OFFICER)
    renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('button', { name: /^Waiting for check/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open bill' }))
    const drawer = await screen.findByRole('dialog')
    expect(drawer.textContent).toContain('Check the facility’s bank account')
    expect(within(drawer).getByRole('button', { name: 'Confirm transfer' })).toBeTruthy()
  })

  it('opens the bill a link names (?bill=), even when it is not on the tab shown', async () => {
    as(OFFICER)
    commerceApi.bills = async () => ok({ items: [], nextPage: null })
    commerceApi.bill = async () => ok(waiting())
    renderDept(<Payments />, { route: `/provider/pharmacy/payments?bill=${waiting().id}` })
    expect(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm transfer' })).toBeTruthy()
  })
})

describe('a counter sale whose payment was given back', () => {
  it('is not asked for again in Payments: "Refunded", no Take payment, and what to do with the bill', async () => {
    as(OFFICER)
    commerceApi.bills = async () => ok({ items: [refundedSale()], nextPage: null })
    commerceApi.bill = async () => ok(refundedSale())
    renderDept(<Payments />)
    const card = (await screen.findByText('Counter sale')).closest('li')!
    expect(within(card).getAllByText('Refunded').length).toBeGreaterThan(0)
    expect(within(card).queryByRole('button', { name: 'Take payment' })).toBeNull()
    expect(card.textContent).toContain('Don’t ask for payment again')
    expect(card.textContent).not.toMatch(/Due₦|Unpaid/)
    expect(screen.getByRole('button', { name: /^To pay/ }).textContent).toBe('To pay0')
    fireEvent.click(within(card).getByRole('button', { name: 'Open bill' }))
    const drawer = await screen.findByRole('dialog')
    expect(within(drawer).queryByRole('button', { name: 'Take payment' })).toBeNull()
    expect(within(drawer).getByRole('button', { name: 'Cancel bill' })).toBeTruthy()
    expect(drawer.textContent).toContain('Choose Cancel bill')
    expect(drawer.textContent).not.toContain('Still to pay')
  })

  it('can be paid again once its lines were changed (part of the sale kept), or when the payment was only recorded by mistake', async () => {
    const lines = unpaidBill().lines
    const kept = refundedSale({ id: 'sale-2', displayName: 'Part kept', dueKobo: 150000, totalKobo: 150000, lines: [{ ...lines[0]!, cancelled: true }, lines[1]!] })
    const mistake = refundedSale({ id: 'sale-3', displayName: 'Mistyped', payments: [transfer({ voided: true, voidReason: 'Typed twice by mistake' })] })
    commerceApi.bills = async () => ok({ items: [kept, mistake], nextPage: null })
    renderDept(<Payments />)
    expect(await screen.findByText('Part kept')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Take payment' })).toHaveLength(2)
  })

  it('says so in the payment drawer instead of asking for the money', async () => {
    commerceApi.bill = async () => ok(refundedSale())
    renderDept(<TakePayment open bill={{ billId: 'sale-1', status: 'unpaid', dueKobo: 650000 }} onClose={() => undefined} />)
    expect(await screen.findByText(/Don’t ask for payment again/)).toBeTruthy()
    expect(screen.queryByRole('radio')).toBeNull()
  })
})

describe('a cancelled bill', () => {
  const cancelled = (patch: Partial<Bill> = {}) => unpaidBill({ status: 'void', version: 8, ...patch })

  it('prints no "Still to pay", and says the money was given back only when it was', () => {
    const { rerender } = renderDept(<Receipt bill={cancelled()} />)
    const paper = () => document.querySelector('[data-receipt-print]')!.textContent!
    expect(paper()).toContain('Cancelled')
    expect(paper()).not.toMatch(/Still to pay|Bill follows|given back/)
    rerender(<Receipt bill={refundedSale({ status: 'void' })} />)
    expect(paper()).not.toContain('Still to pay')
    expect(paper()).toContain('The money was given back.')
    rerender(<Receipt bill={cancelled({ payments: [transfer({ voided: true, voidReason: 'Typed twice by mistake' })] })} />)
    expect(paper()).not.toContain('given back')
  })

  it('is not asked for in the payment drawer', async () => {
    commerceApi.bill = async () => ok(cancelled())
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    expect(await screen.findByText(/This bill was cancelled/)).toBeTruthy()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Take payment/ })).toBeNull()
    expect(screen.queryByText('Amount due')).toBeNull()
  })
})

/** A page that opens the drawer again and again on a bill. */
function Reopening({ bill, onPaid }: { bill: TakePaymentBill; onPaid?: (bill: Bill) => void }) {
  const [open, setOpen] = useState(true)
  return <><button type="button" onClick={() => setOpen(true)}>Open it</button><TakePayment open={open} bill={bill} onPaid={onPaid} onClose={() => setOpen(false)} /></>
}
const closeDrawer = () => fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!)
const openIt = () => fireEvent.click(screen.getByRole('button', { name: 'Open it' }))

describe('closing the payment drawer', () => {
  it('passes on a bill that is newer than the one it was given, once, before it closes', async () => {
    const newer = unpaidBill({ status: 'paid', paidKobo: 650000, dueKobo: 0, version: 6 })
    commerceApi.bill = async () => ok(newer)
    const heard: string[] = []
    renderDept(<TakePayment open bill={unpaidBill()} onPaid={bill => heard.push(`paid ${bill.version}`)} onClose={() => heard.push('closed')} />)
    await screen.findByText('This bill is already paid.')
    closeDrawer()
    expect(heard).toEqual(['paid 6', 'closed'])
  })

  it('says nothing when the bill is as it was, whether it was given in full or as a work item’s summary', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    const onPaid = vi.fn()
    const { unmount } = renderDept(<Reopening bill={unpaidBill()} onPaid={onPaid} />)
    await screen.findByLabelText('Amount to pay')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    unmount()
    renderDept(<Reopening bill={{ billId: unpaidBill().id, status: 'unpaid', dueKobo: 650000 }} onPaid={onPaid} />)
    await screen.findByLabelText('Amount to pay')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onPaid).not.toHaveBeenCalled()
    commerceApi.bill = async () => ok(unpaidBill({ status: 'paid', paidKobo: 650000, dueKobo: 0, version: 6 }))
    openIt()
    await screen.findByText('This bill is already paid.')
    closeDrawer()
    expect(onPaid).toHaveBeenCalledTimes(1)
  })
})

describe('a payment whose answer was lost', () => {
  const lost = () => ({ ok: false as const, error: 'Couldn’t reach Health ID. Check the connection and try again.', status: 0, code: 'NETWORK_ERROR' })
  /** Recorded by the person signed in here (harness.tsx). */
  const cashPaid = billOf({ ...unpaidBill(), status: 'part_paid', paidKobo: 200000, dueKobo: 450000, version: 6, receiptNumber: 'R-2026-000801',
    payments: [transfer({ id: 'pay-new', method: 'cash', amountKobo: 200000, reference: null, status: 'recorded', receivedBy: 'Demo Scientist', receiptNumber: 'R-2026-000801' })] })
  async function send(amount: string) {
    fireEvent.change(await screen.findByLabelText('Amount to pay'), { target: { value: amount } })
    fireEvent.click(screen.getByRole('button', { name: /^Take payment ₦/ }))
  }

  it('is found on the bill read again: shown as recorded, and nothing more is sent', async () => {
    let saved = false
    commerceApi.bill = async () => ok(saved ? cashPaid : unpaidBill())
    const record = vi.fn(async (..._args: unknown[]) => { saved = true; return lost() })
    commerceApi.recordPayment = record
    const onPaid = vi.fn()
    renderDept(<TakePayment open bill={unpaidBill()} onPaid={onPaid} onClose={() => undefined} />)
    await send('2000')
    expect(await screen.findByText(/The payment was saved/)).toBeTruthy()
    expect(screen.queryByLabelText('Amount to pay')).toBeNull()
    expect(record).toHaveBeenCalledTimes(1)
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ version: 6 }))
  })

  it('holds the form until the bill can be read again, so no other amount is sent blind', async () => {
    let reads = 0
    commerceApi.bill = async () => { reads += 1; return reads === 1 ? ok(unpaidBill()) : reads === 2 ? lost() : ok(unpaidBill()) }
    const record = vi.fn(async (..._args: unknown[]) => lost())
    commerceApi.recordPayment = record
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    await send('2000')
    expect(await screen.findByText(/We don’t know yet if this payment was saved/)).toBeTruthy()
    expect(screen.queryByLabelText('Amount to pay')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Take payment ₦/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Check the bill again' }))
    // Read again: nothing was saved. The form is back, and the same payment goes with the same key.
    expect(await screen.findByText(/It was not saved/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Take payment ₦2,000\.00/ }))
    await waitFor(() => expect(record).toHaveBeenCalledTimes(2))
    expect(record.mock.calls[1]![3]).toBe(record.mock.calls[0]![3])
    expect(record.mock.calls[1]![2]).toEqual(record.mock.calls[0]![2])
  })

  it('is remembered when the drawer is closed and opened again, and the same payment then goes with the same key', async () => {
    const other = unpaidBill({ id: 'bill-reopened' })
    let online = true
    commerceApi.bill = async () => online ? ok(other) : lost()
    const record = vi.fn(async (..._args: unknown[]) => { online = false; return lost() })
    commerceApi.recordPayment = record
    renderDept(<Reopening bill={other} />)
    await send('2000')
    await screen.findByText(/We don’t know yet if this payment was saved/)
    closeDrawer()
    openIt()
    expect(await screen.findByText(/We don’t know yet if this payment was saved/)).toBeTruthy()
    expect(screen.queryByLabelText('Amount to pay')).toBeNull()
    online = true
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check the bill again' })).toHaveProperty('disabled', false))
    fireEvent.click(screen.getByRole('button', { name: 'Check the bill again' }))
    expect(await screen.findByText(/It was not saved/)).toBeTruthy()
    await send('2000')
    await waitFor(() => expect(record).toHaveBeenCalledTimes(2))
    expect(record.mock.calls[1]![3]).toBe(record.mock.calls[0]![3])
  })

  it('sends a different amount as a new payment only after the bill was read again, still on the version read', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    const record = vi.fn(async (..._args: unknown[]) => lost())
    commerceApi.recordPayment = record
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    await send('2000')
    expect(await screen.findByText(/It was not saved/)).toBeTruthy()
    await send('3000')
    await waitFor(() => expect(record).toHaveBeenCalledTimes(2))
    expect(record.mock.calls[1]![3]).not.toBe(record.mock.calls[0]![3])
    // The version read: if the first payment lands after all, the server refuses this one instead of taking both.
    expect(record.mock.calls[1]![2]).toMatchObject({ amountKobo: 300000, expectedVersion: 5 })
  })

  it('finds an earlier payment that landed late, when the next one is refused because the bill changed', async () => {
    let landed = false
    commerceApi.bill = async () => ok(landed ? cashPaid : unpaidBill())
    commerceApi.recordPayment = vi.fn()
      .mockResolvedValueOnce(lost())
      .mockImplementationOnce(async () => { landed = true; return refused('VERSION_CONFLICT', 'Someone else changed this. Reload it and try again.', 412) })
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    await send('2000')
    expect(await screen.findByText(/It was not saved/)).toBeTruthy()
    await send('3000')
    expect(await screen.findByText(/The payment was saved/)).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).toContain('₦2,000.00')
  })

  it('reads a bill someone else changed again, and shows what is due now', async () => {
    let changed = false
    commerceApi.bill = async () => ok(changed ? unpaidBill({ dueKobo: 700000, totalKobo: 700000, version: 9 }) : unpaidBill())
    commerceApi.recordPayment = async () => { changed = true; return refused('VERSION_CONFLICT', 'Someone else changed this. Reload it and try again.', 412) }
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    await send('2000')
    expect(await screen.findByText(/This bill changed meanwhile/)).toBeTruthy()
    expect(screen.getByText(/Due: ₦7,000\.00/)).toBeTruthy()
  })

  it('can be left while the bill is only being read: nothing is being sent', async () => {
    const other = unpaidBill({ id: 'bill-left' })
    let read: () => Promise<unknown> = async () => ok(other)
    commerceApi.bill = (() => read()) as never
    let answer!: (value: unknown) => void
    commerceApi.recordPayment = (() => new Promise(resolve => { answer = resolve })) as never
    renderDept(<Reopening bill={other} />)
    await send('2000')
    // While the payment itself is being sent it stays.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    read = () => new Promise(() => undefined)
    await act(async () => { answer(lost()) })
    closeDrawer()
    expect(screen.queryByRole('dialog')).toBeNull()
    openIt()
    expect(await screen.findByText(/We don’t know yet if this payment was saved/)).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does not call a colleague’s equal payment the lost one: says who recorded it, and gives no change for it', async () => {
    const other = unpaidBill({ id: 'bill-equal' })
    let now = other
    commerceApi.bill = async () => ok(now)
    commerceApi.recordPayment = async () => lost()
    renderDept(<Reopening bill={other} />)
    fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '2500' } })
    await send('2000')
    await screen.findByText(/It was not saved/)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    now = { ...cashPaid, id: 'bill-equal', payments: [{ ...cashPaid.payments[0]!, receivedBy: 'Someone Else' }] }
    openIt()
    expect(await screen.findByText(/recorded by Someone Else/)).toBeTruthy()
    const open = screen.getByRole('dialog')
    expect(open.textContent).not.toContain('The payment was saved')
    expect(open.textContent).not.toContain('Change to give')
  })

  it('forgets one that can no longer land: the bill moved on without it, so a later equal payment is not taken for it', async () => {
    const other = unpaidBill({ id: 'bill-moved' })
    let now = other
    commerceApi.bill = async () => ok(now)
    commerceApi.recordPayment = async () => { now = { ...other, version: 6 }; return lost() }
    renderDept(<Reopening bill={other} />)
    await send('2000')
    await screen.findByText(/It was not saved/)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    now = { ...cashPaid, id: 'bill-moved', version: 7 }
    openIt()
    expect(await screen.findByLabelText('Amount to pay')).toBeTruthy()
    expect(screen.queryByText(/The payment was saved/)).toBeNull()
  })

  it('says it was saved and taken back since, never "not saved", when someone cancelled it meanwhile', async () => {
    const other = unpaidBill({ id: 'bill-undone' })
    commerceApi.bill = async () => ok(landed ? unpaidBill({ id: 'bill-undone', version: 7, payments: [{ ...cashPaid.payments[0]!, voided: true, voidedBy: 'Ola Officer', voidReason: 'Recorded by mistake' }] }) : other)
    let landed = false
    commerceApi.recordPayment = async () => { landed = true; return lost() }
    renderDept(<Reopening bill={other} />)
    await send('2000')
    expect(await screen.findByText(/Ola Officer has cancelled or refunded it since/)).toBeTruthy()
    expect(screen.queryByText(/not saved/i)).toBeNull()
  })

  it('is not kept for the next person when the sign-in ended while it was being sent', async () => {
    const other = unpaidBill({ id: 'bill-signed-out' })
    commerceApi.bill = async () => ok(other)
    commerceApi.recordPayment = async () => { startStaffSessionGeneration(); return lost() }
    renderDept(<Reopening bill={other} />)
    await send('2000')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Take payment ₦2,000/ })).toHaveProperty('disabled', false))
    expect(unansweredOn(DEMO_HOSPITAL_ID, 'bill-signed-out')).toEqual([])
  })

  it('is said on the bill’s card in Payments too, until the bill is read', async () => {
    const other = unpaidBill({ id: 'bill-listed' })
    let online = true
    commerceApi.bills = async () => ok({ items: [other], nextPage: null })
    commerceApi.bill = async () => online ? ok(other) : lost()
    commerceApi.recordPayment = async () => { online = false; return lost() }
    renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('button', { name: 'Take payment' }))
    await send('2000')
    await screen.findByText(/We don’t know yet if this payment was saved/)
    closeDrawer()
    const card = screen.getByRole('button', { name: 'Open bill' }).closest('li')!
    expect(card.textContent).toContain('We don’t know yet if the last payment was saved')
    online = true
    fireEvent.click(screen.getByRole('button', { name: 'Open bill' }))
    await waitFor(() => expect(card.textContent).not.toContain('We don’t know yet'))
  })
})

describe('the box the server names', () => {
  it('is marked in the payment drawer', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = async () => refused('VALIDATION_FAILED', 'x', 400, 'paperReceiptNumber')
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment ₦/ }))
    const box = await screen.findByLabelText(/^Paper receipt number/)
    await waitFor(() => expect(box.getAttribute('aria-invalid')).toBe('true'))
    expect(box).toHaveProperty('maxLength', 30)
    fireEvent.change(box, { target: { value: '12' } })
    expect(box.getAttribute('aria-invalid')).toBe('false')
  })
})

describe('an item added to a bill, with the answer lost', () => {
  it('goes again as the same request though the bill was read again meanwhile, so it is never added twice', async () => {
    as(OFFICER)
    const gloves: CatalogueItem = { id: 'cat-gloves', kind: 'other', name: 'Gloves', prescriptionOnly: false, prices: { cashKobo: 5000, hmo: [] }, stockKept: false, active: true, version: 1 }
    commerceApi.catalogueItems = async () => ok({ items: [gloves], nextPage: null })
    const addLine = vi.fn().mockImplementationOnce(async () => refused('NETWORK_ERROR', 'Couldn’t reach Health ID.', 0)).mockImplementation(async () => ok(unpaidBill({ version: 6 })))
    commerceApi.addLine = addLine
    function Page() {
      const [bill, setBill] = useState(unpaidBill({ version: 5 }))
      return <BillActions bill={bill} onChanged={setBill} onPrint={() => undefined} onStale={() => setBill(unpaidBill({ version: 6 }))} />
    }
    renderDept(<Page />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add an item' }))
    const sheet = await screen.findByRole('dialog')
    fireEvent.change(within(sheet).getByLabelText('Item'), { target: { value: 'glo' } })
    await within(sheet).findByRole('option', { name: /Gloves/ })
    fireEvent.change(within(sheet).getByLabelText('Choose the item'), { target: { value: 'cat-gloves' } })
    const press = () => fireEvent.click(within(sheet).getAllByRole('button').at(-1)!)
    press()
    await within(sheet).findByText('Not saved')
    press()
    await waitFor(() => expect(addLine).toHaveBeenCalledTimes(2))
    expect(addLine.mock.calls[1]).toEqual(addLine.mock.calls[0])
  })
})

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BillActions } from '../../../../ehr-blue/departments/commerce/BillActions'
import { Payments } from '../../../../ehr-blue/departments/commerce/Payments'
import { ToastProvider } from '../../../../kasuwa/toast'
import { TakePayment, type TakePaymentBill } from '../../../../ehr-blue/departments/commerce/TakePayment'
import { Receipt } from '../../../../ehr-blue/departments/commerce/Receipt'
import { BillBadge } from '../../../../ehr-blue/departments/commerce/BillBadge'
import type { Bill, CatalogueItem, Payment, ReceiptData } from '../../../../ehr-blue/departments/commerce/api'
import { unansweredOn } from '../../../../ehr-blue/departments/commerce/unanswered'
import { startStaffSessionGeneration } from '../../../../staff/session'
import { DEMO_HOSPITAL_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, letPaidBeRead, ok, refused, settingsOf, unpaidBill } from './billingFixtures'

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

  it('says beside Print and Done that a receipt opened again wasn’t printed', () => {
    vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('refused') })
    renderDept(<Receipt bill={waiting()} onDone={() => undefined} />)
    expect(screen.queryByText(/Not printed/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Print' }))
    expect(screen.getByText('Not printed. Print it again.').closest('[data-receipt-print]')).toBeNull()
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

describe('a slow first reading of the bill', () => {
  it('never takes the place of the newer one read since', async () => {
    let answer!: (value: unknown) => void
    const changed = unpaidBill({ version: 8, totalKobo: 700000, dueKobo: 700000 })
    commerceApi.bill = vi.fn().mockImplementationOnce(() => new Promise(resolve => { answer = resolve })).mockImplementation(async () => ok(changed))
    commerceApi.recordPayment = async () => refused('VERSION_CONFLICT', 'Changed.', 412)
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment ₦6,500\.00/ }))
    await screen.findByRole('button', { name: /^Take payment ₦7,000\.00/ })
    await act(async () => { answer(ok(unpaidBill())) })
    expect(screen.getByRole('button', { name: /^Take payment ₦7,000\.00/ })).toBeTruthy()
  })
})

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
  /** A payment's receipt: `receivedBy` took it, and `issuedBy` is whoever reads it, both as the staff register names them. */
  const receiptOf = (bill: Bill, issuedBy: string): ReceiptData => ({ receiptNumber: 'R-2026-000801', facility: { name: 'Demo Hospital' }, bill,
    payment: bill.payments.at(-1)!, issuedAt: '2026-11-26T09:06:00Z', issuedBy })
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
    commerceApi.receipt = async () => ok(receiptOf(cashPaid, 'Demo Scientist'))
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
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check the bill again' }).getAttribute('aria-disabled')).toBeNull())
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
    commerceApi.receipt = async () => ok(receiptOf(cashPaid, 'Demo Scientist'))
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
    commerceApi.receipt = async () => ok(receiptOf(now, 'Demo Scientist'))
    openIt()
    expect(await screen.findByText(/recorded by Someone Else/)).toBeTruthy()
    const open = screen.getByRole('dialog')
    expect(open.textContent).not.toContain('The payment was saved')
    expect(open.textContent).not.toContain('Change to give')
  })

  describe('and who took the one found', () => {
    const found = (receivedBy: string, patch: Partial<Bill> = {}) => ({ ...cashPaid, ...patch, payments: [{ ...cashPaid.payments[0]!, receivedBy }] })
    const inFull = { status: 'paid' as const, dueKobo: 0, paidKobo: 200000, totalKobo: 200000 }
    /** ₦2,000.00 with ₦2,500.00 given and the answer lost; the bill then holds `bill`, and its receipt answers `receipt`. */
    async function find(bill: Bill, receipt: () => Promise<unknown>) {
      let sent = false
      commerceApi.bill = async () => ok(sent ? bill : unpaidBill())
      commerceApi.recordPayment = async () => { sent = true; return lost() }
      commerceApi.receipt = receipt
      renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
      fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '2500' } })
      await send('2000')
      await screen.findByRole('button', { name: 'Done' })
      return screen.getByRole('dialog').textContent!
    }

    it('is theirs when the receipt names the same person twice, whatever name they sign in with', async () => {
      const bill = found('Uche Orderpharm')
      const words = await find(bill, async () => ok(receiptOf(bill, 'Uche Orderpharm')))
      expect(words).toContain('The payment was saved')
      expect(words).toContain('Change to give: ₦500.00')
      expect(words).not.toContain('Yours was not saved')
    })

    it('is a colleague’s when the names differ: cash for a bill now paid in full goes back, and is not taken again', async () => {
      const bill = found('Sade Till', inFull)
      const words = await find(bill, async () => ok(receiptOf(bill, 'Uche Orderpharm')))
      expect(words).toContain('A payment of ₦2,000.00 was recorded by Sade Till')
      expect(words).toContain('Yours was not saved. Give the cash back. Don’t take it again: nothing more is due.')
      expect(words).not.toMatch(/then take it again|Change to give|The payment was saved/)
    })

    it.each([
      ['the receipt can’t be read', 'Demo Scientist', async () => lost()],
      ['the reader has no name', 'Demo Scientist', async () => ok(receiptOf(found('Demo Scientist', inFull), ''))],
      ['nobody has a name in the register', 'Staff member', async () => ok(receiptOf(found('Staff member', inFull), 'Staff member'))],
    ])('is not known when %s: says both, and never that it was theirs', async (_why, receivedBy, receipt) => {
      const words = await find(found(receivedBy, inFull), receipt)
      expect(words).toContain('If that is the payment you took, don’t take it again, and give ₦500.00 change (from ₦2,500.00). If it isn’t, yours was not saved. Give the cash back.')
      expect(words).not.toMatch(/The payment was saved|Change to give/)
    })
  })

  it('gives the change for the amount given last, when the same payment went twice and both answers were lost', async () => {
    const inFull = { ...cashPaid, status: 'paid' as const, dueKobo: 0 }
    let sent = 0
    commerceApi.bill = async () => ok(sent > 1 ? inFull : unpaidBill())
    const record = vi.fn(async (..._args: unknown[]) => { sent += 1; return lost() })
    commerceApi.recordPayment = record
    commerceApi.receipt = async () => ok(receiptOf(inFull, 'Demo Scientist'))
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '5000' } })
    await send('2000')
    await screen.findByText(/It was not saved/)
    fireEvent.change(screen.getByLabelText(/^Amount given/), { target: { value: '2100' } })
    await send('2000')
    expect((await screen.findByRole('dialog', { name: 'Paid' })).textContent).toContain('Change to give: ₦100.00')
    expect(record.mock.calls[1]![3]).toBe(record.mock.calls[0]![3])
  })

  describe('and another payment was typed between two lost answers', () => {
    const inFull = (patch: Partial<Payment>): Bill => ({ ...cashPaid, status: 'paid', dueKobo: 0, payments: [{ ...cashPaid.payments[0]!, ...patch }] })
    /** ₦2,000.00 with ₦5,000.00 given, then with ₦2,100.00 given and `change` typed: both answers lost, and the bill then holds `bill`. */
    async function sendTwice(bill: Bill, change: () => void) {
      let sent = 0
      commerceApi.bill = async () => ok(sent > 1 ? bill : unpaidBill())
      const record = vi.fn(async (..._args: unknown[]) => { sent += 1; return lost() })
      commerceApi.recordPayment = record
      commerceApi.receipt = async () => ok(receiptOf(bill, 'Demo Scientist'))
      renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
      fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '5000' } })
      await send('2000')
      await screen.findByText(/It was not saved/)
      fireEvent.change(screen.getByLabelText(/^Amount given/), { target: { value: '2100' } })
      change()
      await send('2000')
      const words = (await screen.findByRole('dialog', { name: 'Paid' })).textContent
      expect(record.mock.calls[1]![3]).not.toBe(record.mock.calls[0]![3])
      return words
    }
    const paper = () => { fireEvent.change(screen.getByLabelText(/^Paper receipt number/), { target: { value: 'A-17' } }) }

    it('gives the change of the one with the paper receipt number on the bill, and names the cash it is from', async () => {
      expect(await sendTwice(inFull({ paperReceiptNumber: 'A-17' }), paper)).toContain('Change to give: ₦100.00 (from ₦2,100.00)')
    })

    it('gives the change of the first where that is the one that landed: the bill’s has no paper number', async () => {
      expect(await sendTwice(inFull({ paperReceiptNumber: null }), paper)).toContain('Change to give: ₦3,000.00 (from ₦5,000.00)')
    })

    it('gives the change of the last where only the till differs, which the bill doesn’t say', async () => {
      commerceApi.paymentSettings = async () => ok(settingsOf({ dayCloseBy: 'till', tills: [{ id: 'till-1', name: 'Front', active: true }, { id: 'till-2', name: 'Back', active: true }] }))
      const till = (id: string) => fireEvent.change(screen.getByLabelText('Till'), { target: { value: id } })
      const first = screen.findByLabelText('Till').then(() => till('till-1'))
      const words = sendTwice(inFull({}), () => till('till-2'))
      await first
      expect(await words).toContain('Change to give: ₦100.00 (from ₦2,100.00)')
    })
  })

  describe('and the bill was settled another way meanwhile', () => {
    const pos = transfer({ id: 'pay-pos', method: 'pos', reference: '123456789012', status: 'recorded', receivedBy: 'Sade Till' })
    const paidByPos = (patch: Partial<Bill> = {}) => unpaidBill({ status: 'paid', dueKobo: 0, paidKobo: 650000, version: 6, payments: [pos], ...patch })
    /** The answer is lost and nothing was saved; the bill becomes `bill`, and Take payment is pressed again. */
    async function pressAgain(bill: Bill) {
      let now = unpaidBill()
      commerceApi.bill = async () => ok(now)
      commerceApi.recordPayment = vi.fn().mockResolvedValueOnce(lost()).mockImplementation(async () => refused('VERSION_CONFLICT', 'Someone else changed this.', 412))
      renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
      const take = await screen.findByRole('button', { name: /^Take payment ₦6,500\.00/ })
      fireEvent.click(take)
      await screen.findByText(/It was not saved/)
      now = bill
      take.focus()
      fireEvent.click(take)
    }

    it('says that theirs was not saved and goes back, not only that nothing is due; the keyboard goes to it', async () => {
      await pressAgain(paidByPos())
      const note = (await screen.findByText('Your payment was not saved')).closest('[data-intent]')!
      expect(note.getAttribute('data-intent')).toBe('warning')
      expect(note.textContent).toContain('This bill is already paid. If you took money for it too, give it back.')
      expect(screen.queryByText('Nothing to pay')).toBeNull()
      expect(document.activeElement?.contains(note)).toBe(true)
      expect(document.activeElement).not.toBe(document.body)
    })

    it.each([
      ['a transfer that waits for its check', () => waiting(), /An administrator or a billing officer/],
      ['nothing: it was cancelled', () => unpaidBill({ status: 'void', version: 6 }), /cancelled/i],
    ])('says so too over %s', async (_what, bill, also) => {
      await pressAgain(bill())
      const note = (await screen.findByText('Your payment was not saved')).closest('[data-intent]')!
      expect(note.textContent).toContain('give it back.')
      expect(note.textContent).not.toContain('already paid')
      expect(screen.getByRole('dialog').textContent).toMatch(also)
    })

    it('speaks of no money where it was a waiver', async () => {
      as([...CASHIER, 'billing.payment.waive'])
      const oneLine = unpaidBill({ lines: [unpaidBill().lines[1]!], totalKobo: 150000, dueKobo: 150000 })
      let now = oneLine
      commerceApi.bill = async () => ok(now)
      commerceApi.recordPayment = async () => { now = { ...oneLine, status: 'paid', dueKobo: 0, paidKobo: 150000, version: 6, payments: [{ ...pos, amountKobo: 150000 }] }; return lost() }
      renderDept(<TakePayment open bill={oneLine} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /^Waiver/ }))
      fireEvent.change(screen.getByLabelText('Why is this waived?'), { target: { value: 'Staff member’s child' } })
      fireEvent.click(screen.getByRole('button', { name: /^Record waiver/ }))
      const note = (await screen.findByText('Your waiver was not saved')).closest('[data-intent]')!
      expect(note.textContent).toContain('This bill is already paid. Don’t record it again.')
      expect(note.textContent).not.toContain('money')
    })

    it('says that theirs was saved and given back since, where another payment has paid the bill', async () => {
      await pressAgain(paidByPos({ version: 8, payments: [transfer({ id: 'pay-c', method: 'cash', reference: null, status: 'recorded', voided: true, voidedBy: 'Ola Officer' }), pos] }))
      expect(await screen.findByText('Ola Officer has cancelled or refunded it since. Ask them before you take the money again.')).toBeTruthy()
      expect(screen.getByText('This bill is already paid.')).toBeTruthy()
      expect(screen.queryByText(/not saved/i)).toBeNull()
    })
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
    await waitFor(() => expect(screen.getByRole('button', { name: /^Take payment ₦2,000/ }).getAttribute('aria-disabled')).toBeNull())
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

describe('a payment just answered, while its receipt loads', () => {
  const cash = transfer({ id: 'pay-c', method: 'cash', reference: null, status: 'recorded', receivedBy: 'Bola Cashier' })
  const paid = (patch: Partial<Bill> = {}) => unpaidBill({ status: 'paid', dueKobo: 0, paidKobo: 650000, version: 6, payments: [cash], receiptNumber: 'R-2026-000777', ...patch })
  const receiptFor = (bill: Bill) => ok({ receiptNumber: 'R-2026-000777', facility: { name: 'Demo Hospital' }, bill, payment: bill.payments[0], issuedAt: '2026-11-26T09:06:00Z', issuedBy: 'Bola Cashier' })
  const noAnswer = refused('NETWORK_ERROR', 'Couldn’t reach Health ID.', 0)
  /** ₦10,000.00 in cash for ₦6,500.00, answered with `answer`; each receipt asked for waits for its turn in `receipts`. */
  async function pay(answer: Bill, onClose = vi.fn()) {
    const receipts: ((value: unknown) => Promise<void>)[] = []
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = vi.fn(async () => ok(answer))
    commerceApi.receipt = vi.fn(() => { let come!: (value: unknown) => void; const wait = new Promise(resolve => { come = resolve }); receipts.push(value => act(async () => { come(value); await wait })); return wait })
    renderDept(<TakePayment open bill={unpaidBill()} onClose={onClose} />)
    fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '10000' } })
    fireEvent.click(screen.getByRole('button', { name: /^Take payment ₦6,500\.00/ }))
    await waitFor(() => expect(receipts).toHaveLength(1))
    return { receipts, onClose }
  }
  const paper = () => document.querySelector('[data-receipt-print]')

  it('shows Paid and the change to give at once, then the receipt and Print', async () => {
    const { receipts } = await pay(paid())
    const drawer = screen.getByRole('dialog', { name: 'Paid' })
    expect(drawer.textContent).toContain('Change to give: ₦3,500.00')
    expect(document.activeElement?.textContent).toBe('Paid in full')
    expect(within(drawer).getByText('Loading the receipt…').closest('[role="status"]')).not.toBeNull()
    expect(paper()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
    await receipts[0]!(receiptFor(paid()))
    expect(paper()!.textContent).toContain('R-2026-000777')
    expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy()
    expect(screen.queryByText('Loading the receipt…')).toBeNull()
    expect(drawer.textContent).toContain('Change to give: ₦3,500.00')
  })

  it('ignores a second press that lands on Done, Close or beside the drawer as Paid appears', async () => {
    const { onClose } = await pay(paid())
    const done = screen.getByRole('button', { name: 'Done' })
    fireEvent.click(done)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('dialog').previousElementSibling!)
    expect(onClose).not.toHaveBeenCalled()
    // It looks and is announced as it will be: nothing jumps.
    expect(done).toHaveProperty('disabled', false)
    letPaidBeRead()
    fireEvent.click(done)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ignores a second press that lands on Print as Paid appears', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
    const { receipts } = await pay(paid())
    await receipts[0]!(receiptFor(paid()))
    fireEvent.click(screen.getByRole('button', { name: 'Print' }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(print).not.toHaveBeenCalled()
    letPaidBeRead()
    fireEvent.click(screen.getByRole('button', { name: 'Print' }))
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  })

  it('says in the drawer when the receipt wasn’t printed, and not once it is printed again', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('refused') })
    const { receipts } = await pay(paid())
    await receipts[0]!(receiptFor(paid()))
    letPaidBeRead()
    fireEvent.click(screen.getByRole('button', { name: 'Print' }))
    const said = within(screen.getByRole('dialog')).getByText('Not printed. Print it again.')
    expect(said.closest('[role="status"]')).not.toBeNull()
    print.mockImplementation(() => undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Print' }))
    expect(screen.queryByText(/Not printed/)).toBeNull()
  })

  it('keeps the second tap of a double tap on Done off the page behind, for half a second', async () => {
    const behind = vi.fn()
    const touched = vi.fn()
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = async () => ok(paid())
    commerceApi.receipt = async () => receiptFor(paid())
    renderDept(<><button type="button" onClick={behind} onMouseDown={touched}>Menu</button><Reopening bill={unpaidBill()} /></>)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment ₦6,500\.00/ }))
    const done = await screen.findByRole('button', { name: 'Done' })
    letPaidBeRead()
    fireEvent.click(done)
    expect(screen.queryByRole('dialog')).toBeNull()
    const menu = screen.getByRole('button', { name: 'Menu' })
    // A press by hand counts its clicks (detail); one by the keyboard has none.
    const tap = () => { fireEvent.mouseDown(menu, { detail: 1 }); fireEvent.click(menu, { detail: 1 }) }
    tap()
    expect(behind).not.toHaveBeenCalled()
    expect(touched).not.toHaveBeenCalled()
    fireEvent.click(menu)
    expect(behind).toHaveBeenCalledTimes(1)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)) })
    tap()
    expect(behind).toHaveBeenCalledTimes(2)
  })

  it('can be closed once it could be read, by Escape too', async () => {
    const { onClose } = await pay(paid())
    letPaidBeRead()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('says when the receipt can’t be loaded, and reads that payment’s again on Try again', async () => {
    const { receipts } = await pay(paid())
    await receipts[0]!(noAnswer)
    const failed = screen.getByText('Couldn’t load the receipt').closest('[role]')!
    expect(failed.textContent).toContain('The payment is saved. Don’t take it again.')
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Paid' }).textContent).toContain('Change to give: ₦3,500.00')
    fireEvent.click(within(failed as HTMLElement).getByRole('button', { name: 'Try again' }))
    expect(screen.queryByText('Couldn’t load the receipt')).toBeNull()
    expect(document.activeElement?.textContent).toBe('Paid in full')
    await receipts[1]!(receiptFor(paid()))
    expect(paper()).not.toBeNull()
    for (const call of vi.mocked(commerceApi.receipt!).mock.calls as unknown[][]) expect(call[3]).toBe('pay-c')
    expect(commerceApi.recordPayment).toHaveBeenCalledTimes(1)
  })

  it('says that the waiver is saved, not a payment, when a waiver’s receipt can’t be loaded', async () => {
    as([...CASHIER, 'billing.payment.waive'])
    const oneLine = unpaidBill({ lines: [unpaidBill().lines[1]!], totalKobo: 150000, dueKobo: 150000 })
    commerceApi.bill = async () => ok(oneLine)
    commerceApi.recordPayment = async () => ok({ ...oneLine, status: 'paid', dueKobo: 0, waivedKobo: 150000, version: 6,
      payments: [transfer({ id: 'pay-w', method: 'waiver', amountKobo: 150000, reference: null, status: 'recorded' })] })
    commerceApi.receipt = async () => noAnswer
    renderDept(<TakePayment open bill={oneLine} onClose={() => undefined} />)
    fireEvent.click(await screen.findByRole('radio', { name: /^Waiver/ }))
    fireEvent.change(screen.getByLabelText('Why is this waived?'), { target: { value: 'Staff member’s child' } })
    fireEvent.click(screen.getByRole('button', { name: /^Record waiver/ }))
    const failed = (await screen.findByText('Couldn’t load the receipt')).closest('[role]')!
    expect(failed.textContent).toContain('The waiver is saved. Don’t record it again.')
    expect(failed.textContent).not.toMatch(/payment|take it/)
  })

  describe('and the same payment, sent again, was cancelled or refunded before', () => {
    const undone = unpaidBill({ version: 7, payments: [{ ...cash, voided: true, voidedBy: 'Ola Officer', voidReason: 'Refund: Customer left' }] })

    it('says so and can be closed, never that it is recorded: the server answers a key it knows with the bill as it is now', async () => {
      commerceApi.bill = async () => ok(unpaidBill())
      commerceApi.recordPayment = vi.fn().mockResolvedValueOnce(noAnswer).mockResolvedValue(ok(undone))
      commerceApi.receipt = vi.fn(async () => receiptFor(undone))
      const onClose = vi.fn()
      const onPaid = vi.fn()
      renderDept(<TakePayment open bill={unpaidBill()} onPaid={onPaid} onClose={onClose} />)
      fireEvent.change(await screen.findByLabelText(/^Amount given/), { target: { value: '10000' } })
      fireEvent.click(screen.getByRole('button', { name: /^Take payment ₦6,500\.00/ }))
      await screen.findByText(/It was not saved/)
      screen.getByRole('button', { name: /^Take payment ₦6,500\.00/ }).focus()
      fireEvent.click(screen.getByRole('button', { name: /^Take payment ₦6,500\.00/ }))
      expect(await screen.findByText('Ola Officer has cancelled or refunded it since. Ask them before you take the money again.')).toBeTruthy()
      expect(screen.getByRole('dialog').textContent).not.toMatch(/Payment recorded|Recorded\.|Change to give: ₦3,500\.00.*Done/)
      expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ version: 7 }))
      // Not left on Take payment: a second Enter there would take the money again.
      expect(document.activeElement?.textContent).toContain('Ola Officer has cancelled or refunded it since.')
      expect(unansweredOn(DEMO_HOSPITAL_ID, undone.id)).toEqual([])
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('says so too where only the receipt’s bill shows it', async () => {
      const { receipts, onClose } = await pay(paid({ payments: [] }))
      await receipts[0]!(receiptFor(undone))
      expect(screen.getByText(/Ola Officer has cancelled or refunded it since/)).toBeTruthy()
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  it('can be closed once the receipt was read, also where that doesn’t hold the payment: it says that the change isn’t known', async () => {
    const { receipts, onClose } = await pay(paid({ payments: [] }))
    await receipts[0]!(ok({ receiptNumber: 'R-2026-000777', facility: { name: 'Demo Hospital' }, bill: paid({ payments: [] }), payment: null, issuedAt: '2026-11-26T09:06:00Z', issuedBy: 'Bola Cashier' }))
    const drawer = screen.getByRole('dialog')
    expect(drawer.textContent).toContain('We can’t show the change to give. Work it out from the cash you were given.')
    expect(drawer.textContent).not.toMatch(/Couldn’t load the receipt|Change to give:/)
    letPaidBeRead()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stays open where the answer doesn’t show the payment, until the receipt’s bill does: only then is the change known', async () => {
    const { receipts, onClose } = await pay(paid({ payments: [] }))
    const drawer = screen.getByRole('dialog', { name: 'Paid' })
    expect(drawer.textContent).not.toContain('Change to give:')
    expect(drawer.textContent).toContain('Wait here: it says how much change to give.')
    letPaidBeRead()
    const tryToClose = () => { fireEvent.keyDown(document, { key: 'Escape' }); fireEvent.click(screen.getByRole('button', { name: 'Close' })); fireEvent.click(screen.getByRole('button', { name: 'Done' })) }
    tryToClose()
    await receipts[0]!(noAnswer)
    tryToClose()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await receipts[1]!(receiptFor(paid()))
    expect(drawer.textContent).toContain('Change to give: ₦3,500.00')
    // The change came only now: the time to read it starts now.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).not.toHaveBeenCalled()
    letPaidBeRead()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('where the keyboard is while a payment is sent and not saved', () => {
  it('stays on the button pressed, which does nothing more meanwhile, and on the one that checks the bill', async () => {
    const other = unpaidBill({ id: 'bill-keyboard' })
    const answers: ((value: unknown) => void)[] = []
    const slowly = () => new Promise(resolve => { answers.push(resolve) })
    const answer = (value: unknown) => act(async () => { answers.shift()!(value) })
    const noAnswer = refused('NETWORK_ERROR', 'Couldn’t reach Health ID.', 0)
    commerceApi.bill = async () => ok(other)
    const record = vi.fn(slowly)
    commerceApi.recordPayment = record
    renderDept(<TakePayment open bill={other} onClose={() => undefined} />)
    const take = await screen.findByRole('button', { name: /^Take payment ₦6,500\.00/ })
    const busy = (button: HTMLElement) => {
      // Not disabled: a browser moves the keyboard off a disabled button, to the top of the page.
      expect(button).toHaveProperty('disabled', false)
      expect(button.getAttribute('aria-disabled')).toBe('true')
      expect(document.activeElement).toBe(button)
    }
    take.focus()
    fireEvent.click(take)
    busy(take)
    fireEvent.click(take)
    expect(record).toHaveBeenCalledTimes(1)
    commerceApi.bill = vi.fn(slowly) as never
    await answer(noAnswer)
    await answer(noAnswer)
    const check = await screen.findByRole('button', { name: 'Check the bill again' })
    expect(document.activeElement).toBe(check)
    fireEvent.click(check)
    busy(check)
    fireEvent.click(check)
    expect(commerceApi.bill).toHaveBeenCalledTimes(2)
    await answer(ok(other))
    expect(await screen.findByText(/It was not saved/)).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Take payment ₦6,500\.00/ }))
  })

  it.each([['on nothing', () => (document.activeElement as HTMLElement).blur()],
    // Where a browser takes it on a second press: the button is unavailable, so the press lands on the page's main region.
    ['on the page behind', () => screen.getByRole('main').focus()]])('goes to what is said where it was %s', async (_where, move) => {
    const other = unpaidBill({ id: 'bill-nowhere' })
    commerceApi.bill = async () => ok(other)
    commerceApi.recordPayment = async () => refused('BILLING_NOT_ALLOWED', 'Your role can’t do this.', 403)
    renderDept(<main tabIndex={-1}><TakePayment open bill={other} onClose={() => undefined} /></main>)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment ₦6,500\.00/ }))
    move()
    await screen.findByText('Your role can’t do this.')
    expect(document.activeElement?.textContent).toContain('Not saved')
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
  })
})

describe('the note that a payment was recorded', () => {
  it('names its bill and shows with Paid, never late over the next customer once the drawer is closed', async () => {
    const both = unpaidBill({ status: 'paid', dueKobo: 0, paidKobo: 650000, version: 6, payments: [transfer({ method: 'cash', reference: null, status: 'recorded' })] })
    let come!: () => void
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = async () => ok(both)
    commerceApi.receipt = () => new Promise(resolve => { come = () => resolve(lostReceipt) })
    const lostReceipt = refused('NETWORK_ERROR', 'Couldn’t reach Health ID.', 0)
    renderDept(<ToastProvider><Reopening bill={unpaidBill()} /></ToastProvider>)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment ₦6,500\.00/ }))
    await waitFor(() => expect(come).toBeTruthy())
    // The receipt has not come yet.
    const note = screen.getByText('Payment recorded').closest('[role]')!
    expect(note.textContent).toContain('Bill B-000412')
    fireEvent.click(within(note as HTMLElement).getByRole('button'))
    await waitFor(() => expect(screen.queryByText('Payment recorded')).toBeNull())
    letPaidBeRead()
    closeDrawer()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    openIt()
    await act(async () => { come() })
    expect(screen.queryByText('Payment recorded')).toBeNull()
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

describe('an action on a bill, with the answer lost', () => {
  const GLOVES: CatalogueItem = { id: 'cat-gloves', kind: 'other', name: 'Gloves', prescriptionOnly: false, prices: { cashKobo: 5000, hmo: [] }, stockKept: false, active: true, version: 1 }
  const glovesLine = (patch: Partial<Bill['lines'][number]> = {}) => ({ ...unpaidBill().lines[1]!, id: 'line-gloves', catalogueItemId: 'cat-gloves', name: 'Gloves', quantity: 1, unitKobo: 5000, totalKobo: 5000, ...patch })
  const lost = async () => refused('NETWORK_ERROR', 'Couldn’t reach Health ID.', 0)
  const paidCash = transfer({ id: 'pay-c', method: 'cash', reference: null, status: 'recorded' })
  const paid = (patch: Partial<Bill> = {}) => unpaidBill({ status: 'paid', dueKobo: 0, paidKobo: 650000, payments: [paidCash], version: 5, ...patch })
  const voided = (voidReason: string, voidedBy: string) => unpaidBill({ version: 6, payments: [{ ...paidCash, voided: true, voidReason, voidedBy }] })
  /** The bill as the server has it, or null while it can't be read. */
  let now: Bill | null
  beforeEach(() => {
    as(OFFICER)
    commerceApi.catalogueItems = async () => ok({ items: [GLOVES], nextPage: null })
    commerceApi.bill = async () => now ? ok(now) : lost()
  })
  /** Payments with this one bill, opened. */
  async function openBill(bill: Bill, tab?: RegExp) {
    now = bill
    commerceApi.bills = async () => ok({ items: [bill], nextPage: null })
    renderDept(<Payments />)
    if (tab) fireEvent.click(await screen.findByRole('button', { name: tab }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open bill' }))
  }
  async function refund() {
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel or refund/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    fireEvent.change(within(sheet).getByLabelText('Why is it refunded?'), { target: { value: 'Fictional wrong item' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
  }
  async function addGloves(howMany = '1') {
    fireEvent.click(await screen.findByRole('button', { name: 'Add an item' }))
    const sheet = await screen.findByRole('dialog', { name: 'Add an item to this bill' })
    fireEvent.change(within(sheet).getByLabelText('Item'), { target: { value: 'glo' } })
    await within(sheet).findByRole('option', { name: /Gloves/ })
    fireEvent.change(within(sheet).getByLabelText('Choose the item'), { target: { value: 'cat-gloves' } })
    fireEvent.change(within(sheet).getByLabelText('How many'), { target: { value: howMany } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add to bill' }))
  }

  it('a refund that is on the bill read again: the sheet closes and says it was saved', async () => {
    commerceApi.voidPayment = async () => { now = voided('Refund: Fictional wrong item', 'Demo Scientist'); return lost() }
    await openBill(paid(), /^Paid/)
    await refund()
    expect(await screen.findByText(/it was saved. Don’t give the money back twice/)).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Cancel this payment?' })).toBeNull()
    expect(screen.queryByText('Not saved')).toBeNull()
  })

  it('one a colleague cancelled first: names them, before any money is given back', async () => {
    commerceApi.voidPayment = async () => { now = voided('Recorded by mistake', 'Ola Officer'); return lost() }
    await openBill(paid(), /^Paid/)
    await refund()
    expect(await screen.findByText('Ola Officer has cancelled or refunded it. Ask them before you give any money back.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Not saved|it was saved/)
  })

  it('while the bill can’t be read: it isn’t known, and the same press again is the same request', async () => {
    const add = vi.fn(async (..._args: unknown[]) => { now = null; return lost() })
    commerceApi.addLine = add
    await openBill(unpaidBill())
    await addGloves('2,5')
    expect(await screen.findByText('Type how many, a whole number from 1 to 10,000.')).toBeTruthy()
    expect(screen.getByLabelText('How many')).toHaveProperty('value', '2,5')
    expect(add).not.toHaveBeenCalled()
    // Pasted from a message, with marks that can't be seen.
    fireEvent.change(screen.getByLabelText('How many'), { target: { value: '\u200e1\u200e' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add to bill' }))
    expect(await screen.findByText('We don’t know yet if this was saved')).toBeTruthy()
    expect(add.mock.calls[0]).toContainEqual(expect.objectContaining({ quantity: 1 }))
    expect(document.body.textContent).toContain('Press Add to bill again: it won’t be done twice.')
    expect(screen.queryByText('Not saved')).toBeNull()
    // Saved after all: the second press looks again.
    add.mockImplementation(async () => { now = unpaidBill({ version: 6, lines: [...unpaidBill().lines, glovesLine()] }); return lost() })
    fireEvent.click(screen.getByRole('button', { name: 'Add to bill' }))
    expect(await screen.findByText(/1 × Gloves is on the bill. Don’t add it again/)).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Add an item to this bill' })).toBeNull()
    expect(add.mock.calls[1]).toEqual(add.mock.calls[0])
  })

  it('goes again as the same request though the bill was read again meanwhile, so it is never added twice', async () => {
    const add = vi.fn().mockImplementationOnce(async () => { now = unpaidBill({ version: 6 }); return lost() }).mockImplementation(async () => ok(unpaidBill({ version: 7 })))
    commerceApi.addLine = add
    await openBill(unpaidBill())
    await addGloves()
    expect(await screen.findByText('Not on the bill yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add to bill' }))
    await waitFor(() => expect(add).toHaveBeenCalledTimes(2))
    expect(add.mock.calls[1]).toEqual(add.mock.calls[0])
  })

  const tooMany = async () => refused('RATE_LIMITED', 'Too many tries. Wait a minute, then try again.', 429)
  it.each([['can’t be read', null], ['was read again, changed by someone else', () => unpaidBill({ version: 6 })]] as const)(
    'is still not known when the second press is refused before the server looked at it, and the bill %s', async (_what, later) => {
      const add = vi.fn().mockImplementationOnce(async () => { now = later?.() ?? null; return lost() }).mockImplementationOnce(tooMany).mockImplementation(async () => ok(unpaidBill({ version: 7 })))
      commerceApi.addLine = add
      await openBill(unpaidBill())
      await addGloves()
      const words = later ? 'Not on the bill yet' : 'We don’t know yet if this was saved'
      await screen.findByText(words)
      fireEvent.click(screen.getByRole('button', { name: 'Add to bill' }))
      const said = (await screen.findByText(/Too many tries/)).closest('[data-intent]')!
      expect(said.textContent).toContain(words)
      expect(said.textContent).toContain('Press Add to bill again: it won’t be done twice.')
      expect(screen.queryByText('Not saved')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Add to bill' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add an item to this bill' })).toBeNull())
      expect(add.mock.calls[1]).toEqual(add.mock.calls[0])
      expect(add.mock.calls[2]).toEqual(add.mock.calls[0])
    })

  it('is found on the bill when only the second press is refused', async () => {
    commerceApi.addLine = vi.fn().mockImplementationOnce(async () => { now = null; return lost() })
      .mockImplementation(async () => { now = unpaidBill({ version: 6, lines: [...unpaidBill().lines, glovesLine()] }); return tooMany() })
    await openBill(unpaidBill())
    await addGloves()
    await screen.findByText('We don’t know yet if this was saved')
    fireEvent.click(screen.getByRole('button', { name: 'Add to bill' }))
    expect(await screen.findByText(/1 × Gloves is on the bill. Don’t add it again/)).toBeTruthy()
  })

  it('is not saved once the server refuses that request itself', async () => {
    commerceApi.addLine = vi.fn().mockImplementationOnce(async () => { now = null; return lost() }).mockImplementation(async () => refused('BILL_VOID', 'This bill was cancelled.', 409))
    await openBill(unpaidBill())
    await addGloves()
    await screen.findByText('We don’t know yet if this was saved')
    fireEvent.click(screen.getByRole('button', { name: 'Add to bill' }))
    expect(await screen.findByText('Not saved')).toBeTruthy()
  })

  it('a refusal still says that it was not saved', async () => {
    commerceApi.addLine = async () => refused('BILL_VOID', 'This bill was cancelled.', 409)
    await openBill(unpaidBill())
    await addGloves()
    expect(await screen.findByText('Not saved')).toBeTruthy()
  })

  it.each([
    ['confirm', (bill: Bill) => ({ ...bill, payments: [transfer({ status: 'confirmed' })] }), 'Confirm transfer', 'Money arrived', 'confirmPayment', 'Transfer confirmed'],
    ['defer', (bill: Bill) => ({ ...bill, deferred: { reason: 'emergency' as const, by: 'staff' as const, at: '2026-11-26T09:10:00Z' } }), 'Emergency: bill follows', 'Bill follows', 'deferBill', 'Bill follows'],
    ['cancel-line', (bill: Bill) => ({ ...bill, lines: bill.lines.map((line, index) => index ? line : { ...line, cancelled: true }) }), /^Cancel line: Consultation/, 'Cancel line', 'cancelLine', 'Line cancelled'],
  ] as const)('%s: is looked for on the bill too', async (_kind, change, button, confirm, call, done) => {
    as([...OFFICER, 'billing.bill.defer'])
    const bill = unpaidBill({ payments: [transfer({ amountKobo: 100000 })], pendingCheckKobo: 100000, dueKobo: 550000 })
    commerceApi[call] = async () => { now = { ...change(bill), version: 6 }; return lost() }
    let known = bill
    renderDept(<BillActions bill={bill} onChanged={next => { known = next }} onStale={async () => { known = now!; return known }} />)
    fireEvent.click(screen.getByRole('button', { name: button }))
    const sheet = await screen.findByRole('dialog')
    const why = within(sheet).queryByLabelText('Why?')
    if (why) fireEvent.change(why, { target: { value: 'Fictional mistake' } })
    fireEvent.click(within(sheet).getByRole('button', { name: confirm }))
    const note = await screen.findByText(/it was saved. Don’t do it again/)
    expect(note.closest('[data-intent]')!.textContent).toContain(done)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('where the keyboard goes as the payment drawer closes in Payments', () => {
  async function payOnList(answer: Bill) {
    commerceApi.bills = async () => ok({ items: [unpaidBill()], nextPage: null })
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = async () => ok(answer)
    renderDept(<Payments />)
    const take = await screen.findByRole('button', { name: 'Take payment' })
    take.focus()
    fireEvent.click(take)
    fireEvent.click(await screen.findByRole('button', { name: /^Take payment ₦6,500\.00/ }))
    await screen.findByRole('button', { name: 'Done' })
    letPaidBeRead()
    // Pressed again until it closes: the key follows what the drawer shows a moment after it is drawn.
    await waitFor(() => { fireEvent.keyDown(document, { key: 'Escape' }); expect(screen.queryByRole('dialog')).toBeNull() })
  }
  const recorded = (amountKobo: number) => [transfer({ id: 'pay-c', method: 'cash', amountKobo, reference: null, status: 'recorded' })]

  it('to the page’s heading once the bill is paid in full, as its card has left To pay', async () => {
    await payOnList(unpaidBill({ status: 'paid', dueKobo: 0, paidKobo: 650000, version: 6, payments: recorded(650000) }))
    expect(screen.queryByRole('button', { name: 'Take payment' })).toBeNull()
    expect(document.activeElement?.textContent).toBe('Payments')
  })

  it('back to that bill’s button after a part payment', async () => {
    await payOnList(unpaidBill({ status: 'part_paid', dueKobo: 450000, paidKobo: 200000, version: 6, payments: recorded(200000) }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Take payment' }))
  })
})

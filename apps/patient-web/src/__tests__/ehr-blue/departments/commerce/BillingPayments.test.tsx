import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { formatTimeOrDateTime } from '@hid/ui/display'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../../../kasuwa/toast'
import { Payments } from '../../../../ehr-blue/departments/commerce/Payments'
import { TakePayment } from '../../../../ehr-blue/departments/commerce/TakePayment'
import { Receipt } from '../../../../ehr-blue/departments/commerce/Receipt'
import { BillBadge } from '../../../../ehr-blue/departments/commerce/BillBadge'
import { naira } from '../../../../ehr-blue/departments/commerce/money'
import { BILL_LINE_WORDS, type Bill } from '../../../../ehr-blue/departments/commerce/api'
import { DEMO_HOSPITAL_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { HMO_ID, LINE_1, LINE_2, TILL_ID, billOf, keyboardDropped, off, ok, refused, settingsOf, unpaidBill } from './billingFixtures'

/**
 * Payments, Take payment and the receipt against hid-system BILL-1's shapes: names with the last four of the Health ID
 * only, HMO cover recorded as owed and never paid, a refund as a cancelled payment with its reason, the version read sent
 * with every change, and each refusal in BILL-1's own words. Every person, bill and code here is fictional.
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
const OFFICER = [...CASHIER, 'billing.bill.adjust', 'billing.bill.defer', 'billing.payment.confirm', 'billing.payment.void',
  'billing.payment.waive', 'billing.shift.manage', 'billing.catalogue.manage', 'billing.report.read']
const as = (permissions: string[]) => { session.facility = fakeFacility(permissions, { id: DEMO_HOSPITAL_ID, name: 'Demo Hospital', roles: ['cashier'] }) }

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  as(CASHIER)
  commerceApi.paymentSettings = async () => ok(settingsOf())
})

describe('Payments', () => {
  it('lists bills to pay with the name and the last four of the Health ID only, the source and what an HMO is to pay', async () => {
    commerceApi.bills = async () => ok({ items: [billOf()], nextPage: null })
    renderDept(<Payments />)
    const card = (await screen.findByText('Ada Test')).closest('li')!
    expect(within(card).getByText('Health ID ending 7Q2K')).toBeTruthy()
    // A consultation's bill says so (staff screens never say visit), and when it was made through the Lagos date helper.
    expect(within(card).getByText('Consultation')).toBeTruthy()
    expect(within(card).queryByText('Visit')).toBeNull()
    expect(card.textContent).toContain(formatTimeOrDateTime('2026-11-26T08:10:00.000Z'))
    expect(card.textContent).not.toMatch(/ ago|just now|yesterday/)
    expect(card.textContent).toContain('HMO to pay')
    expect(card.textContent).toContain('₦2,000.00')
    expect(card.textContent).toContain('₦1,500.00')
    expect(document.body.textContent).not.toMatch(/HID-[A-Z0-9]/)
  })

  it('puts how many before the name on a bill’s card, as Take payment does, so a name that ends in a number is read right', async () => {
    commerceApi.bills = async () => ok({ items: [unpaidBill({ lines: unpaidBill().lines.map(line => line.id === LINE_2 ? { ...line, name: 'Strip of 10', quantity: 2 } : line) })], nextPage: null })
    renderDept(<Payments />)
    expect(await screen.findByText('Consultation, 2 × Strip of 10')).toBeTruthy()
  })

  it('narrows by source on the server, and never sends a Health ID or NIN typed in the search', async () => {
    const calls: unknown[] = []
    commerceApi.bills = async (...args: never[]) => { calls.push(args[1]); return ok({ items: [], nextPage: null }) }
    renderDept(<Payments />)
    await screen.findByText('Nothing to pay right now')
    fireEvent.change(screen.getByRole('combobox', { name: 'From' }), { target: { value: 'pharmacy' } })
    await waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ source: 'pharmacy' })))
    fireEvent.change(screen.getByRole('searchbox', { name: /Search by bill number/ }), { target: { value: 'HID-ZDEMAAA2' } })
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Search by bill number, receipt number or name. Do not type a Health ID or NIN here.')
    fireEvent.change(screen.getByRole('searchbox', { name: /Search by bill number/ }), { target: { value: '12345678901' } })
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(JSON.stringify(calls)).not.toMatch(/HID-|12345678901/)
  })

  it('asks the server for each tab’s own bills, so an unpaid bill older than the newest 25 is still to pay', async () => {
    const calls: { status?: string; page?: number }[] = []
    const older = unpaidBill({ id: 'bill-older', number: 'B-000100', patient: { patientId: 'p-old', displayName: 'Chidi Older', healthIdLast4: null } })
    commerceApi.bills = async (...args: never[]) => {
      const filter = (args[1] ?? {}) as { status?: string; page?: number }
      calls.push(filter)
      if (filter.status === 'open') return ok({ items: [older], nextPage: null })
      // Every bill, or the paid ones: the newest page is all paid, and more are older.
      return ok({ items: [billOf({ status: 'paid', dueKobo: 0 })], nextPage: 2 })
    }
    renderDept(<Payments />)
    expect(await screen.findByText('Chidi Older')).toBeTruthy()
    expect(calls[0]).toMatchObject({ status: 'open', page: 1 })
    // Every page of To pay is read: its count is said.
    expect(screen.getByRole('button', { name: /^To pay/ }).textContent).toBe('To pay1')
    fireEvent.click(screen.getByRole('button', { name: /^Bill follows/ }))
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ status: 'deferred', page: 1 }))
    fireEvent.click(screen.getByRole('button', { name: /^Paid/ }))
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ status: 'paid', page: 1 }))
    // More paid bills are older than those read: no count is said for the tab, as it would be too few.
    expect(await screen.findByText('Ada Test')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Paid/ }).textContent).toBe('Paid')
    // A transfer waiting for its check may be on a bill of any status: every bill is read, and none on the newest page is
    // not "No transfers waiting" while older bills are still to be read.
    fireEvent.click(screen.getByRole('button', { name: /^Waiting for check/ }))
    await waitFor(() => expect(calls.at(-1)).toEqual({ page: 1 }))
    expect(await screen.findByText('None among the newest bills')).toBeTruthy()
    expect(screen.queryByText('No transfers waiting')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show older bills' })).toBeTruthy()
  })

  it('says billing is not switched on when its bills answer 404', async () => {
    commerceApi.bills = async () => off()
    renderDept(<Payments />)
    expect(await screen.findByText('Billing is not switched on at this facility yet.')).toBeTruthy()
  })

  it('shows Outstanding balances to a billing officer: patients who owe and HMOs that owe', async () => {
    as(OFFICER)
    commerceApi.bills = async () => ok({ items: [], nextPage: null })
    commerceApi.outstanding = async () => ok({ items: [{ patient: { patientId: 'p-1', displayName: 'Ada Test', healthIdLast4: '7Q2K' },
      bills: [{ billId: 'b-1', number: 'B-000412', createdAt: '2026-11-14T08:00:00Z', dueKobo: 150000, deferred: false }], dueKobo: 150000, oldestDays: 12 }],
    totalDueKobo: 150000, nextPage: null })
    commerceApi.hmoReceivables = async () => ok({ items: [{ hmoId: HMO_ID, hmoName: 'Demo HMO', count: 2, amountKobo: 400000, oldestDays: 3 }] })
    renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Outstanding balances' }))
    const row = (await screen.findByText('Health ID ending 7Q2K')).closest('tr')!
    expect(row.textContent).toContain('Ada Test')
    expect(within(row).getByText('12 days')).toBeTruthy()
    expect(within(row).getByText('₦1,500.00')).toBeTruthy()
    expect(screen.getByText('Demo HMO')).toBeTruthy()
    expect(screen.getByText('HMO cover waiting for a claim. Not money received.')).toBeTruthy()
  })

  it('lists every patient who owes, 25 a page, with Show more while there are more', async () => {
    as(OFFICER)
    commerceApi.bills = async () => ok({ items: [], nextPage: null })
    const calls: unknown[] = []
    const owes = (name: string, id: string) => ({ patient: { patientId: id, displayName: name, healthIdLast4: null },
      bills: [{ billId: `b-${id}`, number: `B-${id}`, createdAt: '2026-11-14T08:00:00Z', dueKobo: 100000, deferred: false }], dueKobo: 100000, oldestDays: 3 })
    commerceApi.outstanding = async (...args: never[]) => {
      const filter = (args[1] ?? {}) as { page?: number }
      calls.push(filter)
      return filter.page === 2 ? ok({ items: [owes('Chidi Test', 'p-2')], totalDueKobo: 4000000, nextPage: null })
        : ok({ items: [owes('Ada Test', 'p-1')], totalDueKobo: 4000000, nextPage: 2 })
    }
    commerceApi.hmoReceivables = async () => ok({ items: [] })
    renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Outstanding balances' }))
    expect(await screen.findByText('Ada Test')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(await screen.findByText('Chidi Test')).toBeTruthy()
    // The page read before stays listed, and the total is every bill's.
    expect(screen.getByText('Ada Test')).toBeTruthy()
    expect(calls).toContainEqual({ page: 2 })
    expect(screen.getByText('₦40,000.00')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('says "Nothing due" on a bill HMO cover settled, never "Paid ₦0.00"', async () => {
    commerceApi.bills = async () => ok({ items: [unpaidBill({ status: 'paid', dueKobo: 0, hmoCoveredKobo: 650000 })], nextPage: null })
    renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('button', { name: /^Paid/ }))
    const card = (await screen.findByText('Ada Test')).closest('li')!
    expect(within(card).getByText('Nothing due')).toBeTruthy()
    expect(card.textContent).toContain('HMO to pay ₦6,500.00')
    expect(card.textContent).not.toContain('Paid₦0.00')
  })

  it('names each bill’s buttons by whose bill it is, so a list of buttons can be told apart', async () => {
    commerceApi.bills = async () => ok({ items: [billOf(), unpaidBill({ id: 'bill-2', number: 'B-000413', patient: null, displayName: null })], nextPage: null })
    renderDept(<Payments />)
    await screen.findByText('Ada Test')
    for (const whose of ['Ada Test, B-000412', 'Counter sale, B-000413']) {
      expect(screen.getByRole('button', { name: `Open bill: ${whose}` }).textContent).toMatch(/^Open bill/)
      expect(screen.getByRole('button', { name: `Take payment: ${whose}` }).textContent).toMatch(/^Take payment/)
    }
  })

  it('says how many bills a search found, or that none matches, once it is read', async () => {
    commerceApi.bills = async (...args: never[]) => ok({ items: (args[1] as unknown as { q?: string }).q ? [] : [billOf()], nextPage: null })
    renderDept(<Payments />)
    await screen.findByText('Ada Test')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } })
    expect(await screen.findByText('No bill matches that', { selector: '[role=status]' })).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    expect(await screen.findByText('1 bill', { selector: '[role=status]' })).toBeTruthy()
  })

  it('offers no Outstanding balances to a cashier', async () => {
    commerceApi.bills = async () => ok({ items: [], nextPage: null })
    renderDept(<Payments />)
    await screen.findByText('Nothing to pay right now')
    expect(screen.queryByRole('radio', { name: 'Outstanding balances' })).toBeNull()
  })
})

describe('a bill’s actions', () => {
  const malaria = { id: 'line-3', catalogueItemId: 'c5555555-5555-4555-8555-555555555555', name: 'Malaria test', kind: 'lab_test' as const,
    quantity: 1, unitKobo: 200000, totalKobo: 200000, workItemId: 'work-2', origin: 'lab' as const, cancelled: false }
  async function openBill(bill = billOf(), tab?: string) {
    commerceApi.bills = async () => ok({ items: [bill], nextPage: null })
    renderDept(<Payments />)
    if (tab) fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${tab}`) }))
    fireEvent.click(await screen.findByRole('button', { name: /^Open bill/ }))
    return screen.findByRole('dialog')
  }

  it('records a refund as a cancelled payment with "Refund:" and the version read', async () => {
    as(OFFICER)
    const voidPayment = vi.fn(async (..._args: unknown[]) => ok(billOf({ payments: [{ ...billOf().payments[0]!, voided: true }], paidKobo: 0, dueKobo: 450000, version: 6 })))
    commerceApi.voidPayment = voidPayment
    const drawer = await openBill()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel or refund/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    fireEvent.change(within(sheet).getByLabelText('Why is it refunded?'), { target: { value: 'Patient returned the items' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    await waitFor(() => expect(voidPayment).toHaveBeenCalled())
    expect(voidPayment.mock.calls[0]).toEqual(expect.arrayContaining(['pay-1', 'Refund: Patient returned the items', 5]))
  })

  it('goes on from “On this bill” once a payment is cancelled, as its button went with it', async () => {
    as(OFFICER)
    commerceApi.voidPayment = async () => ok(billOf({ payments: [{ ...billOf().payments[0]!, voided: true }], paidKobo: 0, dueKobo: 450000, version: 6 }))
    const drawer = await openBill()
    const refund = within(drawer).getByRole('button', { name: /^Cancel or refund/ })
    refund.focus()
    fireEvent.click(refund)
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    fireEvent.change(within(sheet).getByLabelText('Why is it refunded?'), { target: { value: 'Patient returned the items' } })
    const cancel = within(sheet).getByRole('button', { name: 'Cancel payment' })
    cancel.focus()
    fireEvent.click(cancel)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Cancel this payment?' })).toBeNull())
    expect(document.activeElement).toBe(within(drawer).getByRole('heading', { name: 'On this bill' }))
  })

  /** Asks to cancel the payment and holds the answer back: `answer` lets it come. */
  async function cancelSlowly(again: Partial<Bill>) {
    as(OFFICER)
    let bill = billOf()
    let answer: (result: unknown) => void = () => undefined
    commerceApi.bill = async () => ok(bill)
    commerceApi.voidPayment = () => new Promise(resolve => { answer = resolve })
    const drawer = await openBill()
    const refund = within(drawer).getByRole('button', { name: /^Cancel or refund/ })
    refund.focus()
    fireEvent.click(refund)
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    fireEvent.change(within(sheet).getByLabelText('Why is it refunded?'), { target: { value: 'Patient returned the items' } })
    const cancel = within(sheet).getByRole('button', { name: 'Cancel payment' })
    cancel.focus()
    fireEvent.click(cancel)
    await waitFor(() => expect(cancel).toHaveProperty('disabled', true))
    keyboardDropped()
    const onThisBill = within(drawer).getByRole('heading', { name: 'On this bill' })
    bill = billOf({ version: 6, ...again })
    return { drawer, sheet, refund, onThisBill, wentBehind: vi.spyOn(onThisBill, 'focus'), answer: (result: unknown) => act(async () => answer(result)) }
  }

  it.each([
    ['refused because someone changed the bill', refused('VERSION_CONFLICT', 'Someone else changed this. Reload it and try again.'), /Someone else changed this bill meanwhile/],
    ['left without an answer', refused('UNAVAILABLE', 'Health ID didn’t answer.', 503), /The bill was read again, and it doesn’t show this/],
  ])('keeps the keyboard in the question while it is open: a cancel %s, and the bill read again under it', async (_why, result, words) => {
    const { drawer, sheet, refund, wentBehind, answer } = await cancelSlowly({ lines: [...billOf().lines, malaria] })
    await answer(result)
    expect((await within(sheet).findAllByText((_, element) => words.test(element?.textContent ?? ''))).length).toBeGreaterThan(0)
    // The bill read again is on the page, under the question.
    expect(await within(drawer).findByRole('button', { name: 'Cancel line: Malaria test' })).toBeTruthy()
    expect(wentBehind).not.toHaveBeenCalled()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Cancel this payment?' })).toBeNull())
    expect(document.activeElement).toBe(refund)
  })

  it('goes on from “On this bill” where the answer was lost and the bill, read again, says it was saved', async () => {
    const { onThisBill, answer } = await cancelSlowly({ payments: [{ ...billOf().payments[0]!, voided: true, voidReason: 'Refund: Patient returned the items' }], paidKobo: 0, dueKobo: 450000 })
    await answer(refused('UNAVAILABLE', 'Health ID didn’t answer.', 503))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Cancel this payment?' })).toBeNull())
    expect(document.activeElement).toBe(onThisBill)
  })

  it('refunds at a till with a day per till: the till is asked for, and sent', async () => {
    as(OFFICER)
    const OTHER_TILL = 'b3333333-3333-4333-8333-333333333333'
    commerceApi.paymentSettings = async () => ok(settingsOf({ dayCloseBy: 'till', tills: [{ id: TILL_ID, name: 'Front till', active: true },
      { id: OTHER_TILL, name: 'Back till', active: true }, { id: 'b4444444-4444-4444-8444-444444444444', name: 'Old till', active: false }] }))
    const voidPayment = vi.fn(async (..._args: unknown[]) => ok(billOf({ version: 6 })))
    commerceApi.voidPayment = voidPayment
    const drawer = await openBill()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel or refund/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    const till = within(sheet).getByLabelText('Till')
    expect(within(till).getAllByRole('option').map(option => option.textContent)).toEqual(['Choose the till', 'Front till', 'Back till'])
    fireEvent.change(within(sheet).getByLabelText('Why is it refunded?'), { target: { value: 'Patient returned the items' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    expect(await within(sheet).findByText('Choose the till the money is given back from.')).toBeTruthy()
    expect(voidPayment).not.toHaveBeenCalled()
    fireEvent.change(till, { target: { value: OTHER_TILL } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    await waitFor(() => expect(voidPayment).toHaveBeenCalled())
    expect(voidPayment.mock.calls[0]![3]).toBe('Refund: Patient returned the items')
    expect(voidPayment.mock.calls[0]![6]).toBe(OTHER_TILL)
  })

  it('asks for no till without a day per till, nor to cancel a waiver', async () => {
    as(OFFICER)
    const voidPayment = vi.fn(async (..._args: unknown[]) => ok(billOf({ version: 6 })))
    commerceApi.voidPayment = voidPayment
    let drawer = await openBill()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel or refund/ }))
    let sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    expect(within(sheet).queryByLabelText('Till')).toBeNull()
    fireEvent.change(within(sheet).getByLabelText('Why is it refunded?'), { target: { value: 'Patient returned the items' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    await waitFor(() => expect(voidPayment).toHaveBeenCalled())
    expect(voidPayment.mock.calls[0]![6]).toBeUndefined()
    cleanup()
    commerceApi.paymentSettings = async () => ok(settingsOf({ dayCloseBy: 'till', tills: [{ id: TILL_ID, name: 'Front till', active: true }] }))
    drawer = await openBill(billOf({ payments: [{ ...billOf().payments[0]!, method: 'waiver', reason: 'Staff family' }] }))
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel waiver/ }))
    sheet = await screen.findByRole('dialog', { name: 'Cancel this waiver?' })
    expect(within(sheet).queryByLabelText('Till')).toBeNull()
  })

  it('cancels a waiver, which took no money, without calling it a refund', async () => {
    as(OFFICER)
    const voidPayment = vi.fn(async (..._args: unknown[]) => ok(billOf({ version: 6 })))
    commerceApi.voidPayment = voidPayment
    const waiver = { ...billOf().payments[0]!, id: 'pay-w', method: 'waiver' as const, amountKobo: 500000, reason: 'Staff family' }
    const drawer = await openBill(billOf({ payments: [waiver] }))
    expect(within(drawer).queryByRole('button', { name: /^Cancel or refund/ })).toBeNull()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Cancel waiver: ₦5,000.00' }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this waiver?' })
    // No "Money given back": none was taken.
    expect(within(sheet).queryByRole('radio', { name: 'Money given back' })).toBeNull()
    expect(within(sheet).queryByLabelText('Why is it refunded?')).toBeNull()
    expect(sheet.textContent).not.toMatch(/refund/i)
    fireEvent.change(within(sheet).getByLabelText('Why is it cancelled?'), { target: { value: 'Waived by mistake, not approved' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel waiver' }))
    await waitFor(() => expect(voidPayment).toHaveBeenCalled())
    expect(voidPayment.mock.calls[0]![2]).toBe('pay-w')
    expect(voidPayment.mock.calls[0]![3]).toBe('Waived by mistake, not approved')
  })

  it('names each payment’s and each cover’s cancel button by its row', async () => {
    as(OFFICER)
    const pos = { ...billOf().payments[0]!, id: 'pay-p', method: 'pos' as const, amountKobo: 100000, reference: '123456789012' }
    const drawer = await openBill(billOf({ payments: [billOf().payments[0]!, pos] }))
    expect(within(drawer).getByRole('button', { name: 'Cancel or refund: Cash ₦3,000.00' })).toBeTruthy()
    expect(within(drawer).getByRole('button', { name: 'Cancel or refund: POS ₦1,000.00' })).toBeTruthy()
    expect(within(drawer).getByRole('button', { name: 'Cancel HMO cover: Demo HMO ₦2,000.00' })).toBeTruthy()
  })

  it('keeps a refund’s reason within what the server takes once "Refund: " is put before it', async () => {
    as(OFFICER)
    const voidPayment = vi.fn(async (..._args: unknown[]) => ok(billOf({ version: 6 })))
    commerceApi.voidPayment = voidPayment
    const drawer = await openBill()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel or refund/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    const reason = within(sheet).getByLabelText('Why is it refunded?')
    expect(reason.getAttribute('maxLength')).toBe('492')
    fireEvent.change(reason, { target: { value: 'x'.repeat(495) } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    expect(await within(sheet).findByText('Say why, in 8 to 492 characters.')).toBeTruthy()
    expect(voidPayment).not.toHaveBeenCalled()
    // Recorded by mistake: sent as typed, so up to 500.
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Recorded by mistake' }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    await waitFor(() => expect(voidPayment).toHaveBeenCalled())
    expect(voidPayment.mock.calls[0]![3]).toBe('x'.repeat(495))
  })

  it('moves focus to the reason when it is missing, so the refusal is heard', async () => {
    as(OFFICER)
    const drawer = await openBill()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel or refund/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    const reason = within(sheet).getByLabelText('Why is it refunded?')
    await waitFor(() => expect(document.activeElement).toBe(reason))
    expect(reason.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(reason.getAttribute('aria-describedby')!)?.textContent).toBe('Say why, in 8 to 492 characters.')
  })

  it('names Cancel line by its visible words first', async () => {
    as(OFFICER)
    const drawer = await openBill()
    expect(within(drawer).getByRole('button', { name: 'Cancel line: Consultation' })).toBeTruthy()
  })

  it('shows each line’s HMO cover and waiver, and says to cancel them first when the line can’t be cancelled', async () => {
    as(OFFICER)
    const lines = billOf().lines.map(line => line.id === LINE_2 ? { ...line, waivedKobo: 50000 } : line)
    const cancelLine = vi.fn(async (..._args: unknown[]) => refused('LINE_CANCEL_BELOW_PAID', 'More has been paid than the bill would total. Cancel a payment first.'))
    commerceApi.cancelLine = cancelLine
    const drawer = await openBill(billOf({ lines }))
    const list = within(drawer).getByRole('list', { name: 'Lines' })
    expect(within(list).getByText((_, element) => element?.tagName === 'LI' && element.textContent?.includes('Consultation') === true).textContent)
      .toContain(`HMO to pay ${naira(200000)}`)
    expect(within(list).getByText((_, element) => element?.tagName === 'LI' && element.textContent?.includes('Paracetamol') === true).textContent)
      .toContain(`Waived ${naira(50000)}`)
    fireEvent.click(within(drawer).getByRole('button', { name: 'Cancel line: Consultation' }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this line?' })
    fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'Added by mistake' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel line' }))
    expect(await within(sheet).findByText('This line has HMO cover or a waiver on it. Cancel that first.')).toBeTruthy()
    expect(cancelLine.mock.calls[0]).toEqual(expect.arrayContaining([LINE_1]))
  })

  it('keeps the words for a line paid for beyond the bill when the line holds no cover or waiver', async () => {
    as(OFFICER)
    commerceApi.cancelLine = async () => refused('LINE_CANCEL_BELOW_PAID', 'More has been paid than the bill would total. Cancel a payment first.')
    const drawer = await openBill()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel line: Paracetamol/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this line?' })
    fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'Added by mistake' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel line' }))
    expect(await within(sheet).findByText('More has been paid than the bill would total. Cancel a payment first.')).toBeTruthy()
  })

  it('reads the bill again as it opens: the list’s copy may be older', async () => {
    as(OFFICER)
    const transfer = { id: 'pay-2', method: 'transfer' as const, amountKobo: 100000, reference: 'TRF-0091', receivedBy: 'Bola Cashier',
      receivedAt: '2026-11-26T09:00:00Z', voided: false, status: 'pending_check' as const, receiptNumber: 'R-2026-000124' }
    const listed = billOf({ payments: [...billOf().payments, transfer], pendingCheckKobo: 100000, dueKobo: 50000 })
    // The lab added a test since the list was read: the bill is now at version 7.
    commerceApi.bill = async () => ok({ ...listed, version: 7, lines: [...listed.lines, malaria] })
    const confirmPayment = vi.fn(async (..._args: unknown[]) => ok({ ...listed, version: 8 }))
    commerceApi.confirmPayment = confirmPayment
    const drawer = await openBill(listed)
    expect(await within(drawer).findByRole('button', { name: 'Cancel line: Malaria test' })).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Confirm transfer' }))
    const sheet = await screen.findByRole('dialog', { name: 'Confirm this transfer?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Money arrived' }))
    await waitFor(() => expect(confirmPayment).toHaveBeenCalled())
    expect(confirmPayment.mock.calls[0]![3]).toBe(7)
  })

  it('reads the bill again when someone else changed it, and sends the next press anew with the version read', async () => {
    as(OFFICER)
    const transfer = { id: 'pay-2', method: 'transfer' as const, amountKobo: 100000, reference: 'TRF-0091', receivedBy: 'Bola Cashier',
      receivedAt: '2026-11-26T09:00:00Z', voided: false, status: 'pending_check' as const, receiptNumber: 'R-2026-000124' }
    const listed = billOf({ payments: [...billOf().payments, transfer], pendingCheckKobo: 100000, dueKobo: 50000 })
    let reads = 0
    commerceApi.bill = async () => { reads += 1; return ok(reads === 1 ? listed : { ...listed, version: 9, lines: [...listed.lines, malaria] }) }
    const confirmPayment = vi.fn()
      .mockResolvedValueOnce(refused('VERSION_CONFLICT', 'Someone else changed this. Reload it and try again.', 412))
      .mockResolvedValueOnce(ok({ ...listed, version: 10 }))
    commerceApi.confirmPayment = confirmPayment
    const drawer = await openBill(listed)
    await waitFor(() => expect(reads).toBe(1))
    fireEvent.click(within(drawer).getByRole('button', { name: 'Confirm transfer' }))
    const sheet = await screen.findByRole('dialog', { name: 'Confirm this transfer?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Money arrived' }))
    expect(await within(sheet).findByText('Someone else changed this bill meanwhile. It has been read again: check it, then try again.')).toBeTruthy()
    expect(await within(drawer).findByRole('button', { name: 'Cancel line: Malaria test' })).toBeTruthy()
    expect(reads).toBe(2)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Money arrived' }))
    await waitFor(() => expect(confirmPayment).toHaveBeenCalledTimes(2))
    expect(confirmPayment.mock.calls[0]![3]).toBe(5)
    expect(confirmPayment.mock.calls[1]![3]).toBe(9)
    expect(confirmPayment.mock.calls[1]![4]).not.toBe(confirmPayment.mock.calls[0]![4])
  })

  it('says another member of staff must cancel a payment the person took', async () => {
    as(OFFICER)
    commerceApi.voidPayment = async () => refused('SECOND_PERSON_REQUIRED', 'Another member of staff must do this, not the person who recorded the payment.', 403)
    const drawer = await openBill()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel or refund/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    fireEvent.change(within(sheet).getByLabelText('Why is it refunded?'), { target: { value: 'Paid twice by mistake' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    expect(await within(sheet).findByText('Another member of staff must do this, not the person who recorded the payment.')).toBeTruthy()
  })

  it('asks for a reason of 8 characters or more before cancelling', async () => {
    as(OFFICER)
    const voidPayment = vi.fn()
    commerceApi.voidPayment = voidPayment
    const drawer = await openBill()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel or refund/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this payment?' })
    fireEvent.change(within(sheet).getByLabelText('Why is it refunded?'), { target: { value: 'short' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel payment' }))
    expect(await within(sheet).findByText('Say why, in 8 to 492 characters.')).toBeTruthy()
    expect(voidPayment).not.toHaveBeenCalled()
  })

  it('cancels HMO cover with its reason, and confirms a transfer someone else recorded', async () => {
    as(OFFICER)
    const transfer = { id: 'pay-2', method: 'transfer' as const, amountKobo: 100000, reference: 'TRF-0091', receivedBy: 'Bola Cashier',
      receivedAt: '2026-11-26T09:00:00Z', voided: false, status: 'pending_check' as const, receiptNumber: 'R-2026-000124' }
    const cancelHmoCover = vi.fn(async (..._args: unknown[]) => ok(billOf({ payments: [...billOf().payments, transfer], hmoCovers: [], hmoCoveredKobo: 0, pendingCheckKobo: 100000, dueKobo: 250000, version: 6 })))
    commerceApi.cancelHmoCover = cancelHmoCover
    const confirmPayment = vi.fn(async (..._args: unknown[]) => ok(billOf({ version: 7 })))
    commerceApi.confirmPayment = confirmPayment
    const drawer = await openBill(billOf({ payments: [...billOf().payments, transfer], pendingCheckKobo: 100000, dueKobo: 50000 }))
    fireEvent.click(within(drawer).getByRole('button', { name: /^Cancel HMO cover: Demo HMO/ }))
    let sheet = await screen.findByRole('dialog', { name: 'Cancel this HMO cover?' })
    fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'The HMO refused the visit' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel HMO cover' }))
    await waitFor(() => expect(cancelHmoCover).toHaveBeenCalled())
    expect(cancelHmoCover.mock.calls[0]).toEqual(expect.arrayContaining(['cover-1', 'The HMO refused the visit', 5]))
    fireEvent.click(within(await screen.findByRole('dialog', { name: /Bill B-000412/ })).getByRole('button', { name: 'Confirm transfer' }))
    sheet = await screen.findByRole('dialog', { name: 'Confirm this transfer?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Money arrived' }))
    await waitFor(() => expect(confirmPayment).toHaveBeenCalled())
    expect(confirmPayment.mock.calls[0]).toEqual(expect.arrayContaining(['pay-2']))
  })

  it('offers Cancel bill only when nothing is paid or covered, and Emergency: bill follows while something is due', async () => {
    as(OFFICER)
    const voidBill = vi.fn(async (..._args: unknown[]) => ok(unpaidBill({ status: 'void', version: 6 })))
    commerceApi.voidBill = voidBill
    const drawer = await openBill(unpaidBill())
    expect(within(drawer).getByRole('button', { name: 'Emergency: bill follows' })).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Cancel bill' }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this bill?' })
    fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'Made for the wrong visit' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel bill' }))
    await waitFor(() => expect(voidBill).toHaveBeenCalled())
  })

  it('says what was done in one place: “Bill follows” on the bill, and a note for what the bill doesn’t say', async () => {
    as(OFFICER)
    const follows = unpaidBill({ status: 'deferred', deferred: { reason: 'emergency', by: 'staff', at: '2026-11-26T09:00:00.000Z' }, version: 6 })
    commerceApi.deferBill = async () => ok(follows)
    commerceApi.voidBill = async () => ok(unpaidBill({ status: 'void', version: 7 }))
    commerceApi.bills = async () => ok({ items: [unpaidBill()], nextPage: null })
    renderDept(<ToastProvider><Payments /></ToastProvider>)
    fireEvent.click(await screen.findByRole('button', { name: /^Open bill/ }))
    const drawer = await screen.findByRole('dialog')
    fireEvent.click(within(drawer).getByRole('button', { name: 'Emergency: bill follows' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Serve now, bill follows?' })).getByRole('button', { name: 'Bill follows' }))
    await within(drawer).findByText('An emergency: served first, billed later. It can still be paid.')
    expect(document.querySelector('[data-notice]')).toBeNull()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Cancel bill' }))
    const sheet = await screen.findByRole('dialog', { name: 'Cancel this bill?' })
    fireEvent.change(within(sheet).getByLabelText('Why?'), { target: { value: 'Made for the wrong person' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel bill' }))
    expect((await screen.findByText('Bill cancelled')).closest('[data-notice]')!.textContent).toContain('Bill B-000412')
  })

  it('says why a bill follows for an unknown patient', async () => {
    as(OFFICER)
    const drawer = await openBill(billOf({ status: 'deferred', deferred: { reason: 'unknown_patient', by: 'system', at: '2026-11-26T08:10:00Z' } }), 'Bill follows')
    expect(within(drawer).getByText('An unknown patient: served first, billed when they are identified.')).toBeTruthy()
    expect(within(drawer).queryByRole('button', { name: 'Emergency: bill follows' })).toBeNull()
  })

  /** The server's answer after a part-paid medicine's dispensing was reversed: its line is off the bill, nothing is due,
   * and only the money paid beyond the bill's new total is to give back. */
  const reversedBill = (patch: Partial<Bill> = {}) => {
    const paid = billOf()
    return billOf({ status: 'paid', totalKobo: 500000, paidKobo: 400000, hmoCoveredKobo: 200000, dueKobo: 0,
      refundDueKobo: 100000, coverOverKobo: 0,
      lines: [paid.lines[0]!, { ...paid.lines[1]!, cancelled: true, dispensingReversed: true }],
      payments: [{ ...paid.payments[0]!, amountKobo: 400000 }], ...patch })
  }

  it('says how much refund is due when a part-paid medicine\'s dispensing was reversed, with the line off the bill', async () => {
    as(OFFICER)
    const drawer = await openBill(reversedBill(), 'Paid')
    expect(within(drawer).getAllByText((_, element) => element?.textContent === `Refund due ${naira(100000)}`).length).toBeGreaterThan(0)
    expect(within(drawer).getByText(/The dispensing of Paracetamol 500 mg tablet was reversed, so it is off the bill/)).toBeTruthy()
    expect(within(within(drawer).getByRole('list', { name: 'Lines' })).queryByText(/Paracetamol/)).toBeNull()
    expect(within(drawer).queryByText('HMO cover or waiver is more than the bill')).toBeNull()
  })

  it('says when an HMO cover or waiver is more than the bill after a reversal', async () => {
    as(OFFICER)
    const drawer = await openBill(reversedBill({ paidKobo: 0, payments: [], refundDueKobo: 0, hmoCoveredKobo: 650000, coverOverKobo: 150000 }), 'Paid')
    expect(within(drawer).getByText('HMO cover or waiver is more than the bill')).toBeTruthy()
    expect(within(drawer).queryByText(/^Refund due/)).toBeNull()
  })

  it('says nothing of a refund when a reversed medicine was never paid for, or none was reversed', async () => {
    as(OFFICER)
    const drawer = await openBill(reversedBill({ status: 'part_paid', paidKobo: 300000, hmoCoveredKobo: 0, dueKobo: 200000,
      refundDueKobo: 0, payments: [billOf().payments[0]!] }))
    expect(within(drawer).queryByText(/^Refund due/)).toBeNull()
    expect(within(drawer).queryByText(/dispensing reversed/)).toBeNull()
  })

  it('shows a cashier no cancel, refund or confirm', async () => {
    const drawer = await openBill()
    for (const name of [/^Cancel or refund/, /^Cancel waiver/, /^Cancel HMO cover/, 'Cancel bill', 'Confirm transfer']) expect(within(drawer).queryByRole('button', { name })).toBeNull()
    expect(within(drawer).getByRole('button', { name: 'Add an item' })).toBeTruthy()
  })
})

describe('Take payment', () => {
  it('moves through the ways to pay with the arrow keys, and is one Tab stop', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    const ways = within(await screen.findByRole('radiogroup', { name: 'How are they paying?' })).getAllByRole('radio')
    const stops = () => ways.filter(way => way.tabIndex === 0)
    expect(stops()).toEqual([ways[0]])
    ways[0]!.focus()
    fireEvent.keyDown(ways[0]!, { key: 'ArrowRight' })
    expect(ways[1]!.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(ways[1])
    expect(stops()).toEqual([ways[1]])
    fireEvent.keyDown(ways[1]!, { key: 'Home' })
    fireEvent.keyDown(ways[0]!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(ways.at(-1))
    expect(ways.at(-1)!.getAttribute('aria-checked')).toBe('true')
  })

  it('lists how many of each thing are paid for, one of a thing too, and never cuts off that a quantity must be checked', async () => {
    const lines = unpaidBill().lines.map(line => line.id === LINE_1 ? { ...line, checkQuantity: true } : line)
    commerceApi.bill = async () => ok(unpaidBill({ lines }))
    renderDept(<TakePayment open bill={unpaidBill({ lines })} onClose={() => undefined} />)
    await screen.findByRole('radio', { name: /Cash/ })
    const listed = within(screen.getByRole('dialog', { name: /Take payment/ })).getAllByRole('listitem')
    expect(listed.map(line => line.textContent)).toEqual([`1 × Consultation · check quantity${naira(500000)}`, `10 × Paracetamol 500 mg tablet${naira(150000)}`])
    for (const line of listed) expect(line.querySelector('.truncate')).toBeNull()
  })
  it('records HMO cover as owed by the HMO, never paid, with no receipt', async () => {
    const bill = unpaidBill()
    commerceApi.bill = async () => ok(bill)
    const covered = bill.lines.map(line => line.id === LINE_1 ? { ...line, hmoCoveredKobo: 500000 } : line)
    const recordPayment = vi.fn(async (..._args: unknown[]) => ok(unpaidBill({ lines: covered, hmoCoveredKobo: 500000, dueKobo: 150000, status: 'part_paid', version: 6,
      hmoCovers: [{ id: 'cover-9', billLineId: LINE_1, hmoId: HMO_ID, hmoName: 'Demo HMO', amountKobo: 500000, approvalCode: 'AX-221', status: 'pending_claim', recordedBy: 'Demo Scientist', recordedAt: '2026-11-26T10:00:00Z' }] })))
    commerceApi.recordPayment = recordPayment
    const receipt = vi.fn()
    commerceApi.receipt = receipt
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
    fireEvent.click(await screen.findByRole('radio', { name: /HMO/ }))
    expect(screen.getByText('Recorded as owed by the HMO, not paid. The HMO pays it after its claim is accepted.')).toBeTruthy()
    expect(screen.getByText('Due: ₦6,500.00. Less leaves the rest for the patient to pay.')).toBeTruthy()
    expect(screen.queryByText(/part payment/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Which line does the HMO cover?'), { target: { value: LINE_1 } })
    expect(screen.getByText(`Left on this line: ${naira(500000)}. Due on the bill: ${naira(650000)}. Less leaves the rest for the patient to pay.`)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Approval code'), { target: { value: 'AX-221' } })
    fireEvent.click(screen.getByRole('button', { name: 'Record HMO cover' }))
    await waitFor(() => expect(recordPayment).toHaveBeenCalled())
    expect(recordPayment.mock.calls[0]![2]).toEqual({ method: 'hmo', amountKobo: 500000, reference: 'AX-221', hmoId: HMO_ID, billLineId: LINE_1, expectedVersion: 5 })
    expect(await screen.findByText('Recorded as owed by the HMO, not paid')).toBeTruthy()
    expect(receipt).not.toHaveBeenCalled()
    // Never "Paid": no "Paid in full", no receipt and nothing to print. The bill read back shows the cover on its line.
    expect(screen.getByRole('dialog', { name: /HMO cover recorded/ })).toBeTruthy()
    expect(screen.getByText((_, element) => element?.tagName === 'LI' && element.textContent?.includes('Consultation') === true).textContent)
      .toContain(`HMO to pay ${naira(500000)}`)
    expect(screen.getByRole('heading', { name: /still to pay/ })).toBeTruthy()
    expect(screen.queryByText('Paid in full')).toBeNull()
    expect(screen.queryByText(/^Receipt/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
  })

  describe('an HMO cover or a waiver is for one line', () => {
    const lineBox = () => screen.getByRole('combobox', { name: /^Which line/ }) as HTMLSelectElement
    const describedBy = (control: HTMLElement) => document.getElementById(control.getAttribute('aria-describedby')!)?.textContent

    it('asks which line for HMO cover and a waiver only', async () => {
      as(OFFICER)
      commerceApi.bill = async () => ok(unpaidBill())
      commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
      renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
      for (const method of [/Cash/, /POS/, /Transfer/]) {
        fireEvent.click(await screen.findByRole('radio', { name: method }))
        expect(screen.queryByRole('combobox', { name: /^Which line/ })).toBeNull()
      }
      fireEvent.click(screen.getByRole('radio', { name: /HMO/ }))
      expect(screen.getByRole('combobox', { name: 'Which line does the HMO cover?' })).toBeTruthy()
      fireEvent.click(screen.getByRole('radio', { name: /Waiver/ }))
      expect(screen.getByRole('combobox', { name: 'Which line is waived?' })).toBeTruthy()
      // Each line by how many, the item and what is left on it, in naira.
      expect([...lineBox().options].map(option => option.textContent)).toEqual(['Choose the line',
        `1 × Consultation: ${naira(500000)} left`, `10 × Paracetamol 500 mg tablet: ${naira(150000)} left`])
    })

    it('needs a line, and takes no more for the HMO than is left on it', async () => {
      commerceApi.bill = async () => ok(billOf())
      const recordPayment = vi.fn(async (..._args: unknown[]) => ok(billOf()))
      commerceApi.recordPayment = recordPayment
      commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
      renderDept(<TakePayment open bill={billOf()} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /HMO/ }))
      fireEvent.change(screen.getByLabelText('Approval code'), { target: { value: 'AX-300' } })
      // Two lines have something left: neither is chosen for the cashier.
      expect(lineBox().value).toBe('')
      fireEvent.click(screen.getByRole('button', { name: 'Record HMO cover' }))
      await waitFor(() => expect(document.activeElement).toBe(lineBox()))
      expect(lineBox().getAttribute('aria-invalid')).toBe('true')
      expect(describedBy(lineBox())).toBe('Choose the line this is for.')
      expect(recordPayment).not.toHaveBeenCalled()
      // The consultation's ₦5,000.00 has ₦2,000.00 of HMO cover on it: ₦3,000.00 is left, more than the bill's ₦1,500.00 due.
      expect([...lineBox().options].find(option => option.value === LINE_1)?.textContent).toBe(`1 × Consultation: ${naira(300000)} left`)
      fireEvent.change(lineBox(), { target: { value: LINE_2 } })
      const amount = screen.getByLabelText('Amount the HMO is to pay')
      expect(describedBy(amount)).toBe(`Left on this line: ${naira(150000)}. Due on the bill: ${naira(150000)}. Less leaves the rest for the patient to pay.`)
      fireEvent.change(lineBox(), { target: { value: LINE_1 } })
      fireEvent.change(amount, { target: { value: '1,000' } })
      expect(describedBy(amount)).toBe(`Left on this line: ${naira(300000)}. Due on the bill: ${naira(150000)}. Less leaves the rest for the patient to pay.`)
      fireEvent.click(screen.getByRole('button', { name: 'Record HMO cover' }))
      await waitFor(() => expect(recordPayment).toHaveBeenCalledTimes(1))
      expect(recordPayment.mock.calls[0]![2]).toEqual({ method: 'hmo', amountKobo: 100000, reference: 'AX-300', hmoId: HMO_ID, billLineId: LINE_1, expectedVersion: 5 })
    })

    it('refuses more than is left on the line before sending', async () => {
      const lines = unpaidBill().lines.map(line => line.id === LINE_1 ? { ...line, hmoCoveredKobo: 400000 } : line)
      const bill = unpaidBill({ lines, hmoCoveredKobo: 400000, dueKobo: 250000 })
      commerceApi.bill = async () => ok(bill)
      const recordPayment = vi.fn()
      commerceApi.recordPayment = recordPayment
      commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
      renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /HMO/ }))
      fireEvent.change(lineBox(), { target: { value: LINE_1 } })
      fireEvent.change(screen.getByLabelText('Approval code'), { target: { value: 'AX-300' } })
      const amount = screen.getByLabelText('Amount the HMO is to pay')
      fireEvent.change(amount, { target: { value: '2000' } })
      expect(describedBy(amount)).toBe(`That is more than is left on this line. Left on this line: ${naira(100000)}.`)
      fireEvent.click(screen.getByRole('button', { name: 'Record HMO cover' }))
      await waitFor(() => expect(document.activeElement).toBe(amount))
      expect(recordPayment).not.toHaveBeenCalled()
    })

    it('chooses the only line with something left, and turns off a line with nothing left, saying why', async () => {
      as(OFFICER)
      const lines = unpaidBill().lines.map(line => line.id === LINE_1 ? { ...line, hmoCoveredKobo: 300000, waivedKobo: 200000 } : line)
      const bill = unpaidBill({ lines, hmoCoveredKobo: 300000, waivedKobo: 200000, dueKobo: 150000, status: 'part_paid' })
      commerceApi.bill = async () => ok(bill)
      const waived = unpaidBill({ lines: lines.map(line => line.id === LINE_2 ? { ...line, waivedKobo: 150000 } : line), hmoCoveredKobo: 300000,
        waivedKobo: 350000, dueKobo: 0, status: 'paid', version: 6 })
      const recordPayment = vi.fn(async (..._args: unknown[]) => ok(waived))
      commerceApi.recordPayment = recordPayment
      commerceApi.receipt = async () => off()
      renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /Waiver/ }))
      expect(lineBox().value).toBe(LINE_2)
      const full = [...lineBox().options].find(option => option.value === LINE_1)!
      expect(full.disabled).toBe(true)
      expect(full.textContent).toBe('1 × Consultation: nothing left, already covered or waived')
      expect(screen.queryByRole('option', { name: 'Choose the line' })).toBeNull()
      expect(screen.getByText((_, element) => element?.tagName === 'P' && element.textContent === `Waives ${naira(150000)}: what is left on this line, never more than the ${naira(150000)} due on the bill. It is recorded with your name.`)).toBeTruthy()
      fireEvent.change(screen.getByLabelText('Why is this waived?'), { target: { value: 'Staff family member' } })
      fireEvent.click(screen.getByRole('button', { name: /^Record waiver/ }))
      await waitFor(() => expect(recordPayment).toHaveBeenCalled())
      expect(recordPayment.mock.calls[0]![2]).toEqual({ method: 'waiver', amountKobo: 150000, reason: 'Staff family member', billLineId: LINE_2, expectedVersion: 5 })
      expect(await screen.findByText('Nothing more to pay')).toBeTruthy()
    })

    it('waives what is left on the line, but never more than the bill’s due', async () => {
      as(OFFICER)
      const bill = unpaidBill({ paidKobo: 350000, dueKobo: 300000, status: 'part_paid' })
      commerceApi.bill = async () => ok(bill)
      const recordPayment = vi.fn(async (..._args: unknown[]) => ok(bill))
      commerceApi.recordPayment = recordPayment
      commerceApi.receipt = async () => off()
      renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /Waiver/ }))
      expect(screen.getByText((_, element) => element?.tagName === 'P' && element.textContent === `Waives what is left on the line you choose, never more than the ${naira(300000)} due on the bill. It is recorded with your name.`)).toBeTruthy()
      fireEvent.change(lineBox(), { target: { value: LINE_1 } })
      expect(screen.getByRole('button', { name: `Record waiver ${naira(300000)}` })).toBeTruthy()
      fireEvent.change(screen.getByLabelText('Why is this waived?'), { target: { value: 'Hardship, agreed by the matron' } })
      fireEvent.click(screen.getByRole('button', { name: /^Record waiver/ }))
      await waitFor(() => expect(recordPayment).toHaveBeenCalled())
      expect(recordPayment.mock.calls[0]![2]).toMatchObject({ method: 'waiver', amountKobo: 300000, billLineId: LINE_1 })
    })

    it('never sends a line with cash, POS or a transfer, even after one was chosen', async () => {
      as(OFFICER)
      for (const [method, fill] of [[/Cash/, null], [/POS/, ['Reference on the POS slip (RRN)', '123456789012']], [/Transfer/, ['Transfer reference', 'TRF-0091']]] as const) {
        const bill = unpaidBill()
        commerceApi.bill = async () => ok(bill)
        const recordPayment = vi.fn(async (..._args: unknown[]) => refused('TILL_DAY_NOT_OPEN', 'Open your day first.'))
        commerceApi.recordPayment = recordPayment
        commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
        renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
        fireEvent.click(await screen.findByRole('radio', { name: /Waiver/ }))
        fireEvent.change(lineBox(), { target: { value: LINE_2 } })
        fireEvent.click(screen.getByRole('radio', { name: /HMO/ }))
        expect(lineBox().value).toBe(LINE_2)
        fireEvent.click(screen.getByRole('radio', { name: method }))
        if (fill) fireEvent.change(screen.getByLabelText(fill[0]), { target: { value: fill[1] } })
        fireEvent.click(screen.getByRole('button', { name: /^Take payment/ }))
        await waitFor(() => expect(recordPayment).toHaveBeenCalled())
        expect(recordPayment.mock.calls[0]![2]).not.toHaveProperty('billLineId')
        expect(recordPayment.mock.calls[0]![2]).toMatchObject({ amountKobo: 650000 })
        cleanup()
      }
    })

    it('says the server’s refusal of the line at the line picker, and nowhere else', async () => {
      commerceApi.bill = async () => ok(unpaidBill())
      commerceApi.recordPayment = async () => refused('VALIDATION_FAILED', BILL_LINE_WORDS.VALIDATION_FAILED, 400, 'billLineId')
      commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
      renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /HMO/ }))
      fireEvent.change(lineBox(), { target: { value: LINE_2 } })
      fireEvent.change(screen.getByLabelText('Approval code'), { target: { value: 'AX-300' } })
      fireEvent.click(screen.getByRole('button', { name: 'Record HMO cover' }))
      await waitFor(() => expect(describedBy(lineBox())).toBe('Choose the line this is for.'))
      expect(lineBox().getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(lineBox())
      expect(screen.queryByText('Not saved')).toBeNull()
    })

    it('reads the bill again when the line is gone, and asks for the line again', async () => {
      as(OFFICER)
      let reads = 0
      const gone = unpaidBill({ lines: unpaidBill().lines.map(line => line.id === LINE_2 ? { ...line, cancelled: true } : line), totalKobo: 500000, dueKobo: 500000, version: 6 })
      commerceApi.bill = async () => { reads += 1; return ok(reads === 1 ? unpaidBill() : gone) }
      // The first save names the gone line and is refused; the second names the line chosen again and is saved.
      const recordPayment = vi.fn(async (..._args: unknown[]) => recordPayment.mock.calls.length === 1 ? refused('BILL_NOT_FOUND', BILL_LINE_WORDS.BILL_NOT_FOUND, 404) : ok(gone))
      commerceApi.recordPayment = recordPayment
      renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /Waiver/ }))
      fireEvent.change(lineBox(), { target: { value: LINE_2 } })
      fireEvent.change(screen.getByLabelText('Why is this waived?'), { target: { value: 'Staff family member' } })
      fireEvent.click(screen.getByRole('button', { name: /^Record waiver/ }))
      await waitFor(() => expect(reads).toBe(2))
      await waitFor(() => expect([...lineBox().options].map(option => option.value)).toEqual(['', LINE_1]))
      // The bill as read again has one line left, which the cashier chooses again: nothing is chosen for them, so the
      // words still fit what the picker shows.
      expect(lineBox().value).toBe('')
      expect(describedBy(lineBox())).toBe('That line is no longer on this bill. The bill has been read again: choose the line again.')
      expect(lineBox().getAttribute('aria-invalid')).toBe('true')
      expect(screen.queryByText('Not saved')).toBeNull()
      fireEvent.change(lineBox(), { target: { value: LINE_1 } })
      expect(lineBox().getAttribute('aria-invalid')).toBe('false')
      fireEvent.click(screen.getByRole('button', { name: /^Record waiver/ }))
      await waitFor(() => expect(recordPayment).toHaveBeenCalledTimes(2))
      expect(recordPayment.mock.calls[1]![2]).toMatchObject({ method: 'waiver', billLineId: LINE_1 })
    })

    it('never chooses a gone line again while the bill is being read again', async () => {
      as(OFFICER)
      // Only the second line has something left, so it is chosen for the cashier until the server says it is gone.
      const bill = unpaidBill({ lines: unpaidBill().lines.map(line => line.id === LINE_1 ? { ...line, hmoCoveredKobo: line.totalKobo } : line) })
      let reads = 0
      commerceApi.bill = async () => { reads += 1; return reads === 1 ? ok(bill) : new Promise(() => undefined) }
      const recordPayment = vi.fn(async (..._args: unknown[]) => refused('BILL_NOT_FOUND', BILL_LINE_WORDS.BILL_NOT_FOUND, 404))
      commerceApi.recordPayment = recordPayment
      renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /Waiver/ }))
      expect(lineBox().value).toBe(LINE_2)
      fireEvent.change(screen.getByLabelText('Why is this waived?'), { target: { value: 'Staff family member' } })
      fireEvent.click(screen.getByRole('button', { name: /^Record waiver/ }))
      await waitFor(() => expect(describedBy(lineBox())).toBe('That line is no longer on this bill. The bill has been read again: choose the line again.'))
      expect(reads).toBe(2)
      // The old bill is still shown: the gone line is turned off and says why, and nothing is chosen.
      expect(lineBox().value).toBe('')
      const goneOption = [...lineBox().options].find(option => option.value === LINE_2)!
      expect(goneOption.disabled).toBe(true)
      expect(goneOption.textContent).toBe('10 × Paracetamol 500 mg tablet: no longer on this bill')
      // A second save straight away is held back at the picker, never sent with the gone line.
      fireEvent.click(screen.getByRole('button', { name: /^Record waiver/ }))
      await waitFor(() => expect(document.activeElement).toBe(lineBox()))
      expect(recordPayment).toHaveBeenCalledTimes(1)
    })

    it('says at the HMO amount when it is more than is left on the line, and reads the bill again', async () => {
      let reads = 0
      commerceApi.bill = async () => { reads += 1; return ok(unpaidBill()) }
      commerceApi.recordPayment = async () => refused('OVERPAYMENT', BILL_LINE_WORDS.OVERPAYMENT)
      commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
      renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
      fireEvent.click(await screen.findByRole('radio', { name: /HMO/ }))
      fireEvent.change(lineBox(), { target: { value: LINE_2 } })
      fireEvent.change(screen.getByLabelText('Approval code'), { target: { value: 'AX-300' } })
      fireEvent.click(screen.getByRole('button', { name: 'Record HMO cover' }))
      const amount = screen.getByLabelText('Amount the HMO is to pay')
      await waitFor(() => expect(describedBy(amount)).toBe('That is more than is left on this line or due on the bill. The bill has been read again: check what is left.'))
      expect(reads).toBe(2)
      expect(screen.queryByText('Not saved')).toBeNull()
    })
  })

  it('sends the paper receipt number and the till, and prints that payment’s receipt', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ dayCloseBy: 'till', tills: [{ id: TILL_ID, name: 'Front till', active: true }] }))
    const bill = unpaidBill()
    commerceApi.bill = async () => ok(bill)
    const paid = unpaidBill({ status: 'paid', paidKobo: 650000, dueKobo: 0, version: 6, payments: [{ id: 'pay-new', method: 'cash', amountKobo: 650000,
      receivedBy: 'Demo Scientist', receivedAt: '2026-11-26T10:00:00Z', voided: false, status: 'recorded', receiptNumber: 'R-2026-000200', paperReceiptNumber: '0457' }] })
    const recordPayment = vi.fn(async (..._args: unknown[]) => ok(paid))
    commerceApi.recordPayment = recordPayment
    const receipt = vi.fn(async (..._args: unknown[]) => ok({ receiptNumber: 'R-2026-000200', facility: { name: 'Demo Hospital' }, bill: paid, issuedAt: '2026-11-26T10:00:00Z',
      issuedBy: 'Demo Scientist', paperReceiptNumber: '0457' }))
    commerceApi.receipt = receipt
    renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
    fireEvent.change(await screen.findByLabelText(/Paper receipt number/), { target: { value: '0457' } })
    fireEvent.click(screen.getByRole('button', { name: /Take payment/ }))
    await waitFor(() => expect(recordPayment).toHaveBeenCalled())
    expect(recordPayment.mock.calls[0]![2]).toEqual({ method: 'cash', amountKobo: 650000, tillId: TILL_ID, paperReceiptNumber: '0457', expectedVersion: 5 })
    await waitFor(() => expect(receipt).toHaveBeenCalled())
    expect(receipt.mock.calls[0]).toEqual(expect.arrayContaining(['pay-new']))
    expect(await screen.findByText('Paper receipt 0457')).toBeTruthy()
  })

  it('ties the till’s refusal to the till, and takes focus there, when no till is chosen', async () => {
    const BACK_TILL = 'b3333333-3333-4333-8333-333333333333'
    commerceApi.paymentSettings = async () => ok(settingsOf({ dayCloseBy: 'till', tills: [{ id: TILL_ID, name: 'Front till', active: true },
      { id: BACK_TILL, name: 'Back till', active: true }] }))
    const bill = unpaidBill()
    commerceApi.bill = async () => ok(bill)
    const recordPayment = vi.fn()
    commerceApi.recordPayment = recordPayment
    renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
    const till = await screen.findByLabelText('Till')
    fireEvent.click(screen.getByRole('button', { name: /Take payment/ }))
    await waitFor(() => expect(document.activeElement).toBe(till))
    expect(till.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(till.getAttribute('aria-describedby')!)?.textContent).toBe('Choose the till this is taken at.')
    expect(recordPayment).not.toHaveBeenCalled()
  })

  it('never asks for a medicine whose dispensing was reversed: its line is off the bill', async () => {
    const paid = billOf()
    const bill = unpaidBill({ totalKobo: 500000, dueKobo: 500000, lines: [paid.lines[0]!, { ...paid.lines[1]!, cancelled: true, dispensingReversed: true }] })
    commerceApi.bill = async () => ok(bill)
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    renderDept(<TakePayment open bill={bill} onClose={() => undefined} />)
    expect(await screen.findByText('Consultation')).toBeTruthy()
    expect(screen.queryByText(/Paracetamol/)).toBeNull()
  })

  it('says to open the day first, with “Open your till” going to End of day', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = async () => refused('TILL_DAY_NOT_OPEN', 'Open your day first.')
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />, { route: '/provider/payments' })
    fireEvent.click(await screen.findByRole('button', { name: /Take payment/ }))
    const alert = await screen.findByText('Open your day first.')
    expect(within(alert.closest('[role]')!.parentElement!).getByRole('link', { name: 'Open your till' }).getAttribute('href')).toBe('/provider/end-of-day')
  })

  it('offers no till link to a role that can open no day', async () => {
    as(CASHIER.filter(code => code !== 'billing.shift.own'))
    commerceApi.bill = async () => ok(unpaidBill())
    commerceApi.recordPayment = async () => refused('TILL_DAY_NOT_OPEN', 'Open your day first.')
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />, { route: '/provider/payments' })
    fireEvent.click(await screen.findByRole('button', { name: /Take payment/ }))
    const alert = await screen.findByText('Open your day first.')
    expect(within(alert.closest('[role]')!.parentElement!).queryByRole('link')).toBeNull()
  })

  it('refuses more than is due before sending, and says so when the server does', async () => {
    commerceApi.bill = async () => ok(unpaidBill({ dueKobo: 100000 }))
    const recordPayment = vi.fn(async (..._args: unknown[]) => refused('OVERPAYMENT', 'That is more than is due. Enter the amount due or less.'))
    commerceApi.recordPayment = recordPayment
    renderDept(<TakePayment open bill={unpaidBill({ dueKobo: 100000 })} onClose={() => undefined} />)
    fireEvent.change(await screen.findByLabelText('Amount to pay'), { target: { value: '5000' } })
    expect(await screen.findByText('That is more than the ₦1,000.00 due.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Amount to pay'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /Take payment/ }))
    expect(await screen.findByText('That is more than is due. Enter the amount due or less.')).toBeTruthy()
  })

  it('refuses "2,5" as the amount and as the cash given, and says how to write it', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    const recordPayment = vi.fn()
    commerceApi.recordPayment = recordPayment
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    const HOW = 'Write thousands like 1,250 and kobo after a point, like 1,250.50.'
    const box = await screen.findByLabelText('Amount to pay')
    fireEvent.change(box, { target: { value: '12,50' } })
    expect(screen.getByText(HOW).id).toBe(box.getAttribute('aria-describedby'))
    fireEvent.click(screen.getByRole('button', { name: /Take payment/ }))
    expect(box).toHaveProperty('value', '12,50')
    fireEvent.change(box, { target: { value: '1,250.00' } })
    expect(screen.queryByText(HOW)).toBeNull()
    const given = screen.getByLabelText(/^Amount given/)
    fireEvent.change(given, { target: { value: '2000,5' } })
    expect(screen.getByText(HOW).id).toBe(given.getAttribute('aria-describedby'))
    expect(screen.queryByText(/Change to give/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Take payment/ }))
    expect(recordPayment).not.toHaveBeenCalled()
    fireEvent.change(given, { target: { value: '2,000' } })
    expect(screen.getByText(/Change to give/).textContent).toContain('₦750.00')
  })

  it('takes a POS reference of 6 to 20 letters and digits only, and offers no waiver without billing.payment.waive', async () => {
    commerceApi.bill = async () => ok(unpaidBill())
    const recordPayment = vi.fn()
    commerceApi.recordPayment = recordPayment
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    expect(screen.queryByRole('radio', { name: /Waiver/ })).toBeNull()
    fireEvent.click(await screen.findByRole('radio', { name: /POS/ }))
    fireEvent.change(screen.getByLabelText(/Reference on the POS slip/), { target: { value: '12-34' } })
    fireEvent.click(screen.getByRole('button', { name: /Take payment/ }))
    expect(await screen.findByText(/6 to 20 letters and digits/)).toBeTruthy()
    expect(recordPayment).not.toHaveBeenCalled()
  })

  it('never offers paying online, which is built but switched off', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ methods: ['cash', 'online' as never] }))
    commerceApi.bill = async () => ok(unpaidBill())
    renderDept(<TakePayment open bill={unpaidBill()} onClose={() => undefined} />)
    expect(await screen.findByRole('radio', { name: /Cash/ })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: /Online/ })).toBeNull()
  })

  it('says billing is not set up when the bill answers 404, and saves nothing', async () => {
    commerceApi.bill = async () => off()
    commerceApi.paymentSettings = async () => off()
    renderDept(<TakePayment open bill={{ billId: 'b-1', status: 'unpaid', dueKobo: 100 }} onClose={() => undefined} />)
    expect(await screen.findByText('This isn’t set up for your facility. Contact support.')).toBeTruthy()
  })
})

describe('the receipt', () => {
  it('prints the last four of the Health ID, "Cancelled" for a voided payment, the paper number, and HMO cover apart from what was paid', () => {
    const bill = billOf()
    renderDept(<Receipt bill={bill} receipt={{ receiptNumber: 'R-2026-000123', facility: { name: 'Demo Hospital' }, bill, issuedAt: '2026-11-26T08:30:00Z',
      issuedBy: 'Bola Cashier', cancelled: true, paperReceiptNumber: '0457' }} />)
    expect(screen.getByText('ending 7Q2K')).toBeTruthy()
    expect(screen.getByText('Cancelled')).toBeTruthy()
    expect(screen.getByText('Paper receipt 0457')).toBeTruthy()
    expect(screen.getByText('HMO to pay · Demo HMO · code AX-221')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/HID-[A-Z0-9]/)
  })
})

describe('a work item’s bill badge', () => {
  it('says Refund due with the amount while money paid for a reversed medicine is to give back, and Paid otherwise', () => {
    const { unmount } = renderDept(<BillBadge bill={{ billId: 'b-1', status: 'paid', dueKobo: 0, dispensingReversed: true, refundDueKobo: 20000 }} />)
    expect(screen.getAllByText((_, element) => element?.textContent === `Refund due ${naira(20000)}`).length).toBeGreaterThan(0)
    expect(screen.queryByText('Paid')).toBeNull()
    unmount()
    const again = renderDept(<BillBadge bill={{ billId: 'b-1', status: 'paid', dueKobo: 0, dispensingReversed: true, refundDueKobo: 0 }} />)
    expect(screen.queryByText(/Refund due/)).toBeNull()
    expect(screen.getByText('Paid')).toBeTruthy()
    again.unmount()
    renderDept(<BillBadge bill={{ billId: 'b-1', status: 'paid', dueKobo: 0 }} />)
    expect(screen.getByText('Paid')).toBeTruthy()
  })
})

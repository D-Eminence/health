import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PharmacyWorkItem } from '../../../../staff/api'
import type { PaymentSettings } from '../../../../ehr-blue/departments/commerce/api'
import { forgetBillingServed, learnBillingServed } from '../../../../ehr-blue/departments/commerce/served'
import { tillPageFor } from '../../../../ehr-blue/departments/commerce/TakePayment'
import { naira } from '../../../../ehr-blue/departments/commerce/money'
import { Pharmacy } from '../../../../ehr-blue/departments/pharmacy/Pharmacy'
import { PharmacyRecord, type PharmacyRecordProps } from '../../../../ehr-blue/departments/pharmacy/PharmacyRecord'
import { Sell } from '../../../../ehr-blue/departments/pharmacy/Sell'
import { DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, off, ok, readThenDone, refused, settingsOf } from '../commerce/billingFixtures'
import { accepted, ALL, AMOXICILLIN, cardOf, PRESCRIPTIONS, routed } from './fixtures'

/**
 * 2A at the pharmacy counter: Sell says which payment rule is in force, from the payment setup the facility answered
 * (never a default the form would offer), and a prescription of the pharmacy's own whose bill is owing offers Take
 * payment beside its bill, without holding back dispensing, where the counter takes payment, to a role that records
 * payments. A referred prescription, which carries no bill, offers nothing. A payment refused because no day is open
 * offers "Open your till". Every drug, person and amount here is fictional.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
const api = vi.hoisted(() => ({ pharmacyWorkItems: vi.fn(), dispense: vi.fn(), dispensing: vi.fn(), reverseDispensing: vi.fn() }))
const routes = vi.hoisted(() => ({ incoming: vi.fn(), accept: vi.fn(), decline: vi.fn(), get: vi.fn(), reportWrongPatient: vi.fn(),
  cannotComplete: vi.fn(), findCorrectable: vi.fn(), correctWrongPatient: vi.fn() }))
const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: routes }))
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../../../ehr-blue/frame/pageContext', () => ({ useBluePage: () => ({ rest: '' }) }))

const PAYS = ['billing.bill.read', 'billing.payment.record', 'billing.shift.own']
const SELLER = ['pharmacy.walk-in.create', 'billing.catalogue.read', 'billing.bill.read', 'billing.bill.create', 'billing.payment.record', 'billing.shift.own']
/** A fictional pharmacy that is not one of the demo facilities. */
const REAL_PHARMACY_ID = 'f0000000-0000-4000-8000-000000000013'
const BILL_ID = 'd4444444-4444-4444-8444-444444444444'

const counterSettings = (wherePaid: PaymentSettings['wherePaid'], patch: Partial<PaymentSettings> = {}) =>
  settingsOf({ wherePaid, methods: ['cash'], hmos: [], transferAccount: null, ...patch })
/** The pharmacy's own prescription, accepted, with ₦2,500.00 owing on its bill. */
const owing = { ...accepted, bill: { billId: BILL_ID, status: 'unpaid', dueKobo: 250_000, receiptNumber: null } } as PharmacyWorkItem
/** The bill as read in full: one line of Amoxicillin, nothing paid. */
const owingBill = () => billOf({ id: BILL_ID, number: 'B-000700', source: 'pharmacy', status: 'unpaid', visit: null,
  lines: [{ id: 'line-amox', catalogueItemId: null, name: AMOXICILLIN, kind: 'drug', quantity: 21, unitKobo: 11_905, totalKobo: 250_000,
    workItemId: accepted.id, origin: 'pharmacy', cancelled: false, hmoCoveredKobo: 0, waivedKobo: 0 }],
  totalKobo: 250_000, paidKobo: 0, hmoCoveredKobo: 0, waivedKobo: 0, dueKobo: 250_000, payments: [], hmoCovers: [], receiptNumber: null, version: 2 })
const paidBill = () => ({ ...owingBill(), status: 'paid' as const, paidKobo: 250_000, dueKobo: 0, receiptNumber: 'R-2026-000701', version: 3,
  payments: [{ id: 'pay-7', method: 'cash' as const, amountKobo: 250_000, reference: null, receivedBy: 'Ade Pharmacist', receivedAt: '2026-11-26T09:05:00.000Z',
    voided: false, status: 'recorded' as const, receiptNumber: 'R-2026-000701', tillDayId: 'day-7', paperReceiptNumber: null, billLineId: null }] })

function working(permissions: readonly string[], id = DEMO_PHARMACY_ID) {
  session.facility = fakeFacility([...permissions], { id, name: id === DEMO_PHARMACY_ID ? 'Demo Pharmacy' : 'Riverside Pharmacy (fictional)', roles: ['pharmacist'] })
}

function renderRecord(item: PharmacyWorkItem, permissions: readonly string[], props: Partial<PharmacyRecordProps> = {}) {
  const noop = () => {}
  return renderDept(<PharmacyRecord facilityId={DEMO_PHARMACY_ID} item={item} permissions={permissions} undispensable={false}
    onUndispensable={noop} said={null} holds={false} onChanged={async () => {}} onBusy={noop} onEnded={noop} onNotCompleted={noop}
    onReread={async () => {}} {...props} />, { route: `${PRESCRIPTIONS}/${item.id}` })
}

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  vi.resetAllMocks()
  forgetBillingServed()
  working([...ALL, ...PAYS])
})
afterEach(() => { forgetBillingServed() })

describe('Sell says where payment is taken', () => {
  beforeEach(() => {
    working(SELLER)
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
  })
  const rule = () => screen.queryByTestId('sell-where-paid')

  it.each([
    ['counter', 'Payment is taken here at the counter.'],
    ['both', 'Payment is taken here at the counter or at the cashier.'],
    ['cashier', 'Patients pay at the cashier.'],
  ] as const)('with %s saved, says “%s”', async (wherePaid, words) => {
    commerceApi.paymentSettings = async () => ok(counterSettings(wherePaid))
    renderDept(<Sell />, { route: '/provider/pharmacy/sell' })
    await waitFor(() => expect(rule()?.textContent).toBe(words))
    expect(within(rule()!).queryByRole('link')).toBeNull()
  })

  const notSaved = () => screen.queryByText(/^(Save Payment setup first|Ask your administrator to save Payment setup)$/)?.closest('[data-intent]') as HTMLElement | undefined

  it('until the setup is saved, says what to do first, with a button there for those who may save it, and the rule in force meanwhile', async () => {
    // The server's own default for a facility with no setup (version 0): the cashier.
    commerceApi.paymentSettings = async () => ok(counterSettings('cashier', { version: 0 }))
    working([...SELLER, 'billing.settings.manage'])
    renderDept(<Sell />, { route: '/provider/pharmacy/sell' })
    await screen.findByText('Save Payment setup first')
    expect(notSaved()!.textContent).toContain('Choose where people pay and how they can pay. Until then, payment is taken at the cashier, not on this page.')
    expect(within(notSaved()!).getByRole('link', { name: 'Open Payment setup' }).getAttribute('href')).toBe('/provider/pharmacy/settings')
    // Said once, there: the line under the title is for a rule the facility chose.
    expect(rule()).toBeNull()
    // The counter's main action follows the same answer, and is not held back.
    expect(screen.getAllByRole('button', { name: /Send to cashier/ })[0]!.getAttribute('aria-disabled')).toBeNull()
  })

  it('tells a seller who may not save it whom to ask, and Check again reads it anew', async () => {
    const answers = [ok(counterSettings('cashier', { version: 0 })), ok(counterSettings('cashier', { version: 0 })), refused('UPSTREAM_UNAVAILABLE', 'Health ID can’t be reached just now.', 503), ok(counterSettings('counter', { version: 1 }))]
    commerceApi.paymentSettings = async () => answers.shift()!
    renderDept(<Sell />, { route: '/provider/pharmacy/sell' })
    await screen.findByText('Ask your administrator to save Payment setup')
    expect(within(notSaved()!).queryByRole('link')).toBeNull()
    const again = async () => { await act(async () => { fireEvent.click(within(notSaved()!).getByRole('button', { name: 'Check again' })) }) }
    await again()
    expect(within(notSaved()!).getByRole('status').textContent).toBe('It is not saved yet.')
    await again()
    expect(within(notSaved()!).getByRole('status').textContent).toBe('Health ID can’t be reached just now.')
    await again()
    expect(notSaved()).toBeUndefined()
    expect(rule()?.textContent).toBe('Payment is taken here at the counter.')
    expect(screen.getAllByRole('button', { name: /Take payment/ }).length).toBeGreaterThan(0)
  })

  it('says nothing of the setup while it is still being read', async () => {
    commerceApi.paymentSettings = () => new Promise(() => {})
    renderDept(<Sell />, { route: '/provider/pharmacy/sell' })
    await screen.findByText('Nothing on the price list yet')
    expect(rule()).toBeNull()
    expect(document.body.textContent).not.toMatch(/Payment setup|at the cashier\b/)
  })

  it.each([
    ['not switched on (404)', () => off()],
    ['can’t be reached (503)', () => refused('UPSTREAM_UNAVAILABLE', 'Health ID can’t be reached just now.', 503)],
  ])('says nothing and guesses nothing when the setup is %s', async (_case, answer) => {
    const settings = vi.fn(async () => answer())
    commerceApi.paymentSettings = settings
    renderDept(<Sell />, { route: '/provider/pharmacy/sell' })
    await waitFor(() => expect(settings).toHaveBeenCalled())
    await act(async () => {})
    expect(rule()).toBeNull()
    expect(notSaved()).toBeUndefined()
    expect(document.body.textContent).not.toMatch(/at the counter|at the cashier\b|Payment setup/)
  })
})

describe('Take payment on a prescription', () => {
  const takePayment = () => screen.queryByRole('button', { name: 'Take payment' })

  it('offers Take payment beside an owing bill where the counter takes payment, and Dispense stays', () => {
    renderRecord(owing, [...ALL, ...PAYS], { settings: counterSettings('counter') })
    expect(screen.getByText(/Unpaid/)).toBeTruthy()
    expect(takePayment()).toBeTruthy()
    expect(screen.getByRole('form', { name: 'Dispense' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Payment first' })).toBeNull()
  })

  it('offers it where either takes payment, and on a part-paid bill', () => {
    const partPaid = { ...owing, bill: { billId: BILL_ID, status: 'part_paid', dueKobo: 50_000, receiptNumber: null } } as PharmacyWorkItem
    renderRecord(partPaid, [...ALL, ...PAYS], { settings: counterSettings('both') })
    expect(takePayment()).toBeTruthy()
  })

  it.each([
    ['the cashier takes payment', counterSettings('cashier'), [...ALL, ...PAYS], owing],
    ['the payment setup is not read', null, [...ALL, ...PAYS], owing],
    ['the role records no payments', counterSettings('counter'), [...ALL, 'billing.bill.read'], owing],
    ['the work item carries no bill (a referred prescription)', counterSettings('counter'), [...ALL, ...PAYS], routed()],
    ['the work item carries no bill', counterSettings('counter'), [...ALL, ...PAYS], accepted],
    ['the bill is paid', counterSettings('counter'), [...ALL, ...PAYS],
      { ...owing, bill: { billId: BILL_ID, status: 'paid', dueKobo: 0, receiptNumber: 'R-1' } } as PharmacyWorkItem],
    ['it is a referred prescription, even with a bill', counterSettings('counter'), [...ALL, ...PAYS],
      routed({ bill: { billId: BILL_ID, status: 'unpaid', dueKobo: 250_000, receiptNumber: null } } as Partial<PharmacyWorkItem>)],
  ] as const)('offers nothing where %s', (_case, settings, permissions, item) => {
    renderRecord(item as PharmacyWorkItem, permissions, { settings })
    expect(takePayment()).toBeNull()
  })

  it('takes the payment in the drawer; once it closes the bill says Paid, the button has gone and Dispense is still there', async () => {
    commerceApi.paymentSettings = async () => ok(counterSettings('counter'))
    commerceApi.bill = async () => ok(owingBill())
    const recordPayment = vi.fn(async (..._args: unknown[]) => ok(paidBill()))
    commerceApi.recordPayment = recordPayment
    commerceApi.receipt = async () => off()
    renderRecord(owing, [...ALL, ...PAYS], { settings: counterSettings('counter') })
    fireEvent.click(takePayment()!)
    const drawer = await screen.findByRole('dialog', { name: 'Take payment' })
    fireEvent.click(await within(drawer).findByRole('button', { name: `Take payment ${naira(250_000)}` }))
    await waitFor(() => expect(recordPayment).toHaveBeenCalledTimes(1))
    expect(recordPayment.mock.calls[0]!.slice(0, 3)).toEqual([DEMO_PHARMACY_ID, BILL_ID, { method: 'cash', amountKobo: 250_000, expectedVersion: 2 }])
    // Until the drawer closes, the record behind it is left as it was.
    expect(takePayment()).toBeTruthy()
    await readThenDone()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(takePayment()).toBeNull()
    expect(screen.getByText('Paid')).toBeTruthy()
    expect(screen.getByRole('form', { name: 'Dispense' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.id).toBe(`pharmacy-${owing.id}-bill`))
  })

  it('says a part payment found on closing, then what the prescription itself says once that has moved on', async () => {
    commerceApi.paymentSettings = async () => ok(counterSettings('counter'))
    commerceApi.bill = async () => ok({ ...owingBill(), status: 'part_paid', paidKobo: 200_000, dueKobo: 50_000, version: 3 })
    const noop = () => {}
    function Record() {
      const [item, setItem] = useState<PharmacyWorkItem>(owing)
      return <><button type="button" onClick={() => setItem({ ...owing, bill: { billId: BILL_ID, status: 'paid', dueKobo: 0, receiptNumber: 'R-1' } } as PharmacyWorkItem)}>Paid at the cashier</button>
        <PharmacyRecord facilityId={DEMO_PHARMACY_ID} item={item} permissions={[...ALL, ...PAYS]} undispensable={false} settings={counterSettings('counter')}
          onUndispensable={noop} said={null} holds={false} onChanged={async () => {}} onBusy={noop} onEnded={noop} onNotCompleted={noop} onReread={async () => {}} /></>
    }
    renderDept(<Record />, { route: `${PRESCRIPTIONS}/${owing.id}` })
    fireEvent.click(takePayment()!)
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText(/Part paid/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Paid at the cashier' }))
    expect(screen.getByText('Paid')).toBeTruthy()
    expect(takePayment()).toBeNull()
  })

  it('offers “Open your till” when the payment is refused because no day is open', async () => {
    commerceApi.paymentSettings = async () => ok(counterSettings('counter'))
    commerceApi.bill = async () => ok(owingBill())
    commerceApi.recordPayment = async () => refused('TILL_DAY_NOT_OPEN', 'Open your day first.', 409)
    renderRecord(owing, [...ALL, ...PAYS], { settings: counterSettings('counter') })
    fireEvent.click(takePayment()!)
    const drawer = await screen.findByRole('dialog', { name: 'Take payment' })
    fireEvent.click(await within(drawer).findByRole('button', { name: `Take payment ${naira(250_000)}` }))
    expect(await within(drawer).findByText('Open your day first.')).toBeTruthy()
    expect(within(drawer).getByRole('link', { name: 'Open your till' }).getAttribute('href')).toBe('/provider/pharmacy/till')
  })
})

describe('the prescriptions list passes the payment setup to the record', () => {
  it('reads it where billing answers, for a role that reads bills, and the record offers Take payment', async () => {
    const settings = vi.fn(async () => ok(counterSettings('counter')))
    commerceApi.paymentSettings = settings
    api.pharmacyWorkItems.mockResolvedValue({ items: [owing] })
    renderDept(<Pharmacy />, { route: PRESCRIPTIONS })
    fireEvent.click(await screen.findByRole('button', { name: cardOf(AMOXICILLIN) }))
    expect(await screen.findByRole('button', { name: 'Take payment' })).toBeTruthy()
    expect(settings).toHaveBeenCalledTimes(1)
    expect(settings.mock.calls[0]).toEqual(expect.arrayContaining([DEMO_PHARMACY_ID]))
  })

  it('does not read it at a facility where billing has not answered, then reads it once billing answers', async () => {
    working([...ALL, ...PAYS], REAL_PHARMACY_ID)
    const settings = vi.fn(async () => ok(counterSettings('counter')))
    commerceApi.paymentSettings = settings
    api.pharmacyWorkItems.mockResolvedValue({ items: [owing] })
    renderDept(<Pharmacy />, { route: PRESCRIPTIONS })
    fireEvent.click(await screen.findByRole('button', { name: cardOf(AMOXICILLIN) }))
    await act(async () => {})
    expect(settings).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Take payment' })).toBeNull()
    act(() => learnBillingServed(REAL_PHARMACY_ID, true))
    expect(await screen.findByRole('button', { name: 'Take payment' })).toBeTruthy()
    expect(settings).toHaveBeenCalledTimes(1)
  })

  it('does not read it for a role that can’t read bills', async () => {
    working([...ALL, 'billing.payment.record'])
    const settings = vi.fn(async () => ok(counterSettings('counter')))
    commerceApi.paymentSettings = settings
    api.pharmacyWorkItems.mockResolvedValue({ items: [owing] })
    renderDept(<Pharmacy />, { route: PRESCRIPTIONS })
    fireEvent.click(await screen.findByRole('button', { name: cardOf(AMOXICILLIN) }))
    await act(async () => {})
    expect(settings).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Take payment' })).toBeNull()
  })
})

describe('where “Open your till” goes', () => {
  const PHARMACIST = ['pharmacy.work-item.read', 'billing.shift.own']
  const LAB_SCIENTIST = ['lab.work-item.read', 'billing.shift.own']
  const CASHIER = ['billing.bill.read', 'billing.payment.record', 'billing.shift.own']
  it.each([
    ['/provider/pharmacy/prescriptions/x', PHARMACIST, '/provider/pharmacy/till'],
    ['/provider/pharmacy/sell', PHARMACIST, '/provider/pharmacy/till'],
    ['/provider/laboratory/work/x', LAB_SCIENTIST, '/provider/laboratory/till'],
    ['/provider/payments', PHARMACIST, '/provider/end-of-day'],
    ['/provider/pharmacyx', PHARMACIST, '/provider/end-of-day'],
    // A cashier's till is Finance's End of day, the page their menu lists, wherever the drawer was opened.
    ['/provider/pharmacy/sales', CASHIER, '/provider/end-of-day'],
    ['/provider/payments', CASHIER, '/provider/end-of-day'],
    ['/provider/take-payment', ['billing.payment.record', 'billing.shift.manage'], '/provider/end-of-day'],
    ['/provider/pharmacy/prescriptions/x', ['pharmacy.work-item.read', 'billing.shift.manage'], '/provider/end-of-day'],
    ['/provider/payments', ['billing.payment.record'], null],
    ['/provider/pharmacy/sell', ['pharmacy.walk-in.create', 'billing.payment.record'], null],
  ] as const)('from %s with %j: %s', (pathname, permissions, expected) => {
    expect(tillPageFor(pathname, permissions)).toBe(expected)
  })
})

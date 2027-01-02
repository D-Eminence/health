import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabWorkItem } from '../../../../staff/api'
import type { PaymentSettings, WorkItemBill } from '../../../../ehr-blue/departments/commerce/api'
import { forgetReferredBilling, learnReferredBilling } from '../../../../ehr-blue/departments/commerce/referredBilling'
import { forgetBillingServed, learnBillingServed } from '../../../../ehr-blue/departments/commerce/served'
import { naira } from '../../../../ehr-blue/departments/commerce/money'
import { Laboratory } from '../../../../ehr-blue/departments/laboratory/Laboratory'
import { billNow, counterTakesPayment, type TakenBill } from '../../../../ehr-blue/departments/pharmacy/pocFields'
import { forgetReceiving } from '../../../../staff/orderRoutes'
import { forgetCannotCompleteServed } from '../../../../cannotCompleteServed'
import { forgetLateCorrectionServed } from '../../../../lateCorrectionServed'
import { forgetWrongPatientServed } from '../../../../wrongPatientServed'
import { fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, off, ok, readThenDone, refused, settingsOf } from '../commerce/billingFixtures'

/**
 * 3A at the lab (S5): a test whose work item carries an owing bill offers Take payment beside the bill, on the work
 * list's card and on the request, to a role that records payments, where the payment setup the facility answered has
 * the counter take payment. It never holds back the work, and it is drawn only where the work item carries its bill:
 * the Lab sends none yet, so nothing shows until it does. Every person, test and amount here is fictional.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
const api = vi.hoisted(() => ({
  // The calls to make have their own tests (LabCalls.test.tsx): here they are never answered.
  labCalls: vi.fn(() => new Promise(() => undefined)),
  labWorkItems: vi.fn(), createLabAccession: vi.fn(), labAccession: vi.fn(), transitionSpecimen: vi.fn(), labExecutions: vi.fn(),
  startLabExecution: vi.fn(), completeLabExecution: vi.fn(), enterLabResult: vi.fn(), correctLabResult: vi.fn(),
  verifyLabResult: vi.fn(), releaseLabResult: vi.fn(), labResultHistory: vi.fn(), labWorkItemBySampleNumber: vi.fn(),
}))
const routes = vi.hoisted(() => ({ incoming: vi.fn(), cannotComplete: vi.fn(), reportWrongPatient: vi.fn(), get: vi.fn(),
  findCorrectable: vi.fn(), correctWrongPatient: vi.fn(), accept: vi.fn(), decline: vi.fn() }))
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

const WORK_LIST = '/provider/laboratory/work'
const WORK = ['lab.work-item.read', 'lab.accession.create', 'lab.accession.read']
const PAYS = ['billing.bill.read', 'billing.payment.record', 'billing.shift.own']
/** A fictional lab that is not one of the demo facilities. */
const REAL_LAB_ID = 'f0000000-0000-4000-8000-0000000000a7'
const BILL_ID = 'd4444444-4444-4444-8444-4444444444a1'
const PERSON = { fullName: 'Kemi Example', sex: 'female', dateOfBirth: '1991-04-02', healthIdLast4: 'Q7M2' }

const counter = (wherePaid: PaymentSettings['wherePaid'], patch: Partial<PaymentSettings> = {}) =>
  settingsOf({ wherePaid, methods: ['cash'], hmos: [], transferAccount: null, ...patch })
const unpaid: NonNullable<WorkItemBill> = { billId: BILL_ID, status: 'unpaid', dueKobo: 180_000, receiptNumber: null }
const workItem = (overrides: Partial<LabWorkItem> & Record<string, unknown> = {}) => ({
  id: 'w-lab-1', patientId: 'a0000000-0000-4000-8000-0000000a1b2c', version: 1, status: 'accepted', testName: 'Full blood count',
  accessionId: null, accessionNumber: null, acceptedAt: '2026-11-30T08:00:00.000Z', patient: PERSON, ...overrides,
}) as LabWorkItem
const owing = workItem({ bill: unpaid })
const routeCard = (overrides: Record<string, unknown> = {}) => ({ id: '7c1b2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5f', reference: '7C1B2D3E',
  effectiveState: 'accepted', access: 'work', orderingFacilityName: 'Hilltop Clinic (fictional)', ordererName: 'Dr Sample Doctor', version: 2,
  endedKind: null, ...overrides })
const routed = (overrides: Record<string, unknown> = {}) => workItem({ id: 'w-lab-routed', orderRoute: routeCard() as LabWorkItem['orderRoute'], ...overrides })

/** The bill as read in full: one line of the test, nothing paid. */
const labBill = () => billOf({ id: BILL_ID, number: 'B-000811', source: 'lab', status: 'unpaid', visit: null,
  lines: [{ id: 'line-fbc', catalogueItemId: null, name: 'Full blood count', kind: 'lab_test', quantity: 1, unitKobo: 180_000, totalKobo: 180_000,
    workItemId: 'w-lab-1', origin: 'lab', cancelled: false, hmoCoveredKobo: 0, waivedKobo: 0 }],
  totalKobo: 180_000, paidKobo: 0, hmoCoveredKobo: 0, waivedKobo: 0, dueKobo: 180_000, payments: [], hmoCovers: [], receiptNumber: null, version: 2 })
const paidLabBill = () => ({ ...labBill(), status: 'paid' as const, paidKobo: 180_000, dueKobo: 0, receiptNumber: 'R-2026-000812', version: 3,
  payments: [{ id: 'pay-81', method: 'cash' as const, amountKobo: 180_000, reference: null, receivedBy: 'Tolu Scientist', receivedAt: '2026-11-30T08:10:00.000Z',
    voided: false, status: 'recorded' as const, receiptNumber: 'R-2026-000812', tillDayId: 'day-81', paperReceiptNumber: null, billLineId: null }] })

function working(permissions: readonly string[], id?: string) {
  session.facility = fakeFacility([...permissions], id ? { id, name: 'Riverside Lab (fictional)' } : {})
}
function listing(...items: LabWorkItem[]) {
  api.labWorkItems.mockResolvedValue({ items, crossFacilityOrders: true, crossFacilityWork: true })
}
const renderPage = () => renderDept(<Laboratory />, { route: WORK_LIST })
const cardTake = (name = PERSON.fullName) => screen.queryByRole('button', { name: `Take payment: ${name}` })
const recordTake = () => screen.queryByRole('button', { name: 'Take payment' })
const findCard = (test = 'Full blood count') => screen.findByRole('button', { name: new RegExp(`, ${test}$`) })
const requestCard = () => screen.getByRole('heading', { name: 'Request' }).closest('section') as HTMLElement

/** Presses a button as a pointer does: it takes focus first, which the drawer gives back as it closes. */
function press(button: HTMLElement) {
  button.focus()
  fireEvent.click(button)
}

async function openRecord(test = 'Full blood count') {
  fireEvent.click(await findCard(test))
  await screen.findByRole('heading', { level: 1, name: test })
}

/** Takes the whole bill in cash in the open drawer, then closes it on its receipt. */
async function payInDrawer() {
  const drawer = await screen.findByRole('dialog', { name: 'Take payment' })
  fireEvent.click(await within(drawer).findByRole('button', { name: `Take payment ${naira(180_000)}` }))
  await readThenDone()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  vi.resetAllMocks()
  forgetBillingServed(); forgetReferredBilling()
  working([...WORK, ...PAYS])
  listing()
  api.labExecutions.mockResolvedValue({ items: [] })
  routes.incoming.mockResolvedValue({ items: [], crossFacilityOrders: true, crossFacilityWork: true })
  commerceApi.paymentSettings = async () => ok(counter('counter'))
  forgetReceiving(); forgetCannotCompleteServed(); forgetLateCorrectionServed(); forgetWrongPatientServed()
})
afterEach(() => {
  vi.unstubAllEnvs()
  forgetBillingServed()
  forgetReceiving(); forgetCannotCompleteServed(); forgetLateCorrectionServed(); forgetWrongPatientServed()
})

describe('Take payment on a lab test', () => {
  it('offers it beside an owing bill on the card and on the request, where the counter takes payment, and the work goes on', async () => {
    listing(owing)
    renderPage()
    await waitFor(() => expect(cardTake()).toBeTruthy())
    expect(within(document.getElementById('lab-w-lab-1-bill')!).getByText('Unpaid')).toBeTruthy()
    // The card's own action is still the work's next step, not payment.
    expect((await findCard()).textContent).not.toMatch(/Take payment/)
    await openRecord()
    expect(within(requestCard()).getByRole('button', { name: 'Take payment' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create accession' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Payment first' })).toBeNull()
  })

  it('offers it where either takes payment, and on a part-paid bill', async () => {
    commerceApi.paymentSettings = async () => ok(counter('both'))
    listing(workItem({ bill: { ...unpaid, status: 'part_paid', dueKobo: 80_000 } }))
    renderPage()
    await waitFor(() => expect(cardTake()).toBeTruthy())
  })

  it('offers it on a test another facility sent here when its work item carries a bill', async () => {
    listing(routed({ bill: unpaid }))
    renderPage()
    await waitFor(() => expect(cardTake()).toBeTruthy())
    await openRecord()
    expect(within(requestCard()).getByRole('button', { name: 'Take payment' })).toBeTruthy()
  })

  it.each([
    ['the work item carries no bill (the Lab sends none yet)', () => ok(counter('counter')), [...WORK, ...PAYS], workItem()],
    ['a test another facility sent carries no bill', () => ok(counter('counter')), [...WORK, ...PAYS], routed()],
    ['the cashier takes payment', () => ok(counter('cashier')), [...WORK, ...PAYS], owing],
    ['payments are not switched on (no setup)', () => off(), [...WORK, ...PAYS], owing],
    ['the setup can’t be read', () => refused('UPSTREAM_UNAVAILABLE', 'Health ID can’t be reached just now.', 503), [...WORK, ...PAYS], owing],
    ['the role records no payments', () => ok(counter('counter')), [...WORK, 'billing.bill.read'], owing],
    ['the bill is paid', () => ok(counter('counter')), [...WORK, ...PAYS], workItem({ bill: { ...unpaid, status: 'paid', dueKobo: 0, receiptNumber: 'R-1' } })],
    ['the order from another facility has ended', () => ok(counter('counter')), [...WORK, ...PAYS],
      routed({ bill: unpaid, orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'order_changed' }) })],
  ] as const)('offers nothing where %s', async (_case, settings, permissions, item) => {
    const read = vi.fn(async () => settings())
    commerceApi.paymentSettings = read
    working(permissions)
    listing(item)
    renderPage()
    await findCard()
    await waitFor(() => expect(read).toHaveBeenCalled())
    await act(async () => {})
    expect(cardTake()).toBeNull()
    await openRecord()
    await act(async () => {})
    expect(recordTake()).toBeNull()
  })

  it('shows the bill but no button to a lab scientist who records no payments', async () => {
    working([...WORK, 'billing.bill.read'])
    listing(owing)
    renderPage()
    await findCard()
    await act(async () => {})
    expect(within(document.getElementById('lab-w-lab-1-bill')!).getByText('Unpaid')).toBeTruthy()
    expect(cardTake()).toBeNull()
  })

  it('leaves payment first to lead where payment comes before the sample: no second button', async () => {
    commerceApi.paymentSettings = async () => ok(counter('counter', { payBefore: { pharmacy: false, lab: true } }))
    listing(owing)
    renderPage()
    await waitFor(() => expect((screen.getByRole('button', { name: /, Full blood count$/ })).textContent).toMatch(/Take payment/))
    expect(cardTake()).toBeNull()
    await openRecord()
    expect(within(requestCard()).queryByRole('button', { name: 'Take payment' })).toBeNull()
  })

  it('keeps Take payment beside the bill when a rejected sample comes before payment first on the card', async () => {
    commerceApi.paymentSettings = async () => ok(counter('counter', { payBefore: { pharmacy: false, lab: true } }))
    listing(workItem({ bill: unpaid, accessionId: 'acc-1', accessionNumber: 'LAB-000123', specimenStatuses: ['rejected'] }))
    renderPage()
    await waitFor(() => expect((screen.getByRole('button', { name: /, Full blood count$/ })).textContent).toMatch(/See rejected sample/))
    expect(await screen.findByRole('button', { name: `Take payment: ${PERSON.fullName}` })).toBeTruthy()
  })

  it('takes the payment from the card: once the drawer closes the card says Paid, the button has gone and the list is read again', async () => {
    commerceApi.bill = async () => ok(labBill())
    const recordPayment = vi.fn(async (..._args: unknown[]) => ok(paidLabBill()))
    commerceApi.recordPayment = recordPayment
    commerceApi.receipt = async () => off()
    listing(owing)
    renderPage()
    await waitFor(() => expect(cardTake()).toBeTruthy())
    const reads = api.labWorkItems.mock.calls.length
    press(cardTake()!)
    await payInDrawer()
    expect(recordPayment).toHaveBeenCalledTimes(1)
    expect(recordPayment.mock.calls[0]!.slice(1, 3)).toEqual([BILL_ID, { method: 'cash', amountKobo: 180_000, expectedVersion: 2 }])
    expect(cardTake()).toBeNull()
    const billRow = document.getElementById('lab-w-lab-1-bill')!
    expect(within(billRow).getByText('Paid')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(billRow))
    await waitFor(() => expect(api.labWorkItems.mock.calls.length).toBeGreaterThan(reads))
    // The list read again still says unpaid (it was read before the payment reached it): the request says Paid all the same.
    await openRecord()
    expect(within(requestCard()).getByText('Paid')).toBeTruthy()
    expect(recordTake()).toBeNull()
  })

  it('takes the payment from the request, which then says Paid with focus by the bill', async () => {
    commerceApi.bill = async () => ok(labBill())
    commerceApi.recordPayment = async () => ok(paidLabBill())
    commerceApi.receipt = async () => off()
    listing(owing)
    renderPage()
    await openRecord()
    press(within(requestCard()).getByRole('button', { name: 'Take payment' }))
    await payInDrawer()
    expect(within(requestCard()).getByText('Paid')).toBeTruthy()
    expect(recordTake()).toBeNull()
    await waitFor(() => expect(document.activeElement?.id).toBe('lab-record-bill'))
    expect(screen.getByRole('button', { name: 'Create accession' })).toBeTruthy()
  })

  it('offers “Open your till”, the lab’s own Till, when the payment is refused because no day is open', async () => {
    commerceApi.bill = async () => ok(labBill())
    commerceApi.recordPayment = async () => refused('TILL_DAY_NOT_OPEN', 'Open your day first.', 409)
    listing(owing)
    renderPage()
    await waitFor(() => expect(cardTake()).toBeTruthy())
    fireEvent.click(cardTake()!)
    const drawer = await screen.findByRole('dialog', { name: 'Take payment' })
    fireEvent.click(await within(drawer).findByRole('button', { name: `Take payment ${naira(180_000)}` }))
    expect(await within(drawer).findByText('Open your day first.')).toBeTruthy()
    expect(within(drawer).getByRole('link', { name: 'Open your till' }).getAttribute('href')).toBe('/provider/laboratory/till')
  })
})

describe('the work list reads the payment setup once billing answers', () => {
  it('reads nothing at a lab where billing has not answered, then reads it and offers Take payment once billing answers', async () => {
    working([...WORK, ...PAYS], REAL_LAB_ID)
    const read = vi.fn(async () => ok(counter('counter')))
    commerceApi.paymentSettings = read
    listing(owing)
    renderPage()
    await findCard()
    await act(async () => {})
    expect(read).not.toHaveBeenCalled()
    expect(cardTake()).toBeNull()
    act(() => learnBillingServed(REAL_LAB_ID, true))
    await waitFor(() => expect(cardTake()).toBeTruthy())
    expect(read).toHaveBeenCalledTimes(1)
  })
})

describe('the bill shown after a payment at the counter', () => {
  const after: NonNullable<WorkItemBill> = { billId: BILL_ID, status: 'paid', dueKobo: 0, receiptNumber: 'R-9' }
  const taken: ReadonlyMap<string, TakenBill> = new Map([[BILL_ID, { before: unpaid, after }]])

  it('is the payment’s while the work item still says what it said, and the work item’s once that moves on', () => {
    expect(billNow(unpaid, taken)).toBe(after)
    const moved = { ...unpaid, status: 'part_paid' as const, dueKobo: 20_000 }
    expect(billNow(moved, taken)).toBe(moved)
    expect(billNow(undefined, taken)).toBeUndefined()
    expect(billNow(null, taken)).toBeNull()
    const other = { ...unpaid, billId: 'another-bill' }
    expect(billNow(other, taken)).toBe(other)
  })

  it.each([
    ['counter', PAYS, true],
    ['both', PAYS, true],
    ['cashier', PAYS, false],
    ['counter', ['billing.bill.read'], false],
  ] as const)('counter takes payment with %s and %j: %s', (wherePaid, permissions, expected) => {
    expect(counterTakesPayment(counter(wherePaid), permissions)).toBe(expected)
  })
  it('does not take payment before the setup is read', () => {
    expect(counterTakesPayment(null, PAYS)).toBe(false)
  })
})

/**
 * A referred test the lab ends while it is on a bill (the clinical lead, point 5): its charge stays due, so the page says
 * so with the bill's number, read from the bill after the ending. And a referred test on no bill is put on one here.
 */
const ROUTE = { id: '7c1b2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5f', reference: '7C1B2D3E' }
const RECEIVES = [...WORK, ...PAYS, 'lab.order-route.receive']
const referredLabBill = (patch = {}) => { const bill = labBill(); return { ...bill, lines: bill.lines.map(line => ({ ...line, workItemId: 'w-lab-routed' })), payer: { kind: 'patient' as const, facility: null, hmo: null },
  referral: { open: false, patientWithheld: true }, ...patch } }
const STILL = 'This test is still on bill B-000811. Ask a billing officer or an administrator to take it off.'

describe('a referred test ended while it is on a bill', () => {
  const lists = (item: LabWorkItem) => api.labWorkItems.mockResolvedValueOnce({ items: [item], crossFacilityOrders: true, crossFacilityWork: true, cannotComplete: true })
    .mockResolvedValue({ items: [], crossFacilityOrders: true, crossFacilityWork: true, cannotComplete: true })
  beforeEach(() => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    working(RECEIVES)
    routes.cannotComplete.mockResolvedValue({ route: { ...ROUTE, version: 3, effectiveState: 'cancelled', endedKind: 'receiving_unable' }, reason: 'test_not_offered',
      readUntil: new Date(Date.now() - 1000).toISOString(), specimensCollected: 0, resultsRecorded: 0, criticalCandidates: 0, replayed: false })
    routes.reportWrongPatient.mockResolvedValue({ route: { ...ROUTE, version: 3, effectiveState: 'cancelled', endedKind: 'wrong_patient' }, resultsVoided: 0, resultReportsMarked: 0,
      dispensingReversed: false, replayed: false })
  })
  async function cannotComplete() {
    renderPage()
    await openRecord()
    await endIt()
  }
  async function endIt() {
    fireEvent.click(await screen.findByRole('button', { name: /^We can’t complete this order/ }))
    fireEvent.click(screen.getByRole('radio', { name: 'Reagents or test kits have run out' }))
    fireEvent.click(screen.getByLabelText(/^The person we accepted this order for was/))
    fireEvent.click(screen.getByRole('button', { name: 'End it: we can’t complete it' }))
    await waitFor(() => expect(routes.cannotComplete).toHaveBeenCalledTimes(1))
  }

  it('can’t be completed: says which bill it is still on, read after the ending, and names no patient there', async () => {
    lists(routed({ bill: unpaid }))
    const read = vi.fn(async () => { expect(routes.cannotComplete).toHaveBeenCalled(); return ok(referredLabBill()) })
    commerceApi.bill = read
    await cannotComplete()
    const said = await screen.findByText(STILL)
    expect(said.closest('[data-intent]')!.textContent).not.toContain(PERSON.fullName)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('says so too of one opened by its sample number, which the list no longer holds', async () => {
    const NUMBER = 'LAB-20260601-0000000007'
    lists({ ...routed({ bill: null }), id: 'w-other', orderRoute: { ...routed({}).orderRoute!, id: 'another-route' } })
    api.labWorkItemBySampleNumber.mockResolvedValue({ item: { ...routed({ bill: unpaid }), accessionNumber: NUMBER }, searched: true })
    commerceApi.bill = async () => ok(referredLabBill())
    renderPage()
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search the work list' }), { target: { value: NUMBER } })
    fireEvent.click(await screen.findByRole('button', { name: 'Find by sample number' }))
    await endIt()
    expect(await screen.findByText(STILL)).toBeTruthy()
  })

  it('wrong patient: says so too', async () => {
    lists(routed({ bill: unpaid }))
    commerceApi.bill = async () => ok(referredLabBill())
    renderPage()
    await openRecord()
    fireEvent.click(await screen.findByRole('button', { name: /^This isn’t the order’s patient/ }))
    const form = document.querySelector('form.staff-wrong-patient') as HTMLFormElement
    fireEvent.click(within(form).getAllByRole('radio')[0]!)
    for (const box of within(form).queryAllByRole('checkbox')) fireEvent.click(box)
    for (const text of within(form).queryAllByRole('textbox')) fireEvent.change(text, { target: { value: 'Two people were mixed up at the counter' } })
    fireEvent.submit(form)
    await waitFor(() => expect(routes.reportWrongPatient).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(STILL)).toBeTruthy()
  })

  it.each([
    ['its line is off by then', () => ok(referredLabBill({ lines: referredLabBill().lines.map(line => ({ ...line, cancelled: true })) }))],
    ['the bill was cancelled', () => ok(referredLabBill({ status: 'void' }))],
    ['the server is older and says nothing of referrals', () => { const { referral: _r, payer: _p, ...older } = referredLabBill(); return ok(older) }],
    ['the bill can’t be read', () => refused('BILLING_NOT_ALLOWED', 'Your role here does not include this.', 403)],
  ])('says nothing where %s', async (_when, answer) => {
    lists(routed({ bill: unpaid }))
    const read = vi.fn(async () => answer())
    commerceApi.bill = read
    await cannotComplete()
    await waitFor(() => expect(read).toHaveBeenCalled())
    await act(async () => {})
    expect(document.body.textContent).not.toContain('still on bill')
  })

  it('found later, from the order’s reference: says so while the work list still has the test', async () => {
    api.labWorkItems.mockResolvedValue({ items: [routed({ bill: unpaid })], crossFacilityOrders: true, crossFacilityWork: true, lateCorrection: true })
    commerceApi.bill = async () => ok(referredLabBill())
    routes.findCorrectable.mockResolvedValue({ items: [{ ...ROUTE, kind: 'lab_request', version: 4, effectiveState: 'completed', orderingFacilityName: 'Demo Hospital',
      acceptedAt: new Date(Date.now() - 86_400_000).toISOString(), completedAt: null, endedAt: new Date().toISOString(), endedKind: null, returned: false, correction: 'correctable',
      correctableUntil: new Date(Date.now() + 86_400_000).toISOString(), details: { what: 'Full blood count', acceptedBy: null, acceptedWith: null, returned: [] } }] })
    routes.correctWrongPatient.mockResolvedValue({ route: { ...ROUTE, version: 5, effectiveState: 'cancelled', endedKind: 'wrong_patient' }, late: true, endedKindBefore: null,
      resultsVoided: 0, resultReportsMarked: 0, dispensingReversed: false, correctableUntil: null, replayed: false })
    renderPage()
    fireEvent.click(await screen.findByText('Correct an order that has ended'))
    fireEvent.change(screen.getByLabelText(/^Order reference/), { target: { value: ROUTE.reference } })
    fireEvent.click(within(screen.getByRole('search', { name: 'Find an order that has ended' })).getByRole('button', { name: 'Find' }))
    fireEvent.click(await screen.findByRole('button', { name: 'This wasn’t the order’s patient' }))
    fireEvent.click(screen.getByRole('radio', { name: 'We found it ourselves' }))
    fireEvent.click(screen.getByRole('radio', { name: 'I picked another patient’s order from the list' }))
    fireEvent.change(screen.getByLabelText(/^What happened, for Health ID support/), { target: { value: 'Two orders were mixed up' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /^We accepted this order for someone/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }))
    expect(await screen.findByText(STILL)).toBeTruthy()
  })

  it('wrong patient, said in the panel of an order just accepted: says so too, until that notice is closed', async () => {
    const incoming = { ...ROUTE, kind: 'lab_request', version: 1, effectiveState: 'sent', orderingFacilityName: 'Hilltop Clinic (fictional)', orderer: { name: 'Dr Sample Doctor', licenceBody: 'mdcn' },
      attemptsLeft: 5, acceptLocked: false, sentAt: new Date().toISOString(), respondBy: new Date(Date.now() + 86_400_000).toISOString(), test: { name: 'Full blood count' }, priority: 'routine' }
    routes.incoming.mockResolvedValueOnce({ items: [incoming], crossFacilityOrders: true, crossFacilityWork: true }).mockResolvedValue({ items: [], crossFacilityOrders: true, crossFacilityWork: true })
    routes.accept.mockResolvedValue({ route: { ...ROUTE, version: 2, effectiveState: 'accepted' }, patient: { fullName: PERSON.fullName, sex: 'female', dateOfBirth: PERSON.dateOfBirth },
      clinicalInformation: null, instructions: null, orderer: { licenceBody: 'mdcn', licenceNumber: '1' }, replayed: false })
    api.labWorkItems.mockResolvedValue({ items: [routed({ bill: unpaid })], crossFacilityOrders: true, crossFacilityWork: true, cannotComplete: true })
    commerceApi.bill = async () => ok(referredLabBill())
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }))
    fireEvent.change(screen.getByLabelText(/^Patient’s Health ID/), { target: { value: 'HID-7KQ2M9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Accept order' }))
    fireEvent.click(await screen.findByRole('button', { name: /^This isn’t the order’s patient/ }))
    const form = document.querySelector('form.staff-wrong-patient') as HTMLFormElement
    fireEvent.click(within(form).getAllByRole('radio')[0]!)
    for (const box of within(form).queryAllByRole('checkbox')) fireEvent.click(box)
    for (const text of within(form).queryAllByRole('textbox')) fireEvent.change(text, { target: { value: 'Two people were mixed up at the counter' } })
    fireEvent.submit(form)
    await waitFor(() => expect(routes.reportWrongPatient).toHaveBeenCalledTimes(1))
    const said = await screen.findByText(STILL)
    const panel = said.closest('.staff-incoming') as HTMLElement
    fireEvent.click(within(panel).getByRole('button', { name: /^Close/ }))
    expect(screen.queryByText(STILL)).toBeNull()
  })

  it.each([['the test was on none', RECEIVES, routed()],
    ['the role reads no bills', RECEIVES.filter(permission => permission !== 'billing.bill.read'), routed({ bill: unpaid })]])('asks for no bill where %s', async (_when, permissions, item) => {
    working(permissions)
    const read = vi.fn(async () => ok(referredLabBill()))
    commerceApi.bill = read
    lists(item)
    await cannotComplete()
    await act(async () => {})
    expect(read).not.toHaveBeenCalled()
  })
})

describe('a referred test on no bill', () => {
  const FBC = { id: 'cat-fbc', kind: 'lab_test' as const, name: 'Full blood count', prescriptionOnly: false, prices: { cashKobo: 180_000 }, active: true, version: 1 }
  const BILLS = [...RECEIVES, 'billing.bill.create', 'billing.catalogue.read']
  const puts = () => screen.queryByRole('button', { name: 'Put on a bill' })
  beforeEach(() => {
    working(BILLS)
    learnReferredBilling(true)
    commerceApi.catalogueItems = async () => ok({ items: [FBC], nextPage: null })
    commerceApi.bill = async () => ok(referredLabBill({ referral: { open: true, patientWithheld: false } }))
  })
  async function choose() {
    renderPage()
    await openRecord()
    press(puts()!)
    const sheet = await screen.findByRole('dialog', { name: 'Put this test on a bill' })
    await within(sheet).findByRole('option', { name: /^Full blood count/ })
    fireEvent.change(within(sheet).getByRole('combobox', { name: 'Choose the item' }), { target: { value: 'cat-fbc' } })
    return sheet
  }
  const make = (sheet: HTMLElement) => fireEvent.click(within(sheet).getByRole('button', { name: 'Make bill' }))

  it('is put on one by its work item, then paid for or given another payer at once', async () => {
    listing(routed())
    const createBill = vi.fn(async (..._args: unknown[]) => ok({ ...referredLabBill({ referral: { open: true, patientWithheld: false } }), merged: false }))
    commerceApi.createBill = createBill
    const sheet = await choose()
    make(sheet)
    await waitFor(() => expect(createBill).toHaveBeenCalledTimes(1))
    expect(createBill.mock.calls[0]![1]).toEqual({ source: 'lab', patient: { labWorkItemId: 'w-lab-routed' }, lines: [{ catalogueItemId: 'cat-fbc', quantity: 1 }] })
    const drawer = await screen.findByRole('dialog', { name: 'Take payment' })
    expect(await within(drawer).findByRole('button', { name: 'Choose who pays' })).toBeTruthy()
    expect(screen.getByText('Bill made: B-000811.')).toBeTruthy()
    expect(puts()).toBeNull()
  })

  it('follows the work list again once that has carried the bill: taken off since, it can be put on one again', async () => {
    listing(routed())
    commerceApi.createBill = async () => { listing(routed({ bill: unpaid })); return ok({ ...referredLabBill(), merged: false }) }
    working(BILLS.filter(permission => permission !== 'billing.payment.record'))
    const sheet = await choose()
    const reads = api.labWorkItems.mock.calls.length
    make(sheet)
    await screen.findByText('Bill made: B-000811.')
    await waitFor(() => expect(api.labWorkItems.mock.calls.length).toBeGreaterThan(reads))
    await act(async () => {})
    expect(puts()).toBeNull()
    listing(routed())
    // The list stays mounted, hidden, under the request.
    press(screen.getByRole('button', { name: 'Refresh', hidden: true }))
    expect(await screen.findByRole('button', { name: 'Put on a bill' })).toBeTruthy()
  })

  it('sends nothing before a test is chosen', async () => {
    listing(routed())
    const createBill = vi.fn()
    commerceApi.createBill = createBill
    const sheet = await choose()
    fireEvent.change(within(sheet).getByRole('combobox', { name: 'Choose the item' }), { target: { value: '' } })
    make(sheet)
    expect(within(sheet).getByText('Choose the test from the price list.')).toBeTruthy()
    expect(createBill).not.toHaveBeenCalled()
  })

  it('REFERRAL_CLOSED: said, the list is read again, and only Close is left', async () => {
    const words = 'The referral for this test has closed, so it can’t be billed here now.'
    listing(routed())
    commerceApi.createBill = async () => refused('REFERRAL_CLOSED', words)
    const sheet = await choose()
    const reads = api.labWorkItems.mock.calls.length
    make(sheet)
    const said = (await screen.findByText(words)).closest('[role="dialog"]') as HTMLElement
    expect(within(said).getByText('No bill was made')).toBeTruthy()
    expect(within(said).queryByRole('button', { name: 'Make bill' })).toBeNull()
    await waitFor(() => expect(api.labWorkItems.mock.calls.length).toBeGreaterThan(reads))
  })

  it('WORK_ITEM_ALREADY_BILLED: the drawer closes and the request shows the bill the list now has', async () => {
    listing(routed())
    commerceApi.createBill = async () => { listing(routed({ bill: unpaid })); return refused('WORK_ITEM_ALREADY_BILLED', 'This test is already on a bill. Open that bill instead.') }
    make(await choose())
    expect(await screen.findByText('This test is on a bill now.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(puts()).toBeNull())
    expect(requestCard().contains(document.activeElement)).toBe(true)
  })

  it('on a cancelled bill, it can be put on another, which then shows in place of the cancelled one', async () => {
    const voided = { ...unpaid, billId: 'd4444444-4444-4444-8444-4444444444ff', status: 'void' as const, dueKobo: 0 }
    listing(routed({ bill: voided }))
    commerceApi.createBill = async () => ok({ ...referredLabBill({ referral: { open: true, patientWithheld: false } }), merged: false })
    working(BILLS.filter(permission => permission !== 'billing.payment.record'))
    renderPage()
    await openRecord()
    expect(requestCard().textContent).toContain('Not billed')
    press(puts()!)
    const sheet = await screen.findByRole('dialog', { name: 'Put this test on a bill' })
    await within(sheet).findByRole('option', { name: /^Full blood count/ })
    fireEvent.change(within(sheet).getByRole('combobox', { name: 'Choose the item' }), { target: { value: 'cat-fbc' } })
    make(sheet)
    expect(await screen.findByText('Bill made: B-000811.')).toBeTruthy()
    await act(async () => {})
    expect(requestCard().textContent).toContain('Unpaid')
    expect(puts()).toBeNull()
  })

  it('asks once whether such tests are billed, on a page that has read no bill yet', async () => {
    for (const [bills, offered] of [[true, true], [false, false]] as const) {
      forgetReferredBilling(); learnBillingServed(session.facility!.id, true)
      listing(routed())
      const read = vi.fn(async () => { learnReferredBilling(bills); return ok({ items: [referredLabBill()], nextPage: null }) })
      commerceApi.bills = read
      renderPage()
      await openRecord()
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
      await act(async () => {})
      expect(puts() !== null).toBe(offered)
      expect(read).toHaveBeenCalledTimes(1)
      cleanup()
    }
  })

  it('searches the price list with as many words of a long name as it takes', async () => {
    const long = 'Extended comprehensive metabolic and electrolyte panel with estimated glomerular filtration'
    listing(routed({ testName: long }))
    const search = vi.fn(async (..._args: unknown[]) => ok({ items: [FBC], nextPage: null }))
    commerceApi.catalogueItems = search
    renderPage()
    await openRecord(long)
    press(puts()!)
    await screen.findByRole('dialog', { name: 'Put this test on a bill' })
    await waitFor(() => expect(search).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'lab_test', active: true }), expect.anything()))
    const asked = search.mock.calls.map(call => call[1] as { q: string; active?: boolean }).find(filter => filter.active)!
    expect(asked.q).toBe('Extended comprehensive metabolic and electrolyte panel with')
  })

  it('leaves the keyboard on the bill once the payment drawer that opened after it is closed', async () => {
    listing(routed())
    commerceApi.createBill = async () => { listing(routed({ bill: unpaid })); return ok({ ...referredLabBill({ referral: { open: true, patientWithheld: false } }), merged: false }) }
    make(await choose())
    const drawer = await screen.findByRole('dialog', { name: 'Take payment' })
    await within(drawer).findByRole('button', { name: /^Take payment/ })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(requestCard().contains(document.activeElement)).toBe(true)
  })

  it('a lost answer: not known, the same request again, and closed once the list shows a bill', async () => {
    listing(routed())
    const createBill = vi.fn(async (..._args: unknown[]) => refused('NETWORK_ERROR', 'Couldn’t reach Health ID.', 0))
    commerceApi.createBill = createBill
    const sheet = await choose()
    make(sheet)
    expect(await within(sheet).findByText('We don’t know yet if the bill was made')).toBeTruthy()
    expect(sheet.textContent).not.toContain('No bill was made')
    listing(routed({ bill: unpaid }))
    make(sheet)
    await waitFor(() => expect(createBill).toHaveBeenCalledTimes(2))
    expect(createBill.mock.calls[1]).toEqual(createBill.mock.calls[0])
    expect(await screen.findByText('This test is on a bill now.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    ['nothing has said that Health ID bills such tests', () => { forgetReferredBilling(); listing(routed()) }],
    ['the last bill came from an older server', () => { learnReferredBilling(false); listing(routed()) }],
    ['it is on a bill', () => listing(routed({ bill: unpaid }))],
    ['its order has ended', () => listing(routed({ orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read' }) }))],
    ['it is this facility’s own test', () => listing(workItem())],
    ['the role makes no bills', () => { working(RECEIVES); listing(routed()) }],
  ])('is not offered a bill where %s', async (_when, set) => {
    set()
    renderPage()
    await openRecord()
    expect(requestCard()).toBeTruthy()
    expect(puts()).toBeNull()
  })
})

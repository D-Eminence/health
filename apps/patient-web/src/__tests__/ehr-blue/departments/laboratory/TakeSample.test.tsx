import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLocation } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { LabWorkItem } from '../../../../staff/api'
import type { TakeSamplesInput, WalkInRequestTest, WalkInRow, WalkInSample } from '../../../../staff/labWalkIns'
import { Laboratory } from '../../../../ehr-blue/departments/laboratory/Laboratory'
import { tubeOf } from '../../../../ehr-blue/departments/laboratory/walkInRequest'
import { walkInRank, walkInSays } from '../../../../ehr-blue/departments/laboratory/walkInRow'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, walkInRequest, walkInRow, walkInTest, type FakeFacility } from '../harness'

/*
 * People who walk in, on the laboratory's work list, and "Take the sample" (laboratory/work/:id): one press for the samples of
 * all their tests, and "Sample no good" for one that can't be used. Every person, number and facility here is made up.
 */
const api = vi.hoisted(() => ({
  // The calls to make have their own tests (LabCalls.test.tsx): here they are never answered.
  labCalls: vi.fn(() => new Promise(() => undefined)),
  labWorkItems: vi.fn(), labWalkInRequest: vi.fn(), takeLabWalkInSamples: vi.fn(), labWalkInSampleNoGood: vi.fn(), labAccession: vi.fn(), labExecutions: vi.fn(),
}))
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: { incoming: async () => ({ items: [] }) } }))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})

const REAL_LAB = 'f7000000-0000-4000-8000-0000000000aa'
const ALL = ['lab.work-item.read', 'lab.accession.create', 'lab.accession.read', 'lab.specimen.collect', 'lab.specimen.receive', 'lab.specimen.reject', 'lab.execution.read', 'lab.execution.start', 'lab.execution.complete']
const PURPLE = 'Purple top (EDTA), 1 tube', GREY = 'Grey top (fluoride), 1 tube'
/** Nigeria's clock says 10:00 on Friday 1 January 2027. */
const NOW = Date.parse('2027-01-01T09:00:00.000Z')
const WHOSE = '/provider/laboratory/requests/lr-1/whose-sample'

const item = (id: string, testName: string, walkIn: Partial<WalkInRow> = {}, overrides: Record<string, unknown> = {}): LabWorkItem => ({
  id, patientId: null, version: 1, status: 'accepted', testName, accessionId: null, accessionNumber: null, acceptedAt: '2027-01-01T08:50:00.000Z', priority: 'routine',
  patient: { fullName: 'Ada Example (fictional)', sex: 'female', dateOfBirth: '1984-06-02', healthIdLast4: null }, walkIn: walkInRow(walkIn), ...overrides,
}) as unknown as LabWorkItem
const sample = (overrides: Partial<WalkInSample> = {}): WalkInSample => ({ collectedAt: '2027-01-01T08:30:00.000Z', drawnBy: null, fasting: null, medicines: null, pregnant: null, lastPeriod: null, ...overrides })
const FBC = walkInTest('w-1'), MALARIA = walkInTest('w-2', { testName: 'Malaria parasite test' }), SUGAR = walkInTest('w-3', { testName: 'Fasting blood sugar', tube: GREY })
const refusal = (status: number, code: string, more: { details?: unknown; rule?: string } = {}) => new HidApiError(status, 'not shown', { code, ...more })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })

const list = (...items: LabWorkItem[]) => api.labWorkItems.mockResolvedValue({ items })
const Where = () => { const { pathname, search, state } = useLocation(); return <output data-testid="where" data-from={JSON.stringify(state)} hidden>{pathname}{search}</output> }
/** What Back says on the page that was gone to, and where it leads. */
const from = () => JSON.parse(screen.getByTestId('where').dataset.from ?? 'null') as unknown
const TEST_PAGE = expect.objectContaining({ from: { to: '/provider/laboratory/work/w-1', label: 'Back to the test' } }) as unknown
const where = () => screen.getByTestId('where').textContent
function as(permissions: readonly string[] = ALL, overrides: Partial<FakeFacility> = {}) { session.facility = fakeFacility([...permissions], overrides) }
const render = (route = '/provider/laboratory/work') => renderDept(<><Laboratory /><Where /></>, { route })

/** Opens the request of these tests, each with its own row on the work list, and waits until it is read. */
async function open(tests: readonly WalkInRequestTest[] = [FBC], { details = {}, request = {}, row = {}, more = {}, title = 'Take the sample' }: {
  details?: Parameters<typeof walkInRequest>[0]; request?: Parameters<typeof walkInRequest>[2]; row?: Partial<WalkInRow>; more?: Record<string, unknown>; title?: string
} = {}) {
  list(...tests.map(test => item(test.workItemId, test.testName, { tube: test.tube, takeAgain: test.takeAgain, notForAge: test.notForAge, ...row }, more)))
  api.labWalkInRequest.mockResolvedValue(walkInRequest(details, tests, request))
  render(`/provider/laboratory/work/${tests[0]!.workItemId}`)
  await screen.findByRole('heading', { level: 1, name: title })
  await screen.findByRole('heading', { name: 'Request' })
}
const click = async (name: string | RegExp, place: HTMLElement = document.body) => { await act(async () => { const button = within(place).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('checkbox', { name })
const tick = (...names: (string | RegExp)[]) => { for (const name of names) fireEvent.click(box(name)) }
const CHECKS = ['Said name and date of birth', 'Slip signed']
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const answer = (question: string, said: string) => fireEvent.click(within(screen.getByRole('radiogroup', { name: question })).getByRole('radio', { name: said }))
const sent = (call = 0) => api.takeLabWalkInSamples.mock.calls[call] as [string, string, TakeSamplesInput, string]
const taken = (...tests: readonly WalkInRequestTest[]) => ({ tests: tests.map(test => ({ workItemId: test.workItemId, accessionId: `acc-${test.workItemId}`, accessionNumber: 'ACC-1', specimen: 'Blood', tube: test.tube })), lateSample: false })
/** What the box that has the focus is described by: its error. */
const wrong = () => [document.activeElement?.id, document.getElementById(document.activeElement?.getAttribute('aria-describedby')?.split(' ')[0] ?? '')?.textContent]

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  as()
  list()
  api.labExecutions.mockResolvedValue({ items: [] })
  api.takeLabWalkInSamples.mockImplementation(async (_facility: string, _request: string, { samples }: TakeSamplesInput) => ({
    tests: samples.map(({ workItemId, tube }) => ({ workItemId, accessionId: `acc-${workItemId}`, accessionNumber: 'ACC-1', specimen: 'Blood', tube })), lateSample: false }))
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('people who walk in, on the work list', () => {
  const cards = () => within(screen.getByRole('list', { name: 'Waiting for sample' })).getAllByRole('listitem').filter(card => card.querySelector('button'))
  const bill = (status: string) => ({ billId: 'bill-1', status, dueKobo: status === 'paid' ? 0 : 650000, receiptNumber: null })

  it('offers the sample for all the tests of one request, and lets no bill come first', async () => {
    as([...ALL, 'billing.bill.read'])
    commerceApi.paymentSettings = async () => ({ ok: true, data: { wherePaid: 'cashier', methods: ['cash'], payBefore: { lab: true, pharmacy: true }, allowDeferredFor: [], hmos: [] } })
    list(item('w-1', 'Full blood count', {}, { bill: bill('unpaid') }), item('w-2', 'Malaria parasite test', {}, { bill: bill('unpaid') }),
      item('o-1', 'Urinalysis', {}, { walkIn: undefined, patientId: 'a0000000-0000-4000-8000-000000000001', bill: bill('unpaid') }))
    render()
    // A doctor's request waits for its bill here.
    await screen.findByRole('button', { name: 'Take payment: Ada Example (fictional), Urinalysis' })
    const card = await screen.findByRole('button', { name: 'Take the sample: Ada Example (fictional), Full blood count, Malaria parasite test' })
    expect(cards()).toHaveLength(2)
    expect(card.closest('li')!.textContent).toContain('L-000121')
    expect(card.textContent).toContain('Take the sample')
    expect(screen.queryByRole('button', { name: /^Take payment: .*Full blood count/ })).toBeNull()
  })

  it('puts a call first, then what is to be done again, then the urgent, then who has waited longest', async () => {
    const named = (name: string, more: Record<string, unknown> = {}) => ({ patient: { fullName: name, sex: 'male', dateOfBirth: '1984-06-02', healthIdLast4: null }, ...more })
    list(item('a', 'A', { requestId: 'r-a' }, named('Longest', { acceptedAt: '2027-01-01T06:00:00.000Z' })),
      item('b', 'B', { requestId: 'r-b' }, named('Urgent', { priority: 'urgent' })),
      item('c', 'C', { requestId: 'r-c', takeAgain: true }, named('Again')),
      item('d', 'D', { requestId: 'r-d', call: { about: 'correction' } }, named('Call')),
      item('e', 'E', { requestId: 'r-e' }, named('Newest')))
    render()
    await screen.findByText('Newest')
    expect(cards().map(card => card.querySelector('p')!.textContent)).toEqual(['Call', 'Again', 'Urgent', 'Longest', 'Newest'])
  })

  it('says on the card what the patient needs, once for the request, and offers a new sample by that name', async () => {
    const again = { takeAgain: true, call: { about: 'new_sample' } }
    list(item('w-1', 'Full blood count', again), item('w-2', 'Malaria parasite test', again))
    render()
    await screen.findByRole('button', { name: /^Take a new sample: Ada/ })
    expect(screen.getAllByText('A new sample is needed. Call the patient.')).toHaveLength(1)
  })

  it('finds them by the number on their slip, but not by a phone number, which the list doesn’t have', async () => {
    list(item('w-1', 'Full blood count'), item('w-9', 'Urinalysis', { requestId: 'lr-9', number: 'L-000999' }))
    render()
    await screen.findByText('Urinalysis')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the work list' }), { target: { value: '000999' } })
    expect([screen.queryByText('Full blood count'), screen.getByText('Urinalysis').textContent]).toEqual([null, 'Urinalysis'])
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the work list' }), { target: { value: '0803 123 4567' } })
    expect([screen.queryByText('Full blood count'), screen.queryByText('Urinalysis')]).toEqual([null, null])
  })

  it('keeps a cancelled test off the card of the one that is finished', async () => {
    const ended = { at: '2027-01-01T08:55:00.000Z' }
    list(item('w-1', 'Full blood count', { ended }), item('w-2', 'Malaria parasite test', {}, { resultStatuses: ['released'], executionStatuses: ['completed'] }))
    render('/provider/laboratory/work?stage=done')
    await screen.findAllByText('Malaria parasite test')
    await click('Give result: Ada Example (fictional), Malaria parasite test')
    expect(where()).toBe('/provider/laboratory/work/w-2')
    // And beside it, on its request.
    expect((await screen.findByRole('link', { name: /^Full blood count/ })).textContent).toBe('Full blood countCancelled or ended')
  })

  it('offers the payment once, and not on the card of the cancelled test', async () => {
    as([...ALL, 'billing.bill.read', 'billing.payment.record'])
    commerceApi.paymentSettings = async () => ({ ok: true, data: { wherePaid: 'counter', methods: ['cash'], payBefore: { lab: false, pharmacy: false }, allowDeferredFor: [], hmos: [] } })
    list(item('w-1', 'Full blood count', { ended: {} }, { bill: bill('unpaid') }), item('w-2', 'Malaria parasite test', {}, { bill: bill('unpaid'), resultStatuses: ['released'], executionStatuses: ['completed'] }))
    render('/provider/laboratory/work?stage=done')
    await screen.findByRole('button', { name: 'Give result: Ada Example (fictional), Malaria parasite test' })
    expect(await screen.findAllByRole('button', { name: 'Take payment: Ada Example (fictional)' })).toHaveLength(1)
  })

  it('says on a request that was ended that they must be told', async () => {
    list(item('w-1', 'Full blood count', { ended: {}, call: { about: 'ended' } }))
    render('/provider/laboratory/work/w-1')
    await screen.findByText(/^This test was cancelled or ended/)
    expect(screen.getAllByText('The result was taken back. Tell them.').filter(words => !words.closest('[hidden]'))).toHaveLength(1)
  })

  it('shows one that was cancelled as ended: nothing is taken for it', async () => {
    list(item('w-1', 'Full blood count', { ended: { at: '2027-01-01T08:55:00.000Z' } }))
    render('/provider/laboratory/work?stage=done')
    await screen.findByRole('button', { name: /^See what was recorded: Ada/ })
    await click(/^See what was recorded: Ada/)
    expect(await screen.findByText(/^This test was cancelled or ended, so nothing more can be recorded on it/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Drawn/ })).toBeNull()
  })

  it('opens nothing of this at a real laboratory: its page waits for the clinical lead', async () => {
    as(ALL, { id: REAL_LAB, name: 'A real laboratory' })
    list(item('w-1', 'Full blood count'))
    render('/provider/laboratory/work/w-1')
    await screen.findByRole('heading', { level: 1, name: 'Full blood count' })
    expect(screen.queryByText('Take the sample')).toBeNull()
    expect(api.labWalkInRequest).not.toHaveBeenCalled()
  })
})

describe('what a row asks for, in the clinical side’s words', () => {
  const said = (row: Partial<WalkInRow>) => walkInSays(walkInRow(row), NOW).map(({ text, tone }) => `${tone}: ${text}`)
  it.each<[string, Partial<WalkInRow>, string[], number]>([
    ['nothing', {}, [], 3],
    ['a critical result nobody checked', { call: { about: 'critical', state: 'check_first' } }, ['danger: Critical: check now.'], 0],
    ['a critical result not released', { call: { about: 'critical', state: 'release_first' } }, ['danger: Critical: release now.'], 0],
    ['a critical result to ring about', { call: { about: 'critical', state: 'needed' } }, ['danger: Critical: call needed.'], 0],
    ['a critical result in a state the page doesn’t know', { call: { about: 'critical', state: 'later' } }, ['danger: Critical: call needed.'], 0],
    ['a changed result', { call: { about: 'correction' } }, ['warn: The result changed. Tell them.'], 0],
    ['a result taken back', { call: { about: 'ended' } }, ['warn: The result was taken back. Tell them.'], 0],
    ['a call the page doesn’t know', { call: { about: 'something' } }, ['warn: Call needed.'], 0],
    ['a new sample nobody has to ring about', { takeAgain: true }, ['warn: A new sample is needed.'], 1],
    ['a sample that may be swapped', { swap: 'named' }, ['warn: The sample may be someone else’s.'], 1],
    ['details changed after the result', { checkAgain: true }, ['warn: Sex or age changed. Save, check and release it again.'], 1],
    ['a test not for this age', { notForAge: true }, ['warn: Not for this age.'], 3],
    ['no flag for 20 minutes', { flagNotSet: true, waitingCheckSince: '2027-01-01T08:40:00.000Z' }, ['neutral: Flag not set. Waiting for a check: 20 min.'], 3],
    ['no flag for 31 minutes', { flagNotSet: true, waitingCheckSince: '2027-01-01T08:29:00.000Z' }, ['neutral: Flag not set. Waiting for a check: 31 min.'], 2],
    ['one that was ended', { ended: {}, takeAgain: true, checkAgain: true, notForAge: true, flagNotSet: true }, ['neutral: Cancelled or ended'], 3],
    ['one that was ended, and its result taken back', { ended: {}, call: { about: 'ended' } }, ['warn: The result was taken back. Tell them.', 'neutral: Cancelled or ended'], 0],
    ['one that was ended while its sample may be swapped', { ended: {}, swap: 'asked' }, ['warn: The sample may be someone else’s.', 'neutral: Cancelled or ended'], 1],
  ])('%s', (_what, row, words, rank) => {
    expect(said(row)).toEqual(words)
    expect(walkInRank(walkInRow(row), NOW)).toBe(rank)
  })
})

describe('Take the sample', () => {
  it('takes every test of the request in one press, each check its own answer, and answers no question by itself', async () => {
    await open([FBC, MALARIA, SUGAR])
    expect(document.activeElement?.id).toBe('lab-record-title')
    expect(CHECKS.map(name => box(name).checked)).toEqual([false, false])
    expect(screen.queryByRole('checkbox', { name: 'Compared with the paper' })).toBeNull()
    expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label')).filter(Boolean)).toEqual([PURPLE, GREY])
    expect(within(screen.getByRole('group', { name: PURPLE })).getAllByRole<HTMLInputElement>('checkbox').map(({ checked }) => checked)).toEqual([true, true])
    for (const question of ['Are they fasting?', 'Are they pregnant?']) expect(within(screen.getByRole('radiogroup', { name: question })).getByRole('radio', { name: 'Not asked' }).getAttribute('aria-checked')).toBe('true')
    tick(...CHECKS)
    await click('Drawn and received')
    expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
    expect(sent().slice(0, 3)).toEqual([DEMO_LABORATORY_ID, 'lr-1', {
      samples: ['w-1', 'w-2', 'w-3'].map(workItemId => ({ workItemId, specimenType: null, tube: null })),
      collectedAt: null, received: true, receivedAt: null, personChecked: true, slipSigned: true, paperCompared: null,
      drawnBy: null, fasting: null, medicines: null, pregnant: null, lastPeriod: null }])
    expect(sent()[3]).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('sends nothing until each check is ticked, and goes to the first that isn’t', async () => {
    await open([FBC], { request: { outside: { prescriberName: 'Dr Example', facilityName: 'Demo Clinic', prescriberPhone: null, writtenOn: '2026-12-31', paperReference: null } } })
    await click('Drawn and received')
    expect(wrong()).toEqual(['lab-take-person', 'Tick each one first.'])
    tick('Said name and date of birth')
    await click('Drawn, not received yet')
    expect(wrong()).toEqual(['lab-take-slip', 'Tick each one first.'])
    tick('Slip signed')
    await click('Drawn and received')
    expect(wrong()).toEqual(['lab-take-paper', 'Tick each one first.'])
    expect(api.takeLabWalkInSamples).not.toHaveBeenCalled()
    tick('Compared with the paper')
    expect(screen.queryByText('Tick each one first.')).toBeNull()
    await click('Drawn and received')
    expect(sent()[2]).toMatchObject({ personChecked: true, slipSigned: true, paperCompared: true })
  })

  it('sends what was really done: the tube used, who drew it, what was asked, and not the test left for later', async () => {
    await open([FBC, MALARIA, SUGAR])
    tick(...CHECKS, 'Fasting blood sugar')
    await click('Another tube: Full blood count, Malaria parasite test')
    expect(document.activeElement).toBe(screen.getByLabelText('Which tube did you use?'))
    type('Which tube did you use?', '  Purple top,  small ')
    answer('Drawn by', 'Someone else')
    await click('Drawn, not received yet')
    expect(wrong()).toEqual(['lab-take-drawer', 'Type the name of who drew it.'])
    type('Name of who drew it', 'Nurse Example')
    answer('Are they fasting?', 'No'); answer('Are they pregnant?', 'Yes')
    type(/^Medicines they take/, 'Metformin'); type(/^First day of the last period/, '2026-12-10')
    await click('Drawn, not received yet')
    expect(sent()[2]).toMatchObject({
      samples: [{ workItemId: 'w-1', specimenType: null, tube: 'Purple top, small' }, { workItemId: 'w-2', specimenType: null, tube: 'Purple top, small' }],
      received: false, receivedAt: null, drawnBy: 'Nurse Example', fasting: 'no', medicines: 'Metformin', pregnant: 'yes', lastPeriod: '2026-12-10' })
  })

  it('goes back to the listed tube', async () => {
    await open()
    tick(...CHECKS)
    await click('Another tube: Full blood count')
    type('Which tube did you use?', 'Red top')
    await click('The listed tube: Full blood count')
    expect(document.activeElement?.textContent).toMatch(/^Another tube/)
    await click('Drawn and received')
    expect(sent()[2].samples[0]!.tube).toBeNull()
  })

  it('wants at least one test', async () => {
    await open([FBC, MALARIA])
    tick(...CHECKS, 'Full blood count', 'Malaria parasite test')
    await click('Drawn and received')
    expect([document.activeElement?.id, screen.getByText('Tick at least one test.').getAttribute('role')]).toEqual(['lab-take-tests', 'alert'])
    expect(api.takeLabWalkInSamples).not.toHaveBeenCalled()
  })

  it('reads a time typed as Nigeria’s, and asks when it was received only then', async () => {
    await open()
    tick(...CHECKS)
    expect(screen.queryByLabelText(/^When it was received/)).toBeNull()
    type(/^When it was taken/, '2027-01-01T07:15'); type(/^When it was received/, '2027-01-01T07:45')
    await click('Drawn and received')
    expect(sent()[2]).toMatchObject({ collectedAt: '2027-01-01T06:15:00.000Z', receivedAt: '2027-01-01T06:45:00.000Z' })
  })

  it.each([
    ['later than now', '2027-01-01T10:01', '', 'taken', 'This time hasn’t come yet. Check it, and the date and time of this device.'],
    ['eight days ago', '2026-12-24T10:00', '', 'taken', 'More than 7 days ago.'],
    ['received before it was drawn', '2027-01-01T08:00', '2027-01-01T07:59', 'receivedAt', 'Received before it was drawn?'],
    ['received later than now', '2027-01-01T08:00', '2027-01-01T10:30', 'receivedAt', 'This time hasn’t come yet. Check it, and the date and time of this device.'],
  ])('doesn’t send a sample %s', async (_what, at, received, where, words) => {
    await open()
    tick(...CHECKS)
    type(/^When it was taken/, at)
    if (received) type(/^When it was received/, received)
    await click('Drawn and received')
    expect(wrong()).toEqual([`lab-take-${where}`, words])
    expect(api.takeLabWalkInSamples).not.toHaveBeenCalled()
  })

  it('keeps what was typed for the receiving to itself when it isn’t received', async () => {
    await open()
    tick(...CHECKS)
    type(/^When it was taken/, '2027-01-01T08:00'); type(/^When it was received/, '2027-01-01T07:00')
    await click('Drawn, not received yet')
    expect(sent()[2]).toMatchObject({ collectedAt: '2027-01-01T07:00:00.000Z', received: false, receivedAt: null })
  })

  it.each([
    [/^When it was taken/, 'taken', 'Enter the date and the time, or clear both.'],
    [/^When it was received/, 'receivedAt', 'Enter the date and the time, or clear both.'],
    [/^First day of the last period/, 'period', 'Type the whole date, with a four-digit year, or clear it.'],
  ])('doesn’t take a date typed by half for none: %s', async (label, where, words) => {
    await open()
    tick(...CHECKS)
    if (where === 'receivedAt') type(/^When it was taken/, '2027-01-01T08:00')
    // A browser gives such a box as empty, and says so here alone.
    Object.defineProperty(screen.getByLabelText(label), 'validity', { value: { badInput: true } })
    await click('Drawn and received')
    expect(wrong()).toEqual([`lab-take-${where}`, words])
    expect(api.takeLabWalkInSamples).not.toHaveBeenCalled()
  })

  it('names nobody else once it says "Me" again', async () => {
    await open()
    tick(...CHECKS)
    answer('Drawn by', 'Someone else')
    type('Name of who drew it', 'Nurse Example')
    answer('Drawn by', 'Me')
    await click('Drawn and received')
    expect(sent()[2].drawnBy).toBeNull()
  })

  it('says that the sample may be swapped', async () => {
    session.facility = fakeFacility([...ALL, 'lab.walk-in.create'])
    await open([FBC], { row: { swap: 'asked' } })
    expect(screen.getByText('The sample may be someone else’s').closest('[role]')?.textContent ?? document.body.textContent).toContain('Nothing of this request is given out until that is settled.')
    fireEvent.click(screen.getByRole('link', { name: 'Whose sample is it?' }))
    expect([where(), from()]).toEqual([WHOSE, TEST_PAGE])
  })

  it('asks whether the time is right when it was drawn more than a day ago, and takes it', async () => {
    await open()
    tick(...CHECKS)
    type(/^When it was taken/, '2026-12-31T09:00')
    expect(screen.getByText('Drawn more than 24 hours ago. Is the time right?')).toBeTruthy()
    api.takeLabWalkInSamples.mockResolvedValueOnce({ ...taken(FBC), lateSample: true })
    await click('Drawn and received')
    expect(sent()[2].collectedAt).toBe('2026-12-31T08:00:00.000Z')
    // Still said once it is saved, from the server.
    expect(screen.getByText('Drawn more than 24 hours ago. Is the time right?')).toBeTruthy()
  })

  it('doesn’t send a last period after today', async () => {
    await open()
    tick(...CHECKS)
    type(/^First day of the last period/, '2027-01-02')
    await click('Drawn and received')
    expect(wrong()).toEqual(['lab-take-period', 'The date can’t be after today.'])
    expect(api.takeLabWalkInSamples).not.toHaveBeenCalled()
  })

  it.each([
    ['a man', { sex: 'male', dateOfBirth: '1984-06-02' }, null, false],
    ['a girl of nine', { sex: 'female', dateOfBirth: '2017-06-02' }, null, false],
    ['a woman of 56', { sex: 'female', dateOfBirth: null }, { value: 56, unit: 'years' as const }, false],
    ['a girl of ten', { sex: 'female', dateOfBirth: null }, { value: 10, unit: 'years' as const }, true],
    ['a woman of 55', { sex: 'female', dateOfBirth: null }, { value: 55, unit: 'years' as const }, true],
  ])('asks %s about pregnancy only where it can be', async (_who, patient, age, asks) => {
    await open([FBC], { row: { age }, more: { patient: { fullName: 'Ada Example (fictional)', healthIdLast4: null, ...patient } } })
    expect(screen.queryByRole('radiogroup', { name: 'Are they pregnant?' }) !== null).toBe(asks)
    tick(`Said name and ${age ? 'age' : 'date of birth'}`, 'Slip signed')
    await click('Drawn and received')
    expect(sent()[2]).toMatchObject({ pregnant: null, lastPeriod: null })
  })

  it('asks the adult with a child for the child’s name', async () => {
    await open([FBC], { details: { guardian: { name: 'Kemi Example', relation: 'mother' } }, more: { patient: { fullName: 'Baby Example', sex: 'female', dateOfBirth: '2026-11-20', healthIdLast4: null } } })
    expect(screen.getByText('Ask Kemi Example to say the child’s name and date of birth.')).toBeTruthy()
    expect(screen.getByText('Kemi Example (mother)')).toBeTruthy()
    // A baby's age tells two people apart only in months: in years it would be 0.
    expect(screen.getAllByText(/born 20 Nov 2026/).map(words => words.textContent)).toContain('No Health ID · born 20 Nov 2026 (1 month)')
    expect(document.body.textContent).not.toContain('(0)')
  })

  const tooYoung = () => screen.getByText(/not taken at the counter at this age/).textContent
  it('doesn’t take a test that isn’t for this age, says so, and goes on from the one that was taken', async () => {
    const no = { ...SUGAR, notForAge: true }
    as([...ALL, 'lab.walk-in.create'])
    await open([no, FBC])
    expect(screen.queryByRole('checkbox', { name: 'Fasting blood sugar' })).toBeNull()
    expect(tooYoung()).toContain('Fasting blood sugar: not taken at the counter at this age. Cancel it on the request, L-000121.')
    tick(...CHECKS)
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [no, { ...FBC, sample: sample({ collectedAt: new Date(NOW).toISOString() }) }]))
    await click('Drawn and received')
    expect(sent()[2].samples.map(({ workItemId }) => workItemId)).toEqual(['w-1'])
    await screen.findByRole('heading', { level: 1, name: 'Sample taken' })
    expect(screen.queryByRole('button', { name: /^Drawn/ })).toBeNull()
    // This page was opened from the test that can't be taken.
    expect(where()).toBe('/provider/laboratory/work/w-3')
    await click('Go on to the test')
    expect(where()).toBe('/provider/laboratory/work/w-1')
  })

  it('asks for nothing where no test can be taken at this age', async () => {
    await open([{ ...SUGAR, notForAge: true }])
    expect(tooYoung()).toContain('Fasting blood sugar: not taken at the counter at this age.')
    expect([screen.queryAllByRole('checkbox'), screen.queryByRole('button', { name: /^Drawn/ })]).toEqual([[], null])
  })

  it('sends somebody who can’t cancel it to a colleague who can', async () => {
    await open([{ ...SUGAR, notForAge: true }])
    expect(tooYoung()).toContain('not taken at the counter at this age. Ask a colleague who takes requests to cancel it: L-000121.')
  })

  it('doesn’t speak of a listed tube where none is listed', async () => {
    await open([walkInTest('w-4', { testName: 'Widal test', tube: null })])
    await click('Name the tube: Widal test')
    const tube = screen.getByLabelText('Which tube did you use?')
    expect([document.activeElement === tube, tube.getAttribute('aria-describedby')]).toEqual([true, null])
    expect(document.body.textContent).not.toMatch(/the listed/i)
    type('Which tube did you use?', 'Red top')
    tick(...CHECKS)
    await click('Drawn and received')
    expect(sent()[2].samples).toEqual([{ workItemId: 'w-4', specimenType: null, tube: 'Red top' }])
  })

  it('takes one press once', async () => {
    let finish: (value: unknown) => void = () => undefined
    api.takeLabWalkInSamples.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await open()
    tick(...CHECKS)
    await click('Drawn and received')
    await click('Saving…'); await click('Drawn, not received yet')
    // Nor does what is typed meanwhile change what is shown as sent.
    tick('Slip signed')
    expect(box('Slip signed').checked).toBe(true)
    await act(async () => { finish(taken(FBC)) })
    expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
  })

  it('only takes it where the role may not receive, and takes nothing where it may not draw', async () => {
    as(ALL.filter(name => name !== 'lab.specimen.receive'))
    await open()
    tick(...CHECKS)
    expect(screen.queryByRole('button', { name: /received/ })).toBeNull()
    await click('Drawn')
    expect(sent()[2]).toMatchObject({ received: false, receivedAt: null })
  })
  it('takes nothing where the role may not draw', async () => {
    as(ALL.filter(name => name !== 'lab.specimen.collect'))
    await open()
    expect(screen.getByText('Your role can’t take samples. Ask a colleague who can.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Drawn/ })).toBeNull()
  })

  it('shows the bill and the payment beside the work, never before it', async () => {
    commerceApi.paymentSettings = async () => ({ ok: true, data: { payBeforeWork: { lab: true, pharmacy: true }, methods: ['cash'] } })
    as([...ALL, 'billing.bill.read', 'billing.payment.record'])
    await open([FBC], { more: { bill: { billId: 'bill-1', status: 'unpaid', dueKobo: 400000, receiptNumber: null } } })
    expect(await within(screen.getByRole('heading', { name: 'Request' }).closest('section')!).findByRole('button', { name: 'Take payment' })).toBeTruthy()
    expect(within(screen.getByRole('heading', { name: 'Request' }).closest('section')!).getByText(/^Unpaid/)).toBeTruthy()
    tick(...CHECKS)
    await click('Drawn and received')
    expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
  })

  it('says when the request can’t be read, and reads it again', async () => {
    list(item('w-1', 'Full blood count'))
    api.labWalkInRequest.mockRejectedValueOnce(refusal(503, 'UNAVAILABLE')).mockResolvedValue(walkInRequest({}, [FBC]))
    render('/provider/laboratory/work/w-1')
    expect(await screen.findByText('Couldn’t load this request')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Drawn/ })).toBeNull()
    await click('Try again')
    expect(await screen.findByRole('button', { name: 'Drawn and received' })).toBeTruthy()
  })

  it('says that it isn’t open here while the server doesn’t have it', async () => {
    list(item('w-1', 'Full blood count'))
    api.labWalkInRequest.mockRejectedValue(refusal(404, 'NOT_FOUND'))
    render('/provider/laboratory/work/w-1')
    expect(await screen.findByText('Requests of people who walk in can’t be opened here yet.')).toBeTruthy()
  })
})

describe('once it is taken', () => {
  it('goes to the labels, one for each tube, and stays until they go on', async () => {
    await open([FBC, MALARIA, { ...SUGAR, tube: null }])
    tick(...CHECKS)
    list(...[FBC, MALARIA, SUGAR].map(test => item(test.workItemId, test.testName, {}, { accessionId: `acc-${test.workItemId}`, accessionNumber: 'ACC-1', specimenStatuses: ['received'], executionStatuses: [] })))
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [FBC, MALARIA, { ...SUGAR, tube: null }].map(test => ({ ...test, sample: sample({ collectedAt: '2027-01-01T09:00:00.000Z' }) }))))
    await click('Drawn and received')
    expect(await screen.findByRole('heading', { level: 1, name: 'Sample taken' })).toBeTruthy()
    expect(screen.getByText('Drawn and received. Print the labels now, beside the patient.').closest('[role="status"]')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Print labels' }))
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
    await click('Print labels')
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
    const labels = [...document.querySelectorAll('[data-lab-print] li, [data-lab-print] section, [data-lab-print] article, [data-lab-print] > div')].map(label => label.textContent).filter(Boolean)
    expect(labels.join('|')).toContain('Full blood count, Malaria parasite test')
    for (const words of ['Ada Example (fictional)', 'L-000121', PURPLE, 'Fasting blood sugar', '1 Jan 2027, 10:00']) expect(labels.join('|')).toContain(words)
    await act(async () => { window.dispatchEvent(new Event('afterprint')) })
    api.labAccession.mockResolvedValue({ id: 'acc-w-1', accessionNumber: 'ACC-1', workItemId: 'w-1', status: 'open', specimens: [] })
    await click('Go on to the test')
    expect(await screen.findByRole('heading', { level: 1, name: 'Full blood count' })).toBeTruthy()
    expect(where()).toBe('/provider/laboratory/work/w-1')
  })

  it('reads the request and the work list again', async () => {
    await open()
    tick(...CHECKS)
    const [reads, lists] = [api.labWalkInRequest.mock.calls.length, api.labWorkItems.mock.calls.length]
    await click('Drawn and received')
    expect([api.labWalkInRequest.mock.calls.length, api.labWorkItems.mock.calls.length]).toEqual([reads + 1, lists + 1])
  })

  it('doesn’t offer the test itself while another sample is still to be taken', async () => {
    await open([{ ...FBC, sample: sample() }, SUGAR])
    expect(screen.getByRole('button', { name: 'Print label' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Go on to the test' })).toBeNull()
  })

  it('keeps asking for the tests left for later, with nothing ticked again', async () => {
    await open([FBC, SUGAR])
    tick(...CHECKS, 'Fasting blood sugar')
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }, SUGAR]))
    await click('Drawn and received')
    expect(screen.getByRole('heading', { level: 1, name: 'Take the sample' })).toBeTruthy()
    expect(CHECKS.map(name => box(name).checked)).toEqual([false, false])
    expect(screen.getByRole('group', { name: GREY })).toBeTruthy()
    expect(screen.queryByRole('group', { name: PURPLE })).toBeNull()
    tick(...CHECKS)
    await click('Drawn and received')
    expect(sent(1)[2].samples.map(({ workItemId }) => workItemId)).toEqual(['w-3'])
    expect(sent(1)[3]).not.toBe(sent(0)[3])
  })

  it('shows what was taken when the page is opened again', async () => {
    await open([{ ...FBC, sample: sample({ drawnBy: 'Nurse Example' }) }, SUGAR])
    expect(screen.getByText(`${PURPLE} · drawn 1 Jan 2027, 09:30 by Nurse Example`)).toBeTruthy()
    expect(screen.queryByRole('group', { name: PURPLE })).toBeNull()
  })

  it('says who to call for a new sample, and that nothing more is to pay', async () => {
    const again = { ...FBC, takeAgain: true, sample: sample() }
    await open([again], { details: { phone: null, secondContact: { name: 'Uche Example', phone: '+2348061230000' } }, title: 'Take the sample' })
    expect(screen.getByText(/the last sample can’t be used/).textContent).toContain('The new one costs nothing extra. If they have gone home, call them: Uche Example, 0806 123 0000.')
    // The old sample is no label to print.
    expect(screen.queryByRole('heading', { name: 'Taken' })).toBeNull()
    tick(...CHECKS)
    await click('Drawn and received')
    expect(sent()[2].samples).toEqual([{ workItemId: 'w-1', specimenType: null, tube: null }])
  })
})

describe('a sample that is refused, or whose answer is lost', () => {
  it('asks for the kind of sample, of the tests the server names', async () => {
    await open([FBC, { ...SUGAR, testName: 'Widal test', tube: null }])
    api.takeLabWalkInSamples.mockRejectedValueOnce(refusal(422, 'SPECIMEN_TYPE_NEEDED', { details: [{ field: 'samples', messages: ['w-3'] }] }))
    tick(...CHECKS)
    await click('Drawn and received')
    expect(wrong()).toEqual(['lab-take-kind-w-3', 'Type the kind of sample.'])
    expect(screen.queryByLabelText('Kind of sample for Full blood count')).toBeNull()
    await click('Drawn and received')
    expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
    type('Kind of sample for Widal test', 'Blood')
    await click('Drawn and received')
    expect(sent(1)[2].samples.map(({ specimenType }) => specimenType)).toEqual([null, 'Blood'])
  })

  it.each([
    ['future', 'taken', 'This time hasn’t come yet. Check it, and the date and time of this device.'],
    ['too_old', 'taken', 'More than 7 days ago.'],
    [undefined, 'taken', 'The time of this sample can’t be right. Check it, and the date and time of this device.'],
  ])('says which rule the time broke (%s), at the time', async (rule, where, words) => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(refusal(422, 'SAMPLE_TIME_NOT_ALLOWED', { rule }))
    tick(...CHECKS)
    await click('Drawn and received')
    expect(wrong()).toEqual([`lab-take-${where}`, words])
  })

  it('names the test a colleague has taken meanwhile, and reads the request and the list again', async () => {
    await open([FBC, SUGAR])
    api.takeLabWalkInSamples.mockRejectedValueOnce(refusal(409, 'SAMPLE_ALREADY_TAKEN', { details: [{ field: 'workItemIds', messages: ['w-3'] }] }))
    const [reads, lists] = [api.labWalkInRequest.mock.calls.length, api.labWorkItems.mock.calls.length]
    tick(...CHECKS)
    await click('Drawn and received')
    expect(screen.getByText('This sample was taken already. Can’t it be used? Press Sample no good. Fasting blood sugar.')).toBeTruthy()
    expect([api.labWalkInRequest.mock.calls.length, api.labWorkItems.mock.calls.length]).toEqual([reads + 1, lists + 1])
  })

  it('goes to the labels when a colleague has taken all of it', async () => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(refusal(409, 'SAMPLE_ALREADY_TAKEN', { details: [{ field: 'workItemIds', messages: ['w-1'] }] }))
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }]))
    tick(...CHECKS)
    await click('Drawn and received')
    expect(await screen.findByText(/^This sample was taken already/)).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Print label' })))
  })

  it('sends the same press again as it went, with its key, when the answer is lost', async () => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
    tick(...CHECKS)
    await click('Drawn and received')
    expect(screen.getByText('We don’t know yet if this was saved. Press the same button again: it can’t be saved twice.')).toBeTruthy()
    vi.setSystemTime(NOW + 5 * 60_000)
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample({ collectedAt: '2027-01-01T09:00:00.000Z' }) }]))
    await click('Drawn and received')
    expect(sent(1)).toEqual(sent(0))
    expect(await screen.findByRole('heading', { level: 1, name: 'Sample taken' })).toBeTruthy()
    expect(screen.queryByText(/^We don’t know yet/)).toBeNull()
  })

  it.each([
    ['an answer', () => answer('Are they fasting?', 'Yes'), { fasting: 'yes' }],
    ['the time', () => type(/^When it was taken/, '2027-01-01T09:30'), { collectedAt: '2027-01-01T08:30:00.000Z' }],
  ])('is a new press when something else is sent: %s', async (_what, change, body) => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
    tick(...CHECKS)
    await click('Drawn and received')
    change()
    await click('Drawn and received')
    expect(sent(1)[3]).not.toBe(sent(0)[3])
    expect(sent(1)[2]).toMatchObject(body)
  })

  it('finds by itself that it was saved, and asks for no second press', async () => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
    // The server's clock, not this device's.
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample({ collectedAt: '2027-01-01T08:04:00.000Z' }) }]))
    tick(...CHECKS)
    const lists = api.labWorkItems.mock.calls.length
    await click('Drawn and received')
    expect(await screen.findByText('Drawn and received. Print the labels now, beside the patient.')).toBeTruthy()
    expect(screen.getByText(/09:04/)).toBeTruthy()
    expect(api.labWorkItems.mock.calls.length).toBe(lists + 1)
    expect(screen.queryByText(/taken already/)).toBeNull()
    expect(screen.queryByText(/^We don’t know yet/)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Print label' }))
    // The same press again tells it from a colleague's.
    expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(2)
    expect(sent(1)).toEqual(sent(0))
  })

  it('can be pressed again where that answer is lost too', async () => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost())
    api.labWalkInRequest.mockResolvedValueOnce(walkInRequest({}, [{ ...FBC, sample: sample() }]))
    tick(...CHECKS)
    await click('Drawn and received')
    expect(screen.getByText(/^We don’t know yet/)).toBeTruthy()
    await click('Drawn and received')
    expect(await screen.findByText('Drawn and received. Print the labels now, beside the patient.')).toBeTruthy()
    expect([sent(1), sent(2)]).toEqual([sent(0), sent(0)])
  })
})

describe('a refusal, where the person is looking', () => {
  const shown = vi.fn()
  beforeEach(() => { shown.mockClear(); Object.assign(Element.prototype, { scrollIntoView(this: Element) { shown(this.textContent) } }) })
  afterEach(() => { Reflect.deleteProperty(Element.prototype, 'scrollIntoView') })

  it('brings what is said into view each time, and leaves the focus on the button', async () => {
    api.takeLabWalkInSamples.mockRejectedValue(lost())
    await open()
    tick(...CHECKS)
    await click('Drawn and received')
    const words = 'Error: We don’t know yet if this was saved. Press the same button again: it can’t be saved twice.'
    expect(shown.mock.calls).toEqual([[words]])
    await click('Drawn and received')
    expect(shown.mock.calls).toEqual([[words], [words]])
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Drawn and received' }))
  })

  it('says at the time when it was taken that this device’s clock may be wrong, where no time was typed', async () => {
    api.takeLabWalkInSamples.mockRejectedValue(refusal(422, 'SAMPLE_TIME_NOT_ALLOWED', { rule: 'before_collected' }))
    await open()
    tick(...CHECKS)
    await click('Drawn and received')
    expect(wrong()).toEqual(['lab-take-taken', 'The time of this sample can’t be right. Check it, and the date and time of this device.'])
  })

  it('says at the time when it was received that it is before it was drawn, where both were typed', async () => {
    api.takeLabWalkInSamples.mockRejectedValue(refusal(422, 'SAMPLE_TIME_NOT_ALLOWED', { rule: 'before_collected' }))
    await open()
    tick(...CHECKS)
    type(/^When it was taken/, '2027-01-01T09:00')
    await click('Drawn and received')
    expect(wrong()).toEqual(['lab-take-receivedAt', 'Received before it was drawn?'])
  })

  it('keeps asking for the kind of sample of each test it was asked for before', async () => {
    const widal = walkInTest('w-4', { testName: 'Widal test', tube: null }), culture = walkInTest('w-5', { testName: 'Culture', tube: null })
    api.takeLabWalkInSamples.mockRejectedValueOnce(refusal(422, 'SPECIMEN_TYPE_NEEDED', { details: [{ field: 'tests', messages: ['w-4'] }] }))
      .mockRejectedValueOnce(refusal(422, 'SPECIMEN_TYPE_NEEDED', { details: [{ field: 'tests', messages: ['w-5'] }] }))
    await open([widal, culture])
    tick(...CHECKS, 'Culture')
    await click('Drawn and received')
    type('Kind of sample for Widal test', 'Blood')
    tick('Culture')
    await click('Drawn and received')
    type('Kind of sample for Culture', 'Urine')
    await click('Drawn and received')
    expect(sent(2)[2].samples.map(({ specimenType }) => specimenType)).toEqual(['Blood', 'Urine'])
  })
})

describe('on a slow or broken connection', () => {
  const SAVED = new Date(NOW).toISOString()
  const broken = () => api.labWalkInRequest.mockRejectedValue(refusal(503, 'SERVICE_UNAVAILABLE'))
  /** The next read of the request answers only when it is told to. */
  function slow() {
    let land: (value: unknown) => void = () => undefined
    api.labWalkInRequest.mockReturnValueOnce(new Promise(resolve => { land = resolve }))
    return (...tests: WalkInRequestTest[]) => act(async () => { land(walkInRequest({}, tests)) })
  }
  const notAsked = () => [screen.getByRole('heading', { level: 1 }).textContent, screen.queryByRole('button', { name: /^Drawn/ }), screen.queryByText('A new sample is needed')]

  it('never asks again for a sample saved by the second press, when the first was being looked up', async () => {
    await open()
    tick(...CHECKS)
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
    const looked = slow()
    await click('Drawn and received')
    let saved: (value: unknown) => void = () => undefined
    api.takeLabWalkInSamples.mockReturnValueOnce(new Promise(resolve => { saved = resolve }))
    await click('Drawn and received')
    await looked(FBC)
    broken()
    await act(async () => { saved(taken(FBC)) })
    expect(await screen.findByText('Couldn’t load this request')).toBeTruthy()
    expect(notAsked()).toEqual(['Sample taken', null, null])
    expect(screen.getByRole('button', { name: 'Print label' })).toBeTruthy()
  })

  it('never asks again for the second tube, when the read after the first lands while it is saved', async () => {
    await open([FBC, SUGAR])
    tick(...CHECKS, 'Fasting blood sugar')
    const first = slow()
    await click('Drawn and received')
    tick(...CHECKS)
    let saved: (value: unknown) => void = () => undefined
    api.takeLabWalkInSamples.mockReturnValueOnce(new Promise(resolve => { saved = resolve }))
    await click('Drawn and received')
    await first({ ...FBC, sample: sample({ collectedAt: SAVED }) }, SUGAR)
    broken()
    await act(async () => { saved(taken(SUGAR)) })
    expect(await screen.findByText('Couldn’t load this request')).toBeTruthy()
    expect(notAsked()).toEqual(['Sample taken', null, null])
    expect(screen.getByRole('button', { name: 'Print labels' })).toBeTruthy()
  })

  it('keeps a sample it found by itself, when an older read lands after it', async () => {
    await open([FBC, SUGAR])
    tick(...CHECKS, 'Fasting blood sugar')
    const first = slow()
    await click('Drawn and received')
    tick(...CHECKS)
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
    const blood = { ...FBC, sample: sample({ collectedAt: SAVED }) }
    api.labWalkInRequest.mockResolvedValueOnce(walkInRequest({}, [blood, { ...SUGAR, sample: sample({ collectedAt: SAVED }) }]))
    broken()
    await click('Drawn and received')
    expect(await screen.findByText('Drawn and received. Print the labels now, beside the patient.')).toBeTruthy()
    await first(blood, SUGAR)
    expect(notAsked()).toEqual(['Sample taken', null, null])
  })

  it('offers no label of a sample that was just marked, when an older read lands first', async () => {
    await open()
    tick(...CHECKS)
    const first = slow()
    await click('Drawn and received')
    await click('Sample no good: Full blood count')
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('radio', { name: 'Clotted' }))
    let marked: (value: unknown) => void = () => undefined
    api.labWalkInSampleNoGood.mockReturnValueOnce(new Promise(resolve => { marked = resolve }))
    await click('Mark as no good', screen.getByRole('dialog'))
    await first({ ...FBC, sample: sample({ collectedAt: SAVED }) })
    broken()
    await act(async () => { marked({ takeAgain: ['w-1'], sameTube: [], swapQuestion: false }) })
    expect(await screen.findByText('Marked as no good. A new sample is needed.')).toBeTruthy()
    expect(screen.getByText('A new sample is needed')).toBeTruthy()
    for (const name of ['Print label', 'Go on to the test']) expect(screen.queryByRole('button', { name }), name).toBeNull()
  })

  it('keeps the sheet open when the request is read again with the same time written in another way', async () => {
    await open()
    tick(...CHECKS)
    const first = slow()
    await click('Drawn and received')
    await click('Sample no good: Full blood count')
    await first({ ...FBC, sample: sample({ collectedAt: '2027-01-01T10:00:00+01:00' }) })
    expect(screen.getByRole('dialog', { name: 'Sample no good' })).toBeTruthy()
  })
})

describe('what a colleague did meanwhile', () => {
  it('asks for a new sample of one taken here, once the request says that it is no good', async () => {
    await open([FBC, SUGAR])
    tick(...CHECKS, 'Fasting blood sugar')
    const blood = { ...FBC, sample: sample({ collectedAt: new Date(NOW).toISOString() }) }
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [blood, SUGAR]))
    await click('Drawn and received')
    await waitFor(() => expect(api.labWalkInRequest).toHaveBeenCalledTimes(2))
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...blood, takeAgain: true }, { ...SUGAR, sample: sample({ collectedAt: new Date(NOW).toISOString() }) }]))
    tick(...CHECKS)
    await click('Drawn and received')
    expect(await screen.findByText('A new sample is needed')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Take the sample' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sample no good: Fasting blood sugar' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Sample no good: .*Full blood count/ })).toBeNull()
  })
})

describe('a lost answer, and a sample that is there', () => {
  it('doesn’t take a colleague’s sample for the one that was sent', async () => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(409, 'SAMPLE_ALREADY_TAKEN', { details: [{ field: 'tests', messages: ['w-1'] }] }))
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample({ collectedAt: '2027-01-01T09:00:00.000Z' }) }]))
    tick(...CHECKS)
    await click('Drawn and received')
    expect(await screen.findByText('This sample was taken already. Can’t it be used? Press Sample no good. Full blood count.')).toBeTruthy()
    expect(screen.queryByText(/^Drawn and received\./)).toBeNull()
    expect(screen.queryByText(/^We don’t know yet/)).toBeNull()
  })

  describe.each([['too many tries', 429, 'RATE_LIMITED'], ['signed out', 401, 'UNAUTHORIZED'], ['no access', 403, 'WALK_IN_ACCESS_DENIED']])('and then an answer that says nothing of it: %s', (_what, status, code) => {
    it('goes as the same press all the same', async () => {
      await open()
      api.takeLabWalkInSamples.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(status, code))
      api.labWalkInRequest.mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost())
      tick(...CHECKS)
      await click('Drawn and received'); await click('Drawn and received')
      expect(screen.getByText(/^We don’t know yet if this was saved\. .+ Press the same button again: it can’t be saved twice\.$/)).toBeTruthy()
      api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }]))
      await click('Drawn and received')
      expect(await screen.findByText('Drawn and received. Print the labels now, beside the patient.')).toBeTruthy()
      expect([sent(1), sent(2)]).toEqual([sent(0), sent(0)])
    })
    it('leaves the button there where the page asked by itself', async () => {
      await open()
      api.takeLabWalkInSamples.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(status, code))
      api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }]))
      tick(...CHECKS)
      await click('Drawn and received')
      expect(screen.getByText(/^We don’t know yet if this was saved/)).toBeTruthy()
      await click('Drawn and received')
      expect(await screen.findByText('Drawn and received. Print the labels now, beside the patient.')).toBeTruthy()
      expect(sent(2)).toEqual(sent(0))
    })
  })

  describe('pressed again much later', () => {
    const lateAgain = async () => {
      await open()
      api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
      tick(...CHECKS)
      await click('Drawn and received')
      vi.setSystemTime(NOW + 40 * 60_000)
    }
    it('asks when it was taken, where it wasn’t saved', async () => {
      await lateAgain()
      await click('Drawn and received')
      expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
      expect(wrong()).toEqual(['lab-take-taken', 'You pressed this at 10:00, and it wasn’t saved. Type when it was taken.'])
      expect(screen.queryByText(/^We don’t know yet/)).toBeNull()
      type(/^When it was taken/, '2027-01-01T09:58'); type(/^When it was received/, '2027-01-01T10:00')
      await click('Drawn and received')
      expect([sent(1)[2].collectedAt, sent(1)[2].receivedAt]).toEqual(['2027-01-01T08:58:00.000Z', '2027-01-01T09:00:00.000Z'])
      expect(sent(1)[3]).not.toBe(sent(0)[3])
    })
    it('asks each time until it is typed, also where something else was filled in since', async () => {
      await lateAgain()
      await click('Drawn and received'); await click('Drawn and received')
      type(/^Medicines they take/, 'Iron tablets')
      await click('Drawn and received')
      expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
      expect(wrong()).toEqual(['lab-take-taken', 'You pressed this at 10:00, and it wasn’t saved. Type when it was taken.'])
    })
    it('asks when it was received, where only that was left as now', async () => {
      await open()
      api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
      tick(...CHECKS); type(/^When it was taken/, '2027-01-01T09:30')
      await click('Drawn and received')
      vi.setSystemTime(NOW + 40 * 60_000)
      await click('Drawn and received')
      expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
      expect(wrong()).toEqual(['lab-take-receivedAt', 'You pressed this at 10:00, and it wasn’t saved. Type when it was received.'])
    })
    describe('once it was saved after all, and a colleague marked it as no good', () => {
      const noGood = async () => {
        await open()
        api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
        api.labWalkInRequest.mockRejectedValueOnce(lost())
        tick(...CHECKS)
        await click('Drawn and received')
        vi.setSystemTime(NOW + 40 * 60_000)
        api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample(), takeAgain: true }]))
      }
      it('goes as it went, and never says that it wasn’t saved', async () => {
        await noGood()
        await click('Drawn and received')
        expect(sent(1)).toEqual(sent(0))
        expect(document.body.textContent).not.toMatch(/it wasn’t saved/)
        expect(await screen.findByText('A new sample is needed')).toBeTruthy()
      })
      it('makes no second sample of it where something else was filled in since', async () => {
        await noGood()
        type(/^Medicines they take/, 'Iron tablets')
        await click('Drawn and received')
        expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
        expect(await screen.findByText('A sample was saved after you pressed this at 10:00. Look at it before you take another.')).toBeTruthy()
        expect(screen.getAllByRole<HTMLInputElement>('checkbox').filter(box => box.checked && CHECKS.some(check => check === box.labels![0]!.textContent))).toEqual([])
        // Looked at, and drawn anew with the same ticks: that is another sample.
        tick(...CHECKS)
        await click('Drawn and received')
        expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(2)
        expect(sent(1)[3]).not.toBe(sent(0)[3])
      })
      it('makes none a minute later either', async () => {
        await noGood()
        vi.setSystemTime(NOW + 60_000)
        type(/^Medicines they take/, 'Iron tablets')
        await click('Drawn and received')
        expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
        expect(await screen.findByText('A sample was saved after you pressed this at 10:00. Look at it before you take another.')).toBeTruthy()
      })
      it('goes as it went at once, where that was one of two', async () => {
        await open([FBC, MALARIA])
        api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
        api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }, { ...MALARIA, sample: sample(), takeAgain: true }]))
        tick(...CHECKS)
        await click('Drawn and received')
        expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(2)
        expect(sent(1)).toEqual(sent(0))
        expect(screen.queryByText(/Press the same button again/)).toBeNull()
      })
    })
    it('says of no test that it was pressed where only another was', async () => {
      await open([FBC, SUGAR])
      api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
      tick(...CHECKS, 'Fasting blood sugar')
      await click('Drawn and received')
      expect(sent(0)[2].samples.map(({ workItemId }) => workItemId)).toEqual(['w-1'])
      // A colleague took that one since.
      api.takeLabWalkInSamples.mockRejectedValueOnce(refusal(409, 'SAMPLE_ALREADY_TAKEN', { details: [{ field: 'workItemIds', messages: ['w-1'] }] }))
      api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }, SUGAR]))
      await click('Drawn and received')
      vi.setSystemTime(NOW + 40 * 60_000)
      for (const name of CHECKS) if (!box(name).checked) tick(name)
      await click('Drawn and received')
      expect(wrong()[0]).toBe('lab-take-tests')
      tick('Fasting blood sugar')
      await click('Drawn and received')
      expect(sent(2)[2].samples.map(({ workItemId }) => workItemId)).toEqual(['w-3'])
    })
    it('sends nothing while it can’t be read whether it was saved', async () => {
      await lateAgain()
      api.labWalkInRequest.mockRejectedValueOnce(lost())
      await click('Drawn and received')
      expect(api.takeLabWalkInSamples).toHaveBeenCalledTimes(1)
      expect(screen.getByText(/^We don’t know yet/)).toBeTruthy()
    })
    it('goes as it went where it was saved after all', async () => {
      await lateAgain()
      api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }]))
      await click('Drawn and received')
      expect(sent(1)).toEqual(sent(0))
      expect(await screen.findByText('Drawn and received. Print the labels now, beside the patient.')).toBeTruthy()
    })
    it('goes as it went where its time was typed', async () => {
      await open()
      api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
      tick(...CHECKS); type(/^When it was taken/, '2027-01-01T09:30'); type(/^When it was received/, '2027-01-01T09:40')
      await click('Drawn and received')
      vi.setSystemTime(NOW + 40 * 60_000)
      await click('Drawn and received')
      expect(sent(1)).toEqual(sent(0))
    })
  })

  it('asks for no labels of one that a colleague marked as no good since', async () => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
    api.labWalkInRequest.mockRejectedValueOnce(lost())
    tick(...CHECKS)
    await click('Drawn and received')
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample(), takeAgain: true }]))
    await click('Drawn and received')
    expect(await screen.findByText('A new sample is needed')).toBeTruthy()
    expect(screen.queryByText(/Print the labels now/)).toBeNull()
  })

  it.each([['at once', 0], ['much later', 40 * 60_000]])('says that the test was ended meanwhile, %s', async (_when, wait) => {
    await open()
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(409, 'WORK_ENDED'))
    if (wait) api.labWalkInRequest.mockRejectedValueOnce(lost())
    tick(...CHECKS)
    const ended = () => api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, ended: 'cancelled' }]))
    if (!wait) ended()
    await click('Drawn and received')
    if (wait) { ended(); vi.setSystemTime(NOW + wait); await click('Drawn and received') }
    expect(sent(1)).toEqual(sent(0))
    expect(await screen.findByText('This test was cancelled or ended.')).toBeTruthy()
    expect(screen.queryByText(/Press the same button again|it wasn’t saved/)).toBeNull()
  })

  it('shows none as taken that was marked as no good before the page looked', async () => {
    await open([FBC, MALARIA])
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
    api.labWalkInRequest.mockResolvedValueOnce(walkInRequest({}, [{ ...FBC, sample: sample() }, { ...MALARIA, sample: sample(), takeAgain: true }])).mockRejectedValue(lost())
    tick(...CHECKS)
    await click('Drawn and received')
    expect(await screen.findByText('A new sample is needed')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Sample no good: .*Malaria/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Sample no good: Full blood count' })).toBeTruthy()
  })

  it('keeps the form, as it was filled, while one of those sent still waits', async () => {
    await open([FBC, SUGAR])
    api.takeLabWalkInSamples.mockRejectedValueOnce(lost())
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample({ collectedAt: '2027-01-01T09:00:00.000Z' }) }, SUGAR]))
    tick(...CHECKS)
    await click('Drawn and received')
    expect(screen.getByText(/^We don’t know yet/)).toBeTruthy()
    expect(CHECKS.map(name => box(name).checked)).toEqual([true, true])
  })
})

describe('Sample no good', () => {
  const IN = [{ ...FBC, sample: sample() }, { ...MALARIA, sample: sample() }, SUGAR]
  const sheet = (name = 'Sample no good') => screen.findByRole('dialog', { name })
  const why = async (reason: string) => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('radio', { name: reason })) }
  const marked = (call = 0) => api.labWalkInSampleNoGood.mock.calls[call] as [string, string, unknown, string]
  beforeEach(() => { api.labWalkInSampleNoGood.mockResolvedValue({ takeAgain: [], sameTube: [], swapQuestion: false }) })

  it('asks why and for which tests of the tube, then shows that a new one is needed', async () => {
    await open(IN)
    await click('Sample no good: Full blood count, Malaria parasite test')
    await click('Mark as no good', await sheet())
    expect(wrong()[1]).toBe('Choose why it can’t be used.')
    await why('Clotted')
    fireEvent.click(within(await sheet()).getByRole('checkbox', { name: 'Malaria parasite test' }))
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...IN[0]!, takeAgain: true }, IN[1]!, SUGAR]))
    await click('Mark as no good', await sheet())
    expect(marked().slice(0, 3)).toEqual([DEMO_LABORATORY_ID, 'lr-1', { workItemIds: ['w-1'], reason: 'clotted', note: null }])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('A new sample is needed')).toBeTruthy()
    expect(document.activeElement?.id).toBe('lab-record-title')
    expect(screen.getByRole('checkbox', { name: 'Full blood count' })).toBeTruthy()
  })

  it('asks for a new sample also of one taken here a moment ago, and reads the work list again', async () => {
    await open()
    tick(...CHECKS)
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample({ collectedAt: '2027-01-01T09:00:00.000Z' }) }]))
    await click('Drawn and received')
    await click('Sample no good: Full blood count')
    await why('Clotted')
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, takeAgain: true, sample: sample({ collectedAt: '2027-01-01T09:00:00.000Z' }) }]))
    const lists = api.labWorkItems.mock.calls.length
    await click('Mark as no good', await sheet())
    expect(await screen.findByText('A new sample is needed')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Take the sample' })).toBeTruthy()
    expect(api.labWorkItems.mock.calls.length).toBe(lists + 1)
  })

  it('says at once that it is marked, before the request is read again, and no more that it was taken already', async () => {
    api.takeLabWalkInSamples.mockRejectedValueOnce(refusal(409, 'SAMPLE_ALREADY_TAKEN', { details: [{ field: 'tests', messages: ['w-1'] }] }))
    await open()
    tick(...CHECKS)
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }]))
    await click('Drawn and received')
    expect(await screen.findByText(/^This sample was taken already/)).toBeTruthy()
    await click('Sample no good: Full blood count')
    await why('Clotted')
    api.labWalkInRequest.mockReturnValue(new Promise(() => undefined))
    await click('Mark as no good', await sheet())
    expect(screen.getByText('Marked as no good. A new sample is needed.').closest('[role=status]')).toBeTruthy()
    expect([document.activeElement?.id, document.activeElement?.textContent]).toEqual(['lab-record-title', 'Take the sample'])
    for (const name of ['Print label', 'Go on to the test', /^Sample no good/]) expect(screen.queryByRole('button', { name }), String(name)).toBeNull()
    expect(screen.queryByText(/^This sample was taken already/)).toBeNull()
  })

  it.each([
    ['the answer was lost', () => lost()],
    ['a colleague had marked it', () => refusal(409, 'SAMPLE_NOT_TAKEN')],
  ])('looks up what is true when the sheet is closed after %s', async (_what, error) => {
    api.labWalkInSampleNoGood.mockRejectedValueOnce(error())
    await open([{ ...FBC, sample: sample() }], { title: 'Sample taken' })
    await click(/^Sample no good/)
    await why('Clotted')
    await click('Mark as no good', await sheet())
    // The button was shut while it saved: the words have the focus.
    expect(document.activeElement?.textContent).toMatch(/^Error: /)
    api.labWalkInRequest.mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample(), takeAgain: true }]))
    const lists = api.labWorkItems.mock.calls.length
    await click('Cancel', await sheet())
    expect(await screen.findByText('A new sample is needed')).toBeTruthy()
    expect(screen.queryByText('Marked as no good. A new sample is needed.')).toBeNull()
    expect(document.activeElement?.id).toBe('lab-record-title')
    expect(api.labWorkItems.mock.calls.length).toBe(lists + 1)
  })

  it('reads nothing again when it is closed with nothing sent', async () => {
    await open(IN)
    const reads = api.labWalkInRequest.mock.calls.length
    await click(/^Sample no good/)
    await click('Cancel', await sheet())
    expect(api.labWalkInRequest.mock.calls.length).toBe(reads)
  })

  it('sends no words typed for a reason that was changed', async () => {
    await open(IN)
    await click(/^Sample no good/)
    await why('Something else')
    type('What is wrong with it?', 'No label on it')
    await why('Too old')
    await click('Mark as no good', await sheet())
    expect(marked()[2]).toMatchObject({ reason: 'too_old', note: null })
  })

  it('wants words for "Something else", and at least one test', async () => {
    await open(IN)
    await click(/^Sample no good/)
    await why('Something else')
    await click('Mark as no good', await sheet())
    expect(wrong()[1]).toBe('Say what is wrong with it.')
    type('What is wrong with it?', ' No  label on it ')
    for (const name of ['Full blood count', 'Malaria parasite test']) fireEvent.click(within(await sheet()).getByRole('checkbox', { name }))
    await click('Mark as no good', await sheet())
    expect(wrong()[1]).toBe('Tick at least one test.')
    fireEvent.click(within(await sheet()).getByRole('checkbox', { name: 'Full blood count' }))
    await click('Mark as no good', await sheet())
    expect(marked()[2]).toEqual({ workItemIds: ['w-1'], reason: 'other', note: 'No label on it' })
  })

  it('asks about the other tests of the same tube, with none ticked, and saves those for the same reason', async () => {
    api.labWalkInSampleNoGood.mockResolvedValueOnce({ takeAgain: ['w-1'], sameTube: ['w-2'], swapQuestion: false })
    await open(IN)
    await click(/^Sample no good/)
    await why('Too little')
    fireEvent.click(within(await sheet()).getByRole('checkbox', { name: 'Malaria parasite test' }))
    await click('Mark as no good', await sheet())
    const next = await sheet('These too?')
    const other = within(next).getByRole<HTMLInputElement>('checkbox', { name: 'Malaria parasite test' })
    expect([document.activeElement === other, other.checked]).toEqual([true, false])
    fireEvent.click(other)
    const reads = api.labWalkInRequest.mock.calls.length
    await click('Mark as no good', next)
    expect(marked(1)[2]).toEqual({ workItemIds: ['w-2'], reason: 'too_little', note: null })
    expect(marked(1)[3]).not.toBe(marked(0)[3])
    await waitFor(() => expect(api.labWalkInRequest.mock.calls.length).toBe(reads + 1))
  })

  it.each([['at once', []], ['also where the other tests of the tube are left alone', ['w-2']]])('goes on to whose sample it is where it may be someone else’s, %s', async (_when, sameTube) => {
    as([...ALL, 'lab.walk-in.create'])
    api.labWalkInSampleNoGood.mockResolvedValueOnce({ takeAgain: ['w-1'], sameTube, swapQuestion: true })
    await open(IN)
    await click(/^Sample no good/)
    await why('It may be someone else’s')
    await click('Mark as no good', await sheet())
    if (sameTube.length > 0) { expect(where()).toBe('/provider/laboratory/work/w-1'); await click('Cancel', await sheet('These too?')) }
    expect([where(), from()]).toEqual([WHOSE, TEST_PAGE])
  })

  it('stays for who can’t settle whose sample it is, and says that it is marked', async () => {
    api.labWalkInSampleNoGood.mockResolvedValueOnce({ takeAgain: ['w-1'], sameTube: [], swapQuestion: true })
    await open(IN)
    await click(/^Sample no good/); await why('It may be someone else’s'); await click('Mark as no good', await sheet())
    expect([where(), document.body.textContent?.includes('Marked as no good. A new sample is needed.')]).toEqual(['/provider/laboratory/work/w-1', true])
  })

  it('has saved the first also when the second question is closed', async () => {
    api.labWalkInSampleNoGood.mockResolvedValueOnce({ takeAgain: ['w-1'], sameTube: ['w-2'], swapQuestion: false })
    await open(IN)
    await click(/^Sample no good/)
    await why('Too little')
    await click('Mark as no good', await sheet())
    const reads = api.labWalkInRequest.mock.calls.length
    await click('Cancel', await sheet('These too?'))
    await waitFor(() => expect(api.labWalkInRequest.mock.calls.length).toBe(reads + 1))
    expect(api.labWalkInSampleNoGood).toHaveBeenCalledTimes(1)
  })

  it('saves it once when the answer is lost and it is pressed again', async () => {
    api.labWalkInSampleNoGood.mockRejectedValueOnce(lost())
    await open(IN)
    await click(/^Sample no good/)
    await why('Leaked or broken')
    await click('Mark as no good', await sheet())
    expect(within(await sheet()).getByText('We don’t know yet if this was saved. Press the button again: it can’t be saved twice.')).toBeTruthy()
    await click('Mark as no good', await sheet())
    expect(marked(1)).toEqual(marked(0))
  })

  it('says why not, once a result is saved', async () => {
    api.labWalkInSampleNoGood.mockRejectedValueOnce(refusal(409, 'RESULT_ENTERED'))
    await open(IN)
    await click(/^Sample no good/)
    await why('Too old')
    await click('Mark as no good', await sheet())
    expect(within(await sheet()).getByText('A result is saved. Correct it, or withdraw it first.')).toBeTruthy()
  })

  it.each([
    ['the role may not', ALL.filter(name => name !== 'lab.specimen.reject'), IN],
    ['a result is there', ALL, [{ ...FBC, sample: sample(), resultId: 'result-1' }, SUGAR]],
  ])('isn’t offered where %s', async (_what, permissions, tests) => {
    as(permissions)
    await open(tests)
    expect(screen.getByRole('heading', { name: 'Taken' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Sample no good/ })).toBeNull()
  })
})

describe('the same request while it is tested', () => {
  const SPECIMEN = { id: 'specimen-1', accessionId: 'acc-1', specimenIdentifier: 'SPC-1', specimenType: 'Blood', status: 'received', version: 2, collectedAt: '2027-01-01T08:30:00.000Z' }
  async function testing(details: Parameters<typeof walkInRequest>[0] = {}, row: Partial<WalkInRow> = {}, more: readonly WalkInRequestTest[] = []) {
    list(item('w-1', 'Full blood count', row, { accessionId: 'acc-1', accessionNumber: 'ACC-1', specimenStatuses: ['collected'], executionStatuses: [] }))
    api.labAccession.mockResolvedValue({ id: 'acc-1', accessionNumber: 'ACC-1', workItemId: 'w-1', status: 'open', specimens: [{ ...SPECIMEN, status: 'collected' }] })
    api.labWalkInRequest.mockResolvedValue(walkInRequest(details, [{ ...FBC, sample: sample() }, ...more]))
    render('/provider/laboratory/work/w-1')
    await screen.findByRole('heading', { level: 1, name: 'Full blood count' })
    await screen.findByText('0803 123 4567')
  }

  it('shows their number and the adult with a child, which the list doesn’t carry', async () => {
    await testing({ guardian: { name: 'Kemi Example', relation: 'mother' } })
    expect(screen.getByText('Kemi Example (mother)')).toBeTruthy()
  })

  it('marks the sample as no good in its own way, never by Reject', async () => {
    await testing()
    expect(await screen.findByRole('button', { name: 'Sample no good: Full blood count' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /reject/i })).toBeNull()
  })

  it('leads to whose sample it is, and goes there once the sample is marked for that', async () => {
    session.facility = fakeFacility([...ALL, 'lab.walk-in.create'])
    await testing({}, { swap: 'asked' })
    expect(screen.getByRole('link', { name: 'Whose sample is it?' }).closest('[data-intent]')!.textContent).toContain('The sample may be someone else’s.')
    api.labWalkInSampleNoGood.mockResolvedValueOnce({ takeAgain: ['w-1'], sameTube: [], swapQuestion: true })
    await click('Sample no good: Full blood count')
    fireEvent.click(screen.getByRole('radio', { name: 'It may be someone else’s' }))
    const lists = api.labWorkItems.mock.calls.length
    await click('Mark as no good', screen.getByRole('dialog'))
    expect([where(), from(), api.labWorkItems.mock.calls.length]).toEqual([WHOSE, TEST_PAGE, lists + 1])
  })

  it('stays on the test for who can’t settle whose sample it is', async () => {
    await testing()
    api.labWalkInSampleNoGood.mockResolvedValueOnce({ takeAgain: ['w-1'], sameTube: [], swapQuestion: true })
    await click('Sample no good: Full blood count')
    fireEvent.click(screen.getByRole('radio', { name: 'It may be someone else’s' }))
    await click('Mark as no good', screen.getByRole('dialog'))
    expect([where(), document.body.textContent?.includes('Marked as no good. A new sample is needed.')]).toEqual(['/provider/laboratory/work/w-1', true])
  })

  it('prints a label that names every test in its tube', async () => {
    vi.spyOn(window, 'print').mockImplementation(() => undefined)
    await testing({}, {}, [{ ...MALARIA, sample: sample() }, { ...MALARIA, workItemId: 'w-6', testName: 'Sickling test', sample: sample(), ended: {} }, { ...SUGAR, sample: sample() }])
    await click('Print label')
    await waitFor(() => expect(document.body.textContent).toContain('Full blood count, Malaria parasite test'))
    expect(document.body.textContent).not.toMatch(/Malaria parasite test, Sickling test/)
  })

  it('names an ended test on no other test’s label, and no other test on its own', () => {
    const ended = { ...MALARIA, sample: sample(), ended: {} }, tests = [{ ...FBC, sample: sample() }, ended]
    expect([tubeOf(tests, 'w-1').map(({ testName }) => testName), tubeOf(tests, 'w-2')]).toEqual([['Full blood count'], []])
  })

  it('prints no label before it knows what else is in the tube', async () => {
    api.labWalkInRequest.mockReset()
    list(item('w-1', 'Full blood count', {}, { accessionId: 'acc-1', accessionNumber: 'ACC-1', specimenStatuses: ['collected'], executionStatuses: [] }))
    api.labAccession.mockResolvedValue({ id: 'acc-1', accessionNumber: 'ACC-1', workItemId: 'w-1', status: 'open', specimens: [{ ...SPECIMEN, status: 'collected' }] })
    api.labWalkInRequest.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE')).mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }, { ...MALARIA, sample: sample() }]))
    render('/provider/laboratory/work/w-1')
    expect(await screen.findByText(/no label can be printed/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Print label' })).toBeNull()
    await click('Try again')
    expect(await screen.findByRole('button', { name: 'Print label' })).toBeTruthy()
  })

  it('looks at the results too when Sample no good is closed after one was saved', async () => {
    await testing()
    await click('Sample no good: Full blood count')
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('radio', { name: 'Clotted' }))
    api.labWalkInSampleNoGood.mockRejectedValueOnce(refusal(409, 'RESULT_ENTERED'))
    await click('Mark as no good', screen.getByRole('dialog'))
    const reads = api.labAccession.mock.calls.length
    await click('Cancel', screen.getByRole('dialog'))
    await waitFor(() => expect(api.labAccession.mock.calls.length).toBeGreaterThan(reads))
  })

  it('says when the number can’t be read, and reads it again', async () => {
    list(item('w-1', 'Full blood count', {}, { accessionId: 'acc-1', accessionNumber: 'ACC-1', specimenStatuses: ['received'], executionStatuses: [] }))
    api.labAccession.mockResolvedValue({ id: 'acc-1', accessionNumber: 'ACC-1', workItemId: 'w-1', status: 'open', specimens: [SPECIMEN] })
    api.labWalkInRequest.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE')).mockResolvedValue(walkInRequest({}, [{ ...FBC, sample: sample() }]))
    render('/provider/laboratory/work/w-1')
    await screen.findByText('Couldn’t load the number on the request')
    await click('Try again')
    expect(await screen.findByText('0803 123 4567')).toBeTruthy()
    expect(screen.queryByText('Couldn’t load the number on the request')).toBeNull()
  })

  it('says what its row asks for', async () => {
    await testing({}, { swap: 'asked' })
    // On the request itself, besides the card on the list behind it.
    expect(screen.getAllByText('The sample may be someone else’s.').filter(words => !words.closest('[hidden]'))).toHaveLength(1)
  })
})

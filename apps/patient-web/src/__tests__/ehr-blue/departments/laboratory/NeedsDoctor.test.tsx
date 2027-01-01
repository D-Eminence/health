import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import type { LabAccession, LabExecution, LabResult, LabResultRevision, LabWorkItem } from '../../../../staff/api'
import type { WalkInRequest, WalkInRow } from '../../../../staff/labWalkIns'
import { Laboratory } from '../../../../ehr-blue/departments/laboratory/Laboratory'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, walkInRequest, walkInRow, type FakeFacility } from '../harness'

/*
 * "Does this result need a doctor now?": asked of whoever checks a walk-in's result, and of whoever takes one back that nobody
 * had checked. Every person, value and number here is made up.
 */
const api = vi.hoisted(() => ({
  labCalls: vi.fn(() => new Promise(() => undefined)),
  labWorkItems: vi.fn(), labWalkInRequest: vi.fn(), labAccession: vi.fn(), labExecutions: vi.fn(), startLabExecution: vi.fn(), completeLabExecution: vi.fn(),
  enterLabResult: vi.fn(), correctLabResult: vi.fn(), verifyLabResult: vi.fn(), releaseLabResult: vi.fn(), withdrawLabResult: vi.fn(),
}))
const routes = vi.hoisted(() => ({ incoming: vi.fn() }))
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
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: routes }))

const QUESTION = 'Does this result need a doctor now?', CHECK = 'Verify result version', SELF_CHECK = 'Check it yourself', RELEASE = 'Release result version', WITHDRAW = 'Withdraw result'
const LAB = ['lab.work-item.read', 'lab.accession.read', 'lab.execution.read', 'lab.execution.start', 'lab.execution.complete', 'lab.result.enter',
  'lab.result.correct', 'lab.result.revise-released', 'lab.result.verify', 'lab.result.release', 'lab.result.entered-in-error']
const refusal = (status: number, code: string) => new HidApiError(status, 'not shown', { code })

const revision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({ version: 1, resultType: 'numeric', numericValue: 6.9, textValue: null, unit: 'mmol/L', referenceRange: '3.5-5.1',
  abnormalFlag: 'high', entrySource: 'manual', verificationStatus: 'unverified', releaseStatus: 'not_released', enteredAt: '2027-01-01T10:00:00.000Z', correctionReason: null, ...overrides })
const entered = (overrides: Partial<LabResult> = {}, of: Partial<LabResultRevision> = {}): LabResult => ({ id: 'result-1', executionId: 'execution-1', status: 'entered_unverified', verificationStatus: 'unverified',
  currentVersion: 1, currentReleasedVersion: null, revisions: [revision(of)], ...overrides })
const checked = () => entered({ status: 'verified_not_released', verificationStatus: 'verified' }, { verificationStatus: 'verified', releaseStatus: 'verified_not_released' })
const released = () => entered({ status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1 }, { verificationStatus: 'verified', releaseStatus: 'released', releasedAt: '2027-01-01T10:30:00.000Z' })
const execution = (result: LabResult | null, overrides: Partial<LabExecution> = {}) => ({ id: 'execution-1', accessionId: 'accession-1', specimenId: 'specimen-1', requestedTestId: 'requested-1',
  test: { codeSystem: 'LOINC', code: '2823-3', name: 'Potassium' }, patientId: null, facilityId: DEMO_LABORATORY_ID, status: 'completed', method: null, startedAt: '2027-01-01T09:00:00.000Z',
  completedAt: '2027-01-01T09:30:00.000Z', version: 2, result, ...overrides }) as unknown as LabExecution
const accession = { id: 'accession-1', accessionNumber: 'ACC-1', workItemId: 'work-item-1', status: 'open', specimens: [{ id: 'specimen-1', accessionId: 'accession-1', specimenIdentifier: 'SPC-1',
  specimenType: 'Blood', status: 'received', version: 2 }] } as unknown as LabAccession
const item = (walkIn: WalkInRow | undefined, patientId: string | null = null) => ({ id: 'work-item-1', patientId, version: 1, status: 'accepted', testName: 'Potassium', accessionId: 'accession-1', accessionNumber: 'ACC-1',
  specimenStatuses: ['received'], acceptedAt: '2027-01-01T08:00:00.000Z', patient: { fullName: 'Ada Exampel', sex: 'female', dateOfBirth: null, healthIdLast4: null }, walkIn }) as unknown as LabWorkItem
const request = (details: Partial<WalkInRequest['details']> = {}, detailsVersion = 3): WalkInRequest =>
  ({ ...walkInRequest({ name: 'Ada Example', sex: 'female', dateOfBirth: null, age: { value: 34, unit: 'years' }, ...details }), detailsVersion })

const reads = (result: LabResult | null, overrides: Partial<LabExecution> = {}) => api.labExecutions.mockResolvedValue({ items: [execution(result, overrides)] })
async function open(result: LabResult | null | 'none' = entered(), of: LabWorkItem = item(walkInRow()), overrides: Partial<LabExecution> = {}) {
  api.labWorkItems.mockResolvedValue({ items: [of] })
  if (result === 'none') api.labExecutions.mockResolvedValue({ items: [] })
  else reads(result, overrides)
  renderDept(<Laboratory />, { route: '/provider/laboratory/work/work-item-1' })
  await screen.findByRole('heading', { level: 1, name: 'Potassium' })
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
}
const click = async (name: string | RegExp, place: HTMLElement = document.body) => { await act(async () => { const button = within(place).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
async function window_(name = CHECK, title = name) { await click(name); return screen.findByRole('dialog', { name: title }) }
const answer = (said: 'Yes' | 'No') => fireEvent.click(within(screen.getByRole('radiogroup', { name: QUESTION })).getByRole('radio', { name: said }))
const chosen = () => within(screen.getByRole('radiogroup', { name: QUESTION })).getAllByRole<HTMLInputElement>('radio').map(({ checked: on }) => on)
const why = (reason: string) => fireEvent.change(screen.getByRole('textbox', { name: /eason|Why you/ }), { target: { value: reason } })
const sent = (call = 0) => api.verifyLabResult.mock.calls[call] as unknown[]
const text = () => document.body.textContent ?? ''
/** What the box that has the focus is described by: its error. */
const wrong = () => [(document.activeElement?.closest('label') ?? document.activeElement)?.textContent, document.getElementById(document.activeElement?.getAttribute('aria-describedby') ?? '')?.textContent]

beforeEach(() => {
  vi.resetAllMocks()
  api.labCalls.mockReturnValue(new Promise(() => undefined))
  session.facility = fakeFacility(LAB)
  api.labAccession.mockResolvedValue(accession)
  api.labWalkInRequest.mockResolvedValue(request())
  api.verifyLabResult.mockResolvedValue(checked())
  routes.incoming.mockResolvedValue({ items: [], crossFacilityOrders: true, crossFacilityWork: true })
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T11:00:00.000Z') })
})
afterEach(() => {
  vi.useRealTimers()
  expect([window.localStorage.length, window.sessionStorage.length]).toEqual([0, 0])
})

describe('whoever checks a walk-in’s result', () => {
  it('says every time whether it needs a doctor now: nothing is chosen for them, and nothing is sent without it', async () => {
    await open()
    const sheet = await window_()
    expect(chosen()).toEqual([false, false])
    // The value stands beside the question: the window covers the page on a phone.
    expect(within(sheet).getByText('6.9')).toBeTruthy()
    await click(CHECK, sheet)
    expect(wrong()).toEqual(['Yes', 'Answer this first.'])
    expect(text()).toContain('Enter a reason for this decision.')
    answer('No')
    expect(text()).not.toContain('Answer this first.')
    await click(CHECK, sheet)
    expect(wrong()).toEqual(['', 'Enter a reason for this decision.'])
    expect(api.verifyLabResult).not.toHaveBeenCalled()
    why(' Run again, the same ')
    await click(CHECK, sheet)
    expect(sent()).toEqual([DEMO_LABORATORY_ID, entered(), 'Run again, the same', { counter: { critical: false, detailsVersion: 3 } }])
    expect(await screen.findByText('This exact result version was verified.')).toBeTruthy()
  })

  it('asks for the answer also where only that is missing, and asks anew in the next window', async () => {
    await open()
    await window_(); why('Run again, the same')
    await click(CHECK, screen.getByRole('dialog'))
    expect(wrong()).toEqual(['Yes', 'Answer this first.'])
    await click('Cancel', screen.getByRole('dialog')); await window_()
    expect(text()).not.toContain('Answer this first.')
    answer('Yes'); await click('Cancel', screen.getByRole('dialog')); await window_()
    expect(chosen()).toEqual([false, false])
  })

  it('is told to release it now where it does', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same')
    await click(CHECK, screen.getByRole('dialog'))
    expect(sent()[3]).toEqual({ counter: { critical: true, detailsVersion: 3 } })
    expect(await screen.findByText('This exact result version was verified. Critical: release now.')).toBeTruthy()
  })

  it('is told so in the words of the check where a call waited for it already', async () => {
    await open(entered(), item(walkInRow({ call: { about: 'critical', state: 'check_first', dueAt: null, lateAt: null } })))
    await window_(); answer('Yes'); why('Run again, the same')
    await click(CHECK, screen.getByRole('dialog'))
    expect(screen.getByText(/version was verified/).textContent).toBe('This exact result version was verified. Critical: release now.')
  })

  it('checks as before where the laboratory’s server has no requests yet', async () => {
    api.labWalkInRequest.mockRejectedValue(refusal(404, 'API_ROUTE_NOT_FOUND'))
    await open()
    await screen.findByRole('button', { name: CHECK })
    await window_(); why('Run again, the same'); await click(CHECK, screen.getByRole('dialog'))
    expect(sent()).toEqual([DEMO_LABORATORY_ID, entered(), 'Run again, the same'])
  })

  it('looks at the person as the request has them, which the row on the list may not yet', async () => {
    await open()
    const sheet = await window_()
    expect(within(sheet).getByRole('region', { name: 'Patient: Ada Example' }).textContent).toContain('34 y')
    expect(within(sheet).queryByText('Ada Exampel')).toBeNull()
  })

  it('looks again where the details were corrected meanwhile', async () => {
    await open()
    api.verifyLabResult.mockRejectedValueOnce(refusal(409, 'DETAILS_CHANGED'))
    let arrive: (read: WalkInRequest) => void = () => {}
    api.labWalkInRequest.mockReturnValueOnce(new Promise(resolve => { arrive = resolve }))
    await window_(); answer('No'); why('Run again, the same')
    await click(CHECK, screen.getByRole('dialog'))
    expect([screen.queryByRole('dialog'), text().includes('The details changed. Look again, then check.')]).toEqual([null, true])
    // Opened again before they are read: what is sent is what was looked at, whatever arrives behind the window.
    await window_(); answer('No'); why('Run again, the same')
    await act(async () => { arrive(request({ name: 'Ada Example', age: { value: 4, unit: 'years' } }, 4)) })
    expect(within(screen.getByRole('dialog')).getByRole('region', { name: 'Patient: Ada Example' }).textContent).toContain('34 y')
    api.verifyLabResult.mockRejectedValueOnce(refusal(409, 'DETAILS_CHANGED'))
    api.labWalkInRequest.mockResolvedValue(request({ age: { value: 4, unit: 'years' } }, 4))
    await click(CHECK, screen.getByRole('dialog'))
    expect(sent(1)[3]).toEqual({ counter: { critical: false, detailsVersion: 3 } })
    const sheet = await window_()
    expect(within(sheet).getByRole('region', { name: 'Patient: Ada Example' }).textContent).toContain('4 y')
    answer('Yes'); why('Run again, the same'); await click(CHECK, sheet)
    expect(sent(2)[3]).toEqual({ counter: { critical: true, detailsVersion: 4 } })
  })

  it('can’t check it before the request is read', async () => {
    api.labWalkInRequest.mockRejectedValueOnce(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
    await open()
    expect(await screen.findByText('It can be checked once the request is read.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: CHECK })).toBeNull()
    await click('Try again')
    expect(await screen.findByRole('button', { name: CHECK })).toBeTruthy()
  })

  it('is asked at a one-person laboratory too, with the same press', async () => {
    const own = entered({ onePersonLab: true }, { enteredByYou: true })
    await open(own)
    const sheet = await window_(SELF_CHECK)
    why('Too short'); await click(SELF_CHECK, sheet)
    expect(wrong()).toEqual(['Yes', 'Answer this first.'])
    expect(text()).toContain('Enter a reason of 10 to 500 characters.')
    answer('Yes'); why('x'.repeat(501)); expect(text()).not.toContain('Enter a reason of'); await click(SELF_CHECK, sheet)
    expect([text().includes('Enter a reason of 10 to 500 characters.'), api.verifyLabResult.mock.calls.length]).toEqual([true, 0])
    answer('Yes'); why('I work alone today')
    await click(SELF_CHECK, sheet)
    expect(sent()).toEqual([DEMO_LABORATORY_ID, own, 'I work alone today', { selfCheck: true, counter: { critical: true, detailsVersion: 3 } }])
  })

  it('hears that “No” takes no flag away', async () => {
    await open(entered({}, { abnormalFlag: 'critical_candidate' }))
    await window_()
    const hint = () => text().includes('“No” doesn’t take the flag away')
    expect(hint()).toBe(false)
    answer('No'); expect(hint()).toBe(true)
    answer('Yes'); expect(hint()).toBe(false)
  })

  it('hears nothing of a flag that isn’t there', async () => {
    await open()
    await window_(); answer('No')
    expect(text()).not.toContain('take the flag away')
  })

  it.each([
    [entered, CHECK, 'CRITICAL_ANSWER_NEEDED', 'Answer first: does this result need a doctor now?'],
    [entered, CHECK, 'WORK_ENDED', 'This test was cancelled or ended.'],
    [checked, RELEASE, 'CHECK_AGAIN', 'Sex or age changed. Save, check and release it again.'],
    [checked, RELEASE, 'SWAP_OPEN', 'The sample may be someone else’s. Settle that first.'],
  ] as const)('says why not: %#', async (make, action, code, words) => {
    await open(make())
    api.verifyLabResult.mockRejectedValue(refusal(422, code)); api.releaseLabResult.mockRejectedValue(refusal(422, code))
    const sheet = await window_(action)
    if (action === CHECK) answer('No')
    why('Run again, the same'); await click(action, sheet)
    expect(text()).toContain(words)
  })

  it('isn’t asked again at the release, which needs no request read', async () => {
    api.labWalkInRequest.mockReturnValue(new Promise(() => undefined))
    api.releaseLabResult.mockResolvedValue(released())
    await open(checked())
    const sheet = await window_(RELEASE)
    expect(screen.queryByText(QUESTION)).toBeNull()
    why('Ready'); await click(RELEASE, sheet)
    expect(api.releaseLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, checked(), 'Ready')
  })

  it.each([['a critical one', { about: 'critical', state: 'release_first', dueAt: null, lateAt: null }, ' Critical: call needed.'], ['any other', null, '']] as const)('is told at the release of %s who waits for a call', async (_what, call, words) => {
    api.releaseLabResult.mockResolvedValue(released())
    await open(checked(), item(walkInRow({ call })))
    const sheet = await window_(RELEASE)
    why('Ready'); await click(RELEASE, sheet)
    expect(screen.getByText(/version was released/).textContent).toBe(`This exact verified result version was released.${words}`)
  })

  it.each([['a hospital’s result', DEMO_LABORATORY_ID, undefined], ['a real laboratory, whatever its list says', 'b1b2b3b4-0000-4000-8000-000000000001', walkInRow()]])('asks nothing of %s', async (_what, id, walkIn) => {
    session.facility = fakeFacility(LAB, { id })
    await open(entered(), item(walkIn, walkIn ? null : 'patient-1'))
    await window_()
    expect(screen.queryByText(QUESTION)).toBeNull()
    why('Run again, the same'); await click(CHECK, screen.getByRole('dialog'))
    expect(sent()).toEqual([id, entered(), 'Run again, the same'])
    expect(api.labWalkInRequest).not.toHaveBeenCalled()
  })
})

describe('whoever tests a sample that was replaced', () => {
  const SAVE = 'Record result, not yet verified', REPLACED = 'This sample was replaced. Use the new sample.'
  beforeEach(() => { for (const step of [api.startLabExecution, api.completeLabExecution, api.enterLabResult]) step.mockRejectedValue(refusal(409, 'SAMPLE_REPLACED')) })

  it('hears to use the new one as the test is finished', async () => {
    await open(null, item(walkInRow()), { status: 'in_progress', completedAt: null })
    await click(/^Finish|^Complete|^Record completion/)
    expect(text()).toContain(REPLACED)
  })

  it('and as the result is saved', async () => {
    await open(null)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Numeric value' }), { target: { value: '4.1' } })
    fireEvent.change(screen.getByLabelText(/^Unit/), { target: { value: 'mmol/L' } })
    await click(SAVE); await click(SAVE, screen.getByRole('dialog'))
    expect([api.enterLabResult.mock.calls.length, text().includes(REPLACED)]).toEqual([1, true])
  })

  it('and as the test is started', async () => {
    await open('none')
    fireEvent.change(await screen.findByRole('textbox', { name: 'Reason' }), { target: { value: 'Routine' } })
    await click('Start execution')
    expect([api.startLabExecution.mock.calls.length, text().includes(REPLACED)]).toEqual([1, true])
  })
})

describe('whoever takes a walk-in’s result back', () => {
  const reason = () => fireEvent.click(screen.getByRole('radio', { name: 'The test or the machine went wrong' }))
  const answered = (result: LabResult) => ({ result: { ...result, status: 'entered_in_error' }, alreadyWithdrawn: false, withdrawal: { at: '2027-01-01T11:00:00.000Z', reason: 'result_not_reliable', byYou: true } })
  const last = () => api.withdrawLabResult.mock.calls.at(-1) as unknown[]

  it('says whether it needs a doctor now, where nobody had checked it', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, 'Withdraw this result?')
    await click(WITHDRAW, sheet)
    // Both are missing, said at each: the first of them has the focus.
    expect(wrong()[0]).toBe('This result belongs to another person')
    expect(text()).toContain('Answer this first.')
    reason(); await click(WITHDRAW, sheet)
    expect(wrong()).toEqual(['Yes', 'Answer this first.'])
    expect([text().includes('Choose why.'), api.withdrawLabResult.mock.calls.length]).toEqual([false, 0])
    api.withdrawLabResult.mockRejectedValueOnce(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })).mockResolvedValueOnce(answered(entered()))
    answer('Yes')
    await click(WITHDRAW, sheet); const first = last(); await click(WITHDRAW, sheet)
    expect(first).toEqual([DEMO_LABORATORY_ID, entered(), 'result_not_reliable', expect.any(String), true])
    // The same press again, with the same key.
    expect(last()).toEqual(first)
  })

  it('sends another answer as another press', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, 'Withdraw this result?')
    api.withdrawLabResult.mockRejectedValue(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
    reason(); answer('No'); await click(WITHDRAW, sheet); answer('Yes'); await click(WITHDRAW, sheet)
    const calls = api.withdrawLabResult.mock.calls as unknown[][]
    expect([calls.map(call => call[4]), new Set(calls.map(call => call[3])).size]).toEqual([[false, true], 2])
  })

  it.each([['checked', checked], ['released', released]])('says nothing of it where it was %s', async (_state, make) => {
    await open(make())
    const sheet = await window_(`${WITHDRAW}: Potassium`, 'Withdraw this result?')
    expect(screen.queryByText(QUESTION)).toBeNull()
    api.withdrawLabResult.mockResolvedValueOnce(answered(make()))
    reason(); await click(WITHDRAW, sheet)
    expect(last()).toEqual([DEMO_LABORATORY_ID, make(), 'result_not_reliable', expect.any(String)])
  })

  it('says nothing of it at a hospital', async () => {
    await open(entered(), item(undefined, 'patient-1'))
    await window_(`${WITHDRAW}: Potassium`, 'Withdraw this result?')
    expect(screen.queryByText(QUESTION)).toBeNull()
  })
})

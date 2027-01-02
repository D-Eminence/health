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
const unreachable = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })
const critical = (state: string) => ({ about: 'critical', state, dueAt: null, lateAt: null })
/** A call to the server that is answered when the test says so. */
const hold = () => { let end: (value: unknown) => void = () => {}; const held = new Promise(resolve => { end = resolve }); return { held, end: (value: unknown) => act(async () => { end(value) }) } }
const locked = () => within(screen.getByRole('radiogroup', { name: QUESTION })).getAllByRole<HTMLInputElement>('radio').map(({ disabled }) => disabled)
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

  it('is told to settle first whose sample it is, and not to release it, while that is open', async () => {
    api.labWalkInRequest.mockResolvedValue({ ...request(), swap: 'asked' })
    await open(entered(), item(walkInRow({ swap: 'asked' })))
    await window_(); answer('Yes'); why('Run again, the same')
    reads(checked()); await click(CHECK, screen.getByRole('dialog'))
    expect(screen.getByText(/version was verified/).textContent).toBe('This exact result version was verified. Critical. Don’t say the value yet. Settle first whose sample it is.')
    expect(text()).not.toContain('Critical: release now.')
  })

  it.each([['the request', 'asked', null], ['the list', null, 'asked']] as const)('is told the same at the top and in the words of the check, where only %s says so', async (_what, requested, listed) => {
    api.labWalkInRequest.mockResolvedValue({ ...request(), swap: requested })
    await open(entered(), item(walkInRow({ swap: listed })))
    await waitFor(() => expect(text()).toContain('The sample may be someone else’s.'))
    await window_(); answer('Yes'); why('Run again, the same')
    reads(checked()); await click(CHECK, screen.getByRole('dialog'))
    expect(screen.getByText(/version was verified/).textContent).toContain('Settle first whose sample it is.')
    expect(text()).not.toContain('Critical: release now.')
    expect(text()).toContain('The sample may be someone else’s.')
  })

  it.each([['a critical one', critical('needed'), 'Critical: call needed.'], ['a correction', { about: 'correction', state: null, dueAt: null, lateAt: null }, null]] as const)(
    'is no longer told to settle first what a colleague settled meanwhile: %s', async (_what, call, words) => {
      api.labWalkInRequest.mockResolvedValue({ ...request(), swap: 'asked' })
      await open(checked(), item(walkInRow({ swap: 'asked', call: words ? critical('release_first') : null })))
      await waitFor(() => expect(text()).toContain('The sample may be someone else’s.'))
      await window_(RELEASE); why('Ready')
      api.labWalkInRequest.mockResolvedValue(request()); api.releaseLabResult.mockResolvedValue(released()); reads(released())
      api.labWorkItems.mockResolvedValue({ items: [item(walkInRow({ call }))] })
      await click(RELEASE, screen.getByRole('dialog'))
      await waitFor(() => expect(text()).not.toMatch(/someone else’s|Don’t say the value yet|Don’t tell them yet|Warn the patient/))
      if (words) expect(text()).toContain(words)
      expect(screen.getAllByRole('link', { name: /^Call/ }).length).toBeGreaterThan(0)
    })

  it.each([['a check with no answer', CHECK, 'verifyLabResult', unreachable()], ['a release with no answer', RELEASE, 'releaseLabResult', unreachable()],
    ['a check of what was withdrawn', CHECK, 'verifyLabResult', refusal(409, 'LAB_RESULT_WITHDRAWN')]] as const)('is no longer told so after %s', async (_what, step, call, came) => {
    api.labWalkInRequest.mockResolvedValue({ ...request(), swap: 'asked' })
    await open(step === CHECK ? entered() : checked(), item(walkInRow({ swap: 'asked' })))
    await waitFor(() => expect(text()).toContain('The sample may be someone else’s.'))
    await window_(step); if (step === CHECK) answer('No'); why('Run again, the same'); api[call].mockRejectedValueOnce(came)
    api.labWalkInRequest.mockResolvedValue(request()); reads(step === CHECK ? checked() : released()); api.labWorkItems.mockResolvedValue({ items: [item(walkInRow())] })
    await click(step, screen.getByRole('dialog'))
    await waitFor(() => expect(text()).not.toContain('someone else’s'))
  })

  it.each([['', true], [' with no answer', false]])('is no longer told so after a withdrawal%s either', async (_what, answers) => {
    api.labWalkInRequest.mockResolvedValue({ ...request(), swap: 'asked' })
    await open(checked(), item(walkInRow({ swap: 'asked' })))
    await waitFor(() => expect(text()).toContain('The sample may be someone else’s.'))
    await click(new RegExp(`^${WITHDRAW}`)); fireEvent.click(screen.getByRole('radio', { name: 'The test or the machine went wrong' }))
    const gone = { ...checked(), status: 'entered_in_error' } as LabResult
    api.labWalkInRequest.mockResolvedValue(request()); reads(gone); api.labWorkItems.mockResolvedValue({ items: [item(walkInRow())] })
    if (answers) api.withdrawLabResult.mockResolvedValueOnce({ result: gone, alreadyWithdrawn: false, withdrawal: { at: '2027-01-01T11:00:00.000Z', reason: 'result_not_reliable', byYou: true } })
    else api.withdrawLabResult.mockRejectedValueOnce(unreachable())
    await click(WITHDRAW, screen.getByRole('dialog'))
    await waitFor(() => expect(text()).not.toContain('someone else’s'))
  })

  it('has it read out after a lost answer also where the list says so at once', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same'); api.verifyLabResult.mockRejectedValueOnce(unreachable())
    reads(checked()); api.labWorkItems.mockResolvedValue({ items: [item(walkInRow({ call: critical('release_first') }))] })
    await click(CHECK, screen.getByRole('dialog'))
    await waitFor(() => expect(screen.getByText(/^This request changed a moment ago/).textContent).toContain('Critical: release now.'))
  })

  it('has the same words read out as stand at the top, where the sample is in doubt and nobody has checked it', async () => {
    api.labWalkInRequest.mockResolvedValue({ ...request(), swap: 'asked' })
    await open(entered(), item(walkInRow({ swap: 'asked', call: critical('check_first') })))
    await window_(); answer('Yes'); why('Run again, the same'); api.verifyLabResult.mockRejectedValueOnce(refusal(412, 'VERSION_CONFLICT')); reads(entered({ currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 8.4 })] }))
    await click(CHECK, screen.getByRole('dialog'))
    await waitFor(() => expect(screen.getByText(/^This request was changed somewhere else first/).textContent).toContain('Critical: check now.'))
    expect(screen.getByText(/^This request was changed somewhere else first/).textContent).not.toContain('Don’t say the value yet.')
  })

  it('has nothing else read out with it', async () => {
    await open()
    await window_(); answer('No'); why('Run again, the same'); api.verifyLabResult.mockRejectedValueOnce(unreachable())
    reads(checked()); api.labWorkItems.mockResolvedValue({ items: [item(walkInRow({ call: { about: 'correction', state: null, dueAt: null, lateAt: null } }))] })
    await click(CHECK, screen.getByRole('dialog'))
    await waitFor(() => expect(screen.getAllByText('The result changed. Tell them.').length).toBeGreaterThan(0))
    expect(screen.getByText(/^This request changed a moment ago/).textContent).not.toContain('The result changed. Tell them.')
  })

  it('is told that it is critical after a “No” too, where it is flagged so', async () => {
    const flagged = entered({}, { abnormalFlag: 'critical_candidate' })
    await open(flagged)
    await window_(); answer('No'); why('Run again, the same')
    await click(CHECK, screen.getByRole('dialog'))
    expect(screen.getByText(/version was verified/).textContent).toBe('This exact result version was verified. Critical: release now.')
  })

  it('sees what they said of it until the list says so too, also once it is released', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same')
    reads(checked()); await click(CHECK, screen.getByRole('dialog'))
    // The list doesn't say so yet.
    expect(await screen.findByText('Critical: release now.')).toBeTruthy()
    const sheet = await window_(RELEASE); why('Ready')
    api.releaseLabResult.mockResolvedValue(released()); reads(released())
    await click(RELEASE, sheet)
    expect(screen.getByText(/version was released/).textContent).toBe('This exact verified result version was released. Critical: call needed.')
    expect(await screen.findByText('Critical: call needed.')).toBeTruthy()
  })

  it('goes by the list again once it has said so: a call that was made is asked for no more', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same')
    reads(checked()); api.labWorkItems.mockResolvedValue({ items: [item(walkInRow({ call: critical('release_first') }))] })
    await click(CHECK, screen.getByRole('dialog'))
    expect((await screen.findAllByText('Critical: release now.')).length).toBeGreaterThan(0)
    const sheet = await window_(RELEASE); why('Ready')
    api.releaseLabResult.mockResolvedValue(released()); reads(released()); api.labWorkItems.mockResolvedValue({ items: [item(walkInRow())] })
    await click(RELEASE, sheet)
    await waitFor(() => expect(screen.queryByText(/^Critical/)).toBeNull())
  })

  it.each([['Yes', 'Critical: release now.'], ['No', null]] as const)('hears after a “%s” with no answer what it means, and the list is read again', async (said, words) => {
    await open()
    await window_(); answer(said); why('Run again, the same')
    api.verifyLabResult.mockRejectedValueOnce(unreachable()); reads(checked())
    const lists = api.labWorkItems.mock.calls.length
    await click(CHECK, screen.getByRole('dialog'))
    await screen.findByRole('button', { name: RELEASE })
    expect([...new Set(screen.queryAllByText(/^ ?Critical/).map(line => line.textContent!.trim()))]).toEqual(words ? [words] : [])
    expect(api.labWorkItems.mock.calls.length).toBe(lists + 1)
    // Read out with what says that the request changed: the line at the top isn't.
    expect(screen.getByText(/^This request changed a moment ago/).textContent?.includes('Critical')).toBe(said === 'Yes')
  })

  it('sees nothing of a “Yes” that was refused', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same')
    api.verifyLabResult.mockRejectedValueOnce(refusal(409, 'WORK_ENDED'))
    await click(CHECK, screen.getByRole('dialog'))
    expect([text().includes('This test was cancelled or ended.'), screen.queryByText(/^Critical/)]).toEqual([true, null])
  })

  it.each([
    ['the value is another one by then', entered({ currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 4.1 })] }), walkInRow()],
    ['the test was ended by then', entered(), walkInRow({ ended: true })],
  ] as const)('sees no more of a “Yes” with no answer, where %s', async (_what, now, row) => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same')
    api.verifyLabResult.mockRejectedValueOnce(unreachable()); reads(now); api.labWorkItems.mockResolvedValue({ items: [item(row)] })
    await click(CHECK, screen.getByRole('dialog'))
    await waitFor(() => expect(text()).toContain(row.ended ? 'This test was cancelled or ended' : '4.1'))
    await waitFor(() => expect(screen.queryByText(/^Critical/)).toBeNull())
  })

  it('sees what they said of the next version, after a “Yes” about the one before', async () => {
    const next = (status: LabResult['status']) => entered({ status, currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 8.4 })] })
    await open()
    await window_(); answer('Yes'); why('Run again, the same')
    api.verifyLabResult.mockRejectedValueOnce(unreachable()); reads(next('entered_unverified'))
    await click(CHECK, screen.getByRole('dialog'))
    await waitFor(() => expect(text()).toContain('8.4'))
    await window_(); answer('Yes'); why('Run again, the same'); reads(next('verified_not_released'))
    await click(CHECK, screen.getByRole('dialog'))
    expect(await screen.findByText('Critical: release now.')).toBeTruthy()
  })

  it('hears the words of any check at a hospital, also of a flagged result', async () => {
    await open(entered({}, { abnormalFlag: 'critical_candidate' }), item(undefined, 'patient-1'))
    await window_(); why('Run again, the same'); await click(CHECK, screen.getByRole('dialog'))
    expect(screen.getByText(/version was verified/).textContent).toBe('This exact result version was verified.')
  })

  it('has the answer of the next check, where the first wasn’t saved', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same')
    api.verifyLabResult.mockRejectedValueOnce(unreachable())
    await click(CHECK, screen.getByRole('dialog'))
    expect(await screen.findByText('Critical: check now.')).toBeTruthy()
    await window_(); answer('No'); why('Run again, the same'); await click(CHECK, screen.getByRole('dialog'))
    await waitFor(() => expect(screen.queryByText(/^Critical/)).toBeNull())
  })

  it('can’t change the answer while it is sent', async () => {
    const { held, end } = hold()
    api.verifyLabResult.mockReturnValueOnce(held)
    await open()
    await window_(); answer('No'); why('Run again, the same')
    expect(locked()).toEqual([false, false])
    await click(CHECK, screen.getByRole('dialog'))
    expect(locked()).toEqual([true, true])
    await end(checked())
  })

  it('is asked after all where the request couldn’t be read at first', async () => {
    api.labWalkInRequest.mockRejectedValueOnce(refusal(404, 'API_ROUTE_NOT_FOUND'))
    await open()
    await window_(); why('Run again, the same')
    expect(screen.queryByText(QUESTION)).toBeNull()
    api.verifyLabResult.mockRejectedValueOnce(refusal(422, 'CRITICAL_ANSWER_NEEDED'))
    await click(CHECK, screen.getByRole('dialog'))
    await window_(); answer('Yes'); why('Run again, the same'); await click(CHECK, screen.getByRole('dialog'))
    expect(sent(1)[3]).toEqual({ counter: { critical: true, detailsVersion: 3 } })
  })

  it('has the test and its value read out with the question', async () => {
    await open()
    await window_()
    const described = () => screen.getByRole('radiogroup', { name: QUESTION }).getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)!.textContent)
    expect(described()).toEqual([expect.stringMatching(/^Potassium6\.9/)])
    await click(CHECK, screen.getByRole('dialog'))
    expect(described()).toEqual([expect.stringMatching(/^Potassium6\.9/), 'Answer this first.'])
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

  const NEXT = entered({ currentVersion: 2 }, {}), SHEET = 'Withdraw this result?'
  const second = { ...NEXT, revisions: [revision(), revision({ version: 2, numericValue: 8.4, abnormalFlag: 'critical_candidate' })] }
  it.each([['says so', refusal(412, 'VERSION_CONFLICT')], ['says nothing', new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })]])(
    'is asked anew of a result that a colleague changed meanwhile, where the server %s', async (_what, refused) => {
      await open()
      const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
      reason(); answer('No')
      api.withdrawLabResult.mockRejectedValueOnce(refused); reads(second)
      await click(WITHDRAW, sheet)
      expect(within(sheet).getByText('8.4')).toBeTruthy()
      expect(chosen()).toEqual([false, false])
      expect(within(sheet).getByRole('alert').textContent).toContain('This result changed after you opened it. It was not withdrawn. Check it as it is now')
      await click(WITHDRAW, sheet)
      expect([wrong(), api.withdrawLabResult.mock.calls.length]).toEqual([['Yes', 'Answer this first.'], 1])
      api.withdrawLabResult.mockResolvedValueOnce(answered(second))
      answer('Yes'); await click(WITHDRAW, sheet)
      expect(last().slice(1, 3).concat(last()[4])).toEqual([second, 'result_not_reliable', true])
    })

  it('is told to answer “Yes” where the value can’t be seen', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET), SAYS = 'If you can’t see it, answer Yes.'
    reason(); expect(text()).not.toContain(SAYS)
    answer('No'); api.withdrawLabResult.mockRejectedValueOnce(refusal(412, 'VERSION_CONFLICT')); api.labExecutions.mockRejectedValue(refusal(503, 'UNAVAILABLE'))
    await click(WITHDRAW, sheet)
    expect([within(sheet).queryByText('6.9'), document.getElementById(screen.getByRole('radiogroup', { name: QUESTION }).getAttribute('aria-describedby')!)?.textContent]).toEqual([null, SAYS])
    // Sent and not answered: the same press again, not another answer.
    answer('Yes'); api.withdrawLabResult.mockRejectedValueOnce(unreachable()); await click(WITHDRAW, sheet)
    expect([text().includes('Press again'), text().includes(SAYS), screen.getByRole('radiogroup', { name: QUESTION }).getAttribute('aria-describedby')]).toEqual([true, false, null])
  })

  it('is told so again where the value is a colleague’s newer one by then, and can’t be seen', async () => {
    const SAYS = 'If you can’t see it, answer Yes.', two = entered({ currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 8.4 })] })
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('No'); api.withdrawLabResult.mockRejectedValueOnce(unreachable()); reads(two); await click(WITHDRAW, sheet)
    expect([chosen(), text().includes(SAYS)]).toEqual([[false, false], false])
    answer('Yes'); api.withdrawLabResult.mockRejectedValueOnce(unreachable()); api.labExecutions.mockRejectedValue(unreachable()); await click(WITHDRAW, sheet)
    expect([within(sheet).queryByText('8.4'), chosen(), text().includes(SAYS)]).toEqual([null, [false, false], true])
  })

  it('isn’t told so while the same answer is sent again', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('No'); api.withdrawLabResult.mockRejectedValueOnce(unreachable()); api.labExecutions.mockRejectedValue(unreachable()); await click(WITHDRAW, sheet)
    api.withdrawLabResult.mockReturnValueOnce(hold().held); await click(WITHDRAW, sheet)
    expect([locked(), text().includes('If you can’t see it, answer Yes.')]).toEqual([[true, true], false])
  })

  it('isn’t told so where nothing is asked: a colleague answered at the check', async () => {
    await open(checked())
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); api.withdrawLabResult.mockRejectedValueOnce(refusal(412, 'VERSION_CONFLICT')); api.labExecutions.mockRejectedValue(refusal(503, 'UNAVAILABLE'))
    await click(WITHDRAW, sheet)
    expect([within(sheet).queryByText('6.9'), screen.queryByRole('radiogroup', { name: QUESTION }), text().includes('If you can’t see it')]).toEqual([null, null, false])
  })

  it('without the right to end a request, is sent to a colleague for that, and not for the other reason', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    fireEvent.click(screen.getByRole('radio', { name: 'This result belongs to another person' }))
    expect(within(sheet).getByText(/^This request was made here/).textContent).toBe('This request was made here, so use Wrong person instead: it ends the whole request, and takes back each result. Ask a colleague in the laboratory who can. Is only this result on the wrong request? Then choose “Wrong test, or entered twice”.')
    expect(text().split('Ask a colleague in the laboratory who can.')).toHaveLength(2)
  })

  it('is shown the way to end the whole request, where the result is another person’s', async () => {
    session.facility = fakeFacility([...LAB, 'lab.walk-in.create'])
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    const way = () => within(sheet).queryByRole('link', { name: 'Wrong person' })
    reason(); expect([way(), text().includes('use Wrong person instead')]).toEqual([null, false])
    fireEvent.click(screen.getByRole('radio', { name: 'This result belongs to another person' }))
    // Where only this one is on the wrong request, the others stay, and nobody needs another needle.
    expect(within(sheet).getByText('This request was made here, so use Wrong person instead: it ends the whole request, and takes back each result. Is only this result on the wrong request? Then choose “Wrong test, or entered twice”.')).toBeTruthy()
    expect(within(sheet).getByRole('radio', { name: 'Wrong test, or entered twice' })).toBeTruthy()
    expect(way()!.getAttribute('href')).toBe('/provider/laboratory/requests/lr-1/wrong-person')
    // It is asked for all the same: some results may be another person's, and the rest not.
    answer('No'); api.withdrawLabResult.mockRejectedValueOnce(refusal(409, 'USE_WRONG_PERSON'))
    await click(WITHDRAW, sheet)
    expect(within(sheet).getByRole('alert').textContent).toContain('The result was not withdrawn. This request was made here, so use Wrong person instead')
  })

  it('isn’t shown it for a hospital’s order', async () => {
    await open(checked(), item(undefined, 'patient-1'))
    await click(new RegExp(`^${WITHDRAW}`)); await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('radio', { name: 'This result belongs to another person' }))
    expect(text()).not.toContain('Wrong person')
  })

  it('isn’t told to press again where the value is another one by then, and was checked', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('Yes')
    const now = entered({ status: 'verified_not_released', verificationStatus: 'verified', currentVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 4.1, releaseStatus: 'verified_not_released', verificationStatus: 'verified' })] })
    api.withdrawLabResult.mockRejectedValueOnce(unreachable()); reads(now)
    await click(WITHDRAW, sheet)
    await waitFor(() => expect(within(sheet).getByText('4.1')).toBeTruthy())
    const says = () => expect(text()).toContain('This result changed after you opened it. It was not withdrawn. Check it as it is now')
    says(); expect(text()).not.toContain('We don’t know if it was withdrawn')
    // And beside the button, and in the window as it is opened again.
    await act(async () => { fireEvent.click(within(sheet).getAllByRole('button', { name: 'Close' }).at(-1)!) })
    says(); expect(text()).not.toContain('We don’t know if it was withdrawn'); expect(text()).not.toContain('needing a doctor now')
    await window_(`${WITHDRAW}: Potassium`, SHEET)
    says(); expect(text()).not.toContain('We don’t know if it was withdrawn')
  })

  it('keeps what was said of the released one, where “No” is about its correction', async () => {
    const both = entered({ currentVersion: 2, currentReleasedVersion: 1, revisions: [revision({ releaseStatus: 'released', verificationStatus: 'verified', releasedAt: '2027-01-01T09:00:00.000Z' }), revision({ version: 2, numericValue: 4.1 })] })
    await open(both, item(walkInRow({ call: critical('needed') })))
    const sheet = (await click(new RegExp(`^${WITHDRAW}`)), await screen.findByRole('dialog', { name: SHEET }))
    reason(); answer('No'); api.withdrawLabResult.mockResolvedValueOnce(answered(both)); reads(answered(both).result as LabResult)
    api.labWorkItems.mockResolvedValue({ items: [item(walkInRow())] })
    await click(WITHDRAW, sheet)
    expect(steps()[0]).toBe(URGENT)
  })

  it('keeps what was said here of the version before, where “No” is about the next', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same'); reads(NEXT)
    await click(CHECK, screen.getByRole('dialog'))
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('No'); api.withdrawLabResult.mockResolvedValueOnce(answered(NEXT)); reads(answered(NEXT).result as LabResult)
    await click(WITHDRAW, sheet)
    expect(steps()[0]).toBe(URGENT)
  })

  it('still sees what was said at the check, after a withdrawal with no answer', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same'); reads(checked())
    await click(CHECK, screen.getByRole('dialog'))
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); api.withdrawLabResult.mockRejectedValueOnce(unreachable())
    await click(WITHDRAW, sheet)
    await waitFor(() => expect(text()).toContain('We don’t know if it was withdrawn.'))
    expect(screen.getAllByText(/^ ?Critical: release now\.$/).length).toBeGreaterThan(0)
  })

  it('has “No” in place of an earlier “Yes” with no answer', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('Yes'); api.withdrawLabResult.mockRejectedValueOnce(unreachable())
    await click(WITHDRAW, sheet)
    answer('No'); api.withdrawLabResult.mockResolvedValueOnce(answered(entered())); reads(answered(entered()).result as LabResult)
    await click(WITHDRAW, sheet)
    expect(steps()[0]).toBe('It was not released. If you phoned it to anyone, phone them again.')
  })

  it('doesn’t bring a call back that the list has done with', async () => {
    await open()
    await window_(); answer('Yes'); why('Run again, the same')
    reads(checked()); api.labWorkItems.mockResolvedValue({ items: [item(walkInRow({ call: critical('release_first') }))] })
    await click(CHECK, screen.getByRole('dialog'))
    const release = await window_(RELEASE); why('Ready')
    api.releaseLabResult.mockResolvedValue(released()); reads(released()); api.labWorkItems.mockResolvedValue({ items: [item(walkInRow())] })
    await click(RELEASE, release)
    await waitFor(() => expect(screen.queryByText(/^Critical/)).toBeNull())
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); api.withdrawLabResult.mockRejectedValueOnce(unreachable())
    await click(WITHDRAW, sheet)
    expect(within(sheet).getByRole('alert').textContent).toContain('We don’t know if it was withdrawn.')
    expect(screen.queryByText(/^Critical/)).toBeNull()
  })

  it('still hears at a hospital that the released value was critical, where a correction was saved meanwhile', async () => {
    const one = revision({ verificationStatus: 'verified', releaseStatus: 'released', releasedAt: '2027-01-01T10:30:00.000Z', abnormalFlag: 'critical_candidate' })
    await open(entered({ status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1, revisions: [one] }), item(undefined, 'patient-1'))
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); api.withdrawLabResult.mockRejectedValueOnce(unreachable())
    reads(entered({ currentVersion: 2, currentReleasedVersion: 1, revisions: [one, revision({ version: 2, numericValue: 4.1 })] }))
    await click(WITHDRAW, sheet)
    await act(async () => { fireEvent.click(within(sheet).getAllByRole('button', { name: 'Close' }).at(-1)!) })
    expect(text()).toContain('This result changed after you opened it. It was not withdrawn.')
    expect(text()).toContain('This value was critical. Phone the clinician who asked for the test now.')
  })

  it('still hears that it isn’t known, where the result is as it was', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('No')
    api.withdrawLabResult.mockRejectedValueOnce(unreachable())
    await click(WITHDRAW, sheet)
    expect(within(sheet).getByRole('alert').textContent).toContain('We don’t know if it was withdrawn. Press again')
    expect(chosen()).toEqual([false, true])
  })

  const steps = () => within(screen.getByRole('list', { name: 'What to do now' })).getAllByRole('listitem').map(step => step.textContent)
  const URGENT = 'This result was marked as needing a doctor now. It may still be true for this patient. Phone them, or the adult named for a child, now: they should go to a hospital now if they feel unwell. Make a new request now, and take a new sample at once.'
  it.each([['Yes', URGENT], ['No', 'It was not released. If you phoned it to anyone, phone them again.']] as const)('hears after a “%s” what to do first', async (said, first) => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer(said); api.withdrawLabResult.mockResolvedValueOnce(answered(entered())); reads(answered(entered()).result as LabResult)
    await click(WITHDRAW, sheet)
    expect(steps()[0]).toBe(first)
    expect(text().includes('still needs the test')).toBe(said === 'No')
    // What is asked of them now is in that list: there is nothing left to check.
    expect(screen.queryByText(/^Critical/)).toBeNull()
    expect(text()).not.toContain('may not be saved')
  })

  it('hears of an urgent one on the wrong request that another person may need the call', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET), done = { ...answered(entered()), withdrawal: { ...answered(entered()).withdrawal, reason: 'wrong_test_or_double' } }
    fireEvent.click(screen.getByRole('radio', { name: 'Wrong test, or entered twice' })); answer('Yes')
    api.withdrawLabResult.mockResolvedValueOnce(done); reads({ ...done.result, withdrawal: done.withdrawal } as LabResult)
    await click(WITHDRAW, sheet)
    expect(steps().slice(0, 2)).toEqual(['This result was marked as needing a doctor now. Check now that the right result is there.',
      'If it was another person’s result: Find out whose sample it was, and phone that patient’s clinician now, or the patient if no doctor asked for it.'])
    // It never left the laboratory.
    expect(steps().join(' ')).not.toContain('data protection')
  })

  it('hears it without an “if” where a colleague withdrew it first as another person’s', async () => {
    const PRIVATE = 'Phone the clinical lead and the data protection officer now. Do not write any patient’s name in a message.'
    const urgent = entered({ status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1 }, { abnormalFlag: 'critical_candidate', verificationStatus: 'verified', releaseStatus: 'released' })
    await open(urgent)
    await click(new RegExp(`^${WITHDRAW}`)); const sheet = await screen.findByRole('dialog', { name: SHEET })
    fireEvent.click(screen.getByRole('radio', { name: 'Wrong test, or entered twice' }))
    const done = { ...answered(urgent), alreadyWithdrawn: true, withdrawal: { ...answered(urgent).withdrawal, reason: 'other_person', byYou: false } }
    api.withdrawLabResult.mockResolvedValueOnce(done); reads({ ...done.result, withdrawal: done.withdrawal } as LabResult)
    await click(WITHDRAW, sheet)
    expect([steps().filter(step => step === PRIVATE).length, text().includes('If it was another person’s result')]).toEqual([1, false])
  })

  it('hears the same where no answer came, and it is withdrawn by then', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('Yes'); api.withdrawLabResult.mockRejectedValueOnce(unreachable())
    reads({ ...answered(entered()).result, withdrawal: answered(entered()).withdrawal } as LabResult)
    await click(WITHDRAW, sheet)
    await screen.findByRole('heading', { name: /^Withdrawn/ })
    expect(steps()[0]).toBe(URGENT)
  })

  it('hears beside the button, once the window is closed, that it needs a doctor now', async () => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('Yes'); api.withdrawLabResult.mockRejectedValueOnce(unreachable())
    await click(WITHDRAW, sheet)
    await act(async () => { fireEvent.click(within(sheet).getAllByRole('button', { name: 'Close' }).at(-1)!) })
    expect(screen.getByText('This result was marked as needing a doctor now.').closest('[data-intent]')!.textContent).toContain('We don’t know if it was withdrawn.')
  })

  it.each([['Yes', 34, '.'], ['Yes', 9, ', or the adult named for a child.'], ['Yes', null, ', or the adult named for a child.'], ['No', 34, null]] as const)('hears that a “%s” may not be saved, where it was withdrawn before, at %s years', async (said, years, whom) => {
    await open(entered(), item(walkInRow({ age: years === null ? null : { value: years, unit: 'years' } })))
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer(said); api.withdrawLabResult.mockResolvedValueOnce({ ...answered(entered()), alreadyWithdrawn: true })
    await click(WITHDRAW, sheet)
    const words = 'Your “Yes” may not be saved, because the result was already withdrawn. Make sure that somebody calls the patient now'
    if (whom) expect(text()).toContain(`${words}${whom}`); else expect(text()).not.toContain(words)
  })

  it('can’t change the answer while it is sent', async () => {
    const { held, end } = hold()
    api.withdrawLabResult.mockReturnValueOnce(held)
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('No')
    expect(locked()).toEqual([false, false])
    await click(WITHDRAW, sheet)
    expect(locked()).toEqual([true, true])
    await end(answered(entered()))
  })

  it.each([['WORK_ENDED', 'This test was cancelled or ended.'], ['CRITICAL_ANSWER_NEEDED', 'Answer first: does this result need a doctor now?']])('hears why it was not withdrawn: %s', async (code, words) => {
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    reason(); answer('No'); api.withdrawLabResult.mockRejectedValueOnce(refusal(409, code))
    await click(WITHDRAW, sheet)
    expect(within(sheet).getByRole('alert').textContent).toContain(`The result was not withdrawn. ${words}`)
  })

  it('is asked after all where the request couldn’t be read at first', async () => {
    api.labWalkInRequest.mockRejectedValueOnce(refusal(404, 'API_ROUTE_NOT_FOUND'))
    await open()
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    expect(screen.queryByText(QUESTION)).toBeNull()
    reason(); api.withdrawLabResult.mockRejectedValueOnce(refusal(422, 'CRITICAL_ANSWER_NEEDED'))
    await click(WITHDRAW, sheet)
    api.withdrawLabResult.mockResolvedValueOnce(answered(entered()))
    answer('Yes'); await click(WITHDRAW, sheet)
    expect(last()[4]).toBe(true)
  })

  it('is warned where a colleague had said so at its check, and hears what to do first', async () => {
    await open(checked(), item(walkInRow({ call: critical('release_first') })))
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    expect(within(sheet).getByText(/^This result was marked as needing a doctor now\./)).toBeTruthy()
    reason(); api.withdrawLabResult.mockResolvedValueOnce(answered(checked())); reads(answered(checked()).result as LabResult)
    api.labWorkItems.mockResolvedValue({ items: [item(walkInRow())] })
    await click(WITHDRAW, sheet)
    expect(steps()[0]).toBe(URGENT)
  })

  it('hears what to do first of one that a colleague took back', async () => {
    const gone = answered(checked())
    await open({ ...gone.result, withdrawal: { ...gone.withdrawal, byYou: false, wasCritical: true } } as LabResult)
    await screen.findByRole('heading', { name: /^Withdrawn/ })
    expect(steps()[0]).toBe(URGENT)
  })

  it('isn’t warned where nobody said so', async () => {
    await open(checked())
    const sheet = await window_(`${WITHDRAW}: Potassium`, SHEET)
    expect(within(sheet).queryByText(/needing a doctor now/)).toBeNull()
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

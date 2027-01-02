import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes, useLocation } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { LabWorkItem } from '../../../../staff/api'
import type { LabCall, LabCallInput, WalkInRow } from '../../../../staff/labWalkIns'
import { Calls } from '../../../../ehr-blue/departments/laboratory/CallPage'
import { callsSeen, callGroups, dueWords, mayWarn, triedWords, withAnswer } from '../../../../ehr-blue/departments/laboratory/calls'
import { Laboratory } from '../../../../ehr-blue/departments/laboratory/Laboratory'
import { labPages } from '../../../../ehr-blue/departments/laboratory/page'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, walkInRequest, walkInRow, type FakeFacility } from '../harness'

/*
 * The calls a laboratory has to make about somebody who walked in: the list on the work list and before the day is closed
 * (CallsCard), and the page of one call (laboratory/calls/:id, …/warn). Every person, number and facility here is made up.
 */
const api = vi.hoisted(() => ({
  labWorkItems: vi.fn(), labWalkInRequest: vi.fn(), labCalls: vi.fn(), saveLabCall: vi.fn(), labResultHistory: vi.fn(), labAccession: vi.fn(), labExecutions: vi.fn(),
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
const ALL = ['lab.work-item.read', 'lab.walk-in.create', 'lab.accession.read', 'lab.execution.read', 'lab.result.enter', 'lab.specimen.collect', 'lab.specimen.receive']
/** Nigeria's clock says 10:00 on Friday 1 January 2027. */
const NOW = Date.parse('2027-01-01T09:00:00.000Z')
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const PATIENT = { person: 'patient' as const, name: 'Ada Example (fictional)', phone: '+2348031234567' }
const DOCTOR = { person: 'outside_doctor' as const, name: 'Dr Demo Outside', phone: '+2348061230000' }
const call = (overrides: Partial<LabCall> = {}): LabCall => ({
  requestId: 'lr-1', number: 'L-000121', workItemId: 'w-1', testName: 'Potassium', about: 'critical', state: 'needed', warned: false, swapOpen: false, sensitive: false,
  since: ago(10), dueAt: ago(-50), lateAt: ago(-230), late: false, name: 'Ada Example (fictional)', resultId: 'result-1', resultVersion: 2,
  people: [PATIENT, DOCTOR], say: ['Your potassium is high. Go to a hospital now.', 'If you can’t, ring us on {phone}.'], tries: 0, lastTry: null, carriedOnBy: null, ...overrides,
})
const revision = (version: number, numericValue: number) => ({ version, resultType: 'numeric', numericValue, textValue: null, unit: 'mmol/L', referenceRange: '3.5-5.1', abnormalFlag: 'critical_candidate',
  entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: ago(20), releasedAt: ago(10), correctionReason: null })
const refusal = (status: number, code: string, more: Record<string, unknown> = {}) => new HidApiError(status, 'not shown', { code, ...more })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })
/** What the server has open. */
let atServer: LabCall[] = []
const calls = (...items: LabCall[]) => { atServer = items }
/** The server in small: each key is saved once, and an answer says how things stand, not that it was heard. */
let kept: { key: string; requestId: string; body: LabCallInput }[] = []
async function serve(_facility: string, requestId: string, body: LabCallInput, key: string) {
  if (!kept.some(one => one.key === key)) {
    kept.push({ key, requestId, body })
    const about = body.about === 'warning' ? 'critical' : body.about
    const closes = body.about !== 'warning' && body.reached && (body.person === 'patient' || body.person === 'guardian' || body.doctorIsContactingPatient === true)
    atServer = atServer.flatMap(one => one.requestId !== requestId || one.about !== about || !body.tests.some(({ workItemId }) => workItemId === one.workItemId) ? [one]
      : closes ? [] : [body.how === 'handed_on' ? { ...one, carriedOnBy: body.carriedOnBy }
        : { ...one, tries: one.tries + 1, lastTry: { at: new Date().toISOString(), person: body.person, how: body.how }, warned: one.warned || (body.about === 'warning' && body.reached && body.person === 'patient') }])
  }
  return { calls: atServer.filter(one => one.requestId === requestId) }
}
/** The next press is saved, and its answer is lost. */
const loseTheAnswer = () => api.saveLabCall.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
/** The next press never arrives. */
const neverArrives = () => api.saveLabCall.mockRejectedValueOnce(lost())

const Where = () => { const { pathname, state } = useLocation(); return <output data-testid="where" data-from={JSON.stringify(state)} hidden>{pathname}</output> }
/** What Back says on the page that was opened. */
const backSays = () => screen.getByTestId('where').dataset.from
const where = () => screen.getByTestId('where').textContent
function as(permissions: readonly string[] = ALL, overrides: Partial<FakeFacility> = {}) { session.facility = fakeFacility([...permissions], overrides) }
const click = async (name: string | RegExp, place: HTMLElement = document.body) => { await act(async () => { const button = within(place).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
/** Refresh does nothing while the list is still being read. */
const refresh = async () => { await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' }).getAttribute('aria-busy')).toBeNull()); await click('Refresh') }
const pick = (name: string | RegExp) => fireEvent.click(screen.getByRole('radio', { name }))
const tick = (...names: (string | RegExp)[]) => { for (const name of names) fireEvent.click(screen.getByRole('checkbox', { name })) }
const type = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
/** As tick, once the result that is to be said is on the page. */
const tell = async (...names: (string | RegExp)[]) => { await screen.findByRole('checkbox', { name: 'Said the result' }); tick(...names) }
const link = (name: string | RegExp) => screen.getByRole('link', { name }).getAttribute('href')
/** Where the focus is, and what is wrong there. */
const wrong = () => [document.activeElement?.id, document.activeElement?.getAttribute('aria-describedby')?.split(' ').map(id => document.getElementById(id)?.textContent).join(' ')
  ?? document.activeElement?.closest('[aria-describedby]')?.getAttribute('aria-describedby')?.split(' ').map(id => document.getElementById(id)?.textContent).join(' ')]
const sent = (at = 0) => api.saveLabCall.mock.calls[at] as [string, string, LabCallInput, string]

const item = (id: string, testName: string, walkIn: Partial<WalkInRow> = {}, overrides: Record<string, unknown> = {}): LabWorkItem => ({
  id, patientId: null, version: 1, status: 'accepted', testName, accessionId: null, accessionNumber: null, acceptedAt: ago(60), priority: 'routine',
  patient: { fullName: 'Ada Example (fictional)', sex: 'female', dateOfBirth: '1984-06-02', healthIdLast4: null }, walkIn: walkInRow(walkIn), ...overrides,
}) as unknown as LabWorkItem

async function list(...items: LabCall[]) {
  calls(...items)
  const view = renderDept(<><Laboratory /><Where /></>, { route: '/provider/laboratory/work' })
  await screen.findByRole('heading', { name: /^Calls to make/ })
  return view
}
const openTill = () => renderDept(labPages.find(({ path }) => path === 'laboratory/till')!.element, { route: '/provider/laboratory/till' })
/** Back from the phone: the page reads again what it shows. */
const back = async () => { await act(async () => { fireEvent(document, new Event('visibilitychange')); await Promise.resolve() }) }
/** The same a while later: a second return within half a second of the first is the same one. */
const later = async () => { await act(async () => { await new Promise(resolve => { setTimeout(resolve, 550) }) }); await back() }
/** The page reads again by itself: from `minutes` on, each time `minute` is called. */
const minutes = () => vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
const minute = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(60_000) }) }
const rows = () => within(screen.getByRole('list', { name: /^Calls to make/ })).getAllByRole('listitem')

async function open(of: LabCall = call(), { warn = false, details = {}, more = {} }: { warn?: boolean; details?: Parameters<typeof walkInRequest>[0]; more?: Record<string, unknown> } = {}) {
  calls(of)
  api.labWalkInRequest.mockResolvedValue({ ...walkInRequest({ dateOfBirth: '1984-06-02', sex: 'female', ...details }), laboratory: { name: 'Demo Laboratory', phone: '+2348099990000' }, ...more })
  renderDept(<><Calls /><Where /></>, { route: `/provider/laboratory/calls/${of.workItemId}${warn ? '/warn' : ''}` })
  await screen.findByRole('group', { name: 'Whom do you call?' })
  await waitFor(() => expect(api.labWalkInRequest).toHaveBeenCalled())
  await act(async () => { await Promise.resolve() })
}

beforeEach(() => {
  callsSeen.clear()
  vi.clearAllMocks(); as()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const mock of Object.values(api)) mock.mockReset()
  api.labWorkItems.mockImplementation(async () => ({ items: [] }))
  api.labExecutions.mockResolvedValue({ items: [] })
  api.labResultHistory.mockResolvedValue({ id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 3, currentReleasedVersion: 2, revisions: [revision(1, 5.9), revision(2, 6.9), revision(3, 4.2)] })
  atServer = []; kept = []
  api.labCalls.mockImplementation(async () => ({ items: [...atServer] }))
  api.saveLabCall.mockImplementation(serve)
})
afterEach(() => { vi.useRealTimers() })

/** Where it is settled whose sample it is. */
const WHOSE = '/provider/laboratory/requests/lr-1/whose-sample'

describe('the calls on the work list', () => {
  it('says who must be called, why, by when, and that nobody gets an alarm', async () => {
    await list(call(), call({ requestId: 'lr-2', number: 'L-000130', workItemId: 'w-9', name: 'Bola Example', testName: 'Malaria parasite test', about: 'new_sample', state: null, dueAt: null, lateAt: null, tries: 2, lastTry: { at: ago(5), person: 'patient', how: 'phone' }, carriedOnBy: 'Chidi Example' }))
    expect(screen.getByRole('heading', { name: 'Calls to make (2)' })).toBeTruthy()
    expect(screen.getByText('This list is the only reminder. Nobody gets an alarm.')).toBeTruthy()
    expect(rows().map(row => row.textContent)).toEqual([
      'Critical: call needed.Ada Example (fictional) · PotassiumL-000121 · Call by 10:50, never later than 13:50.Call: Ada Example (fictional), Potassium',
      'A new sample is needed. Call the patient.Bola Example · Malaria parasite testL-000130Tried 2 times, last at 09:55: the patient.Chidi Example goes on with this.Call: Bola Example, Malaria parasite test',
    ])
    expect(link('Call: Ada Example (fictional), Potassium')).toBe('/provider/laboratory/calls/w-1/critical')
    // The number is on the page of the call: the list names nobody's.
    expect(document.body.textContent).not.toContain('0803')
  })

  it('keeps the server’s order, and makes one call of several tests with the same thing to say', async () => {
    await list(call({ workItemId: 'w-5', requestId: 'lr-5', name: 'Bola Example', about: 'correction', state: null }), call(), call({ workItemId: 'w-2', testName: 'Sodium' }), call({ workItemId: 'w-3', testName: 'HIV', sensitive: true }))
    expect(rows()).toHaveLength(3)
    expect(screen.getAllByRole('link', { name: /^Call: / }).map(({ textContent }) => textContent)).toEqual(['Call: Bola Example, Potassium', 'Call: Ada Example (fictional), Potassium, Sodium', 'Call: Ada Example (fictional), HIV'])
  })

  it.each([
    ['one to check', { state: 'check_first' }, 'Critical: check now.', /^Check it: /],
    ['one to release', { state: 'release_first' }, 'Critical: release now.', /^Release it: /],
  ])('sends %s to the test itself, and doesn’t offer the call', async (_what, more, words, name) => {
    await list(call(more))
    expect(rows()[0]!.textContent).toContain(words)
    expect(link(name)).toBe('/provider/laboratory/work/w-1')
    expect(screen.queryByRole('link', { name: /^(Call|Warn)/ })).toBeNull()
  })

  it('offers the warning once it waited 30 minutes for its check, and not before or twice', async () => {
    await list(call({ state: 'check_first', since: ago(31) }), call({ requestId: 'lr-2', workItemId: 'w-2', name: 'Bola Example', state: 'check_first', since: ago(29) }), call({ requestId: 'lr-3', workItemId: 'w-3', name: 'Chidi Example', state: 'check_first', since: ago(50), warned: true }))
    expect(screen.getAllByRole('link', { name: /^Warn the patient/ }).map(({ textContent }) => textContent)).toEqual(['Warn the patient: Ada Example (fictional), Potassium'])
    expect(link(/^Warn the patient/)).toBe('/provider/laboratory/calls/w-1/warn')
    expect(rows().map(row => /Not checked\. You may warn the patient\./.test(row.textContent!))).toEqual([true, false, false])
    expect(rows()[2]!.textContent).toContain('The patient was warned.')
  })

  it('speaks for each result that waits for its check by itself: one was warned of, one may be, one not yet', async () => {
    const waits = (workItemId: string, testName: string, more: Partial<LabCall>) => call({ workItemId, testName, state: 'check_first', ...more })
    await list(waits('w-1', 'Potassium', { since: ago(70), warned: true }), waits('w-2', 'Creatinine', { since: ago(40) }), waits('w-3', 'Glucose', { since: ago(10) }))
    expect(rows().map(row => [/The patient was warned/.test(row.textContent!), /You may warn the patient/.test(row.textContent!)])).toEqual([[true, false], [false, true], [false, false]])
    expect(link(/^Warn the patient/)).toBe('/provider/laboratory/calls/w-2/warn')
  })

  it('joins no two tests with other words to say, other tries, somebody else who goes on, or only one that was warned of', async () => {
    await list(call(), call({ workItemId: 'w-2', say: ['Something else.'] }), call({ workItemId: 'w-3', tries: 2, lastTry: { at: ago(5), person: 'patient', how: 'phone' } }), call({ workItemId: 'w-4', carriedOnBy: 'Chidi Example' }), call({ workItemId: 'w-5' }), call({ workItemId: 'w-6', warned: true }))
    expect(rows().map(row => row.querySelector('a')!.getAttribute('href'))).toEqual(['w-1', 'w-2', 'w-3', 'w-4', 'w-6'].map(id => `/provider/laboratory/calls/${id}/critical`))
  })

  it('shows the most urgent time of the tests in a row', async () => {
    await list(call({ about: 'correction', state: null, dueAt: ago(-50), lateAt: null }), call({ workItemId: 'w-2', testName: 'Sodium', about: 'correction', state: null, dueAt: ago(90), lateAt: null, late: true }))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]!.textContent).toContain('Late. It was due by 08:30.')
  })

  it('shows the earliest time it may never pass, whichever test has it', async () => {
    await list(call(), call({ workItemId: 'w-2', testName: 'Sodium', lateAt: ago(-120) }))
    expect(rows().map(row => row.textContent)).toEqual([expect.stringContaining('never later than 12:00.')])
  })

  it('stays on the page while it is read again after a failure, and keeps the focus', async () => {
    api.labCalls.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))
    renderDept(<Laboratory />, { route: '/provider/laboratory/work' })
    await screen.findByText('Couldn’t load the calls')
    let answer: () => void = () => undefined
    api.labCalls.mockReturnValueOnce(new Promise(resolve => { answer = () => resolve({ items: [call()] }) }))
    await click('Try again')
    expect(screen.getByRole('heading', { name: 'Calls to make' })).toBeTruthy()
    expect(document.activeElement?.textContent).toBe('Try again')
    await act(async () => { answer() })
    expect(rows()).toHaveLength(1)
  })

  it('leaves each result that waits for its release in a row of its own', async () => {
    await list(call({ state: 'release_first' }), call({ state: 'release_first', workItemId: 'w-2', testName: 'Sodium' }))
    expect(screen.getAllByRole('link', { name: /^Release it/ }).map(of => of.getAttribute('href'))).toEqual(['/provider/laboratory/work/w-1', '/provider/laboratory/work/w-2'])
  })

  it('reads itself again every minute, as nobody gets an alarm, and lets a call fall due', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: NOW })
    const minutes = (count: number) => act(async () => { await vi.advanceTimersByTimeAsync(count * 60_000) })
    openTill(); await minutes(0.1)
    expect(screen.getByText('Nobody to call now.')).toBeTruthy()
    calls(call({ dueAt: ago(-5), lateAt: ago(-30) }))
    await minutes(1)
    expect(rows()[0]!.textContent).toContain('Call by 10:05')
    await minutes(5)
    expect(rows()[0]!.textContent).toContain('Due since 10:05')
    await minutes(25)
    expect(rows()[0]!.textContent).toContain('Late. It was due by 10:05.')
    // Nobody looks at a page that is hidden.
    const reads = api.labCalls.mock.calls.length, hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await minutes(3)
    expect(api.labCalls.mock.calls.length).toBe(reads)
    hidden.mockRestore()
  })

  it.each([404, 501])('keeps what it showed when the server stops knowing it (%i)', async status => {
    await list(call())
    api.labCalls.mockRejectedValueOnce(refusal(status, 'API_ROUTE_NOT_FOUND'))
    await refresh()
    expect(await screen.findByText('Couldn’t load the calls')).toBeTruthy()
    expect(screen.getByText('Try again in a moment. What is shown may be old.')).toBeTruthy()
    expect(rows()).toHaveLength(1)
  })

  it('goes on showing it when other failures follow, and says so', async () => {
    await list(call())
    for (const [status, code] of [[404, 'API_ROUTE_NOT_FOUND'], [503, 'SERVICE_UNAVAILABLE'], [501, 'API_ROUTE_NOT_FOUND']] as const) {
      api.labCalls.mockRejectedValueOnce(refusal(status, code))
      await refresh()
      expect([rows().length, screen.getAllByText(/What is shown may be old/).length]).toEqual([1, 1])
    }
    await refresh()
    expect([rows().length, screen.queryByText(/What is shown may be old/)]).toEqual([1, null])
  })

  it('stays away where the server doesn’t have the calls yet, also when the connection is lost in between', async () => {
    api.labCalls.mockRejectedValueOnce(refusal(404, 'API_ROUTE_NOT_FOUND'))
    renderDept(<Laboratory />, { route: '/provider/laboratory/work' })
    await screen.findByRole('heading', { name: 'Work list' })
    api.labCalls.mockRejectedValueOnce(lost())
    await refresh()
    await waitFor(() => expect(api.labCalls).toHaveBeenCalledTimes(2))
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByText(/Calls to make|Couldn’t load the calls/)).toBeNull()
    calls(call())
    await refresh()
    expect(await screen.findByRole('heading', { name: 'Calls to make (1)' })).toBeTruthy()
  })

  it('says that it can’t be read, also on a page opened again, once it was there', async () => {
    const view = await list(call())
    view.unmount()
    api.labCalls.mockRejectedValueOnce(refusal(404, 'API_ROUTE_NOT_FOUND'))
    renderDept(<Laboratory />, { route: '/provider/laboratory/work' })
    expect(await screen.findByText('Couldn’t load the calls')).toBeTruthy()
    expect(screen.queryByText('Nobody to call now.')).toBeNull()
  })

  it('says that it is still loading when that takes long, and nothing before', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
    api.labCalls.mockReturnValue(new Promise(() => undefined)); openTill()
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(screen.queryByText('Loading the calls…')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(screen.getByText('Loading the calls…').closest('[role=status]')).toBeTruthy()
    expect(screen.queryByText('Nobody to call now.')).toBeNull()
  })

  it('says to keep somebody whose result was taken back, if they are still here', async () => {
    await list(call({ about: 'ended', state: null }))
    expect(screen.getByText('Still here? If a new sample can be tested and checked within 30 minutes, do that first and ask them to stay.')).toBeTruthy()
  })

  it('says when there is nobody to call', async () => {
    await list()
    expect(screen.getByText('Nobody to call now.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Hand on for the night' })).toBeNull()
  })

  it('never says that there is nobody when the calls couldn’t be read, and reads them again', async () => {
    api.labCalls.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))
    renderDept(<Laboratory />, { route: '/provider/laboratory/work' })
    expect(await screen.findByText('Couldn’t load the calls')).toBeTruthy()
    expect(screen.queryByText('Nobody to call now.')).toBeNull()
    calls(call())
    await click('Try again')
    expect(await screen.findByText('Critical: call needed.')).toBeTruthy()
    expect(screen.queryByText('Couldn’t load the calls')).toBeNull()
  })

  it('is read again with the work list', async () => {
    await list(call())
    expect(api.labCalls).toHaveBeenCalledTimes(1)
    calls()
    await refresh()
    expect(await screen.findByText('Nobody to call now.')).toBeTruthy()
  })

  it.each([
    ['at a real facility', () => as(ALL, { id: REAL_LAB })],
    ['to somebody who can’t make a call', () => as(ALL.filter(name => name !== 'lab.result.enter'))],
  ])('isn’t there, and asks the server nothing, %s', async (_who, sign) => {
    sign(); calls(call())
    renderDept(<Laboratory />, { route: '/provider/laboratory/work' })
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalled())
    await screen.findByRole('searchbox', { name: 'Search the work list' })
    expect(screen.queryByRole('heading', { name: /^Calls to make/ })).toBeNull()
    expect(api.labCalls).not.toHaveBeenCalled()
  })

  it('leaves the work list as it was where the server doesn’t have the calls yet', async () => {
    api.labCalls.mockRejectedValue(refusal(404, 'NOT_FOUND'))
    renderDept(<Laboratory />, { route: '/provider/laboratory/work' })
    await waitFor(() => expect(api.labCalls).toHaveBeenCalled())
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('heading', { name: /^Calls to make/ })).toBeNull()
    expect(screen.queryByText('Couldn’t load the calls')).toBeNull()
  })

  it('is on the page where the day is closed too, at the demo facilities only', async () => {
    as([...ALL, 'billing.shift.own']); calls(call()); openTill()
    expect(await screen.findByText('Critical: call needed.')).toBeTruthy()
  })

  it.each([
    ['at a real facility', [...ALL, 'billing.shift.own'], { id: REAL_LAB }],
    ['for a cashier who makes no calls', ['lab.work-item.read', 'billing.shift.own'], {}],
  ])('isn’t asked for before the day is closed %s', async (_where, permissions, overrides) => {
    as(permissions, overrides); calls(call()); openTill()
    expect(await screen.findByRole('heading', { name: 'End of day' })).toBeTruthy()
    await act(async () => { await Promise.resolve() })
    expect(api.labCalls).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: /^Calls to make/ })).toBeNull()
  })
})

describe('a call about a sample that may be someone else’s, on the list', () => {
  const here = () => rows()[0]!
  const buttons = () => within(here()).getAllByRole('link').map(of => [of.textContent!.replace(/: .*/, ''), of.getAttribute('href')])
  it('is a warning at once where the result is released', async () => {
    await list(call({ swapOpen: true }))
    expect(here().textContent).toContain('It may be someone else’s sample. Warn them without the value.')
    expect(buttons()).toEqual([['Warn the patient', '/provider/laboratory/calls/w-1/critical'], ['Whose sample is it?', WHOSE]])
  })
  it('is to be settled first where a result changed, or they were warned', async () => {
    await list(call({ swapOpen: true, about: 'correction', state: null }))
    expect(here().textContent).toContain('Settle first whose sample it is.')
    expect(buttons()).toEqual([['Whose sample is it?', WHOSE]])
    calls(call({ swapOpen: true, warned: true })); await back()
    await waitFor(() => expect(here().textContent).toContain('The patient was warned.'))
    expect(here().textContent).toContain('Settle first whose sample it is.')
    expect(buttons()).toEqual([['Whose sample is it?', WHOSE]])
  })
  it('leads there with the way back to the calls', async () => {
    await list(call({ swapOpen: true }))
    fireEvent.click(within(here()).getByRole('link', { name: /^Whose sample is it/ }))
    expect([where(), backSays()]).toEqual([WHOSE, expect.stringContaining('"Back to the calls"')])
  })
  it('sends who can’t settle it to a colleague', async () => {
    as(ALL.filter(name => name !== 'lab.walk-in.create'))
    await list(call({ swapOpen: true }))
    expect(here().textContent).toContain('It may be someone else’s sample. Warn them without the value. Ask a colleague in the laboratory who can.')
    expect(buttons()).toEqual([['Warn the patient', '/provider/laboratory/calls/w-1/critical']])
  })
  it('changes nothing for one that was taken back, or a new sample', async () => {
    await list(call({ swapOpen: true, about: 'ended', state: null }))
    expect(buttons()).toEqual([['Call', '/provider/laboratory/calls/w-1/ended']])
    expect(here().textContent).not.toContain('sample it is')
  })
  it('stands apart from another test of the same patient', async () => {
    await list(call({ swapOpen: true }), call({ workItemId: 'w-2', testName: 'Sodium' }))
    expect(rows()).toHaveLength(2)
  })
  it('is one call with another test that needs a new sample', async () => {
    const again = { about: 'new_sample', state: null, resultId: null, resultVersion: null } as const
    await list(call({ ...again, swapOpen: true }), call({ ...again, workItemId: 'w-2', testName: 'Sodium' }))
    expect(rows()).toHaveLength(1)
  })
  it.each<[string, Partial<LabCall>, string, string]>([
    ['released and critical', {}, 'Critical. Don’t say the value yet.', 'Critical: call needed.'],
    ['checked and critical', { state: 'release_first' }, 'Critical. Don’t say the value yet.', 'Critical: release now.'],
    ['changed', { about: 'correction', state: null }, 'The result changed. Don’t tell them yet.', 'The result changed. Tell them.'],
    ['not checked yet', { state: 'check_first' }, 'Critical: check now.', 'Critical. Don’t say the value yet.'],
  ])('asks for nothing that has to wait: %s', async (_what, of, words, never) => {
    await list(call({ ...of, swapOpen: true }))
    expect(here().textContent).toContain(words)
    expect(here().textContent).not.toContain(never)
  })
})

describe('the list after a save', () => {
  const A = call(), B = call({ workItemId: 'w-2', testName: 'Sodium' }), C = call({ requestId: 'lr-9', workItemId: 'w-9' }), NEW = call({ workItemId: 'w-4', testName: 'Glucose' })
  const ids = (items: readonly LabCall[]) => items.map(({ workItemId, resultVersion, tries }) => `${workItemId} v${resultVersion} ${tries}`)
  it.each([
    ['takes away what was sent and isn’t open any more', [C, A, B], [A], [B], ['w-9 v2 0', 'w-2 v2 0']],
    ['keeps what wasn’t sent, though the answer doesn’t know it', [A, B, C], [A], [], ['w-2 v2 0', 'w-9 v2 0']],
    ['has what the answer says of what is still open', [A, B], [A], [{ ...A, tries: 1 }, B], ['w-1 v2 1', 'w-2 v2 0']],
    ['keeps a newer result than the answer’s', [{ ...A, resultVersion: 3 }, B], [A], [{ ...A, tries: 1 }, B], ['w-1 v3 0', 'w-2 v2 0']],
    ['keeps a newer result than the one that was told', [{ ...A, resultVersion: 3 }], [A], [], ['w-1 v3 0']],
    ['keeps another call about the same test', [A, { ...A, about: 'new_sample', resultVersion: null }], [A], [], ['w-1 vnull 0']],
    ['has what the answer adds beside the same patient’s', [C, B], [B], [NEW, B], ['w-9 v2 0', 'w-4 v2 0', 'w-2 v2 0']],
    ['or first', [C], [A], [NEW], ['w-4 v2 0', 'w-9 v2 0']],
    ['doesn’t put back one that a newer reading has no more', [C], [A], [A], ['w-9 v2 0']],
    ['keeps what a newer reading says of the same result', [{ ...A, tries: 5 }], [A], [{ ...A, tries: 1 }], ['w-1 v2 5']],
    ['has what the answer says also where the call fell late meanwhile', [{ ...A, late: true }], [A], [{ ...A, tries: 1 }], ['w-1 v2 1']],
    ['doesn’t put back one that wasn’t sent and is closed since', [C], [B], [A, { ...B, tries: 1 }], ['w-9 v2 0'], [A, B, C]],
  ] as [string, LabCall[], LabCall[], LabCall[], string[], LabCall[]?][])('%s', (_what, items, sent, answer, left, known = sent) => { expect(ids(withAnswer(items, sent, answer, known))).toEqual(left) })
})

describe('the words of a call', () => {
  it.each<[string, Partial<LabCall>, ReturnType<typeof dueWords>]>([
    ['before it is due', {}, { text: 'Call by 10:50, never later than 13:50.', tone: 'neutral' }],
    ['once it is due', { dueAt: ago(5) }, { text: 'Due since 09:55, never later than 13:50.', tone: 'danger' }],
    ['once it is late', { dueAt: ago(300), lateAt: ago(1) }, { text: 'Late. It was due by 05:00.', tone: 'danger' }],
    ['where the server says it is late', { dueAt: null, lateAt: null, late: true }, { text: 'Late.', tone: 'danger' }],
    ['without a last time where it isn’t critical', { about: 'correction' }, { text: 'Call by 10:50.', tone: 'neutral' }],
    ['with no time', { dueAt: null, lateAt: null }, null],
  ])('%s', (_when, more, words) => { expect(dueWords(call(more), NOW)).toEqual(words) })

  it('says what was tried', () => {
    expect([triedWords(call(), NOW), triedWords(call({ tries: 1, lastTry: { at: ago(3), person: null, how: 'message' } }), NOW), triedWords(call({ tries: 3, lastTry: null }), NOW)])
      .toEqual([null, 'Tried once, last at 09:57.', 'Tried 3 times.'])
  })

  it('lets nobody be warned of what was checked, or is no critical result', () => {
    const waited = { since: ago(60) }
    expect([call({ ...waited, state: 'check_first' }), call({ ...waited, state: 'needed' }), call({ ...waited, state: 'check_first', about: 'correction' }), call({ since: null, state: 'check_first' })].map(of => mayWarn(of, NOW))).toEqual([true, false, false, false])
  })

  it('doesn’t join two requests, or two things to say', () => {
    expect(callGroups([call(), call({ requestId: 'lr-2' }), call({ about: 'correction', state: null }), call({ state: 'release_first' })])).toHaveLength(4)
  })
})

describe('on a test’s own page', () => {
  async function own(row: Partial<WalkInRow>, permissions = ALL) {
    as(permissions); calls()
    api.labWorkItems.mockResolvedValue({ items: [item('w-1', 'Potassium', row, { accessionId: 'acc-1', accessionNumber: 'ACC-1', specimenStatuses: ['received'], executionStatuses: ['completed'], resultStatuses: ['released'] })] })
    api.labWalkInRequest.mockResolvedValue(walkInRequest())
    api.labAccession.mockResolvedValue({ id: 'acc-1', accessionNumber: 'ACC-1', workItemId: 'w-1', status: 'open', specimens: [] })
    renderDept(<Laboratory />, { route: '/provider/laboratory/work/w-1' })
    await screen.findByRole('heading', { level: 1, name: 'Potassium' })
  }
  it('goes to the call', async () => {
    await own({ call: { about: 'critical', state: 'needed' } })
    expect(link('Call')).toBe('/provider/laboratory/calls/w-1/critical')
  })
  it('goes to the warning too, where the sample may be someone else’s', async () => {
    await own({ swap: 'asked', call: { about: 'critical', state: 'needed' } })
    expect(link('Warn the patient')).toBe('/provider/laboratory/calls/w-1/critical')
  })
  it.each<[string, Partial<WalkInRow>, string[]]>([
    ['to be checked first', { call: { about: 'critical', state: 'check_first' } }, ALL],
    ['to be released first', { call: { about: 'critical', state: 'release_first' } }, ALL],
    ['another’s to make', { call: { about: 'critical', state: 'needed' } }, ALL.filter(name => name !== 'lab.result.enter')],
    ['none', { swap: 'asked' }, ALL],
    ['to be settled first whose sample it is', { swap: 'asked', call: { about: 'correction' } }, ALL],
  ])('not where it is %s', async (_what, row, permissions) => {
    await own(row, permissions)
    expect(screen.queryByRole('link', { name: 'Call' })).toBeNull()
  })
})

describe('handing the calls on for the night', () => {
  const sheet = () => screen.getByRole('dialog')
  it('wants a name, saves each call once, and keeps them on the list', async () => {
    await list(call(), call({ requestId: 'lr-2', workItemId: 'w-2', name: 'Bola Example', about: 'new_sample', state: null, resultId: 'result-old' }))
    await click('Hand on for the night')
    expect(sheet().textContent).toContain('Who goes on with these 2 calls? They stay on the list until somebody is reached.')
    await click('Hand on', sheet())
    expect(wrong()[1]).toBe('Type the name of who goes on.')
    expect(api.saveLabCall).not.toHaveBeenCalled()
    type('Name of who goes on', '  Chidi   Example ')
    const reads = api.labCalls.mock.calls.length
    await click('Hand on', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.saveLabCall).toHaveBeenCalledTimes(2)
    expect(sent().slice(0, 3)).toEqual([DEMO_LABORATORY_ID, 'lr-1', { about: 'critical', tests: [{ workItemId: 'w-1', resultId: 'result-1', resultVersion: 2 }], how: 'handed_on', person: null, reached: false, identityChecked: false,
      valueSaid: false, readBack: false, doctorIsContactingPatient: null, testRepeated: null, carriedOnBy: 'Chidi Example', note: null, happenedAt: null }])
    expect(sent(1)[2].tests).toEqual([{ workItemId: 'w-2', resultId: null, resultVersion: null }])
    expect(screen.getByText('Handed on to Chidi Example.').closest('[role=status]')).toBeTruthy()
    expect(api.labCalls.mock.calls.length).toBe(reads + 1)
    expect(rows()).toHaveLength(2)
  })

  it('says which wasn’t saved, and sends only that one again, with the same key', async () => {
    await list(call(), call({ requestId: 'lr-2', workItemId: 'w-2', name: 'Bola Example' }))
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(lost())
    await click('Hand on', sheet())
    expect(within(sheet()).getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual(['Ada Example (fictional), Potassium: we don’t know yet if this was saved.'])
    await click('Hand on', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.saveLabCall).toHaveBeenCalledTimes(3)
    expect(sent(2)).toEqual(sent(0))
  })

  it('needs nobody for a call that a colleague closed meanwhile', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls()
    await click('Hand on', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Nobody to call now.')).toBeTruthy()
    // Nobody goes on with anything: it isn't said.
    expect(screen.queryByText(/Handed on to/)).toBeNull()
    expect(screen.getByText('Nothing to call about any more.').closest('[role=status]')).toBeTruthy()
  })

  it('hands on what is left of a call about two tests when one of them was closed meanwhile', async () => {
    const one = call({ about: 'new_sample', state: null }), two = call({ about: 'new_sample', state: null, workItemId: 'w-2', testName: 'Sodium' })
    await list(one, two)
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls(two)
    await click('Hand on', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.saveLabCall.mock.calls.map(([, , body]) => (body as LabCallInput).tests.map(({ workItemId }) => workItemId))).toEqual([['w-1', 'w-2'], ['w-2']])
    expect(screen.getByText('Handed on to Chidi Example.')).toBeTruthy()
  })

  it('hands on the newer result, and no call that wasn’t on the list when it was pressed', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_CHANGED')); calls(call({ resultVersion: 3 }), call({ requestId: 'lr-9', workItemId: 'w-9', name: 'Dayo Example' }))
    await click('Hand on', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.saveLabCall.mock.calls.map(([, , body]) => (body as LabCallInput).tests)).toEqual([[{ workItemId: 'w-1', resultId: 'result-1', resultVersion: 2 }], [{ workItemId: 'w-1', resultId: 'result-1', resultVersion: 3 }]])
    // The one that came in since belongs to nobody yet, so the list doesn't say that all is handed on.
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByText('Handed on to Chidi Example.')).toBeNull()
  })

  describe('while another call comes in', () => {
    const BOLA = call({ requestId: 'lr-9', number: 'L-000190', workItemId: 'w-9', name: 'Bola Example' })
    const NOT_YET = 'Nobody goes on with this call yet: Bola Example, Potassium.'
    const begin = async () => { await list(call()); await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example') }
    /** Presses Hand on, and holds the answer back. */
    async function slowly() {
      let finish: () => void = () => undefined
      api.saveLabCall.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await new Promise<void>(resolve => { finish = resolve }); return serve(...asked) })
      await click('Hand on', sheet())
      return async () => { await act(async () => { finish() }) }
    }

    it.each<[string, () => void]>([
      ['the next reading fails', () => api.labCalls.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))],
      ['the next reading takes long', () => api.labCalls.mockReturnValueOnce(new Promise(() => undefined))],
    ])('keeps it on the list, and says that nobody goes on with it: %s', async (_what, then) => {
      await begin()
      const finish = await slowly()
      calls(call(), BOLA)
      await back()
      then()
      await finish()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(rows().map(row => row.textContent)).toEqual([expect.stringContaining('Chidi Example goes on with this.'), expect.stringContaining('Bola Example · Potassium')])
      expect(screen.getByText(NOT_YET).closest('[role=status]')).toBeTruthy()
      expect(screen.queryByText('Handed on to Chidi Example.')).toBeNull()
    })

    it.each<[string, () => void]>([
      ['the next reading fails', () => api.labCalls.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))],
      ['the next reading takes long', () => api.labCalls.mockReturnValueOnce(new Promise(() => undefined))],
    ])('keeps it also where the list was read again after a refusal: %s', async (_what, then) => {
      await begin()
      api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_CHANGED')); calls(call({ resultVersion: 3 }))
      let finish: () => void = () => undefined
      api.saveLabCall.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await new Promise<void>(resolve => { finish = resolve }); return serve(...asked) })
      await click('Hand on', sheet())
      calls(call({ resultVersion: 3 }), BOLA); await back()
      then()
      await act(async () => { finish() })
      expect(screen.getByText(NOT_YET)).toBeTruthy()
      expect(rows()).toHaveLength(2)
    })

    it('keeps another test of the same patient that came in while the next request was saved', async () => {
      const sodium = call({ workItemId: 'w-3', testName: 'Sodium', resultId: 'result-3', say: ['Something else.'] })
      await list(call(), BOLA); await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
      let finish: () => void = () => undefined
      api.saveLabCall.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => serve(...asked))
      api.saveLabCall.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await new Promise<void>(resolve => { finish = resolve }); return serve(...asked) })
      await click('Hand on', sheet())
      calls(call(), sodium, BOLA); await back()
      api.labCalls.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))
      await act(async () => { finish() })
      expect(screen.getByText('Nobody goes on with this call yet: Ada Example (fictional), Sodium.')).toBeTruthy()
      expect(rows()).toHaveLength(3)
    })

    it('never closes as if all were done, and says so until that one is handed on too', async () => {
      await begin()
      calls(call(), BOLA)
      await click('Hand on', sheet())
      expect(await screen.findByText(NOT_YET)).toBeTruthy()
      await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
      await click('Hand on', sheet())
      expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
      expect(screen.queryByText(NOT_YET)).toBeNull()
    })

    it('says so too where the one that was shown needs nobody any more', async () => {
      await begin()
      calls(BOLA)
      api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN'))
      await click('Hand on', sheet())
      expect(await screen.findByText(NOT_YET)).toBeTruthy()
      expect(rows()).toHaveLength(1)
    })
  })

  it('stays open when a colleague closes the last one, and then leaves the focus beside what it says', async () => {
    await list(call())
    await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
    calls()
    await back()
    await waitFor(() => expect(sheet().textContent).toContain('Nothing to call about any more.'))
    expect((screen.getByLabelText('Name of who goes on') as HTMLInputElement).value).toBe('Chidi Example')
    await click('Hand on', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.saveLabCall).not.toHaveBeenCalled()
    expect(document.activeElement?.textContent).toBe('Nothing to call about any more.')
    expect(document.activeElement?.getAttribute('role')).toBe('status')
  })

  it('never says that it wasn’t handed on where that isn’t known', async () => {
    await list(call())
    await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
    expect(sheet().textContent).toContain('Who goes on with this call? It stays on the list until somebody is reached.')
    loseTheAnswer()
    await click('Hand on', sheet())
    expect(within(sheet()).getByRole('alert').textContent).toContain('It isn’t clear yet what was handed on')
    expect(sheet().textContent).not.toContain('Not handed on')
  })

  it('starts afresh when it is opened again: no name and no failure of before', async () => {
    await list(call())
    await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(403, 'WALK_IN_ACCESS_DENIED'))
    await click('Hand on', sheet())
    expect(within(sheet()).getByRole('alert')).toBeTruthy()
    await click('Cancel', sheet())
    await click('Hand on for the night')
    expect((screen.getByLabelText('Name of who goes on') as HTMLInputElement).value).toBe('')
    expect(within(sheet()).queryByRole('alert')).toBeNull()
  })

  it('reads the calls again where the request isn’t found, and says so where calls can’t be saved yet', async () => {
    await list(call())
    await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(501, 'API_ROUTE_NOT_FOUND'))
    await click('Hand on', sheet())
    expect(within(sheet()).getByRole('alert').textContent).toContain('Ada Example (fictional), Potassium: this can’t be saved here yet.')
    api.saveLabCall.mockRejectedValueOnce(refusal(404, 'WALK_IN_REQUEST_NOT_FOUND')); calls()
    await click('Hand on', sheet())
    expect(await screen.findByText('Nothing to call about any more.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is another hand-over in a sheet opened again: a new key', async () => {
    await list(call())
    for (const last of [false, true]) {
      await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
      if (!last) neverArrives()
      await click('Hand on', sheet())
      if (!last) await click('Cancel', sheet())
    }
    expect(sent(1)[2]).toEqual(sent(0)[2])
    expect(sent(1)[3]).not.toBe(sent(0)[3])
  })

  it('keeps the calls of other patients on the list where it had to read it again in between', async () => {
    await list(call())
    await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_CHANGED'))
    calls(call({ resultVersion: 3 }), call({ requestId: 'lr-9', workItemId: 'w-9', name: 'Bola Example', carriedOnBy: 'Dayo Example' }))
    api.labCalls.mockImplementationOnce(async () => ({ items: [...atServer] })).mockReturnValueOnce(new Promise(() => undefined))
    await click('Hand on', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(rows().map(row => row.textContent)).toEqual([expect.stringContaining('Chidi Example goes on with this.'), expect.stringContaining('Bola Example')])
  })

  it('says it only as long as every call on the list was handed on', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    await click('Hand on', sheet())
    expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
    calls(call({ carriedOnBy: 'Chidi Example' }), call({ requestId: 'lr-9', workItemId: 'w-9', name: 'Dayo Example' }))
    await refresh()
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByText('Handed on to Chidi Example.')).toBeNull()
  })

  it('keeps the key after a lost answer also where the next one says nothing of it', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(429, 'RATE_LIMITED'))
    for (let press = 0; press < 3; press++) await click('Hand on', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(new Set(api.saveLabCall.mock.calls.map(([, , , key]) => key)).size).toBe(1)
  })

  it('reads the calls again after a refusal, with the sheet still open', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValue(refusal(409, 'RESULT_CHANGED'))
    const reads = api.labCalls.mock.calls.length
    await click('Hand on', sheet())
    expect(within(sheet()).getByRole('listitem').textContent).toBe('Ada Example (fictional), Potassium: There is a newer result. Look at it before you call.')
    // Once to hand on what is open now, and once for the list behind the sheet.
    expect(api.labCalls.mock.calls.length).toBe(reads + 2)
    expect(screen.queryByText(/The others are handed on/)).toBeNull()
  })

  it('never says a name that the list doesn’t: a lost press saved after all, then a colleague’s name, then the first again', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    loseTheAnswer()
    await click('Hand on', sheet())
    expect(within(sheet()).getByText(/Press Hand on again\. What is saved isn’t saved twice\./)).toBeTruthy()
    type('Name of who goes on', 'Dayo Example')
    await click('Hand on', sheet())
    expect(await screen.findByText('Handed on to Dayo Example.')).toBeTruthy()
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    await click('Hand on', sheet())
    expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
    expect(kept.map(({ body }) => body.carriedOnBy)).toEqual(['Chidi Example', 'Dayo Example', 'Chidi Example'])
    expect(rows()[0]!.textContent).toContain('Chidi Example goes on with this.')
  })

  it('says it again where a colleague named somebody else while the answer was lost', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    loseTheAnswer()
    await click('Hand on', sheet())
    calls(call({ carriedOnBy: 'Dayo Example' }))
    await click('Hand on', sheet())
    expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
    expect(kept.map(({ body }) => body.carriedOnBy)).toEqual(['Chidi Example', 'Chidi Example'])
    expect(rows()[0]!.textContent).toContain('Chidi Example goes on with this.')
  })

  it('doesn’t say it where the server has another name all the same', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockImplementation(async () => ({ calls: [call({ carriedOnBy: 'Dayo Example' })] }))
    await click('Hand on', sheet())
    expect(within(sheet()).getByRole('listitem').textContent).toBe('Ada Example (fictional), Potassium: not handed on yet.')
    expect(screen.queryByText(/Handed on to/)).toBeNull()
  })

  describe('with two calls of which one wasn’t saved', () => {
    const other = { requestId: 'lr-2', workItemId: 'w-2', name: 'Bola Example', number: 'L-000122' }
    /** The first is saved for Chidi, and the second is refused. */
    const half = async () => {
      await list(call(), call(other))
      await click('Hand on for the night')
      type('Name of who goes on', 'Chidi Example')
      api.saveLabCall.mockImplementationOnce(serve).mockRejectedValueOnce(refusal(429, 'RATE_LIMITED'))
      await click('Hand on', sheet())
      expect(sheet().textContent).toContain('The others are handed on.')
      expect(sheet().textContent).not.toContain('Press Hand on again.')
    }
    it('sends only the other one again', async () => {
      await half()
      await click('Hand on', sheet())
      expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
      expect(kept.map(({ requestId }) => requestId)).toEqual(['lr-1', 'lr-2'])
    })
    it('gives both to the new name when it is changed', async () => {
      await half()
      type('Name of who goes on', 'Dayo Example')
      await click('Hand on', sheet())
      expect(await screen.findByText('Handed on to Dayo Example.')).toBeTruthy()
      expect(kept.map(({ requestId, body }) => [requestId, body.carriedOnBy])).toEqual([['lr-1', 'Chidi Example'], ['lr-1', 'Dayo Example'], ['lr-2', 'Dayo Example']])
    })
    it('says so also where a colleague closed the other one meanwhile', async () => {
      await list(call(), call(other)); await click('Hand on for the night'); type('Name of who goes on', 'Chidi Example')
      const closes = async () => { calls(...atServer.filter(({ requestId }) => requestId === 'lr-1')); throw refusal(409, 'CALL_NOT_OPEN') }
      api.saveLabCall.mockImplementationOnce(serve).mockImplementationOnce(closes)
      await click('Hand on', sheet())
      expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
      expect(kept.map(({ requestId }) => requestId)).toEqual(['lr-1'])
    })
    it('claims no others for a new name that got none', async () => {
      await half()
      type('Name of who goes on', 'Dayo Example')
      api.saveLabCall.mockRejectedValue(refusal(429, 'RATE_LIMITED'))
      await click('Hand on', sheet())
      expect(within(sheet()).getAllByRole('listitem')).toHaveLength(2)
      expect(sheet().textContent).not.toContain('The others are handed on.')
    })
    it('hands on the newer result of the first one too', async () => {
      await half()
      calls(call({ resultVersion: 3 }), call(other))
      await back()
      await click('Hand on', sheet())
      expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
      expect(kept.map(({ body }) => body.tests[0]!.resultVersion)).toEqual([2, 3, 2])
    })
  })

  it('hands on a second evening to the same name', async () => {
    await list(call())
    for (const evening of [1, 2]) {
      await click('Hand on for the night')
      type('Name of who goes on', 'Chidi Example')
      await click('Hand on', sheet())
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(kept).toHaveLength(evening)
    }
  })

  it('doesn’t count yesterday’s evening as this one', async () => {
    const mine = { carriedOnBy: 'Chidi Example' }
    await list(call(mine), call({ ...mine, about: 'ended', state: null }))
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(429, 'RATE_LIMITED')).mockRejectedValueOnce(refusal(429, 'RATE_LIMITED'))
    await click('Hand on', sheet())
    expect(within(sheet()).getAllByRole('listitem')).toHaveLength(2)
    expect(sheet().textContent).not.toContain('The others are handed on.')
    // Two things to tell about one test are two calls.
    await click('Hand on', sheet())
    expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
    expect(kept.map(({ body }) => body.about)).toEqual(['critical', 'ended'])
  })

  it('stays open where what is left can’t be read', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); api.labCalls.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))
    await click('Hand on', sheet())
    expect(within(sheet()).getByText('Not handed on')).toBeTruthy()
    expect(screen.queryByText('Nothing to call about any more.')).toBeNull()
  })

  it('doesn’t come back once the list said something else', async () => {
    await list(call({ about: 'new_sample', state: null }))
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    await click('Hand on', sheet())
    expect(await screen.findByText('Handed on to Chidi Example.')).toBeTruthy()
    for (const now of [[], [call({ about: 'new_sample', state: null })], [call({ about: 'new_sample', state: null, carriedOnBy: 'Dayo Example' })], [call({ about: 'new_sample', state: null, carriedOnBy: 'Chidi Example' })]]) {
      calls(...now)
      await refresh()
      expect(screen.queryByText('Handed on to Chidi Example.')).toBeNull()
    }
  })
})

describe('one call', () => {
  const SAID = ['Said name and date of birth', 'Said the result', 'They read it back']
  const spoke = () => pick('Spoke to them')

  it('says who it is, what to ask and what to say, with the laboratory’s own number, and nothing is chosen beforehand', async () => {
    await open()
    expect(screen.getByRole('heading', { level: 1, name: 'Call the patient' })).toBeTruthy()
    expect(document.activeElement?.id).toBe('lab-call-title')
    expect(screen.getByRole('link', { name: '0803 123 4567' }).getAttribute('href')).toBe('tel:+2348031234567')
    expect(screen.queryAllByRole('radio', { checked: true })).toEqual([])
    expect(within(screen.getByRole('group', { name: 'Whom do you call?' })).getAllByRole('radio').map(radio => (radio as HTMLInputElement).labels![0]!.textContent))
      .toEqual(['Ada Example (fictional), the patient', 'Dr Demo Outside, the doctor on the paper', 'A hospital’s doctor who rings us'])
    pick('Ada Example (fictional), the patient')
    expect(screen.getByText('Ask who is speaking.')).toBeTruthy()
    expect(screen.getByText('Ada Example (fictional), 2 Jun 1984')).toBeTruthy()
    expect(screen.getByText('Your potassium is high. Go to a hospital now.')).toBeTruthy()
    expect(screen.getByText('If you can’t, ring us on 0809 999 0000.')).toBeTruthy()
    // The version the call is about: neither the one before nor one that waits.
    expect(await screen.findByText(/6\.9/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/5\.9|4\.2/)
    expect(screen.getAllByRole('checkbox').every(box => !(box as HTMLInputElement).checked)).toBe(true)
  })

  it('asks for each thing in turn, at its place, and sends nothing before', async () => {
    await open()
    const next = async (...want: (string | undefined)[]) => { await click('Save'); expect(wrong()).toEqual(want) }
    await next('lab-call-who-patient-0', 'Choose whom you call.')
    pick('Ada Example (fictional), the patient')
    await click('Save')
    expect(screen.getByText('Choose what happened.')).toBeTruthy()
    spoke()
    await next('lab-call-identity', 'Ask this first, and tick it.')
    tick(SAID[0]!)
    await next('lab-call-said', 'Tick each one you did.')
    tick(SAID[1]!)
    await next('lab-call-readBack', 'Say the result and ask them to read it back.')
    tick(SAID[2]!)
    expect(api.saveLabCall).not.toHaveBeenCalled()
    await click('Save')
    expect(sent().slice(0, 3)).toEqual([DEMO_LABORATORY_ID, 'lr-1', { about: 'critical', tests: [{ workItemId: 'w-1', resultId: 'result-1', resultVersion: 2 }], how: 'phone', person: 'patient', reached: true, identityChecked: true,
      valueSaid: true, readBack: true, doctorIsContactingPatient: null, testRepeated: null, carriedOnBy: null, note: null, happenedAt: null }])
    expect(sent()[3]).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('closes when somebody was reached, and says so once', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    calls()
    await click('Save')
    expect(screen.getByText('Saved. Nothing more to call about here.').closest('[role=status]')).toBeTruthy()
    expect(screen.queryByText('Nothing to call about any more.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(document.activeElement?.id).toBe('lab-call-title')
    expect(screen.getAllByRole('link', { name: 'Back to the work list' }).at(-1)!.getAttribute('href')).toBe('/provider/laboratory/work')
  })

  it('keeps a try on the list, and starts afresh for the next one', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    // Nobody was there to hear it.
    expect(screen.queryByText('Then say:')).toBeNull()
    const tried = call({ tries: 1, lastTry: { at: ago(0), person: 'patient', how: 'phone' } })
    api.saveLabCall.mockResolvedValue({ calls: [tried] }); calls(tried)
    await click('Save')
    expect(sent()[2]).toMatchObject({ person: 'patient', how: 'phone', reached: false, identityChecked: false, valueSaid: false, readBack: false })
    expect(screen.getByText('Saved. This stays on the list until they are reached.')).toBeTruthy()
    expect(screen.getByText(/Tried once, last at 10:00: the patient\./)).toBeTruthy()
    expect(screen.queryAllByRole('radio', { checked: true })).toEqual([])
  })

  it('claims nothing that was ticked before somebody else turned out to answer', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); await tell(...SAID); pick('Somebody else answered')
    await click('Save')
    expect(sent()[2]).toMatchObject({ reached: false, identityChecked: false, valueSaid: false, readBack: false })
  })

  it('asks the doctor on the paper whether they are contacting the patient', async () => {
    await open()
    pick('Dr Demo Outside, the doctor on the paper'); spoke()
    await tell('Said who they are, and the patient’s name and date of birth', 'Said the result', 'They read it back')
    await click('Save')
    expect(screen.getByText('Choose Yes or No.')).toBeTruthy()
    expect(api.saveLabCall).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Are you contacting the patient now?' })).getByRole('radio', { name: 'No' }))
    await click('Save')
    expect(sent()[2]).toMatchObject({ person: 'outside_doctor', reached: true, doctorIsContactingPatient: false })
  })

  it('wants to know which hospital rang', async () => {
    await open()
    pick('A hospital’s doctor who rings us'); spoke()
    await tell('Said who they are, and the patient’s name and date of birth', 'Said the result', 'They read it back')
    await click('Save')
    expect(wrong()).toEqual(['lab-call-note', 'Type who rang, and from which hospital.'])
    type('Who rang, and from which hospital?', 'Dr Example,  Demo Hospital')
    await click('Save')
    expect(sent()[2]).toMatchObject({ person: 'hospital_doctor', how: 'phone', reached: true, doctorIsContactingPatient: null, note: 'Dr Example, Demo Hospital' })
  })

  it('asks somebody else only to pass it on: no test, no result, and the patient isn’t reached by it', async () => {
    await open(call({ people: [PATIENT, { person: 'second_contact', name: 'Uche Example', phone: '+2348061230000' }] }))
    pick('Uche Example, somebody else to call'); pick('They answered')
    expect(screen.queryByText('Your potassium is high. Go to a hospital now.')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    await click('Save')
    expect(sent()[2]).toMatchObject({ person: 'second_contact', reached: false, identityChecked: false, valueSaid: false })
  })

  it('says to write no test and no result in a message', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); pick('A message')
    expect(screen.getByText('Write only that they should call the laboratory. Write no test and no result.')).toBeTruthy()
    expect(screen.queryByText('Then say:')).toBeNull()
    await click('Save')
    expect(sent()[2]).toMatchObject({ how: 'message', reached: false, valueSaid: false })
  })

  it('never shows or asks for the value of a sensitive test by phone, and does in private', async () => {
    await open(call({ sensitive: true, testName: 'HIV' }))
    pick('Ada Example (fictional), the patient')
    expect(screen.getByText('Don’t say the test or the result by phone.')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull()
    expect(api.labResultHistory).not.toHaveBeenCalled()
    spoke(); tick(SAID[0]!)
    await click('Save')
    expect(sent()[2]).toMatchObject({ reached: true, valueSaid: false, readBack: false })
  })

  it('talks in private in person', async () => {
    await open(call({ sensitive: true, testName: 'HIV' }))
    pick('Ada Example (fictional), the patient'); pick('In person')
    expect(screen.getByText('Talk in private first.')).toBeTruthy()
    expect(screen.queryByText('Don’t say the test or the result by phone.')).toBeNull()
    expect(await screen.findByText(/6\.9/)).toBeTruthy()
  })

  it('speaks to the adult with a child, who can be there also without a number', async () => {
    await open(call({ people: [DOCTOR], name: 'Baby Example' }), { details: { name: 'Baby Example', dateOfBirth: '2026-11-20', guardian: { name: 'Kemi Example', relation: 'mother' } } })
    expect(screen.getByText('No phone number')).toBeTruthy()
    pick('Kemi Example, the adult with the child'); pick('In person')
    expect(screen.getByText('Ask who is speaking. They say the child’s name too.')).toBeTruthy()
    await tell('Said the child’s name and date of birth', 'Said the result', 'They read it back')
    await click('Save')
    expect(sent()[2]).toMatchObject({ person: 'guardian', how: 'in_person', reached: true })
  })

  describe('about somebody under 18 whose test is private', () => {
    const KEMI = { person: 'guardian' as const, name: 'Kemi Example', phone: '+2348031230000' }
    const CHILD = { name: 'Tope Example', dateOfBirth: '2018-03-04', guardian: { name: 'Kemi Example', relation: 'mother' } }
    const about = (more: Partial<LabCall> = {}) => call({ name: 'Tope Example', people: [KEMI, DOCTOR], ...more })
    const result = (textValue: string, unit: string | null = null) => api.labResultHistory.mockResolvedValue({ id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 2, currentReleasedVersion: 2,
      revisions: [{ ...revision(2, 0), resultType: 'text', numericValue: null, textValue, unit, referenceRange: null }] })
    const TO_KEMI = ['One of these tests needs a doctor now. Please take Tope Example to the nearest hospital emergency department now.', 'Ask the doctor there to call us on 0809 999 0000.']
    const KEPT = 'Don’t say the test or the result.'
    /** What stood on the page at any time, as said to whoever speaks. */
    const watch = () => { const seen: string[] = []; const all = new MutationObserver(() => seen.push(document.body.textContent ?? '')); all.observe(document.body, { childList: true, subtree: true, characterData: true }); return seen }
    const nothingSaid = () => { expect(screen.queryByText('Your potassium is high. Go to a hospital now.')).toBeNull(); expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull(); expect(screen.queryByRole('checkbox', { name: 'They read it back' })).toBeNull() }

    it.each<[string, Partial<LabCall>, string]>([
      ['by its name', { testName: 'HIV screening' }, 'By phone'], ['by its name, in person', { testName: 'Genotype' }, 'In person'], ['by the server’s sensitive', { testName: 'Widal test', sensitive: true }, 'In person'],
      ['by the server’s own word', { valueFor: 'doctor' }, 'By phone'], ['by the server’s own word, in person', { valueFor: 'doctor', sensitive: true }, 'In person'],
    ])('says to the adult only to go to hospital: known %s', async (_known, more, how) => {
      await open(about(more), { details: CHILD })
      pick('Kemi Example, the adult with the child'); pick(how); if (how === 'By phone') spoke()
      for (const sentence of TO_KEMI) expect(screen.getByText(sentence)).toBeTruthy()
      expect(screen.getByText(KEPT)).toBeTruthy(); nothingSaid()
      // That something is kept from them isn't said either.
      expect(screen.queryByText('Talk in private first.')).toBeNull()
      expect(api.labResultHistory).not.toHaveBeenCalled()
      tick('Said the child’s name and date of birth')
      await click('Save')
      expect(sent()[2]).toMatchObject({ about: 'critical', person: 'guardian', reached: true, identityChecked: true, valueSaid: false, readBack: false })
      expect(screen.getByText('Saved. Nothing more to call about here.')).toBeTruthy()
    })

    it('knows it by what the result says, and never shows that on the way there', async () => {
      result('O positive, AS')
      await open(about({ testName: 'Blood group' }), { details: CHILD })
      const seen = watch()
      pick('Kemi Example, the adult with the child'); spoke()
      expect(await screen.findByText(KEPT)).toBeTruthy()
      expect(screen.getByText(TO_KEMI[0]!)).toBeTruthy(); nothingSaid()
      expect(seen.join(' ')).not.toContain('O positive')
      expect(seen.join(' ')).not.toContain('Your potassium')
      tick('Said the child’s name and date of birth')
      await click('Save')
      expect(sent()[2]).toMatchObject({ person: 'guardian', reached: true, valueSaid: false, readBack: false })
    })

    it('says it to a child who came alone as their own', async () => {
      await open(about({ testName: 'HIV screening', people: [{ person: 'patient', name: 'Tope Example', phone: '+2348031230000' }] }), { details: { ...CHILD, dateOfBirth: '2010-03-04', guardian: null } })
      pick('Tope Example, the patient'); spoke()
      expect(screen.getByText('One of your tests needs a doctor now. Please go to the nearest hospital emergency department now.')).toBeTruthy()
      expect(screen.getByText(TO_KEMI[1]!)).toBeTruthy(); expect(screen.getByText(KEPT)).toBeTruthy(); nothingSaid()
    })

    it.each<[string, Partial<LabCall>]>([['by its name', { testName: 'HIV screening' }], ['by the server', { valueFor: 'doctor', sensitive: true }], ['by what it says', { testName: 'Blood group' }]])('gives the value to the doctor on the paper, by phone too, and has it read back: known %s', async (_known, more) => {
      result('Reactive, AS')
      await open(about(more), { details: CHILD })
      pick('Dr Demo Outside, the doctor on the paper'); spoke()
      expect(await screen.findByText(/Reactive, AS/)).toBeTruthy()
      expect(screen.queryByText(/^Don’t say/)).toBeNull()
      await tell('Said who they are, and the patient’s name and date of birth', 'Said the result', 'They read it back')
      fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Are you contacting the patient now?' })).getByRole('radio', { name: 'Yes' }))
      await click('Save')
      expect(sent()[2]).toMatchObject({ person: 'outside_doctor', how: 'phone', reached: true, valueSaid: true, readBack: true, doctorIsContactingPatient: true })
    })

    it('talks in private with that doctor too, where they are there', async () => {
      await open(about({ testName: 'HIV screening' }), { details: CHILD })
      pick('Dr Demo Outside, the doctor on the paper'); pick('In person')
      expect(screen.getByText('Talk in private first.')).toBeTruthy()
    })

    it('hides it again from the adult after the doctor was chosen first', async () => {
      result('O positive, AS')
      await open(about({ testName: 'Blood group' }), { details: CHILD })
      pick('Dr Demo Outside, the doctor on the paper')
      expect(await screen.findByText(/O positive, AS/)).toBeTruthy()
      pick('Kemi Example, the adult with the child')
      expect(screen.queryByText(/O positive, AS/)).toBeNull()
      expect(screen.getByText(TO_KEMI[0]!)).toBeTruthy()
    })

    it('names the test to a hospital’s doctor who rings, and not the value', async () => {
      await open(about({ testName: 'HIV screening' }), { details: CHILD })
      pick('A hospital’s doctor who rings us'); spoke()
      expect(screen.getByText('You may name the test. Don’t say the value.')).toBeTruthy()
      // What is said to them stays as it was.
      expect(screen.getByText('Your potassium is high. Go to a hospital now.')).toBeTruthy()
      expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull()
      tick('Said who they are, and the patient’s name and date of birth'); type('Who rang, and from which hospital?', 'Dr Example, Demo Hospital')
      await click('Save')
      expect(sent()[2]).toMatchObject({ person: 'hospital_doctor', reached: true, valueSaid: false, readBack: false })
    })

    it.each<[string, Partial<LabCall>, string]>([['an everyday test', {}, '6.9'], ['one nobody put on the list', { testName: 'Spinal fluid culture' }, 'Gram positive cocci'], ['one the server says is for them', { testName: 'Sickle cell screen for HIV clinic', valueFor: 'them' }, 'Positive']])('says the value of %s, as for anybody', async (_what, more, value) => {
      if (value !== '6.9') result(value)
      await open(about(more), { details: CHILD })
      pick('Kemi Example, the adult with the child'); spoke()
      expect(await screen.findByText(new RegExp(value.replace('.', '\\.')))).toBeTruthy()
      expect(screen.getByText('Your potassium is high. Go to a hospital now.')).toBeTruthy()
      await tell('Said the child’s name and date of birth', 'Said the result', 'They read it back')
      await click('Save')
      expect(sent()[2]).toMatchObject({ person: 'guardian', valueSaid: true, readBack: true })
    })

    it.each(['Blood group', 'Genotype'])('leaves somebody of 18 or older as it was, also with an adult still named: %s', async testName => {
      result('O positive, AS')
      await open(about({ testName }), { details: { ...CHILD, dateOfBirth: '2008-12-31' } })
      pick('Kemi Example, the adult with the child'); spoke()
      expect(await screen.findByText(/O positive, AS/)).toBeTruthy()
      expect(screen.getByRole('checkbox', { name: 'Said the result' })).toBeTruthy()
    })

    it('goes by the server’s word for an adult: in person only', async () => {
      await open(call({ valueFor: 'in_person' }))
      pick('Ada Example (fictional), the patient')
      expect(screen.getByText('Don’t say the test or the result by phone.')).toBeTruthy()
      pick('In person')
      expect(screen.getByText('Talk in private first.')).toBeTruthy()
      expect(await screen.findByRole('checkbox', { name: 'Said the result' })).toBeTruthy()
    })

    it('goes by what it knows itself where the server’s word is a new one', async () => {
      await open(about({ testName: 'HIV screening', valueFor: 'nobody' as never }), { details: CHILD })
      pick('Kemi Example, the adult with the child')
      expect(screen.getByText(KEPT)).toBeTruthy()
    })

    it('keeps all of a call to itself where one of its tests is private', async () => {
      const both = [about(), about({ workItemId: 'w-2', testName: 'HIV screening', resultId: 'result-2' })]
      await open(both[0], { details: CHILD }); calls(...both); await later()
      await waitFor(() => expect(screen.getByText(/Potassium, HIV screening/)).toBeTruthy())
      pick('Kemi Example, the adult with the child'); spoke()
      expect(screen.getByText(TO_KEMI[0]!)).toBeTruthy(); nothingSaid()
      tick('Said the child’s name and date of birth')
      await click('Save')
      expect(sent()[2]).toMatchObject({ tests: [{ workItemId: 'w-1' }, { workItemId: 'w-2' }], valueSaid: false, readBack: false })
    })

    it('makes two calls of two tests where the server says it of each', () => {
      expect(callGroups([about({ valueFor: 'them' }), about({ workItemId: 'w-2', valueFor: 'doctor' })]).map(({ calls: of }) => of.length)).toEqual([1, 1])
      expect(callGroups([about({ valueFor: 'doctor' }), about({ workItemId: 'w-2', valueFor: 'doctor' })]).map(({ calls: of }) => of.length)).toEqual([2])
    })

    it('warns before the check with the server’s words, without the test and the value', async () => {
      await open(about({ testName: 'HIV screening', state: 'check_first', since: ago(40), say: ['A test may show something dangerous. We are checking it.'] }), { warn: true, details: CHILD })
      pick('Kemi Example, the adult with the child'); spoke()
      expect(screen.getByText('A test may show something dangerous. We are checking it.')).toBeTruthy()
      expect(screen.getByText(KEPT)).toBeTruthy(); nothingSaid()
      tick('The test was repeated', 'Said the child’s name and date of birth')
      await click('Save')
      expect(sent()[2]).toMatchObject({ about: 'warning', testRepeated: true, reached: true, valueSaid: false, readBack: false })
    })

    it('says no test by phone of a changed result either', async () => {
      await open(about({ testName: 'HIV screening', about: 'correction', state: null, say: ['A result we gave you has changed.'] }), { details: CHILD })
      pick('Kemi Example, the adult with the child')
      expect(screen.getByText('A result we gave you has changed.')).toBeTruthy(); expect(screen.getByText(KEPT)).toBeTruthy()
    })

    it('takes the ticks away when the server says meanwhile that they don’t hear it', async () => {
      await open(about({ valueFor: 'them' }), { details: CHILD })
      pick('Kemi Example, the adult with the child'); spoke(); await tell('Said the child’s name and date of birth', 'Said the result', 'They read it back')
      calls(about({ valueFor: 'doctor' })); await later()
      expect(await screen.findByText(TO_KEMI[0]!)).toBeTruthy()
      expect(screen.getByText('What there is to tell changed while this page was open. Look at it again, then tick what you did.')).toBeTruthy()
      expect((screen.getByRole('checkbox', { name: 'Said the child’s name and date of birth' }) as HTMLInputElement).checked).toBe(false)
    })

    const SAID = ['Said the child’s name and date of birth', 'Said the result', 'They read it back']
    const CHANGED = 'What there is to tell changed while this page was open. Look at it again, then tick what you did.'
    const KEMI_ROW = 'Kemi Example, the adult with the child', DOCTOR_ROW = 'Dr Demo Outside, the doctor on the paper'
    const wait = (ms: number) => act(async () => { await new Promise(done => { setTimeout(done, ms) }) })
    const ticked = () => screen.getAllByRole('checkbox').map(box => (box as HTMLInputElement).checked)

    it('takes the result away at once when the server says that it isn’t for them', async () => {
      await open(about(), { details: CHILD })
      pick(KEMI_ROW); spoke(); await tell(...SAID)
      api.saveLabCall.mockRejectedValueOnce(refusal(422, 'VALUE_NOT_FOR_THEM'))
      // The list is slow to answer.
      let answer = (_: { items: LabCall[] }) => {}
      api.labCalls.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
      await click('Save')
      expect(screen.queryByText(/6\.9/)).toBeNull(); nothingSaid()
      expect(screen.getByText(TO_KEMI[0]!)).toBeTruthy(); expect(screen.getByText(CHANGED)).toBeTruthy()
      // And it stays away where the list doesn't say who hears it.
      await act(async () => { answer({ items: [about()] }) }); await later()
      expect(screen.queryByText(/6\.9/)).toBeNull(); nothingSaid()
      calls(about({ valueFor: 'them' })); await later(); await wait(50)
      expect(screen.queryByText(/6\.9/)).toBeNull(); nothingSaid()
      spoke(); tick('Said the child’s name and date of birth')
      await click('Save')
      expect(sent(1)[2]).toMatchObject({ person: 'guardian', reached: true, valueSaid: false, readBack: false })
    })

    it('never asks for the result to be said where it says not to say it', async () => {
      await open(about({ testName: 'HIV screening' }), { details: CHILD })
      pick(KEMI_ROW); spoke(); tick('Said the child’s name and date of birth')
      api.saveLabCall.mockRejectedValueOnce(refusal(422, 'READ_BACK_NEEDED'))
      await click('Save')
      expect(screen.queryByText('Say the result and ask them to read it back.')).toBeNull()
      expect(screen.getByText('This call can’t be saved here yet. Still don’t say the result. Write down that you called, and tell whoever leads the laboratory.')).toBeTruthy()
    })

    it.each<[string, Partial<LabCall>, Record<string, unknown>]>([['under 18', { testName: 'HIV screening', valueFor: 'doctor' }, CHILD], ['of 18 or older', {}, { name: 'Tope Example' }]])('doesn’t offer the doctor who isn’t to be told: somebody %s', async (_who, more, details) => {
      await open(about(more), { details: { ...details, tellDoctor: false } })
      await waitFor(() => expect(screen.queryByRole('radio', { name: DOCTOR_ROW })).toBeNull())
      expect(screen.getByRole('radio', { name: KEMI_ROW })).toBeTruthy()
      cleanup()
      await open(about(more), { details: { ...details, tellDoctor: true } })
      expect(screen.getByRole('radio', { name: DOCTOR_ROW })).toBeTruthy()
    })

    it('has them look again when it turns out that the doctor isn’t to be told', async () => {
      await open(about(), { details: { ...CHILD, tellDoctor: true } })
      pick(DOCTOR_ROW); spoke(); await tell('Said who they are, and the patient’s name and date of birth', 'Said the result', 'They read it back')
      api.labWalkInRequest.mockResolvedValue({ ...walkInRequest({ sex: 'female', ...CHILD, tellDoctor: false }), laboratory: null }); await later()
      await waitFor(() => expect(screen.queryByRole('radio', { name: DOCTOR_ROW })).toBeNull())
      expect(screen.getByText(CHANGED)).toBeTruthy()
      await click('Save')
      expect(api.saveLabCall).not.toHaveBeenCalled()
    })

    it('saves a call as one where nothing was said while the result can’t be read', async () => {
      api.labResultHistory.mockRejectedValue(refusal(503, 'UNAVAILABLE'))
      await open(about(), { details: CHILD })
      pick(KEMI_ROW); spoke(); await wait(50)
      expect(screen.getByText(TO_KEMI[0]!)).toBeTruthy(); nothingSaid()
      tick('Said the child’s name and date of birth')
      await click('Save')
      expect(screen.queryByText('The result isn’t shown yet. Say it first, then save.')).toBeNull()
      expect(sent()[2]).toMatchObject({ person: 'guardian', reached: true, identityChecked: true, valueSaid: false, readBack: false })
    })

    it('says that the call wasn’t saved when the server refuses the value, and keeps it from them for a newer result too', async () => {
      await open(about(), { details: CHILD })
      pick(KEMI_ROW); spoke(); await tell(...SAID)
      api.saveLabCall.mockRejectedValueOnce(refusal(422, 'VALUE_NOT_FOR_THEM'))
      await click('Save'); await wait(100)
      expect(screen.getByText('Don’t say this result to them.')).toBeTruthy()
      // The laboratory releases a newer version of the same test: it is still not for them.
      calls(about({ resultVersion: 3 })); await later(); await wait(50)
      expect(screen.queryByText(/6\.9/)).toBeNull(); nothingSaid()
    })

    it('takes “still don’t say the result” away once the result is there and is for them', async () => {
      let answer = (_: unknown) => {}
      const good = await api.labResultHistory() as unknown
      api.labResultHistory.mockImplementation(() => new Promise(resolve => { answer = resolve }) as never)
      await open(about(), { details: CHILD })
      pick(KEMI_ROW); spoke(); tick('Said the child’s name and date of birth')
      api.saveLabCall.mockRejectedValueOnce(refusal(422, 'READ_BACK_NEEDED'))
      await click('Save'); await wait(50)
      expect(screen.getByText(/^This call can’t be saved here yet/)).toBeTruthy()
      await act(async () => { answer(good) })
      expect(await screen.findByText(/6\.9/)).toBeTruthy()
      expect(screen.queryByText(/^This call can’t be saved here yet/)).toBeNull()
    })

    it.each(['while the result is on its way', 'when the result can’t be read'])('says only to go to hospital %s', async when => {
      let answer = (_: unknown) => {}
      const good = await api.labResultHistory() as unknown
      if (when.startsWith('while')) api.labResultHistory.mockImplementation(() => new Promise(resolve => { answer = resolve }) as never)
      else api.labResultHistory.mockRejectedValue(refusal(503, 'UNAVAILABLE'))
      await open(about(), { details: CHILD })
      const seen = watch()
      pick(KEMI_ROW); spoke(); await wait(50)
      expect(screen.getByText(TO_KEMI[0]!)).toBeTruthy(); nothingSaid()
      expect(seen.join(' ')).not.toContain('Your potassium')
      if (!when.startsWith('while')) return
      await act(async () => { answer(good) })
      expect(await screen.findByText('Your potassium is high. Go to a hospital now.')).toBeTruthy()
      expect(screen.queryByText(TO_KEMI[0]!)).toBeNull(); expect(screen.getByText(/6\.9/)).toBeTruthy()
    })

    it.each<[string, Record<string, unknown>]>([['private', { private: true }], ['sensitive', { sensitive: true }], ['for the doctor', { valueFor: 'doctor' }]])('goes by what the request says of the test: %s', async (_what, of) => {
      await open(about(), { details: CHILD, more: { tests: [{ workItemId: 'w-1', testName: 'Potassium', private: false, ...of }] } })
      pick(KEMI_ROW); spoke(); await wait(50)
      expect(screen.getByText(TO_KEMI[0]!)).toBeTruthy(); expect(screen.getByText(KEPT)).toBeTruthy(); nothingSaid()
      expect(api.labResultHistory).not.toHaveBeenCalled()
    })

    it('takes somebody of an age nobody knows who came without an adult for a child', async () => {
      await open(about({ testName: 'HIV screening', people: [{ person: 'patient', name: 'Tope Example', phone: '+2348031230000' }] }), { details: { name: 'Tope Example', dateOfBirth: null, age: null, guardian: null, noAdultReason: 'Lives alone at school' } })
      pick('Tope Example, the patient'); spoke()
      expect(screen.getByText('One of your tests needs a doctor now. Please go to the nearest hospital emergency department now.')).toBeTruthy(); nothingSaid()
    })

    it('says that it changed when the server calls it sensitive meanwhile', async () => {
      await open(about(), { details: CHILD })
      pick(KEMI_ROW); spoke(); await tell(...SAID)
      calls(about({ sensitive: true })); await later()
      expect(await screen.findByText(TO_KEMI[0]!)).toBeTruthy(); expect(screen.getByText(CHANGED)).toBeTruthy()
      expect(ticked()).toEqual([false])
    })

    it('leaves the ticks where the server says what the page knew', async () => {
      await open(about({ testName: 'HIV screening' }), { details: CHILD })
      pick(KEMI_ROW); spoke(); tick('Said the child’s name and date of birth')
      calls(about({ testName: 'HIV screening', valueFor: 'doctor' })); await later()
      await waitFor(() => expect(api.labCalls.mock.calls.length).toBeGreaterThan(1)); await wait(50)
      expect(screen.queryByText(CHANGED)).toBeNull(); expect(ticked()).toEqual([true])
    })
  })

  it('takes a call made earlier, up to 7 days back', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    for (const [at, text] of [['2027-01-01T10:30', 'This time hasn’t come yet. Check it, and the date and time of this device.'], ['2026-12-25T09:00', 'More than 7 days ago.']] as const) {
      type(/^When it was/, at)
      await click('Save')
      expect(wrong()).toEqual(['lab-call-at', text])
    }
    type(/^When it was/, '2027-01-01T09:30')
    await click('Save')
    expect(sent()[2].happenedAt).toBe('2027-01-01T08:30:00.000Z')
  })

  it('saves it once when the answer is lost, also where the list no longer has it', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    api.saveLabCall.mockRejectedValueOnce(lost()); calls()
    await click('Save')
    expect(screen.getByText('We don’t know yet if this was saved. Press the same button again: it can’t be saved twice.')).toBeTruthy()
    fireEvent(document, new Event('visibilitychange'))
    await act(async () => { await Promise.resolve() })
    await click('Save')
    expect(sent(1)).toEqual(sent(0))
    expect(screen.getByText('Saved. Nothing more to call about here.')).toBeTruthy()
  })

  it('keeps the key after a lost answer also where the next one says nothing of it', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(429, 'RATE_LIMITED'))
    await click('Save'); await click('Save')
    expect(screen.getByText(/^We don’t know yet if this was saved\. .+ Press the same button again: it can’t be saved twice\.$/)).toBeTruthy()
    await click('Save')
    expect([sent(1), sent(2)]).toEqual([sent(0), sent(0)])
  })

  describe('when what there is to tell changes while the page is open', () => {
    const CHANGED = 'What there is to tell changed while this page was open. Look at it again, then tick what you did.'
    const ticked = () => screen.queryAllByRole('checkbox', { checked: true }).map(box => box.id)
    const told = async () => { await open(); pick('Ada Example (fictional), the patient'); type(/^Note/, 'Rang twice.'); spoke(); await tell(...SAID) }
    const inDoubt = () => [ticked(), screen.queryAllByRole('radio', { name: 'Spoke to them', checked: true }).length]

    it.each<[string, LabCall[]]>([
      ['there is a newer result', [call({ resultVersion: 3 })]],
      ['another test came to it', [call(), call({ workItemId: 'w-2', testName: 'Sodium', resultId: 'result-2', resultVersion: 1 })]],
      ['the result was taken back', [call({ about: 'ended', state: null, say: ['We took back a result.'] })]],
    ])('takes the ticks away on the way back from the phone: %s', async (_what, now) => {
      await told()
      calls(...now)
      await back()
      const words = await screen.findByText(CHANGED)
      expect(inDoubt()).toEqual([[], 0])
      expect(document.activeElement!.contains(words)).toBe(true)
      // Who was called, and what was typed, is as true as before.
      expect([(screen.getByRole('radio', { name: 'Ada Example (fictional), the patient' }) as HTMLInputElement).checked, (screen.getByLabelText(/^Note/) as HTMLTextAreaElement).value]).toEqual([true, 'Rang twice.'])
      await click('Save')
      expect(api.saveLabCall).not.toHaveBeenCalled()
    })

    it('takes them away after a refusal too: the next press doesn’t save the newer result as told', async () => {
      await told()
      api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_CHANGED')); calls(call({ resultVersion: 3 }))
      await click('Save')
      expect(await screen.findByText(CHANGED)).toBeTruthy()
      expect(inDoubt()).toEqual([[], 0])
      await click('Save')
      expect(api.saveLabCall).toHaveBeenCalledTimes(1)
    })

    it('takes them away when it turns out to be another patient’s name or date of birth', async () => {
      await told()
      api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1985-06-02', sex: 'female' }))
      await back()
      expect(await screen.findByText(CHANGED)).toBeTruthy()
      expect(inDoubt()).toEqual([[], 0])
    })

    it('takes them away when the patient’s name was corrected, and when the paper’s doctor is another one', async () => {
      minutes(); await told()
      calls(call({ name: 'Ada Sample (fictional)', people: [{ ...PATIENT, name: 'Ada Sample (fictional)' }, DOCTOR] }))
      await minute()
      expect(await screen.findByText(CHANGED)).toBeTruthy()
      expect(inDoubt()).toEqual([[], 0])
      pick(/^Dr Demo Outside/); spoke(); await tell(/^Said who they are/, 'Said the result', 'They read it back')
      calls(call({ name: 'Ada Sample (fictional)', people: [{ ...PATIENT, name: 'Ada Sample (fictional)' }, { ...DOCTOR, name: 'Dr Sample Outside' }] }))
      await minute()
      await screen.findByRole('radio', { name: /^Dr Sample Outside/ })
      expect(inDoubt()).toEqual([[], 0])
    })

    it('takes them away when a child’s name was corrected, though the adult is the same', async () => {
      const adult = { ...call(), people: [{ person: 'guardian' as const, name: 'Kemi Example', phone: '+2348031234567' }] }
      await open(adult, { details: { guardian: { name: 'Kemi Example', relation: 'mother' } } })
      pick('Kemi Example, the adult with the child'); spoke(); await tell('Said the child’s name and date of birth', 'Said the result', 'They read it back')
      calls({ ...adult, name: 'Ada Sample (fictional)' })
      await back()
      expect(await screen.findByText(CHANGED)).toBeTruthy()
      expect(inDoubt()).toEqual([[], 0])
    })

    it('chooses nobody in place of the patient once an adult is named with them', async () => {
      await open(call({ people: [] }))
      pick(/^Ada Example \(fictional\)/)
      api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02', guardian: { name: 'Kemi Example', relation: 'mother' } }))
      await back()
      await screen.findByRole('radio', { name: 'Kemi Example, the adult with the child' })
      expect(screen.queryAllByRole('radio', { checked: true })).toEqual([])
    })

    it('says it no more once the call is saved', async () => {
      await told()
      calls(call({ resultVersion: 3 }))
      await back()
      await screen.findByText(CHANGED)
      pick('Nobody answered')
      await click('Save')
      expect(screen.getByText('Saved. This stays on the list until they are reached.')).toBeTruthy()
      expect(screen.queryByText(CHANGED)).toBeNull()
    })

    it('takes them away with the person they were made for', async () => {
      await told()
      pick(/^Dr Demo Outside/)
      expect(inDoubt()).toEqual([[], 0])
    })

    it('takes back what the last save or refusal said as soon as something is chosen', async () => {
      await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      await click('Save')
      expect(screen.getByText('Saved. This stays on the list until they are reached.')).toBeTruthy()
      pick('Ada Example (fictional), the patient')
      expect(screen.queryByText(/^Saved\./)).toBeNull()
      pick('Nobody answered')
      api.saveLabCall.mockRejectedValueOnce(refusal(429, 'TOO_MANY_REQUESTS'))
      await click('Save')
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      type(/^Note/, 'Rang twice.')
      expect(screen.queryAllByRole('alert')).toEqual([])
    })

    it('says nothing of it where nobody began yet: the page just shows what is true now', async () => {
      await open(); calls(call({ resultVersion: 3, testName: 'Potassium (repeated)' })); await back()
      expect(await screen.findByText('L-000121 · Potassium (repeated)')).toBeTruthy()
      expect(screen.queryByText(/What there is to tell changed/)).toBeNull()
    })

    describe('of two tests in one call', () => {
      const SODIUM = call({ workItemId: 'w-2', testName: 'Sodium', resultId: 'result-2' })
      async function both(test = 'w-1') {
        calls(call(), SODIUM)
        api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
        renderDept(<Calls />, { route: `/provider/laboratory/calls/${test}/critical` })
        await screen.findByText(/2 Jun 1984/)
        pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
      }

      it.each<[string, string, string, Partial<LabCall>]>([
        ['a newer result of the other one has to be checked first', 'w-1', 'Sodium', { ...SODIUM, state: 'check_first', resultVersion: 3 }],
        ['the other one was taken back', 'w-1', 'Sodium', { ...SODIUM, about: 'ended', state: null, resultVersion: 3, say: ['We took back a result.'] }],
        ['the one it was opened for was taken back', 'w-1', 'Potassium', { about: 'ended', state: null, resultVersion: 3, say: ['We took back a result.'] }],
        ['a colleague tried for one of them alone', 'w-1', 'Sodium', { ...SODIUM, tries: 1, lastTry: { at: ago(1), person: 'patient', how: 'phone' } }],
      ])('takes the ticks away, and names it: %s', async (_what, test, name, now) => {
        await both(test)
        calls(...(name === 'Sodium' ? [call(), call(now)] : [call(now), SODIUM]))
        await back()
        const words = await screen.findByText(`${name}: now under “Also about this patient” below. Look at it again, then tick what you did.`)
        expect(document.activeElement!.contains(words)).toBe(true)
        expect(inDoubt()).toEqual([[], 0])
        expect(screen.getByRole('list', { name: 'Also about this patient' }).textContent).toContain(name)
      })

      it.each<[string, LabCall[], string]>([
        ['both changed', [call({ resultVersion: 3 }), { ...SODIUM, about: 'ended', state: null, resultVersion: 3, say: ['We took back a result.'] }],
          'What there is to tell changed while this page was open. Sodium: now under “Also about this patient” below. Look at it again, then tick what you did.'],
        ['only the one that stays changed, and it parts from the other', [call({ resultVersion: 3, say: ['Something else.'] }), SODIUM],
          'What there is to tell changed while this page was open. Sodium: now under “Also about this patient” below. Look at it again, then tick what you did.'],
      ])('says too that what stands here changed: %s', async (_what, now, words) => {
        await both()
        calls(...now); await back()
        expect(await screen.findByText(words)).toBeTruthy()
        expect(inDoubt()).toEqual([[], 0])
      })

      it('names both where one parts from the call after the other', async () => {
        const glucose = call({ workItemId: 'w-3', testName: 'Glucose', resultId: 'result-3' }), back = (of: LabCall) => ({ ...of, about: 'ended' as const, state: null, say: ['We took back a result.'] })
        minutes(); calls(call(), SODIUM, glucose)
        api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
        renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
        await screen.findByText('L-000121 · Potassium, Sodium, Glucose')
        pick('Ada Example (fictional), the patient')
        calls(call(), glucose, back(SODIUM)); await minute()
        expect(screen.getByText(/^Sodium: now under/)).toBeTruthy()
        calls(call(), back(SODIUM), back(glucose)); await minute()
        expect(screen.getByText(/^Sodium, Glucose: now under/)).toBeTruthy()
      })

      it('goes on saying that who they are changed when the other one leaves after it', async () => {
        minutes(); await both()
        api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1985-06-02' })); await minute()
        expect(screen.getByText(CHANGED)).toBeTruthy()
        calls(call(), { ...SODIUM, about: 'ended', state: null, say: ['We took back a result.'] }); await minute()
        expect(screen.getByText(/^What there is to tell changed while this page was open\. Sodium: now under/)).toBeTruthy()
        // Back in this call: there is nothing below to look at.
        calls(call(), SODIUM); await minute()
        expect(screen.queryByText(/: now under/)).toBeNull()
      })

      it('doesn’t say that a test needs no call where it has another one', async () => {
        await both()
        api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls(call(), { ...SODIUM, about: 'ended', state: null, resultVersion: 3, say: ['We took back a result.'] })
        await click('Save')
        expect(await screen.findByText(/^Sodium: now under/)).toBeTruthy()
        expect(screen.queryByText(/needs no call any more|no call is needed any more/)).toBeNull()
      })

      it('says that one needs no call any more, and keeps what was said of the other', async () => {
        await both()
        calls(call())
        await back()
        expect((await screen.findByText('Sodium: no call is needed any more.')).closest('[role=status]')).toBeTruthy()
        expect(screen.queryByText(/: now under|What there is to tell changed/)).toBeNull()
        expect(ticked()).toEqual(['lab-call-identity', 'lab-call-said', 'lab-call-readBack'])
        await click('Save')
        expect(sent()[2].tests).toEqual([{ workItemId: 'w-1', resultId: 'result-1', resultVersion: 2 }])
        expect(screen.queryByText('Sodium: no call is needed any more.')).toBeNull()
      })

      it('says nothing of the other one where both were told and one has to be told again', async () => {
        minutes(); await both()
        await click('Save')
        calls(call({ resultVersion: 3 })); await minute()
        expect(screen.getByText('There is a new call about this patient.')).toBeTruthy()
        pick('Ada Example (fictional), the patient')
        expect(screen.queryByText(/no call is needed any more/)).toBeNull()
      })

      it('says that nothing is left where the last one was closed too after a refusal', async () => {
        minutes(); await both()
        api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls(call())
        await click('Save')
        expect(screen.getByText('Sodium: no call is needed any more. Look at what is left, then save again.')).toBeTruthy()
        calls(); await minute()
        expect(screen.getByText('Nothing to call about any more.')).toBeTruthy()
        expect(screen.queryByText(/Look at what is left/)).toBeNull()
      })

      it('says it no more once there is something to tell about that one again, or nothing any more', async () => {
        minutes(); await both()
        calls(call()); await minute()
        expect(screen.getByText('Sodium: no call is needed any more.')).toBeTruthy()
        calls(call(), { ...SODIUM, state: 'check_first', resultVersion: 3 }); await minute()
        expect(screen.queryByText('Sodium: no call is needed any more.')).toBeNull()
        calls({ ...SODIUM, state: 'check_first', resultVersion: 3 }, call({ about: 'ended', state: null, resultVersion: 3 })); await minute()
        expect(screen.getByText(/^What there is to tell changed/)).toBeTruthy()
      })

      it('names the one that changed only while there is something about it', async () => {
        minutes(); await both()
        calls(call(), { ...SODIUM, state: 'check_first', resultVersion: 3 }); await minute()
        expect(screen.getByText(/^Sodium: now under/)).toBeTruthy()
        calls(call()); await minute()
        expect(screen.queryByText(/: now under/)).toBeNull()
        expect(screen.getByText(/^What there is to tell changed/)).toBeTruthy()
      })

      it('wants both results on the page before one of them can be said', async () => {
        api.labResultHistory.mockImplementation(async (_facility: string, id: string) => {
          if (id === 'result-2') throw refusal(503, 'SERVICE_UNAVAILABLE')
          return { id, executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 2, currentReleasedVersion: 2, revisions: [revision(2, 6.9)] }
        })
        calls(call(), SODIUM)
        api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
        renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
        await screen.findByText(/2 Jun 1984/)
        pick('Ada Example (fictional), the patient'); spoke(); tick(SAID[0]!)
        expect(await screen.findByText('Couldn’t load the result.')).toBeTruthy()
        expect(screen.getByText(/6\.9/)).toBeTruthy()
        expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull()
        await click('Save')
        expect(screen.getByText('The result isn’t shown yet. Say it first, then save.')).toBeTruthy()
        api.labResultHistory.mockResolvedValue({ id: 'result-2', executionId: 'execution-2', status: 'released', verificationStatus: 'verified', currentVersion: 2, currentReleasedVersion: 2, revisions: [revision(2, 121)] })
        await click('Try again')
        expect(await screen.findByRole('checkbox', { name: 'Said the result' })).toBeTruthy()
        expect(screen.queryByText('The result isn’t shown yet. Say it first, then save.')).toBeNull()
        expect(api.saveLabCall).not.toHaveBeenCalled()
      })
    })

    it('leaves them where a colleague only tried, or nothing changed', async () => {
      await told()
      calls(call({ tries: 1, lastTry: { at: ago(1), person: 'patient', how: 'phone' } }))
      await back()
      await screen.findByText(/Tried once/)
      expect(screen.queryByText(CHANGED)).toBeNull()
      expect(ticked()).toEqual(['lab-call-identity', 'lab-call-said', 'lab-call-readBack'])
    })

    it('leaves the page as it was sent while it isn’t known what became of a press', async () => {
      await told()
      api.saveLabCall.mockRejectedValueOnce(lost())
      await click('Save')
      calls(call({ resultVersion: 3 }))
      await back()
      expect(screen.queryByText(CHANGED)).toBeNull()
      await click('Save')
      expect(sent(1)).toEqual(sent(0))
    })

    it('leaves it as it was sent also where the request comes in late with other details', async () => {
      await told()
      let answer: (value: unknown) => void = () => undefined
      api.labWalkInRequest.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
      await back()
      api.saveLabCall.mockRejectedValueOnce(lost())
      await click('Save')
      await act(async () => { answer(walkInRequest({ dateOfBirth: '1985-06-02', sex: 'female' })) })
      await click('Save')
      expect(sent(1)).toEqual(sent(0))
    })

    it('says that one of two tests needs no call any more, and asks for what is left', async () => {
      const two = call({ workItemId: 'w-2', testName: 'Sodium', resultId: 'result-2' })
      calls(call(), two)
      api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
      renderDept(<Calls />, { route: '/provider/laboratory/calls/w-2/critical' })
      await screen.findByText(/2 Jun 1984/)
      pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls(two)
      await click('Save')
      expect(screen.getByText('Potassium: no call is needed any more. Look at what is left, then save again.')).toBeTruthy()
      expect(screen.queryByText(/^One of these tests/)).toBeNull()
      expect(screen.queryByText('Nothing to call about any more.')).toBeNull()
      await click('Save')
      expect(sent(1)[2].tests).toEqual([{ workItemId: 'w-2', resultId: 'result-2', resultVersion: 2 }])
    })

    it('says so, and keeps the focus on the page, when a colleague closed it', async () => {
      await open()
      pick('Ada Example (fictional), the patient')
      screen.getByLabelText(/^Note/).focus()
      calls()
      await back()
      expect((await screen.findByText('Nothing to call about any more.')).closest('[role=status], [role=alert], [aria-live]')).toBeTruthy()
      expect(document.activeElement?.id).toBe('lab-call-title')
    })
  })

  describe('what it says is so for as long as it says it', () => {
    it('no more that the call stays on the list once a colleague reached them', async () => {
      await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      await click('Save')
      expect(screen.getByText('Saved. This stays on the list until they are reached.')).toBeTruthy()
      calls()
      await back()
      expect(await screen.findByText('Nothing to call about any more.')).toBeTruthy()
      expect(screen.queryByText(/^Saved\./)).toBeNull()
    })

    it.each<[string, LabCall]>([
      ['there is a newer result to tell', call({ resultVersion: 3 })],
      ['the result was taken back', call({ about: 'ended', state: null, resultVersion: 3, say: ['We took back a result.'] })],
    ])('nothing of the last save once %s', async (_what, now) => {
      await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      await click('Save')
      expect(screen.getByText('Saved. This stays on the list until they are reached.')).toBeTruthy()
      calls(now)
      await back()
      await waitFor(() => expect(screen.queryByText(/^Saved\./)).toBeNull())
      expect(screen.queryByText(/no call is needed any more/)).toBeNull()
    })

    it('no more that there is nothing to call about once another test of the same patient has to be told', async () => {
      await open()
      pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
      await click('Save')
      calls(call({ workItemId: 'w-3', testName: 'Sodium', resultId: 'result-3' }))
      await back()
      expect(await screen.findByText('Saved. There is more about this patient.')).toBeTruthy()
      expect(screen.queryByText(/Nothing (more )?to call/)).toBeNull()
    })

    it.each([['nobody pressed', false], ['a press was refused', true]])('not that there is nothing to call about above a call that is left: %s', async (_what, pressed) => {
      const other = call({ workItemId: 'w-3', testName: 'Sodium', resultId: 'result-3', say: ['Something else.'] })
      minutes(); await open()
      calls(call(), other); await minute()
      await screen.findByRole('list', { name: 'Also about this patient' })
      pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      calls(other)
      if (pressed) { api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); await click('Save') } else await minute()
      expect(await screen.findByText('This call isn’t needed any more. There is more about this patient below.')).toBeTruthy()
      expect(screen.queryByText(/Nothing (more )?to call/)).toBeNull()
      expect(screen.getByRole('list', { name: 'Also about this patient' }).textContent).toContain('Sodium')
    })

    it('no more that the request isn’t there once it is', async () => {
      calls(call()); api.labWalkInRequest.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))
      renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
      await screen.findByText('Couldn’t load this request')
      pick('Ada Example (fictional), the patient'); spoke()
      await click('Save')
      const words = 'Who is speaking can’t be checked until the request is loaded. Save it then.'
      expect(screen.getByText(words)).toBeTruthy()
      api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
      await click('Try again')
      await waitFor(() => expect(screen.queryByText(words)).toBeNull())
      expect(screen.getAllByText(/2 Jun 1984/).length).toBeGreaterThan(0)
    })
  })

  describe('when what was read can’t be read again', () => {
    const phoned = async () => { pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID) }
    const stands = () => [screen.queryAllByRole('checkbox', { checked: true }).length, screen.queryAllByText(/6\.9/).length, screen.queryAllByRole('button', { name: 'Save' }).length]

    it('goes on with the call, whatever the list answers', async () => {
      minutes(); await open(); await phoned()
      const reads = api.labCalls.mock.calls.length
      for (const [at, status] of [404, 503, 501].entries()) {
        api.labCalls.mockRejectedValueOnce(refusal(status, 'NOT_NOW')); await minute()
        expect(api.labCalls).toHaveBeenCalledTimes(reads + at + 1)
        expect(await screen.findByText('Couldn’t load the calls')).toBeTruthy()
        expect(stands()).toEqual([3, 1, 1])
      }
      await click('Save')
      expect(screen.getByText('Saved. Nothing more to call about here.')).toBeTruthy()
    })

    it.each([404, 501, 503])('keeps who they are (%i), and that it may be someone else’s sample', async status => {
      await open(call({ swapOpen: true }))
      expect(screen.getByRole('heading', { level: 1, name: 'Warn the patient' })).toBeTruthy()
      api.labWalkInRequest.mockRejectedValueOnce(refusal(status, 'NOT_NOW'))
      await back()
      expect(await screen.findByText('Couldn’t load this request')).toBeTruthy()
      expect(screen.getByRole('heading', { level: 1, name: 'Warn the patient' })).toBeTruthy()
      expect(screen.getByText('It may be someone else’s sample. Warn them without the value.')).toBeTruthy()
    })

    it('still notices another date of birth after a reading that failed', async () => {
      await open(); await phoned()
      api.labWalkInRequest.mockRejectedValueOnce(refusal(501, 'NOT_NOW'))
      await back()
      api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1985-06-02' }))
      await click('Try again')
      expect(await screen.findByText(/What there is to tell changed/)).toBeTruthy()
      expect(stands()[0]).toBe(0)
    })
  })

  it('shows what the save answered at once, and reads the list again', async () => {
    await open(); pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    const reads = api.labCalls.mock.calls.length
    api.labCalls.mockReturnValueOnce(new Promise(() => undefined))
    await click('Save')
    expect(screen.getByText('Saved. Nothing more to call about here.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(api.labCalls).toHaveBeenCalledTimes(reads + 1)
  })

  it('reads the calls again where the request isn’t found any more', async () => {
    await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(refusal(404, 'WALK_IN_REQUEST_NOT_FOUND')); calls()
    await click('Save')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
  })

  it('is no newer result where a new sample is needed', async () => {
    const sample = call({ about: 'new_sample', state: null, resultId: null, resultVersion: null, say: ['We need a new sample.'] })
    await open(sample); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    expect(screen.queryByRole('radio', { name: /^A hospital’s doctor/ })).toBeNull()
    api.saveLabCall.mockResolvedValueOnce({ calls: [{ ...sample, resultId: 'result-1', resultVersion: 2, tries: 1 }] })
    api.labCalls.mockReturnValueOnce(new Promise(() => undefined))
    await click('Save')
    expect(screen.queryByText(/There is a newer result/)).toBeNull()
  })

  it('sends a call that was refused as a new one when it is pressed again', async () => {
    await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(refusal(429, 'TOO_MANY_REQUESTS'))
    await click('Save'); await click('Save')
    expect(sent(1)[2]).toEqual(sent(0)[2])
    expect(sent(1)[3]).not.toBe(sent(0)[3])
  })

  it('has the result on the page again before it can be said again', async () => {
    await open(); pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    pick('A message')
    api.labResultHistory.mockReturnValue(new Promise(() => undefined))
    pick('By phone')
    expect(screen.queryAllByText(/6\.9/).length > 0).toBe(screen.queryByRole('checkbox', { name: 'Said the result' }) !== null)
  })

  it('leaves everything as it was pressed until the answer is there', async () => {
    await open(); pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    let finish: () => void = () => undefined
    api.saveLabCall.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await new Promise<void>(resolve => { finish = resolve }); return serve(...asked) })
    await click('Save')
    tick('They read it back'); pick('Nobody answered'); type(/^Note/, 'typed during the press')
    expect([screen.getAllByRole('checkbox', { checked: true }).length, screen.getAllByRole('radio', { name: 'Spoke to them', checked: true }).length, (screen.getByLabelText(/^Note/) as HTMLTextAreaElement).value]).toEqual([3, 1, ''])
    await act(async () => { finish() })
    expect(screen.getByText('Saved. Nothing more to call about here.')).toBeTruthy()
  })

  it('says so where a call can’t be saved, or its time isn’t taken', async () => {
    await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(refusal(501, 'API_ROUTE_NOT_FOUND'))
    await click('Save')
    expect(screen.getByText('Calls can’t be saved here yet.')).toBeTruthy()
    type(/^When it was/, '2027-01-01T09:30')
    api.saveLabCall.mockRejectedValueOnce(refusal(422, 'TIME_NOT_ALLOWED'))
    await click('Save')
    expect(wrong()).toEqual(['lab-call-at', 'This time can’t be right. Check it, and the date and time of this device.'])
  })

  it('takes no time that is typed by half', async () => {
    await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    Object.defineProperty(screen.getByLabelText(/^When it was/), 'validity', { configurable: true, value: { badInput: true } })
    await click('Save')
    expect(wrong()).toEqual(['lab-call-at', 'Enter the date and the time, or clear both.'])
    expect(api.saveLabCall).not.toHaveBeenCalled()
  })

  describe('after a press of which nobody knows what became', () => {
    const told = async () => { await open(); pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID) }

    it('reads the calls and the request again as soon as something is changed', async () => {
      await open()
      pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      neverArrives()
      await click('Save')
      const before = [api.labCalls.mock.calls.length, api.labWalkInRequest.mock.calls.length]
      await act(async () => { type(/^Note/, 'Rang twice.') })
      expect([api.labCalls.mock.calls.length, api.labWalkInRequest.mock.calls.length]).toEqual(before.map(count => count + 1))
    })

    it('is another call as soon as something is changed: about what is true now', async () => {
      await open()
      pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      neverArrives()
      await click('Save')
      calls(call({ about: 'ended', state: null, resultVersion: 3, say: ['We took back a result.'] }))
      await back()
      // Still the page that was sent: the same press sends the same call.
      expect(screen.getByText('Critical: call needed.')).toBeTruthy()
      await act(async () => { pick('Spoke to them') })
      expect(await screen.findByText('The result was taken back. Tell them.')).toBeTruthy()
      expect(screen.getByText('We took back a result.')).toBeTruthy()
      expect([screen.queryByText(/6\.9/), screen.queryByText(/Your potassium is high/)]).toEqual([null, null])
      expect(screen.queryByRole('radio', { name: 'Spoke to them', checked: true })).toBeNull()
      expect(screen.getByText(/What there is to tell changed/)).toBeTruthy()
    })

    it('sends the same person, though the request names an adult by now', async () => {
      const mine = call({ people: [{ person: 'second_contact', name: 'Uche Example', phone: '+2348061230000' }] })
      await open(mine)
      pick('Ada Example (fictional), the patient'); pick('In person'); await tell(...SAID)
      neverArrives()
      await click('Save')
      api.labWalkInRequest.mockResolvedValue(walkInRequest({ guardian: { name: 'Kemi Example', relation: 'mother' } }))
      await back()
      await click('Save')
      expect(sent(1)).toEqual(sent(0))
      expect(sent(1)[2]).toMatchObject({ person: 'patient', reached: true })
    })

    it('sends the same call, though it may be somebody else’s sample by now', async () => {
      await told()
      neverArrives()
      await click('Save')
      api.labWalkInRequest.mockResolvedValue({ ...walkInRequest({ dateOfBirth: '1984-06-02' }), swap: 'asked' })
      await back()
      expect(screen.getByRole('heading', { level: 1, name: 'Call the patient' })).toBeTruthy()
      await click('Save')
      expect(sent(1)).toEqual(sent(0))
    })

    it('says that it was saved, and that there is a newer result', async () => {
      await told()
      neverArrives()
      await click('Save')
      const now = call({ resultVersion: 3 })
      calls(now); api.saveLabCall.mockResolvedValueOnce({ calls: [now] })
      await click('Save')
      expect(screen.getByText('Saved. There is a newer result. Look at it before you call.')).toBeTruthy()
      expect(screen.queryAllByRole('radio', { checked: true })).toEqual([])
    })

    it('keeps the key of a try while another one is refused without a word about it', async () => {
      await open()
      pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      loseTheAnswer()
      await click('Save')
      type(/^Note/, 'Rang twice.')
      api.saveLabCall.mockRejectedValueOnce(refusal(429, 'RATE_LIMITED'))
      await click('Save')
      type(/^Note/, '')
      await click('Save')
      expect([sent(2)[2], sent(2)[3]]).toEqual([sent(0)[2], sent(0)[3]])
      expect(kept).toHaveLength(1)
    })

    it('counts the same try again once another one was saved in between', async () => {
      await open()
      const nobody = () => { pick('Ada Example (fictional), the patient'); pick('Nobody answered') }
      nobody(); loseTheAnswer(); await click('Save')
      type(/^Note/, 'Rang twice.'); await click('Save')
      nobody(); await click('Save')
      expect(kept.map(({ body }) => body.note)).toEqual([null, 'Rang twice.', null])
    })
  })

  it('goes on with the other test when the one it was opened for is closed', async () => {
    const two = call({ workItemId: 'w-2', testName: 'Sodium', resultId: 'result-2' })
    calls(call(), two)
    api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
    await screen.findByText(/2 Jun 1984/)
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls(two)
    await click('Save')
    expect(await screen.findByText('Potassium: no call is needed any more. Look at what is left, then save again.')).toBeTruthy()
    expect(screen.getByText('L-000121 · Sodium')).toBeTruthy()
    await click('Save')
    await waitFor(() => expect(kept).toHaveLength(1))
    expect(sent(1)[2].tests).toEqual([{ workItemId: 'w-2', resultId: 'result-2', resultVersion: 2 }])
  })

  it('says no more that one is closed once it is open again', async () => {
    const again = { about: 'new_sample', state: null, resultId: null, resultVersion: null, say: ['We need a new sample.'] } as const
    const both = [call(again), call({ ...again, workItemId: 'w-2', testName: 'Sodium' })]
    calls(...both); api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/new_sample' })
    await screen.findByText(/2 Jun 1984/)
    pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls(both[1]!)
    await click('Save')
    expect(await screen.findByText('Potassium: no call is needed any more. Look at what is left, then save again.')).toBeTruthy()
    calls(...both); await later()
    expect(await screen.findByText('L-000121 · Potassium, Sodium')).toBeTruthy()
    expect(screen.queryByText(/needs no call any more|no call is needed any more/)).toBeNull()
  })

  it('goes on with it also where nobody pressed anything', async () => {
    const two = call({ workItemId: 'w-2', testName: 'Sodium', resultId: 'result-2' })
    calls(call(), two)
    api.labWalkInRequest.mockResolvedValue(walkInRequest())
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
    await screen.findByText('L-000121 · Potassium, Sodium')
    calls(two)
    await back()
    expect(await screen.findByText('L-000121 · Sodium')).toBeTruthy()
    expect(screen.getByText('Potassium: no call is needed any more.').closest('[role=status]')).toBeTruthy()
    expect(screen.queryByText('Nothing to call about any more.')).toBeNull()
  })

  it('shows a new call about the same test after one was saved', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    await click('Save')
    expect(screen.getByText('Saved. Nothing more to call about here.')).toBeTruthy()
    calls(call({ resultVersion: 3 }))
    await back()
    expect((await screen.findByText('There is a new call about this patient.')).closest('[role=status]')).toBeTruthy()
    expect(screen.getByText('Critical: call needed.')).toBeTruthy()
    expect(screen.queryByText('Saved. Nothing more to call about here.')).toBeNull()
    expect(screen.queryAllByRole('radio', { checked: true })).toEqual([])
  })

  it('doesn’t open something else about the same test by itself after one was saved', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    await click('Save')
    calls(call({ about: 'ended', state: null }))
    await back()
    expect(await screen.findByRole('heading', { name: 'Also about this patient' })).toBeTruthy()
    expect(screen.getByText('Saved. There is more about this patient.')).toBeTruthy()
    expect(screen.queryByText(/Nothing (more )?to call/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('says why, also where the newer result has to be checked first', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_CHANGED')); calls(call({ resultVersion: 3, state: 'check_first' }))
    await click('Save')
    expect(await screen.findByText('Check the result first. A warning is possible from 10:20.')).toBeTruthy()
    expect(screen.getByText('What there is to tell changed while this page was open.')).toBeTruthy()
    // The page says what to do now; the refusal was about the result before.
    expect(screen.queryByText('There is a newer result. Look at it before you call.')).toBeNull()
  })

  it('keeps one that came in during the save on the page, until the calls are read again', async () => {
    const sodium = call({ workItemId: 'w-3', testName: 'Sodium', resultId: 'result-3', say: ['Something else.'] })
    await open(); pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    let finish: () => void = () => undefined
    api.saveLabCall.mockImplementationOnce(async () => { await new Promise<void>(resolve => { finish = resolve }); return { calls: [] } })
    await click('Save')
    calls(call(), sodium); await back()
    api.labCalls.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))
    await act(async () => { finish() })
    expect(screen.getByText('Saved. There is more about this patient.')).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Also about this patient' }).textContent).toContain('Sodium')
  })

  it.each<[string, () => void, (() => LabCall[]), string, RegExp]>([
    ['“Nothing to call about” where the same test has a newer result', () => api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')), () => [call({ resultVersion: 3 })],
      'What there is to tell changed while this page was open. Look at it again, then tick what you did.', /^Nothing to call about/],
    ['“Nothing to call about” where a newer result waits for its check', () => api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')), () => [call({ resultVersion: 3, state: 'check_first' })],
      'Critical, and not checked yet.', /^Nothing to call about|isn’t needed any more/],
    ['“Check and release it first” once it is released', () => api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_NOT_RELEASED')), () => [call({ tries: 1, resultVersion: 3 })],
      'What there is to tell changed while this page was open. Look at it again, then tick what you did.', /release it first/],
  ])('says no more %s', async (_what, refuse, now, words, untrue) => {
    await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    refuse(); calls(...now())
    await click('Save')
    expect(await screen.findByText(words)).toBeTruthy()
    expect(screen.queryByText(untrue)).toBeNull()
  })

  it('says what to do by where the result stands now, not by the refusal before', async () => {
    await open(); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_NOT_RELEASED')); calls(call({ state: 'release_first' }))
    await click('Save')
    expect(await screen.findByText('Release the result first, then call.')).toBeTruthy()
    expect(screen.queryAllByText(/release it first/i)).toEqual([])
  })

  it('says that it is too early for a warning also where this device’s clock is ahead', async () => {
    minutes(); await open(call({ state: 'check_first', since: ago(31) }), { warn: true })
    tick('The test was repeated'); pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'WARNING_TOO_EARLY', { allowedAt: ago(1) }))
    await click('Save')
    expect(screen.getByText('Check it first. A warning is possible from 09:59.')).toBeTruthy()
    await minute()
    expect(screen.getByText('Check it first. A warning is possible from 09:59.')).toBeTruthy()
    await click('Save')
    expect(screen.queryByText('Check it first. A warning is possible from 09:59.')).toBeNull()
    expect(kept).toHaveLength(1)
  })

  it('says a refusal no more for another call about the same test one day', async () => {
    const again = call({ about: 'new_sample', state: null, resultId: null, resultVersion: null, say: ['We need a new sample.'] })
    minutes(); await open(again)
    pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls()
    await click('Save')
    expect(screen.getByText('Nothing to call about any more.')).toBeTruthy()
    calls(again); await minute()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
    expect(screen.queryByText('Nothing to call about any more.')).toBeNull()
  })

  it('keeps saying whom to speak to, though the page now names them', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RECEIVER_NOT_ALLOWED'))
    api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02', guardian: { name: 'Kemi Example', relation: 'mother' } }))
    await click('Save')
    expect(await screen.findByText(/What there is to tell changed/)).toBeTruthy()
    expect(screen.getByText('Speak to the adult named on the request.')).toBeTruthy()
  })

  it('reads every minute what there is to tell, and whose sample it is', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    calls(call({ swapOpen: true }))
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.getByRole('heading', { level: 1, name: 'Warn the patient' })).toBeTruthy()
    expect(screen.queryByText(/6\.9/)).toBeNull()
  })

  it('can’t be said and read back before the result is on the page', async () => {
    api.labResultHistory.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))
    await open()
    pick('Ada Example (fictional), the patient'); spoke()
    expect(await screen.findByText(/Couldn’t load the result/)).toBeTruthy()
    tick('Said name and date of birth')
    expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull()
    await click('Save')
    expect(screen.getByText('The result isn’t shown yet. Say it first, then save.')).toBeTruthy()
    expect(api.saveLabCall).not.toHaveBeenCalled()
    await click('Try again')
    await tell('Said the result', 'They read it back')
    await click('Save')
    expect(sent()[2]).toMatchObject({ valueSaid: true, readBack: true })
  })

  it('is no result to say where the version of the call isn’t among them', async () => {
    await open(call({ resultVersion: 9 }))
    pick('Ada Example (fictional), the patient')
    expect(await screen.findByText('Not recorded')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull()
  })

  describe('until the request is read', () => {
    const wait = async (answer: () => Promise<unknown>, of = call()) => {
      calls(of); api.labWalkInRequest.mockImplementation(answer)
      renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
      await screen.findByRole('group', { name: 'Whom do you call?' })
    }

    it('shows no result and nothing to say: who they are can’t be checked, nor whose sample it is', async () => {
      await wait(() => new Promise(() => undefined))
      pick('Ada Example (fictional), the patient')
      expect(screen.getByText('Loading who they are… Say nothing yet.').closest('[role=status]')).toBeTruthy()
      expect([screen.queryAllByRole('checkbox').length, api.labResultHistory.mock.calls.length]).toEqual([0, 0])
      pick('Spoke to them')
      await click('Save')
      expect(screen.getByText('Who is speaking can’t be checked until the request is loaded. Save it then.')).toBeTruthy()
      expect(api.saveLabCall).not.toHaveBeenCalled()
      // That nobody answered can be saved all the same.
      pick('Nobody answered')
      await click('Save')
      expect(sent()[2]).toMatchObject({ reached: false, identityChecked: false })
    })

    it('says so when it couldn’t be read, and goes on once it is', async () => {
      await wait(async () => { throw refusal(503, 'SERVICE_UNAVAILABLE') })
      pick('Ada Example (fictional), the patient')
      expect(await screen.findByText('Who is speaking can’t be checked until the request is loaded. Say nothing yet.')).toBeTruthy()
      api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
      await click('Try again')
      expect(await screen.findByRole('checkbox', { name: 'Said name and date of birth' })).toBeTruthy()
      expect(screen.queryByText(/What there is to tell changed/)).toBeNull()
    })

    it('offers nobody as the patient who may be a child’s', async () => {
      let answer: (value: unknown) => void = () => undefined
      await wait(() => new Promise(resolve => { answer = resolve }), call({ people: [{ person: 'second_contact', name: 'Uche Example', phone: '+2348061230000' }] }))
      await waitFor(() => expect(api.labWalkInRequest).toHaveBeenCalled())
      expect(screen.queryByRole('radio', { name: /the patient/ })).toBeNull()
      await act(async () => { answer(walkInRequest({ guardian: { name: 'Kemi Example', relation: 'mother' } })) })
      expect(screen.getByRole('radio', { name: 'Kemi Example, the adult with the child' })).toBeTruthy()
    })
  })

  it('goes on to the other calls about the same patient while they are on the phone', async () => {
    const other = call({ workItemId: 'w-3', testName: 'HIV', sensitive: true })
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    api.saveLabCall.mockResolvedValueOnce({ calls: [other] }); calls(other)
    await click('Save')
    expect(screen.getByText('Saved. There is more about this patient.')).toBeTruthy()
    expect(screen.queryByText('Nothing to call about any more.')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Also about this patient' })).getAllByRole('link').map(({ textContent }) => textContent)).toEqual(['Call: Ada Example (fictional), HIV'])
    expect(link(/^Call: /)).toBe('/provider/laboratory/calls/w-3/critical')
  })

  it('opens the call it was pressed for where one test has two', async () => {
    calls(call({ about: 'ended', state: null, say: ['We took back a result.'] }), call({ about: 'new_sample', state: null, say: ['We need a new sample.'] }))
    api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/new_sample' })
    expect(await screen.findByText('A new sample is needed. Call the patient.')).toBeTruthy()
    pick('Ada Example (fictional), the patient')
    expect(await screen.findByText('We need a new sample.')).toBeTruthy()
  })

  it('is one question whom to call, for the arrow keys too', async () => {
    await open()
    expect(new Set(within(screen.getByRole('group', { name: 'Whom do you call?' })).getAllByRole('radio').map(radio => (radio as HTMLInputElement).name)).size).toBe(1)
  })

  it('takes one press once', async () => {
    let finish: (value: unknown) => void = () => undefined
    api.saveLabCall.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await open()
    pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    await click('Save')
    await click('Saving…')
    expect(api.saveLabCall).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ calls: [call()] }) })
  })

  it.each([
    ['there is a newer result', 'RESULT_CHANGED', 'There is a newer result. Look at it before you call.'],
    ['a child’s adult has to be called', 'RECEIVER_NOT_ALLOWED', 'Speak to the adult named on the request.'],
    ['the patient didn’t agree to the doctor', 'DOCTOR_NOT_AGREED', 'The patient didn’t agree that you tell the doctor.'],
  ])('says why not, brings it into view, and reads the calls again where %s', async (_what, code, words) => {
    const shown = vi.fn()
    Object.assign(Element.prototype, { scrollIntoView(this: Element) { shown(this.textContent) } })
    await open()
    pick('Ada Example (fictional), the patient'); spoke(); await tell(...SAID)
    api.saveLabCall.mockRejectedValueOnce(refusal(409, code))
    const reads = api.labCalls.mock.calls.length
    await click('Save')
    expect(screen.getByText(words)).toBeTruthy()
    expect(shown.mock.calls.at(-1)).toEqual([`Error: ${words}`])
    expect(api.labCalls.mock.calls.length).toBe(reads + 1)
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('says that a colleague was there first, and no second time', async () => {
    await open()
    pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'CALL_NOT_OPEN')); calls()
    await click('Save')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
    expect(screen.getAllByText('Nothing to call about any more.')).toHaveLength(1)
  })

  it('goes to the check, the release or the full call where that comes first', async () => {
    calls(call({ state: 'release_first' }))
    api.labWalkInRequest.mockResolvedValue(walkInRequest())
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1' })
    expect(await screen.findByText('Release the result first, then call.')).toBeTruthy()
    expect(link('Release it')).toBe('/provider/laboratory/work/w-1')
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('says when there is nothing to call about, and never so when it couldn’t be read', async () => {
    api.labCalls.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'))
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1' })
    expect(await screen.findByText('Couldn’t load the calls')).toBeTruthy()
    expect(screen.queryByText('Nothing to call about any more.')).toBeNull()
    calls()
    await click('Try again')
    expect(await screen.findByText('Nothing to call about any more.')).toBeTruthy()
  })

  it('isn’t there at a real facility', async () => {
    as(ALL, { id: REAL_LAB }); calls(call())
    renderDept(<><Calls /><Where /></>, { route: '/provider/laboratory/calls/w-1' })
    await waitFor(() => expect(where()).toBe('/provider/laboratory/work'))
    expect(api.labCalls).not.toHaveBeenCalled()
  })

  it('is never in the menu', () => {
    const page = labPages.find(({ path }) => path === 'laboratory/calls/*')!
    expect([page.listed?.(undefined as never), page.permission]).toEqual([false, 'lab.result.enter'])
  })
})

describe('warning somebody before the check', () => {
  const WAITS = call({ state: 'check_first', since: ago(40) })
  const warned = () => { pick('Ada Example (fictional), the patient'); pick('Spoke to them') }

  it('wants the test repeated first, then says the value', async () => {
    await open(WAITS, { warn: true })
    expect(screen.getByRole('heading', { level: 1, name: 'Warn the patient' })).toBeTruthy()
    warned()
    await click('Save')
    expect(wrong()).toEqual(['lab-call-repeated', 'Repeat the test first.'])
    await tell('The test was repeated', 'Said name and date of birth', 'Said the result', 'They read it back')
    const after = call({ ...WAITS, warned: true })
    api.saveLabCall.mockResolvedValue({ calls: [after] }); calls(after)
    await click('Save')
    expect(sent()[2]).toMatchObject({ about: 'warning', testRepeated: true, reached: true, valueSaid: true, readBack: true })
    // It is still to be checked: that is what comes next, and no second warning.
    expect(screen.getByText('The warning is saved.')).toBeTruthy()
    expect(screen.getByText('Check the result as soon as you can, then make the full call.')).toBeTruthy()
    expect(link('Check it')).toBe('/provider/laboratory/work/w-1')
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Warn the patient' })).toBeNull()
  })

  it('doesn’t say that they are warned where nobody was reached', async () => {
    await open(WAITS, { warn: true })
    pick('Ada Example (fictional), the patient'); pick('Nobody answered')
    api.saveLabCall.mockResolvedValue({ calls: [WAITS] })
    await click('Save')
    // A try to warn is a warning to the server: the test was repeated before it too.
    expect(wrong()).toEqual(['lab-call-repeated', 'Repeat the test first.'])
    expect(api.saveLabCall).not.toHaveBeenCalled()
    tick('The test was repeated')
    await click('Save')
    expect(sent()[2]).toMatchObject({ about: 'warning', testRepeated: true, reached: false, identityChecked: false, valueSaid: false })
    expect(screen.getByText('Saved. They aren’t warned yet.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })

  it.each<[string, string, string | null, string | null]>([
    ['a message', 'Ada Example (fictional), the patient', 'A message', null],
    ['somebody else who answered', 'Ada Example (fictional), the patient', null, 'Somebody else answered'],
  ])('can have the repeat ticked also for %s', async (_what, name, how, came) => {
    await open(WAITS, { warn: true })
    pick(name); if (how) pick(how); if (came) pick(came)
    tick('The test was repeated')
    await click('Save')
    expect(sent()[2]).toMatchObject({ about: 'warning', testRepeated: true, reached: false })
  })

  it('warns without the value, and at once, where the sample of a released result may be someone else’s', async () => {
    await open(call({ swapOpen: true, since: ago(1) }))
    expect(screen.getByRole('heading', { level: 1, name: 'Warn the patient' })).toBeTruthy()
    expect(screen.getByText('It may be someone else’s sample. Warn them without the value.')).toBeTruthy()
    warned()
    expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'The test was repeated' })).toBeNull()
    expect(api.labResultHistory).not.toHaveBeenCalled()
    tick('Said name and date of birth')
    await click('Save')
    expect(sent()[2]).toMatchObject({ about: 'warning', tests: [{ workItemId: 'w-1', resultId: 'result-1', resultVersion: 2 }], reached: true, valueSaid: false, readBack: false, testRepeated: null })
  })

  it.each([['checked and not released', 'release_first', 'Settle first whose sample it is. A warning is possible from 10:29.', 'Whose sample is it?'],
    ['waiting for its check', 'check_first', 'Check the result first. A warning is possible from 10:29.', 'Check it']])('waits the half hour and has the test repeated where it is %s', async (_what, state, words, next) => {
    minutes(); calls(call({ state, swapOpen: true, since: ago(1) })); api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
    expect(await screen.findByText(words)).toBeTruthy()
    expect(link(next)).toBe(next === 'Check it' ? '/provider/laboratory/work/w-1' : WHOSE)
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    calls(call({ state, swapOpen: true, since: ago(40) })); await minute()
    warned(); tick('Said name and date of birth')
    await click('Save')
    expect(wrong()).toEqual(['lab-call-repeated', 'Repeat the test first.'])
    tick('The test was repeated')
    await click('Save')
    expect(sent()[2]).toMatchObject({ about: 'warning', reached: true, valueSaid: false, testRepeated: true })
  })

  describe('a changed result whose sample may be someone else’s', () => {
    const CHANGED = call({ about: 'correction', state: null, say: ['A result we gave you has changed.'] })
    it('says nothing to anybody yet, and shows where to settle it', async () => {
      calls({ ...CHANGED, swapOpen: true }); api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
      renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/correction' })
      expect(await screen.findByText('Settle first whose sample it is.')).toBeTruthy()
      expect(link('Whose sample is it?')).toBe(WHOSE)
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
      expect(screen.queryByText(/A result we gave you has changed|Warn the patient|Warn them/)).toBeNull()
    })
    it('does so too when only the server knows it', async () => {
      calls(CHANGED); api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
      renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/correction' })
      await screen.findByText(/2 Jun 1984/)
      pick('Ada Example (fictional), the patient'); pick('Nobody answered')
      api.saveLabCall.mockRejectedValueOnce(refusal(409, 'SWAP_OPEN')); api.labCalls.mockReturnValueOnce(new Promise(() => undefined))
      await click('Save')
      expect(screen.getByText('Settle first whose sample it is.')).toBeTruthy()
      expect(screen.queryByText(/Warn them/)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    })
  })

  describe('ticks made for a changed result', () => {
    const CHANGED = call({ about: 'correction', state: null, say: ['A result we gave you has changed.'] })
    const begin = async () => {
      calls(CHANGED); api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
      renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/correction' })
      await screen.findByText(/2 Jun 1984/)
      warned(); tick('Said name and date of birth')
    }
    const nothingSent = async () => {
      expect(await screen.findByText('What there is to tell changed while this page was open. Look at it again, then tick what you did.')).toBeTruthy()
      await click('Save')
      expect(wrong()).toEqual(['lab-call-came', 'Choose what happened.'])
      expect(kept).toHaveLength(0)
    }
    it('are gone once it was settled whose sample it is', async () => {
      await begin()
      calls({ ...CHANGED, swapOpen: true }); await back()
      expect(await screen.findByText('Settle first whose sample it is.')).toBeTruthy()
      expect(screen.getByText('The result changed. Don’t tell them yet.')).toBeTruthy()
      calls(CHANGED); await later()
      await nothingSent()
    })
    it('and after a refusal the list doesn’t know of yet', async () => {
      await begin()
      api.saveLabCall.mockRejectedValueOnce(refusal(409, 'SWAP_OPEN'))
      await click('Save')
      await nothingSent()
    })
  })

  it.each([['checked already', 'release_first', 'It is too early for a warning.'], ['waiting for its check', 'check_first', 'Check it first.']])('says that it is too early for one that is %s', async (_what, state, words) => {
    await open(call({ state, swapOpen: true, since: ago(40) }))
    warned(); tick('The test was repeated', 'Said name and date of birth')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'WARNING_TOO_EARLY', { allowedAt: ago(-5) }))
    await click('Save')
    expect(screen.getByText(`${words} A warning is possible from 10:05.`)).toBeTruthy()
  })

  it('says a refusal no more once it stands another way whose sample it is', async () => {
    await open(call({ swapOpen: true })); warned(); tick('Said name and date of birth')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_RELEASED')); calls(call())
    await click('Save')
    await screen.findByRole('heading', { level: 1, name: 'Call the patient' })
    calls(call({ swapOpen: true })); await later()
    expect(await screen.findByRole('heading', { level: 1, name: 'Warn the patient' })).toBeTruthy()
    expect(screen.queryByText('The result is released: make the full call.')).toBeNull()
  })

  it('turns into the warning when the server says that it may be someone else’s sample', async () => {
    await open()
    warned(); await tell('Said name and date of birth', 'Said the result', 'They read it back')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'SWAP_OPEN')); api.labCalls.mockReturnValueOnce(new Promise(() => undefined))
    await click('Save')
    expect(screen.getByRole('heading', { level: 1, name: 'Warn the patient' })).toBeTruthy()
    expect(screen.getAllByText('It may be someone else’s sample. Warn them without the value.')).toHaveLength(1)
    expect(screen.queryByText(/6\.9/)).toBeNull()
    for (const box of screen.queryAllByRole('checkbox')) expect((box as HTMLInputElement).checked).toBe(false)
  })

  it('goes back to the call once it is clear whose sample it is', async () => {
    await open()
    warned(); await tell('Said name and date of birth', 'Said the result', 'They read it back')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'SWAP_OPEN')); calls(call({ swapOpen: true }))
    await click('Save')
    expect(screen.getByRole('heading', { level: 1, name: 'Warn the patient' })).toBeTruthy()
    calls(call())
    await back()
    expect(await screen.findByRole('heading', { level: 1, name: 'Call the patient' })).toBeTruthy()
    expect(screen.queryByText('It may be someone else’s sample. Warn them without the value.')).toBeNull()
  })

  it.each([
    ['the doctor on the paper isn’t contacting them', 'Dr Demo Outside, the doctor on the paper'],
    ['a hospital’s doctor rang', 'A hospital’s doctor who rings us'],
  ])('isn’t a warning to the patient where %s', async (_what, name) => {
    await open(WAITS, { warn: true })
    pick(name); pick('Spoke to them')
    await tell('The test was repeated', 'Said who they are, and the patient’s name and date of birth', 'Said the result', 'They read it back')
    const contacting = screen.queryByRole('radiogroup', { name: 'Are you contacting the patient now?' })
    if (contacting) fireEvent.click(within(contacting).getByRole('radio', { name: 'No' }))
    else type('Who rang, and from which hospital?', 'Dr Example, Demo Hospital')
    await click('Save')
    expect(kept).toHaveLength(1)
    expect(screen.getByText('Saved. They aren’t warned yet.')).toBeTruthy()
    expect(screen.queryByText('The warning is saved.')).toBeNull()
  })

  it('asks again for the repeat when there is a newer result, also before the request was read', async () => {
    calls(WAITS); api.labWalkInRequest.mockRejectedValue(refusal(503, 'SERVICE_UNAVAILABLE'))
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/warn' })
    await screen.findByText('Couldn’t load this request')
    tick('The test was repeated')
    calls(call({ ...WAITS, resultVersion: 3 })); api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: '1984-06-02' }))
    await back()
    expect(await screen.findByText(/What there is to tell changed/)).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: 'The test was repeated' }) as HTMLInputElement).checked).toBe(false)
  })

  it('doesn’t call a result checked that was taken back', async () => {
    calls(call({ about: 'ended', state: null })); api.labWalkInRequest.mockResolvedValue(walkInRequest())
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/warn' })
    expect(await screen.findByText('There is something else to tell the patient now.')).toBeTruthy()
    expect(screen.queryByText(/The result is checked/)).toBeNull()
    expect(link('Go to the call')).toBe('/provider/laboratory/calls/w-1/ended')
  })

  it('leads to whose sample it is with the way back to the call, or to a colleague', async () => {
    calls(call({ about: 'correction', state: null, swapOpen: true })); api.labWalkInRequest.mockResolvedValue(walkInRequest())
    const view = renderDept(<><Routes><Route path="/provider/laboratory/calls/*" element={<Calls />} /><Route path="*" element={null} /></Routes><Where /></>, { route: '/provider/laboratory/calls/w-1/correction' })
    fireEvent.click(await screen.findByRole('link', { name: 'Whose sample is it?' }))
    expect([where(), backSays()]).toEqual([WHOSE, expect.stringContaining('"Back to the call"')])
    view.unmount(); as(ALL.filter(name => name !== 'lab.walk-in.create'))
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/correction' })
    expect(await screen.findByText('Settle first whose sample it is. Ask a colleague in the laboratory who can.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Whose sample is it?' })).toBeNull()
  })

  it('asks for the age they are today, not the one that was typed', async () => {
    calls(call()); api.labWalkInRequest.mockResolvedValue(walkInRequest({ dateOfBirth: null, age: { value: 5, unit: 'days', saidOn: '2026-12-01' }, ageNow: { value: 36, unit: 'days' } }))
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
    await waitFor(() => expect(document.body.textContent).toContain('36 days'))
    expect(document.body.textContent).not.toMatch(/\b5 days/)
    pick('Ada Example (fictional), the patient')
    expect(screen.getByText('Ada Example (fictional), 36 days')).toBeTruthy()
  })

  it('says what comes next once they were warned of a sample that may be someone else’s', async () => {
    calls(call({ warned: true, swapOpen: true })); api.labWalkInRequest.mockResolvedValue(walkInRequest())
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/critical' })
    expect(await screen.findByText('The patient was warned. Say no value until it is clear whose sample it is.')).toBeTruthy()
    expect(link('Whose sample is it?')).toBe(WHOSE)
    expect(screen.queryByText('It may be someone else’s sample. Warn them without the value.')).toBeNull()
  })

  it('leaves the value out where the sample may be someone else’s', async () => {
    await open({ ...WAITS, swapOpen: true }, { warn: true })
    warned()
    expect(screen.getByText('It may be someone else’s sample. Warn them without the value.')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull()
    tick('The test was repeated', 'Said name and date of birth')
    await click('Save')
    expect(sent()[2]).toMatchObject({ about: 'warning', valueSaid: false, readBack: false })
  })

  it('shows no newer result to say before that one waited its half hour too', async () => {
    await open(WAITS, { warn: true })
    warned(); await tell('The test was repeated', 'Said name and date of birth', 'Said the result')
    calls(call({ ...WAITS, resultVersion: 3, since: ago(1) }))
    await back()
    expect(await screen.findByText('Check the result first. A warning is possible from 10:29.')).toBeTruthy()
    expect(screen.queryByText(/4\.2|6\.9/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(link('Check it')).toBe('/provider/laboratory/work/w-1')
  })

  it('says no more that they aren’t warned once a colleague warned them', async () => {
    await open(WAITS, { warn: true })
    pick('Ada Example (fictional), the patient'); pick('Nobody answered'); tick('The test was repeated')
    await click('Save')
    expect(screen.getByText('Saved. They aren’t warned yet.')).toBeTruthy()
    calls({ ...WAITS, warned: true })
    await back()
    expect(await screen.findByText(/The patient was warned\./)).toBeTruthy()
    expect(screen.queryByText('Saved. They aren’t warned yet.')).toBeNull()
  })

  it('says from when a warning is possible', async () => {
    await open(WAITS, { warn: true })
    warned(); await tell('The test was repeated', 'Said name and date of birth', 'Said the result', 'They read it back')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'WARNING_TOO_EARLY', { allowedAt: '2027-01-01T09:12:00.000Z' }))
    await click('Save')
    expect(screen.getByText('Check it first. A warning is possible from 10:12.')).toBeTruthy()
  })

  it('goes to the full call once it is checked', async () => {
    calls(call())
    api.labWalkInRequest.mockResolvedValue(walkInRequest())
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/warn' })
    expect(await screen.findByText('The result is checked: make the full call.')).toBeTruthy()
    expect(link('Go to the call')).toBe('/provider/laboratory/calls/w-1/critical')
  })
})

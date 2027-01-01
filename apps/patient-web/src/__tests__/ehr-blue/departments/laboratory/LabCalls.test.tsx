import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLocation } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { LabWorkItem } from '../../../../staff/api'
import type { LabCall, LabCallInput, WalkInRow } from '../../../../staff/labWalkIns'
import { Calls } from '../../../../ehr-blue/departments/laboratory/CallPage'
import { callGroups, dueWords, mayWarn, triedWords } from '../../../../ehr-blue/departments/laboratory/calls'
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
const ALL = ['lab.work-item.read', 'lab.accession.read', 'lab.execution.read', 'lab.result.enter', 'lab.specimen.collect', 'lab.specimen.receive']
/** Nigeria's clock says 10:00 on Friday 1 January 2027. */
const NOW = Date.parse('2027-01-01T09:00:00.000Z')
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const PATIENT = { person: 'patient' as const, name: 'Ada Example (fictional)', phone: '+2348031234567' }
const DOCTOR = { person: 'outside_doctor' as const, name: 'Dr Demo Outside', phone: '+2348061230000' }
const call = (overrides: Partial<LabCall> = {}): LabCall => ({
  requestId: 'lr-1', number: 'L-000121', workItemId: 'w-1', testName: 'Potassium', about: 'critical', state: 'needed', warned: false, sensitive: false,
  since: ago(10), dueAt: ago(-50), lateAt: ago(-230), late: false, name: 'Ada Example (fictional)', resultId: 'result-1', resultVersion: 2,
  people: [PATIENT, DOCTOR], say: ['Your potassium is high. Go to a hospital now.', 'If you can’t, ring us on {phone}.'], tries: 0, lastTry: null, carriedOnBy: null, ...overrides,
})
const revision = (version: number, numericValue: number) => ({ version, resultType: 'numeric', numericValue, textValue: null, unit: 'mmol/L', referenceRange: '3.5-5.1', abnormalFlag: 'critical_candidate',
  entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: ago(20), releasedAt: ago(10), correctionReason: null })
const refusal = (status: number, code: string, more: Record<string, unknown> = {}) => new HidApiError(status, 'not shown', { code, ...more })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })
const calls = (...items: LabCall[]) => api.labCalls.mockResolvedValue({ items })

const Where = () => <output data-testid="where" hidden>{useLocation().pathname}</output>
const where = () => screen.getByTestId('where').textContent
function as(permissions: readonly string[] = ALL, overrides: Partial<FakeFacility> = {}) { session.facility = fakeFacility([...permissions], overrides) }
const click = async (name: string | RegExp, place: HTMLElement = document.body) => { await act(async () => { const button = within(place).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
const pick = (name: string | RegExp) => fireEvent.click(screen.getByRole('radio', { name }))
const tick = (...names: (string | RegExp)[]) => { for (const name of names) fireEvent.click(screen.getByRole('checkbox', { name })) }
const type = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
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
const card = () => screen.getByRole('heading', { name: /^Calls to make/ }).closest('section, div[aria-labelledby], article') as HTMLElement
const rows = () => within(screen.getByRole('list', { name: /^Calls to make/ })).getAllByRole('listitem')

async function open(of: LabCall = call(), { warn = false, details = {}, more = {} }: { warn?: boolean; details?: Parameters<typeof walkInRequest>[0]; more?: Record<string, unknown> } = {}) {
  calls(of)
  api.labWalkInRequest.mockResolvedValue({ ...walkInRequest({ dateOfBirth: '1984-06-02', sex: 'female', ...details }), laboratory: { name: 'Demo Laboratory', phone: '+2348099990000' }, ...more })
  renderDept(<><Calls /><Where /></>, { route: `/provider/laboratory/calls/${of.workItemId}${warn ? '/warn' : ''}` })
  await screen.findByRole('group', { name: 'Whom do you call?' })
  await screen.findByText(/2 Jun 1984/, { selector: 'strong' })
    .catch(() => undefined)
}

beforeEach(() => {
  vi.clearAllMocks(); as()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const mock of Object.values(api)) mock.mockReset()
  api.labWorkItems.mockResolvedValue({ items: [] })
  api.labExecutions.mockResolvedValue({ items: [] })
  api.labResultHistory.mockResolvedValue({ id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 3, currentReleasedVersion: 2, revisions: [revision(1, 5.9), revision(2, 6.9), revision(3, 4.2)] })
  api.saveLabCall.mockResolvedValue({ calls: [] })
})
afterEach(() => { vi.useRealTimers() })

describe('the calls on the work list', () => {
  it('says who must be called, why, by when, and that nobody gets an alarm', async () => {
    await list(call(), call({ requestId: 'lr-2', number: 'L-000130', workItemId: 'w-9', name: 'Bola Example', testName: 'Malaria parasite test', about: 'new_sample', state: null, dueAt: null, lateAt: null, tries: 2, lastTry: { at: ago(5), person: 'patient', how: 'phone' }, carriedOnBy: 'Chidi Example' }))
    expect(screen.getByRole('heading', { name: 'Calls to make (2)' })).toBeTruthy()
    expect(screen.getByText('This list is the only reminder. Nobody gets an alarm.')).toBeTruthy()
    expect(rows().map(row => row.textContent)).toEqual([
      'Critical: call needed.Ada Example (fictional) · PotassiumL-000121 · Call by 10:50, never later than 13:50.Call: Ada Example (fictional), Potassium',
      'A new sample is needed. Call the patient.Bola Example · Malaria parasite testL-000130Tried 2 times, last at 09:55: the patient.Chidi Example goes on with this.Call: Bola Example, Malaria parasite test',
    ])
    expect(link('Call: Ada Example (fictional), Potassium')).toBe('/provider/laboratory/calls/w-1')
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
    await click('Refresh')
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
    const till = labPages.find(({ path }) => path === 'laboratory/till')!
    as([...ALL, 'billing.shift.own']); calls(call())
    renderDept(till.element, { route: '/provider/laboratory/till' })
    expect(await screen.findByText('Critical: call needed.')).toBeTruthy()
  })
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
    expect(link('Call')).toBe('/provider/laboratory/calls/w-1')
  })
  it.each<[string, Partial<WalkInRow>, string[]]>([
    ['to be checked first', { call: { about: 'critical', state: 'check_first' } }, ALL],
    ['to be released first', { call: { about: 'critical', state: 'release_first' } }, ALL],
    ['another’s to make', { call: { about: 'critical', state: 'needed' } }, ALL.filter(name => name !== 'lab.result.enter')],
    ['none', { swap: 'asked' }, ALL],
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
  })

  it('reads the calls again when it is closed after a refusal', async () => {
    await list(call())
    await click('Hand on for the night')
    type('Name of who goes on', 'Chidi Example')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'RESULT_CHANGED'))
    await click('Hand on', sheet())
    expect(within(sheet()).getByRole('listitem').textContent).toBe('Ada Example (fictional), Potassium: There is a newer result. Look at it before you call.')
    const reads = api.labCalls.mock.calls.length
    await click('Cancel', sheet())
    expect(api.labCalls.mock.calls.length).toBe(reads + 1)
  })
})

describe('one call', () => {
  const SPOKE = ['Spoke to them'], SAID = [/^Said name and date of birth$/, 'Said the result', 'They read it back']
  const spoke = () => { for (const name of SPOKE) fireEvent.click(screen.getByRole('radio', { name })) }

  it('says who it is, what to ask and what to say, with the laboratory’s own number, and nothing is chosen beforehand', async () => {
    await open()
    expect(screen.getByRole('heading', { level: 1, name: 'Call the patient' })).toBeTruthy()
    expect(document.activeElement?.id).toBe('lab-call-title')
    expect(screen.getByRole('link', { name: '0803 123 4567' }).getAttribute('href')).toBe('tel:+2348031234567')
    expect(screen.getAllByRole('radio', { checked: true })).toEqual([])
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
    pick('Ada Example (fictional), the patient'); spoke(); tick(...SAID)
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
    pick('Ada Example (fictional), the patient'); tick(...SAID); pick('Somebody else answered')
    await click('Save')
    expect(sent()[2]).toMatchObject({ reached: false, identityChecked: false, valueSaid: false, readBack: false })
  })

  it('asks the doctor on the paper whether they are contacting the patient', async () => {
    await open()
    pick('Dr Demo Outside, the doctor on the paper'); spoke()
    tick('Said who they are, and the patient’s name and date of birth', 'Said the result', 'They read it back')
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
    tick('Said who they are, and the patient’s name and date of birth', 'Said the result', 'They read it back')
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
    tick('Said the child’s name and date of birth', 'Said the result', 'They read it back')
    await click('Save')
    expect(sent()[2]).toMatchObject({ person: 'guardian', how: 'in_person', reached: true })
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
    pick('Ada Example (fictional), the patient'); spoke(); tick(...SAID)
    api.saveLabCall.mockRejectedValueOnce(lost()); calls()
    await click('Save')
    expect(screen.getByText('We don’t know yet if this was saved. Press the same button again: it can’t be saved twice.')).toBeTruthy()
    fireEvent(document, new Event('visibilitychange'))
    await act(async () => { await Promise.resolve() })
    await click('Save')
    expect(sent(1)).toEqual(sent(0))
    expect(screen.getByText('Saved. Nothing more to call about here.')).toBeTruthy()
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
    pick('Ada Example (fictional), the patient'); spoke(); tick(...SAID)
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
    tick('The test was repeated', 'Said name and date of birth', 'Said the result', 'They read it back')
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
    expect(screen.getByText('Saved. They aren’t warned yet.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })

  it('leaves the value out where the sample may be someone else’s', async () => {
    await open(WAITS, { warn: true, more: { swap: 'asked' } })
    warned()
    expect(screen.getByText('It may be someone else’s sample. Warn them without the value.')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'Said the result' })).toBeNull()
    tick('The test was repeated', 'Said name and date of birth')
    await click('Save')
    expect(sent()[2]).toMatchObject({ about: 'warning', valueSaid: false, readBack: false })
  })

  it('says from when a warning is possible', async () => {
    await open(WAITS, { warn: true })
    warned(); tick('The test was repeated', 'Said name and date of birth', 'Said the result', 'They read it back')
    api.saveLabCall.mockRejectedValueOnce(refusal(409, 'WARNING_TOO_EARLY', { allowedAt: '2027-01-01T09:12:00.000Z' }))
    await click('Save')
    expect(screen.getByText('Check it first. A warning is possible from 10:12.')).toBeTruthy()
  })

  it('goes to the full call once it is checked', async () => {
    calls(call())
    api.labWalkInRequest.mockResolvedValue(walkInRequest())
    renderDept(<Calls />, { route: '/provider/laboratory/calls/w-1/warn' })
    expect(await screen.findByText('The result is checked: make the full call.')).toBeTruthy()
    expect(link('Go to the call')).toBe('/provider/laboratory/calls/w-1')
  })
})

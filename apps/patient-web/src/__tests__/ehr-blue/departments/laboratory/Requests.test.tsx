import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes, useLocation } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { LabWorkItem } from '../../../../staff/api'
import type { CancelTestsInput, FoundRequest, FoundRequests, WalkInRequest, WalkInRow } from '../../../../staff/labWalkIns'
import { startStaffSessionGeneration } from '../../../../staff/session'
import { Laboratory } from '../../../../ehr-blue/departments/laboratory/Laboratory'
import { labPages } from '../../../../ehr-blue/departments/laboratory/page'
import { Requests } from '../../../../ehr-blue/departments/laboratory/Requests'
import { searchedFor } from '../../../../ehr-blue/departments/laboratory/requestSearch'
import { Results } from '../../../../ehr-blue/departments/laboratory/Results'
import { fakeFacility, renderDept, walkInRequest, walkInRow, walkInTest, type FakeFacility } from '../harness'

/*
 * A request made at the counter, found again however old (laboratory/requests), its own page (laboratory/requests/:id) with where each
 * of its tests stands, the cancelling of tests that have no result yet, and the tests that the lists don't hold any more. Every person,
 * number and facility here is made up.
 */
const api = vi.hoisted(() => ({
  labWorkItems: vi.fn(), labWorkItem: vi.fn(), labWalkInRequest: vi.fn(), findLabWalkIns: vi.fn(), cancelLabWalkInTests: vi.fn(), labAccession: vi.fn(), labExecutions: vi.fn(),
  labCalls: vi.fn(), handOverLabResult: vi.fn(), labHandOverWentWrong: vi.fn(),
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
const NOW = Date.parse('2027-01-01T09:00:00.000Z')
const REQUESTS = '/provider/laboratory/requests', WORK = '/provider/laboratory/work', RESULTS = '/provider/laboratory/results'
const ADA = 'Ada Example (fictional)'

const sample = { collectedAt: '2027-01-01T08:30:00.000Z', drawnBy: null, fasting: null, medicines: null, pregnant: null, lastPeriod: null }
const FBC = walkInTest('w-1'), MALARIA = walkInTest('w-2', { testName: 'Malaria parasite test' })
const READY = walkInTest('w-3', { testName: 'Fasting blood sugar', sample, resultId: 'result-3', resultVersion: 1, giveOut: { paper: null, file: null } })
const found = (number: number, overrides: Partial<FoundRequest> = {}): FoundRequest => ({
  id: `lr-${number}`, number: `L-${String(number).padStart(6, '0')}`, takenAt: '2026-06-09T08:00:00.000Z', name: ADA, sex: 'female', dateOfBirth: '1984-06-02', age: null, tests: ['Full blood count'], ended: false, ...overrides,
})
const refusal = (status: number, code: string) => new HidApiError(status, 'not shown', { code })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })

/** The request as the server has it, and what it was asked to cancel: each key once. */
let atServer: WalkInRequest
let kept: { key: string; body: CancelTestsInput }[] = []
const request = (tests: WalkInRequest['tests'], more: Partial<WalkInRequest> = {}) => { atServer = { ...walkInRequest({ sex: 'female', dateOfBirth: '1984-06-02' }, tests), ...more } }
const change = (more: Partial<WalkInRequest>) => { atServer = { ...atServer, ...more } }
async function serveCancel(_facility: string, _request: string, body: CancelTestsInput, key: string) {
  if (!kept.some(one => one.key === key)) {
    if (atServer.tests.some(test => body.workItemIds.includes(test.workItemId) && test.ended)) throw refusal(409, 'WORK_ENDED')
    kept.push({ key, body })
    change({ tests: atServer.tests.map(test => body.workItemIds.includes(test.workItemId) ? { ...test, ended: { at: '2027-01-01T09:00:00.000Z' } } : test) })
  }
  return { linesTakenOff: body.workItemIds, linesStay: [], refundDueKobo: 0 }
}

const Where = () => { const { pathname, search } = useLocation(); return <output data-testid="where" hidden>{pathname}{search}</output> }
const where = () => screen.getByTestId('where').textContent
function as(permissions: readonly string[] = ALL, overrides: Partial<FakeFacility> = {}) { session.facility = fakeFacility([...permissions], overrides) }
const press = async (name: string | RegExp, place: HTMLElement = document.body) => { await act(async () => { const button = within(place).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
const follow = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('link', { name })) }) }
const type = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const sheet = () => screen.getByRole('dialog')
const tick = (name: RegExp) => fireEvent.click(within(sheet()).getByRole('checkbox', { name }))
const pick = (name: string) => fireEvent.click(within(sheet()).getByRole('radio', { name }))
const focused = () => document.activeElement?.textContent
const links = (list: string) => within(screen.getByRole('list', { name: list })).queryAllByRole('link').map(link => link.textContent)
/** Back from another tab: the page reads again what it shows. */
const later = async () => { await act(async () => { await new Promise(resolve => { setTimeout(resolve, 550) }); fireEvent(document, new Event('visibilitychange')); await Promise.resolve() }) }

const site = (route: string) => renderDept(<><Routes>
  <Route path={`${REQUESTS}/*`} element={<Requests />} /><Route path={`${WORK}/*`} element={<Laboratory />} /><Route path={`${RESULTS}/*`} element={<Results />} />
</Routes><Where /></>, { route })
async function search(text: string) {
  type('Request number, phone number or name', text)
  await press('Search')
}
async function openRequest(permissions?: readonly string[]) {
  as(permissions)
  const view = site(`${REQUESTS}/lr-1`)
  await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
  return view
}
const standings = () => within(screen.getByRole('list', { name: /^Tests?$/ })).getAllByRole('listitem').map(row => row.textContent)
const item = (id: string, overrides: Record<string, unknown> = {}, walkIn: Partial<WalkInRow> = {}): LabWorkItem => ({
  id, patientId: null, version: 1, status: 'accepted', testName: 'Full blood count', accessionId: null, accessionNumber: null, acceptedAt: '2027-01-01T08:00:00.000Z', priority: 'routine',
  patient: { fullName: ADA, sex: 'female', dateOfBirth: '1984-06-02', healthIdLast4: null }, walkIn: walkInRow(walkIn), ...overrides,
}) as unknown as LabWorkItem

beforeEach(() => {
  startStaffSessionGeneration()
  as(); kept = []
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const mock of Object.values(api)) mock.mockReset()
  api.labWorkItems.mockImplementation(async () => ({ items: [] }))
  api.labExecutions.mockResolvedValue({ items: [] })
  api.labCalls.mockResolvedValue({ items: [] })
  request([FBC])
  api.labWalkInRequest.mockImplementation(async () => atServer)
  api.cancelLabWalkInTests.mockImplementation(serveCancel)
  api.findLabWalkIns.mockImplementation(async (): Promise<FoundRequests> => ({ items: [found(1), found(7)], nextPage: null }))
  api.labWorkItem.mockRejectedValue(refusal(404, 'LAB_WORK_ITEM_NOT_FOUND'))
})
afterEach(() => { vi.useRealTimers() })

describe('what is searched for', () => {
  it.each([
    ['L-000123', 'L-000123'], ['l000123', 'L-000123'], [' 123 ', '123'], ['0803 123 4567', '+2348031234567'], ['+234 803 123 4567', '+2348031234567'],
    ['Ada', 'Ada'], ['  Ada   Example ', 'Ada Example'], ['Ọlá', 'Ọlá'], ['Ad', null], ['', null], ['A-1', null], ['0803 12', null],
  ])('reads %j as %j', (typed, q) => { expect(searchedFor(typed)).toBe(q) })
})

describe('Find a request', () => {
  it('finds requests, and opens one with the list kept for the way back', async () => {
    site(REQUESTS)
    await search(' ada  example ')
    expect(api.findLabWalkIns.mock.calls.map(([, q, page]) => [q, page])).toEqual([['ada example', 1]])
    expect(screen.getByRole('status').textContent).toBe('2 requests for “ada  example”.')
    expect(links('Requests found')).toEqual([
      `${ADA}42 y · FemaleFull blood countL-000001 · 9 Jun 2026`, `${ADA}42 y · FemaleFull blood countL-000007 · 9 Jun 2026`,
    ])
    expect([sessionStorage.length, where()]).toEqual([0, REQUESTS])
    await follow(/L-000001/)
    expect([where(), focused()]).toEqual([`${REQUESTS}/lr-1`, 'Request L-000121'])
    expect(screen.queryByRole('list', { name: 'Requests found' })).toBeNull()
    await follow('Back to the requests')
    expect([where(), document.activeElement?.id]).toEqual([REQUESTS, 'lab-found-lr-1'])
    expect(api.findLabWalkIns).toHaveBeenCalledTimes(1)
  })

  it('asks for enough to search by, and sends nothing until then', async () => {
    site(REQUESTS)
    await search('ad')
    const box = screen.getByLabelText('Request number, phone number or name')
    expect([document.activeElement === box, box.getAttribute('aria-invalid'), document.getElementById(box.getAttribute('aria-describedby')!)?.textContent])
      .toEqual([true, 'true', 'Type a request number, a phone number, or at least 3 letters of a name.'])
    expect(api.findLabWalkIns).not.toHaveBeenCalled()
    type('Request number, phone number or name', 'ada')
    expect(box.getAttribute('aria-describedby')).toBeNull()
  })

  it('says where nothing is found, and never that while it searches', async () => {
    let answer: (came: FoundRequests) => void = () => {}
    api.findLabWalkIns.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    site(REQUESTS)
    await search('Nobody')
    expect(screen.getByRole('status').textContent).toBe('Searching…')
    await act(async () => { answer({ items: [], nextPage: null }) })
    expect(screen.getByRole('status').textContent).toBe('No request found for “Nobody”. Check the spelling, or search by another name or number.')
  })

  it('shows older ones below, each once, and keeps those it has where a later page fails', async () => {
    api.findLabWalkIns.mockImplementation(async (_facility: string, _q: string, page: number) => page === 1 ? { items: [found(9), found(8)], nextPage: 2 } : { items: [found(8), found(2)], nextPage: null })
    site(REQUESTS)
    await search('ada')
    expect(screen.getByRole('status').textContent).toBe('The 2 newest requests for “ada”.')
    api.findLabWalkIns.mockRejectedValueOnce(lost())
    await press('Show older ones')
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t search')
    expect(links('Requests found')).toHaveLength(2)
    await press('Try again')
    expect(api.findLabWalkIns.mock.calls.map(([, , page]) => page)).toEqual([1, 2, 2])
    expect(links('Requests found').map(text => /L-\d+/.exec(text!)?.[0])).toEqual(['L-000009', 'L-000008', 'L-000002'])
    expect([screen.getByRole('status').textContent, screen.queryByRole('button', { name: 'Show older ones' }), screen.queryByRole('alert')]).toEqual(['3 requests for “ada”.', null, null])
  })

  it('shows the answer to the last search only', async () => {
    let first: (came: FoundRequests) => void = () => {}
    api.findLabWalkIns.mockImplementationOnce(() => new Promise(resolve => { first = resolve })).mockResolvedValueOnce({ items: [found(5)], nextPage: null })
    site(REQUESTS)
    await search('ada'); await search('bola')
    await act(async () => { first({ items: [found(1), found(2)], nextPage: null }) })
    expect([screen.getByRole('status').textContent, links('Requests found')]).toEqual(['1 request for “bola”.', [expect.stringContaining('L-000005')]])
  })

  it('has what was searched for last there again, for the same session at the same laboratory only', async () => {
    const view = site(REQUESTS)
    await search('ada')
    view.unmount()
    const again = site(REQUESTS)
    await screen.findByRole('list', { name: 'Requests found' })
    expect((screen.getByLabelText('Request number, phone number or name') as HTMLInputElement).value).toBe('ada')
    again.unmount()
    as(ALL, { id: '98d00002-0000-4000-8000-000000000001' })
    const other = site(REQUESTS)
    expect((screen.getByLabelText('Request number, phone number or name') as HTMLInputElement).value).toBe('')
    other.unmount()
    as(); startStaffSessionGeneration()
    site(REQUESTS)
    expect((screen.getByLabelText('Request number, phone number or name') as HTMLInputElement).value).toBe('')
    expect(api.findLabWalkIns).toHaveBeenCalledTimes(2)
  })

  it.each(['Find a request', 'Search all requests'])('takes along what was typed on the work list and in Results: %s', async way => {
    for (const [route, box] of [[WORK, 'Search the work list'], [RESULTS, 'Search results']] as const) {
      const view = site(route)
      await screen.findByRole('button', { name: 'Find a request' })
      expect(screen.queryByRole('button', { name: 'Search all requests' })).toBeNull()
      type(box, 'bola')
      await press(way)
      expect(where()).toBe(REQUESTS)
      expect(api.findLabWalkIns.mock.lastCall?.slice(1, 3)).toEqual(['bola', 1])
      view.unmount()
    }
  })

  it('is offered nowhere at a laboratory whose counter isn’t open', async () => {
    as(ALL, { id: REAL_LAB })
    const page = labPages.find(({ path }) => path === 'laboratory/requests/*')!
    expect([page.permission, page.listed?.(session.facility as never)]).toEqual(['lab.work-item.read', false])
    expect(page.visible?.({ actor: { facility: session.facility } } as never)).toBe(false)
    site(WORK)
    await screen.findByRole('heading', { level: 1, name: 'Work list' })
    type('Search the work list', 'bola')
    expect([screen.queryByRole('button', { name: 'Find a request' }), screen.queryByRole('button', { name: 'Search all requests' })]).toEqual([null, null])
  })
})

describe('one request', () => {
  it('says where each of its tests stands, with the way to go on', async () => {
    request([FBC, { ...MALARIA, sample }, READY, walkInTest('w-4', { testName: 'Widal test', ended: { at: 'x' } }), walkInTest('w-5', { testName: 'Potassium', notForAge: true }), walkInTest('w-6', { testName: 'Sodium', sample, takeAgain: true })])
    await openRequest()
    expect(standings()).toEqual([
      'Full blood countWaiting for the sample.', 'Malaria parasite testBeing tested. Drawn 1 Jan 2027, 09:30.Open the test: Malaria parasite test',
      'Fasting blood sugarReady to give out. Drawn 1 Jan 2027, 09:30.Give the result: Fasting blood sugar', 'Widal testCancelled or ended.',
      'PotassiumNot for this age.', 'SodiumA new sample is needed. Drawn 1 Jan 2027, 09:30.',
    ])
    expect(screen.getByRole('link', { name: 'Take the sample' }).getAttribute('href')).toBe(`${WORK}/w-1`)
  })

  it('leads to the sample’s page only where one can be taken, by somebody who takes them', async () => {
    request([walkInTest('w-5', { testName: 'Potassium', notForAge: true }), { ...MALARIA, sample }])
    const view = await openRequest()
    expect(screen.queryByRole('link', { name: 'Take the sample' })).toBeNull()
    view.unmount(); request([FBC])
    await openRequest(ALL.filter(permission => permission !== 'lab.specimen.collect'))
    expect(screen.queryByRole('link', { name: 'Take the sample' })).toBeNull()
  })

  it('shows what is known of it: the bill, who may be called, and the doctor’s paper', async () => {
    change({ bill: { id: 'bill-1', status: 'unpaid', dueKobo: 350_000, refundDueKobo: 0 },
      request: { ...atServer.request, takenBy: 'Demo Scientist', priority: 'urgent', clinicalNote: 'Tired for two weeks', outside: { prescriberName: 'Dr Demo Outside', facilityName: 'Demo Clinic', writtenOn: '2026-10-08', prescriberPhone: null, paperReference: null } },
      details: { ...atServer.details, secondContact: { name: 'Uche Example', phone: '+2348061230000' }, guardian: { name: 'Bola Example', relation: 'mother' } } })
    await openRequest()
    const text = document.body.textContent!
    for (const words of ['Taken 9 Oct 2026, 09:00 by Demo Scientist', 'Urgent', '₦3,500', 'Uche Example', 'Bola Example (mother)', 'Dr Demo Outside, Demo Clinic, 8 Oct 2026', 'Tired for two weeks']) expect(text).toContain(words)
    expect(text).not.toContain('Nothing is owed.')
  })

  it('reads again when somebody comes back to it, and says so where it can’t', async () => {
    await openRequest()
    change({ tests: [{ ...FBC, sample }] })
    await later()
    expect(standings()).toEqual(['Full blood countBeing tested. Drawn 1 Jan 2027, 09:30.Open the test: Full blood count'])
    api.labWalkInRequest.mockRejectedValueOnce(lost())
    await later()
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t load the request again')
    expect(standings()).toHaveLength(1)
    await press('Try again')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says where it can’t be read at all, with the way back', async () => {
    api.labWalkInRequest.mockRejectedValue(refusal(404, 'WALK_IN_REQUEST_NOT_FOUND'))
    site(`${REQUESTS}/lr-99`)
    await waitFor(() => expect(document.body.textContent).toMatch(/can’t be read here|isn’t|not found/i))
    await follow('Back to the requests')
    expect(where()).toBe(REQUESTS)
  })
})

describe('Cancel tests', () => {
  const ready = async (...tests: WalkInRequest['tests']) => { request(tests); await openRequest() }

  it('cancels the one test there is, and says so', async () => {
    await ready(FBC)
    await press('Cancel this test')
    expect(within(sheet()).getByRole('heading', { name: 'Cancel Full blood count' })).toBeTruthy()
    expect((within(sheet()).getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    pick('The patient doesn’t want it')
    await press('Cancel the test', sheet())
    expect(kept.map(({ body }) => body)).toEqual([{ workItemIds: ['w-1'], reason: 'The patient doesn’t want it' }])
    await waitFor(() => expect(focused()).toBe('Cancelled: Full blood count.'))
    expect([screen.queryByRole('dialog'), standings(), screen.queryByRole('button', { name: /^Cancel/ })]).toEqual([null, ['Full blood countCancelled or ended.'], null])
  })

  it('offers those without a result only, and ticks none of several beforehand', async () => {
    await ready(FBC, { ...MALARIA, sample }, READY)
    await press('Cancel tests')
    expect(within(sheet()).getAllByRole('checkbox').map(box => [(box as HTMLInputElement).labels?.[0]?.textContent, (box as HTMLInputElement).checked])).toEqual([
      ['Full blood countNo sample yet: it comes off the bill.', false], ['Malaria parasite testThe sample was taken: it stays on the bill.', false],
    ])
    await press('Cancel the test', sheet())
    expect(document.activeElement?.getAttribute('aria-describedby')).toBe(within(sheet()).getByText('Tick at least one test.').id)
    tick(/^Full blood count/); tick(/^Malaria/)
    await press('Cancel these tests', sheet())
    expect(document.activeElement?.getAttribute('aria-describedby')).toBe(within(sheet()).getByText('Choose why.').id)
    pick('Asked for by mistake')
    await press('Cancel these tests', sheet())
    expect(kept.map(({ body }) => body)).toEqual([{ workItemIds: ['w-1', 'w-2'], reason: 'Asked for by mistake' }])
  })

  it('asks for another reason in words, long enough for the server', async () => {
    await ready(FBC)
    await press('Cancel this test'); pick('Another reason')
    type('What is the reason?', '  moved  ')
    await press('Cancel the test', sheet())
    expect([document.activeElement?.tagName, within(sheet()).getByText('Write at least 8 characters.').id]).toEqual(['TEXTAREA', document.activeElement?.getAttribute('aria-describedby')])
    type('What is the reason?', '  Moved to   another town ')
    await press('Cancel the test', sheet())
    expect(kept.map(({ body }) => body.reason)).toEqual(['Moved to another town'])
  })

  it('says what is to be given back', async () => {
    await ready(FBC)
    api.cancelLabWalkInTests.mockImplementationOnce(async (...asked: Parameters<typeof serveCancel>) => {
      change({ bill: { id: 'bill-1', status: 'paid', dueKobo: 0, refundDueKobo: 350_000 } })
      return { ...await serveCancel(...asked), refundDueKobo: 350_000 }
    })
    await press('Cancel this test'); pick('No sample could be taken')
    await press('Cancel the test', sheet())
    await waitFor(() => expect(focused()).toBe('Cancelled: Full blood count. Money to give back: ₦3,500.00.'))
    expect(document.body.textContent).toContain('It’s given back in Payments, by somebody other than who took it.')
  })

  it('sends the same press again after a lost answer, also once the request says that it was saved', async () => {
    await ready(FBC)
    api.cancelLabWalkInTests.mockImplementationOnce(async (...asked: Parameters<typeof serveCancel>) => { await serveCancel(...asked); throw lost() })
    await press('Cancel this test'); pick('Asked for by mistake')
    await press('Cancel the test', sheet())
    expect(within(sheet()).getByRole('alert').textContent).toContain('We don’t know yet if this was saved.')
    await later()
    expect(standings()).toEqual(['Full blood countCancelled or ended.'])
    await press('Cancel the test', sheet())
    const [first, second] = api.cancelLabWalkInTests.mock.calls
    expect([kept.length, second]).toEqual([1, first])
    await waitFor(() => expect(focused()).toBe('Cancelled: Full blood count.'))
  })

  it('takes another key for another press, and reads again where they go back without an answer', async () => {
    await ready(FBC, MALARIA)
    api.cancelLabWalkInTests.mockRejectedValueOnce(lost())
    await press('Cancel tests'); tick(/^Full blood count/); pick('Asked for by mistake')
    await press('Cancel the test', sheet())
    const reads = api.labWalkInRequest.mock.calls.length
    await press('Go back', sheet())
    expect([screen.queryByRole('dialog'), api.labWalkInRequest.mock.calls.length]).toEqual([null, reads + 1])
    await press('Cancel tests'); tick(/^Malaria/); pick('Asked for by mistake')
    await press('Cancel the test', sheet())
    const keys = api.cancelLabWalkInTests.mock.calls.map(asked => asked[3] as string)
    expect(new Set(keys).size).toBe(2)
  })

  it('says why where it moved on meanwhile, and shows it as it is now', async () => {
    await ready(FBC)
    await press('Cancel this test'); pick('Asked for by mistake')
    change({ tests: [{ ...FBC, sample, resultId: 'result-1' }] })
    api.cancelLabWalkInTests.mockRejectedValueOnce(refusal(409, 'RESULT_ENTERED'))
    await press('Cancel the test', sheet())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('A result is saved. Correct it, or withdraw it first.'))
    expect([screen.queryByRole('dialog'), screen.queryByRole('button', { name: /^Cancel/ })]).toEqual([null, null])
    expect(document.activeElement?.textContent).toContain('A result is saved.')
  })

  it('keeps what was chosen where the server can’t save it now', async () => {
    await ready(FBC)
    api.cancelLabWalkInTests.mockRejectedValueOnce(refusal(503, 'UNAVAILABLE'))
    await press('Cancel this test'); pick('Asked for by mistake')
    await press('Cancel the test', sheet())
    expect((within(sheet()).getByRole('radio', { name: 'Asked for by mistake' }) as HTMLInputElement).checked).toBe(true)
    expect(within(sheet()).getByRole('alert')).toBeTruthy()
  })

  it('isn’t offered to a role that takes no requests', async () => {
    await openRequest(ALL.filter(permission => permission !== 'lab.walk-in.create'))
    expect(screen.queryByRole('button', { name: /^Cancel/ })).toBeNull()
  })
})

describe('a test the lists don’t hold any more', () => {
  const old = item('w-3', { testName: 'Fasting blood sugar', accessionId: 'accession-1', releasedAt: '2026-06-09T12:00:00.000Z', specimenStatuses: ['received'], executionStatuses: ['completed'], resultStatuses: ['released'] })

  it('is read by itself, on the work list and in Results', async () => {
    api.labWorkItem.mockResolvedValue(old); request([READY])
    for (const [route, back] of [[`${WORK}/w-3`, 'Back to the work list'], [`${RESULTS}/w-3`, 'Back to results']] as const) {
      const view = site(route)
      await screen.findByRole('heading', { level: 1, name: 'Fasting blood sugar' })
      expect([where(), focused(), screen.getByRole('link', { name: back }) !== null]).toEqual([route, 'Fasting blood sugar', true])
      view.unmount()
    }
    expect(api.labWorkItem.mock.calls.map(([, id]) => id)).toEqual(['w-3', 'w-3'])
  })

  it('leads to its request, and back from there', async () => {
    api.labWorkItem.mockResolvedValue(old); request([READY])
    site(`${RESULTS}/w-3`)
    await screen.findByRole('heading', { level: 1, name: 'Fasting blood sugar' })
    await follow('L-000121')
    expect(where()).toBe(`${REQUESTS}/lr-1`)
    await screen.findByRole('heading', { level: 1, name: 'Request L-000121' })
    await follow('Back to the test')
    expect(where()).toBe(`${RESULTS}/w-3`)
  })

  it('waits for the answer, and can be asked for again where none came', async () => {
    api.labWorkItem.mockRejectedValueOnce(lost()); request([READY])
    site(`${WORK}/w-3`)
    await screen.findByRole('button', { name: /try again/i })
    expect([where(), screen.queryByRole('heading', { level: 1, name: 'Work list' })]).toEqual([`${WORK}/w-3`, null])
    api.labWorkItem.mockResolvedValueOnce(old)
    await press(/try again/i)
    await screen.findByRole('heading', { level: 1, name: 'Fasting blood sugar' })
  })

  it('goes to the list where there is none, or where it isn’t one of somebody who walked in', async () => {
    for (const answer of [() => Promise.reject(refusal(404, 'LAB_WORK_ITEM_NOT_FOUND')), async () => ({ ...old, walkIn: undefined })]) {
      for (const [route, list] of [[`${WORK}/w-3`, WORK], [`${RESULTS}/w-3`, RESULTS]] as const) {
        api.labWorkItem.mockImplementation(answer)
        const view = site(route)
        await waitFor(() => expect(where()).toBe(list))
        view.unmount()
      }
    }
  })

  it('isn’t looked for where the list had it a moment ago', async () => {
    api.labWorkItems.mockResolvedValueOnce({ items: [item('w-1', { accessionId: 'accession-1', specimenStatuses: ['received'], executionStatuses: ['in_progress'] })] })
    site(`${WORK}/w-1`)
    await screen.findByRole('heading', { level: 1, name: 'Full blood count' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh', hidden: true })) })
    await waitFor(() => expect(where()).toBe(WORK))
    expect(api.labWorkItem).not.toHaveBeenCalled()
  })

  it('isn’t looked for at a laboratory whose counter isn’t open', async () => {
    as(ALL, { id: REAL_LAB })
    site(`${WORK}/w-3`)
    await waitFor(() => expect(where()).toBe(WORK))
    expect(api.labWorkItem).not.toHaveBeenCalled()
  })
})

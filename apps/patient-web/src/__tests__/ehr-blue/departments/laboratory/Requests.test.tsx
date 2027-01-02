import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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
import { settingsOf } from '../commerce/billingFixtures'
import { asBrowsersFocus, Frame } from '../framed'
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
const follow = async (name: string | RegExp) => { await act(async () => { const link = screen.getByRole('link', { name }); link.focus(); fireEvent.click(link) }) }
const type = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const sheet = () => screen.getByRole('dialog')
const tick = (name: RegExp) => fireEvent.click(within(sheet()).getByRole('checkbox', { name }))
const pick = (name: string) => fireEvent.click(within(sheet()).getByRole('radio', { name }))
const focused = () => document.activeElement?.textContent
const links = (list: string) => within(screen.getByRole('list', { name: list })).queryAllByRole('link').map(link => link.textContent)
/** Back from another tab: the page reads again what it shows. */
const later = async () => { await act(async () => { await new Promise(resolve => { setTimeout(resolve, 550) }); fireEvent(document, new Event('visibilitychange')); await Promise.resolve() }) }

const site = (route: string) => renderDept(<><Frame><Routes>
  <Route path={`${REQUESTS}/*`} element={<Requests />} /><Route path={`${WORK}/*`} element={<Laboratory />} /><Route path={`${RESULTS}/*`} element={<Results />} />
</Routes></Frame><Where /></>, { route })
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
  delete commerceApi.paymentSettings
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
    ['Ada', 'Ada'], ['  Ada   Example ', 'Ada Example'], ['Ọlá', 'Ọlá'], ['Ad', null], ['', null], ['A-1', null], ['0803 12', '+23480312'],
    // The server takes a country code and eight digits, and what is sent always carries one: the same number is
    // searched for however it was typed.
    ['+234 803 12', '+23480312'], ['+2348', null], ['0803 123', '+234803123'], ['0 803', null],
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

  it('keeps the focus in the list where a button goes with what it did', async () => {
    api.findLabWalkIns.mockImplementation(async (_facility: string, _q: string, page: number) => page === 1 ? { items: [found(9), found(8)], nextPage: 2 } : { items: [found(8), found(2)], nextPage: null })
    site(REQUESTS)
    await search('ada')
    api.findLabWalkIns.mockRejectedValueOnce(lost())
    await press('Show older ones')
    expect(focused()).toBe('Try again')
    let answer: (came: FoundRequests) => void = () => {}
    api.findLabWalkIns.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    await press('Try again')
    expect(focused()).toBe('Loading…')
    await press('Loading…')
    expect(api.findLabWalkIns).toHaveBeenCalledTimes(3)
    await act(async () => { answer({ items: [found(2)], nextPage: null }) })
    expect(document.activeElement?.id).toBe('lab-found-lr-2')
  })

  it('says that it couldn’t search, and never that there is none', async () => {
    api.findLabWalkIns.mockRejectedValueOnce(lost())
    site(REQUESTS)
    await search('ada')
    expect([screen.getByRole('alert').textContent?.includes('Couldn’t search'), screen.getByRole('status').textContent]).toEqual([true, ''])
    await press('Try again')
    expect([focused(), links('Requests found').length]).toEqual(['Find a request', 2])
  })

  it('says in the list what the request says by now, also once older ones come', async () => {
    let answer: (came: FoundRequests) => void = () => {}
    api.findLabWalkIns.mockResolvedValueOnce({ items: [found(1), found(7)], nextPage: 2 }).mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    site(REQUESTS)
    await search('ada')
    await press('Show older ones')
    change({ details: { ...atServer.details, name: 'Ada Corrected (fictional)' }, tests: [{ ...FBC, ended: { at: 'x' } }, { ...MALARIA, ended: { at: 'x' } }] })
    await follow(/L-000001/)
    await act(async () => { answer({ items: [found(1), found(3)], nextPage: null }) })
    await follow('Back to the requests')
    expect(links('Requests found')).toEqual([expect.stringMatching(/^Ada Corrected.*Cancelled or ended$/), expect.not.stringContaining('Cancelled'), expect.stringContaining('L-000003')])
    change({ tests: [{ ...FBC, ended: { at: 'x' } }, MALARIA] })
    await follow(/L-000001/); await follow('Back to the requests')
    expect(links('Requests found')[0]).not.toContain('Cancelled')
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

  it('takes no sample’s number along, and keeps what was searched for where nothing was typed', async () => {
    const view = site(REQUESTS)
    await search('ada')
    view.unmount()
    for (const [route, box] of [[WORK, 'Search the work list'], [RESULTS, 'Search results']] as const) {
      const list = site(route)
      await screen.findByRole('button', { name: 'Find a request' })
      type(box, ' lab-2027-000001')
      expect(screen.queryByRole('button', { name: 'Search all requests' })).toBeNull()
      api.findLabWalkIns.mockClear()
      await press('Find a request')
      expect([where(), api.findLabWalkIns.mock.calls.map(([, q]) => q)]).toEqual([REQUESTS, ['ada']])
      list.unmount()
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
    const words = screen.getByText('Nothing matches')
    expect([screen.queryByRole('button', { name: 'Find a request' }), screen.queryByRole('button', { name: 'Search all requests' }), words.parentElement?.nextElementSibling]).toEqual([null, null, null])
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

  it.each([
    ['Take the sample', WORK, 'w-1', FBC, { accessionId: null }, 'Take the sample', 'Back to the work list', 'lab-w-1-record'],
    ['Open the test: Malaria parasite test', WORK, 'w-2', { ...MALARIA, sample }, { accessionId: 'accession-1', specimenStatuses: ['received'], executionStatuses: ['in_progress'] }, 'Malaria parasite test', 'Back to the work list', 'lab-w-2-record'],
    ['Give the result: Fasting blood sugar', RESULTS, 'w-3', READY, { accessionId: 'accession-1', releasedAt: '2027-01-01T08:50:00.000Z', specimenStatuses: ['received'], executionStatuses: ['completed'], resultStatuses: ['released'] }, 'Fasting blood sugar', 'Back to results', 'lab-result-w-3'],
  ] as const)('takes the focus along: %s, and from there to the list', async (go, list, id, test, row, title, back, card) => {
    asBrowsersFocus()
    request([test])
    let answer: (came: { items: LabWorkItem[] }) => void = () => {}
    api.labWorkItems.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    await openRequest()
    await follow(go)
    // The list is read first, and shows meanwhile with the focus on its heading.
    expect(document.activeElement?.tagName).toBe('H1')
    await act(async () => { answer({ items: [item(id, { testName: test.testName, ...row }, { requestId: 'lr-1', number: 'L-000121' })] }) })
    await waitFor(() => expect([where(), document.activeElement?.id, focused()]).toEqual([`${list}/${id}`, 'lab-record-title', title]))
    await follow(back)
    expect([where()?.split('?')[0], document.activeElement?.id]).toEqual([list, card])
  })

  it.each([[WORK, 'Back to the work list', 'lab-w-2-record', 'Work list', { specimenStatuses: ['received'], executionStatuses: ['in_progress'] }],
    [RESULTS, 'Back to results', 'lab-result-w-2', 'Results', { releasedAt: '2027-01-01T08:50:00.000Z', specimenStatuses: ['received'], executionStatuses: ['completed'], resultStatuses: ['released'] }],
  ] as const)('goes on to the heading of %s where the card they came back to is gone once the list is read', async (list, back, card, title, row) => {
    asBrowsersFocus()
    const one = item('w-2', { testName: 'Malaria parasite test', accessionId: 'accession-1', ...row })
    api.labWorkItems.mockResolvedValueOnce({ items: [one] })
    site(`${list}/w-2`)
    await screen.findByRole('heading', { level: 1, name: 'Malaria parasite test' })
    let answer: (came: { items: LabWorkItem[] }) => void = () => {}
    api.labWorkItems.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    // Read again while the test is open, and not answered yet as they go back.
    fireEvent.click(screen.getByRole('button', { name: 'Refresh', hidden: true }))
    await follow(back)
    expect(document.activeElement?.id).toBe(card)
    await act(async () => { answer({ items: [] }) })
    await waitFor(() => expect([document.getElementById(card), focused()]).toEqual([null, title]))
  })

  it('leaves the list where they moved it to while the card they came back to is still there', async () => {
    const one = item('w-2', { testName: 'Malaria parasite test', accessionId: 'accession-1', specimenStatuses: ['received'], executionStatuses: ['in_progress'] })
    api.labWorkItems.mockResolvedValueOnce({ items: [one] })
    site(`${WORK}/w-2`)
    await screen.findByRole('heading', { level: 1, name: 'Malaria parasite test' })
    let answer: (came: { items: LabWorkItem[] }) => void = () => {}
    api.labWorkItems.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh', hidden: true }))
    await follow('Back to the work list')
    // A press beside everything, as with a mouse.
    act(() => { (document.activeElement as HTMLElement).blur() })
    await act(async () => { answer({ items: [{ ...one }] }) })
    expect(document.activeElement).toBe(document.body)
  })

  it('leaves the focus as the browser has it where a test is opened straight from its address', async () => {
    api.labWorkItems.mockResolvedValue({ items: [item('w-2', { testName: 'Malaria parasite test', accessionId: 'accession-1', specimenStatuses: ['received'], executionStatuses: ['in_progress'] })] })
    site(`${WORK}/w-2`)
    await screen.findByRole('heading', { level: 1, name: 'Malaria parasite test' })
    expect(document.activeElement).toBe(document.body)
  })

  it('never calls a result ready that needs a doctor, or that was given out before', async () => {
    const CRITICAL = walkInTest('w-7', { testName: 'Potassium', sample, resultId: 'result-7', resultVersion: 1, giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } })
    request([READY, CRITICAL], { handOvers: [{ id: 'h-1', at: '2027-01-01T08:50:00.000Z', recordedAt: '2027-01-01T08:50:00.000Z', typedLater: false, by: null, form: 'paper', to: 'patient', way: null, sentTo: null,
      workItemIds: ['w-3'], testNames: ['Fasting blood sugar'], wrongAddress: null }] })
    const view = await openRequest()
    expect(standings()).toEqual(['Fasting blood sugarGiven out before. Drawn 1 Jan 2027, 09:30.Give the result: Fasting blood sugar',
      'PotassiumNeeds a doctor now: on paper, and call the patient. Drawn 1 Jan 2027, 09:30.Give the result: Potassium'])
    view.unmount()
    // One that was corrected since may not have been given to anybody; and a critical one stays one.
    change({ tests: [{ ...READY, resultVersion: 2 }, CRITICAL], handOvers: [{ ...atServer.handOvers![0]!, workItemIds: ['w-3', 'w-7'] }] })
    const again = await openRequest()
    expect(standings()).toEqual([expect.stringContaining('Ready to give out.'), expect.stringContaining('Needs a doctor now: on paper, and call the patient. Given out before.')])
    again.unmount()
    change({ tests: [READY, CRITICAL] })
    change({ handOvers: [{ ...atServer.handOvers![0]!, form: 'file', way: 'whatsapp', sentTo: 'number_on_request', wrongAddress: { at: '2027-01-01T08:55:00.000Z', by: null } }] })
    await openRequest()
    expect(standings()[0]).toContain('Ready to give out.')
  })

  it('under 18 calls no result ready, and says where one of the private kind goes', async () => {
    const VDRL = walkInTest('w-7', { testName: 'VDRL', sample, resultId: 'result-7', resultVersion: 1, sensitive: true, giveOut: { paper: null, file: 'PAPER_ONLY' } })
    request([READY, VDRL]); change({ details: { ...atServer.details, dateOfBirth: null, age: { value: 15, unit: 'years' } } })
    const view = await openRequest()
    expect(standings()).toEqual([expect.stringContaining('Under 18: open it to see whether it can be given out here.'), expect.stringContaining('Not given out here for somebody under 18. Ask the clinical lead.')])
    expect(standings()[0]).toContain('Give the result')
    expect(standings()[1]).not.toContain('Give the result')
    view.unmount()
    change({ request: { ...atServer.request, outside: { prescriberName: 'Dr Example', facilityName: 'Example Clinic', prescriberPhone: null, writtenOn: '2026-12-30', paperReference: null } } })
    await openRequest()
    expect(standings()[1]).toContain('Not given out here for somebody under 18. Send it to the doctor who asked for the test.')
  })

  // What it says may keep it from the counter, so the row speaks of no paper.
  it('under 18 says of each that needs a doctor now that it does', async () => {
    const urgent = (id: string, testName: string) => walkInTest(id, { testName, sample, resultId: `result-${id}`, resultVersion: 1, giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } })
    request([urgent('w-7', 'Potassium'), urgent('w-8', 'HIV 1 and 2')]); change({ details: { ...atServer.details, dateOfBirth: null, age: { value: 15, unit: 'years' } } })
    await openRequest()
    expect(standings()[0]).toContain('Needs a doctor now. Under 18: open it to see whether it can be given out here.')
    expect(standings()[1]).toContain('Needs a doctor now. Not given out here for somebody under 18. Ask the clinical lead.')
  })

  it.each([
    ['nothing is on a bill', null, 'Nothing is on a bill.'],
    ['it was cancelled', { status: 'void', dueKobo: 350_000, refundDueKobo: 0 }, 'Nothing is on a bill.'],
    ['it is paid', { status: 'paid', dueKobo: 0, refundDueKobo: 0 }, 'Nothing to pay now.'],
    ['a transfer waits', { status: 'paid', dueKobo: 0, refundDueKobo: 0, pendingCheckKobo: 350_000 }, '₦3,500.00 by transfer isn’t confirmed yet.'],
    ['money is to be given back', { status: 'void', dueKobo: 0, refundDueKobo: 350_000 }, 'Money to give back: ₦3,500.00. It’s given back in Payments, by somebody other than who took it.'],
  ] as const)('says of the bill only what is known: %s', async (_when, bill, words) => {
    change({ bill: bill && { id: 'bill-1', ...bill } })
    await openRequest()
    expect(screen.getByRole('heading', { name: 'Bill' }).closest('[class*=border-b]')?.nextElementSibling?.textContent).toBe(words)
  })

  it('takes no payment for what only waits to be confirmed', async () => {
    as([...ALL, 'billing.bill.read', 'billing.payment.record'])
    commerceApi.paymentSettings = async () => ({ ok: true, data: settingsOf() })
    change({ bill: { id: 'bill-1', status: 'part_paid', dueKobo: 100_000, refundDueKobo: 0, pendingCheckKobo: 250_000 } })
    const view = site(`${REQUESTS}/lr-1`)
    await screen.findByRole('button', { name: 'Take payment' })
    view.unmount()
    change({ bill: { id: 'bill-1', status: 'paid', dueKobo: 0, refundDueKobo: 0, pendingCheckKobo: 250_000 } })
    site(`${REQUESTS}/lr-1`)
    await screen.findByText('₦2,500.00 by transfer isn’t confirmed yet.')
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 20) }) })
    expect(screen.queryByRole('button', { name: 'Take payment' })).toBeNull()
  })

  it('says that the sample may be someone else’s', async () => {
    change({ swap: 'asked' })
    await openRequest()
    expect(document.body.textContent).toContain('The sample may be someone else’sNothing of this request is given out until that is settled.')
  })

  it('reads again every minute', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    await openRequest()
    const reads = api.labWalkInRequest.mock.calls.length
    await act(async () => { vi.advanceTimersByTime(60_000) })
    expect(api.labWalkInRequest).toHaveBeenCalledTimes(reads + 1)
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
    expect([screen.queryByRole('alert'), focused()]).toEqual([null, 'Request L-000121'])
  })

  it('says where it can’t be read at all, with the way back', async () => {
    api.labWalkInRequest.mockRejectedValue(refusal(404, 'WALK_IN_REQUEST_NOT_FOUND'))
    site(`${REQUESTS}/lr-99`)
    await screen.findByText('This request isn’t at this laboratory.')
    await press('Try again')
    expect(focused()).toBe('Request')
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
    const seen: (string | null)[] = []
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value(this: Element) { seen.push(this.textContent) } })
    onTestFinished(() => { Reflect.deleteProperty(Element.prototype, 'scrollIntoView') })
    await press('Cancel this test'); pick('Another reason')
    type('What is the reason?', '  moved  ')
    await press('Cancel the test', sheet())
    expect([document.activeElement?.tagName, within(sheet()).getByText('Write at least 8 characters.').id]).toEqual(['TEXTAREA', document.activeElement?.getAttribute('aria-describedby')])
    expect(seen).toEqual(['Write at least 8 characters.'])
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

  it('doesn’t say that nothing was cancelled while an earlier try is in doubt, also after they went back', async () => {
    await ready(FBC, MALARIA)
    api.cancelLabWalkInTests.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(409, 'RESULT_ENTERED'))
    await press('Cancel tests'); tick(/^Full blood count/); pick('Asked for by mistake')
    await press('Cancel the test', sheet()); await press('Go back', sheet())
    await press('Cancel tests'); tick(/^Malaria/); pick('Asked for by mistake')
    await press('Cancel the test', sheet())
    await waitFor(() => expect(focused()).toContain('A result is saved.'))
    expect(focused()).not.toContain('Nothing was cancelled.')
  })

  it('says why where it moved on meanwhile, and shows it as it is now', async () => {
    await ready(FBC)
    await press('Cancel this test'); pick('Asked for by mistake')
    change({ tests: [{ ...FBC, sample, resultId: 'result-1' }] })
    api.cancelLabWalkInTests.mockRejectedValueOnce(refusal(409, 'RESULT_ENTERED'))
    await press('Cancel the test', sheet())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('A result is saved. Correct it, or withdraw it first.'))
    expect([screen.queryByRole('dialog'), screen.queryByRole('button', { name: /^Cancel/ })]).toEqual([null, null])
    expect(document.activeElement?.textContent).toContain('Nothing was cancelled. A result is saved.')
  })

  it('names the test that is in the way of the others, each time, and no more once they are cancelled', async () => {
    await ready(FBC, MALARIA)
    const two = async () => { await press('Cancel tests'); tick(/^Full blood count/); tick(/^Malaria/); pick('Asked for by mistake'); await press('Cancel these tests', sheet()) }
    for (let times = 0; times < 2; times += 1) {
      api.cancelLabWalkInTests.mockRejectedValueOnce(new HidApiError(409, 'not shown', { code: 'WORK_ENDED', details: [{ field: 'workItemIds', messages: ['w-2'] }] }))
      await two()
      await waitFor(() => expect(focused()).toContain('Nothing was cancelled. Malaria parasite test: This test was cancelled or ended.'))
    }
    await two()
    await waitFor(() => expect(focused()).toBe('Cancelled: Full blood count, Malaria parasite test.'))
    expect(document.body.textContent).not.toContain('Nothing was cancelled.')
  })

  it('goes by the sample as it is now, and says what stays on the bill', async () => {
    await ready(FBC)
    await press('Cancel this test'); pick('No sample could be taken')
    change({ tests: [{ ...FBC, sample }] })
    await later()
    expect(within(sheet()).getByText('The sample was taken: it stays on the bill.')).toBeTruthy()
    api.cancelLabWalkInTests.mockImplementationOnce(async (...asked: Parameters<typeof serveCancel>) => ({ ...await serveCancel(...asked), linesTakenOff: [], linesStay: ['w-1'] }))
    await press('Cancel the test', sheet())
    await waitFor(() => expect(focused()).toBe('Cancelled: Full blood count. Still on the bill: Full blood count.'))
  })

  it('stays in doubt, with the same press, where the next answer says nothing of it', async () => {
    await ready(FBC)
    api.cancelLabWalkInTests.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refusal(429, 'RATE_LIMITED'))
    await press('Cancel this test'); pick('Asked for by mistake')
    await press('Cancel the test', sheet()); await press('Cancel the test', sheet())
    expect(within(sheet()).getByRole('alert').textContent).toContain('We don’t know yet if this was saved.')
    await press('Cancel the test', sheet())
    expect(new Set(api.cancelLabWalkInTests.mock.calls.map(asked => asked[3] as string)).size).toBe(1)
  })

  it('doesn’t say that nothing was cancelled after a try that may have been saved', async () => {
    await ready(FBC, MALARIA)
    api.cancelLabWalkInTests.mockImplementationOnce(async (...asked: Parameters<typeof serveCancel>) => { await serveCancel(...asked); throw lost() })
    await press('Cancel tests'); tick(/^Full blood count/); pick('Asked for by mistake')
    await press('Cancel the test', sheet())
    tick(/^Malaria/)
    await press('Cancel these tests', sheet())
    await waitFor(() => expect(focused()).toContain('This test was cancelled or ended.'))
    expect(focused()).not.toContain('Nothing')
  })

  it('leaves the focus on the page where the last test to cancel has gone', async () => {
    await ready(FBC)
    api.cancelLabWalkInTests.mockImplementationOnce(async (...asked: Parameters<typeof serveCancel>) => { await serveCancel(...asked); throw lost() })
    await press('Cancel this test'); pick('Asked for by mistake')
    await press('Cancel the test', sheet()); await press('Go back', sheet())
    await waitFor(() => expect(standings()).toEqual(['Full blood countCancelled or ended.']))
    await waitFor(() => expect(focused()).toBe('Request L-000121'))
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
    api.labWorkItem.mockRejectedValueOnce(lost())
    await press(/try again/i)
    expect(focused()).toBe('Lab test')
    api.labWorkItem.mockResolvedValueOnce(old)
    await press(/try again/i)
    await screen.findByRole('heading', { level: 1, name: 'Fasting blood sugar' })
    await waitFor(() => expect(focused()).toBe('Fasting blood sugar'))
  })

  it('is read again with the list', async () => {
    api.labWorkItem.mockResolvedValue(old); request([READY])
    site(`${WORK}/w-3`)
    await screen.findByRole('heading', { level: 1, name: 'Fasting blood sugar' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh', hidden: true })) })
    await waitFor(() => expect(api.labWorkItem).toHaveBeenCalledTimes(2))
    expect([where(), screen.queryByRole('heading', { level: 1, name: 'Fasting blood sugar' }) !== null]).toEqual([`${WORK}/w-3`, true])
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

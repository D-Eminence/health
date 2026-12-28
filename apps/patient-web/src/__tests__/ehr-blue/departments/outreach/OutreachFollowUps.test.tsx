import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { AUTO_REFRESH_MS, Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import {
  FOLLOW_UP_GONE, FOLLOW_UP_LEAVE, FOLLOW_UPS_ALL, FOLLOW_UPS_BUSY, FOLLOW_UPS_CHANGED, FOLLOW_UPS_END, FOLLOW_UPS_FAILED, FOLLOW_UPS_NEED_SIGNAL, FOLLOW_UPS_NONE,
  FOLLOW_UP_NOT_ALLOWED, FOLLOW_UPS_CHECK_AGAIN, FOLLOW_UPS_NONE_LEFT, FOLLOW_UPS_NOT_ALLOWED, FOLLOW_UPS_NOT_SERVED, FOLLOW_UPS_SCOPE, FOLLOW_UPS_UNAVAILABLE,
} from '../../../../ehr-blue/departments/outreach/OutreachFollowUps'
import {
  FOLLOW_UP_CLASH, FOLLOW_UP_DONE, FOLLOW_UP_KEPT_CLASH, FOLLOW_UP_NEEDS_SIGNAL, FOLLOW_UP_NOTHING_LEFT, FOLLOW_UP_OTHERS_NOT_SENT, FOLLOW_UP_OTHERS_WAITING,
  FOLLOW_UP_KEPT_NEEDS_SIGNAL, FOLLOW_UP_KEPT_NOT_SENT, FOLLOW_UP_KEPT_UNAVAILABLE, FOLLOW_UP_NOT_SAVED, FOLLOW_UP_NOT_SENT, FOLLOW_UP_PART_SAVED, FOLLOW_UP_PAUSED, FOLLOW_UP_UNDONE, keptFollowUpPassedText, resultChangedText, savedTogetherText, theirReferralText,
} from '../../../../ehr-blue/departments/outreach/FollowUpTests'
import {
  FOLLOW_UP_OFF, FOLLOW_UP_STAYS, notSavedYetText, notTakenOffText, SENSITIVE_HINTS, SENSITIVE_KEPT, SENSITIVE_KEPT_PAGE, SENSITIVE_NOT_OPENED, SENSITIVE_UNREADABLE, SENSITIVE_WAITING, SENSITIVE_SENT, SENSITIVE_UNCHANGED, testOffText,
} from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryChecksStore, memoryQueueStore, sendSensitiveNow, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import {
  memorySensitiveStore, SENSITIVE_NOT_FOUND, SENSITIVE_REDACTED, sensitiveChanged, sensitiveInputOf, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { unsavedSensitiveTests } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { listenForReports } from '../../../reports'

/*
 * "Follow-up needed" (hid-system#447, docs/INTERFACE_CONTRACT.md 48.8.1): the people whose reactive or positive result is
 * saved with its follow-up not recorded yet. Read only when a person opens it or asks again, kept in the page's memory
 * only, never saying which test, the result or how many; the person's own page records it. Fictional data only.
 */

const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const MEMBERSHIP = 'membership-demo-1'
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(session.permissions, { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Ajegunle Health Volunteers', roles: ['outreach_volunteer'] })),
  }
})

const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCasesPage: vi.fn(), outreachScreening: vi.fn(), outreachCampaignGovernance: vi.fn(),
  outreachFollowUps: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const READ = 'outreach.sensitive-test.read'
const WRITE = 'outreach.sensitive-test.write'
const REGISTRATIONS = ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write']
const campaign = (id: string, name: string) => ({ id, name, status: 'active', services: ['registration'], startsAt: '2026-12-01T00:00:00.000Z', rowVersion: 1 })
const CAMPAIGNS = [campaign('campaign-1', 'Demo health week'), campaign('campaign-2', 'Demo market day')]
const ONE = 'c0a5e000-0000-4000-8000-000000000001'
const TWO = 'c0a5e000-0000-4000-8000-000000000002'
const registration = { id: ONE, campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName: 'Patient One', ageYears: 34, sex: 'female',
  temporaryPatientId: 'tmp_one', createdAt: '2026-12-17T09:00:00.000Z', rowVersion: 1 }
/** Two people as Outreach lists them: the second is not among the registrations loaded on the page. */
const waitingOne = { caseId: ONE, fullName: 'Patient One', ageYears: 34, phone: '+2348000000001', campaignId: 'campaign-1',
  waitingSince: '2026-12-17T09:40:00.000Z', missing: ['resultGivenInPerson', 'posttestCounselled', 'referredTo'] }
const waitingTwo = { caseId: TWO, fullName: 'Patient Two', ageYears: null, phone: null, campaignId: null, waitingSince: '2026-12-18T09:40:00.000Z', missing: ['referredTo'] }
/** One result as Outreach holds it, recorded by someone else on the day, its follow-up still to be recorded. */
const row = (test: string, values: Record<string, unknown> = {}) => ({
  test, result: 'reactive', consented: true, consentMethod: 'guardian', guardianName: 'Demo Guardian', hivPretestCounselled: test === 'hiv' ? true : null,
  repeatedAfterInvalid: false, resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: 'Demo Tester', counsellorName: 'Demo Counsellor',
  testerTrained: false, consentNoticeVersion: 'sensitive-2026-12-17', version: 1, recordedAt: '2026-12-17T09:40:00.000Z', recordedByMembershipId: 'membership-demo-2',
  updatedAt: '2026-12-17T09:40:00.000Z', followUpNeeded: true, followUpMissing: ['resultGivenInPerson', 'posttestCounselled', 'referredTo'], ...values,
})
const DONE = { resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo clinic', followUpNeeded: false, followUpMissing: [] }
const plain = (test: string) => row(test, { result: 'non_reactive', followUpNeeded: false, followUpMissing: [] })
const held = (version: number, tests: ReturnType<typeof row>[], offered: string[] = tests.map(entry => entry.test)) =>
  ({ sensitiveTests: { caseId: ONE, version, tests }, offers: { sensitiveTests: offered } })
const saved = (version: number, tests: ReturnType<typeof row>[]) => ({ sensitiveTests: { caseId: ONE, version, tests } })

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  localStorage.clear()
  forgetOutreachServed()
  setOutreachQueueStore(memoryQueueStore())
  setOutreachChecksStore(memoryChecksStore())
  setOutreachSensitiveStore(memorySensitiveStore())
  session.permissions = [...REGISTRATIONS, READ, WRITE]
  api.outreachCampaigns.mockResolvedValue(CAMPAIGNS)
  api.outreachCampaignMembers.mockResolvedValue([{ membershipId: MEMBERSHIP, role: 'volunteer' }])
  api.outreachCampaignGovernance.mockRejectedValue(new HidApiError(404, 'x', { code: 'NOT_FOUND' }))
  api.outreachCasesPage.mockResolvedValue({ items: [registration], nextCursor: null })
  api.outreachScreening.mockRejectedValue(new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }))
  api.outreachFollowUps.mockReset().mockResolvedValue({ items: [waitingOne, waitingTwo], total: 2 })
  api.outreachSensitiveTests.mockReset().mockResolvedValue(held(1, [row('syphilis'), plain('hbsag')]))
  api.saveOutreachSensitiveTests.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setOutreachQueueStore(null)
  setOutreachChecksStore(null)
  setOutreachSensitiveStore(null)
})

/**
 * Outreach itself, for one person: it holds the results, takes a save only on the version it holds (412 otherwise), saves
 * one key once, and says what is still missing. `lose`: the next saves get no answer, stored first or never received.
 */
function outreachHolding(...first: ReturnType<typeof row>[]) {
  let version = 1
  let losing: 'stored' | 'never' | null = null
  const rows = new Map(first.map(entry => [entry.test, entry]))
  const seen = new Set<string>()
  const put = (test: string, values: Record<string, unknown>) => {
    const next = { ...rows.get(test)!, ...values }
    const missing = ['reactive', 'positive'].includes(next.result) ? ['resultGivenInPerson', 'posttestCounselled', 'referredTo'].filter(part => !next[part as keyof typeof next]) : []
    rows.set(test, { ...next, followUpNeeded: missing.length > 0, followUpMissing: missing })
  }
  api.outreachSensitiveTests.mockImplementation(async () => held(version, [...rows.values()]))
  api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, _case: string, tests: { test: string }[], on: { idempotencyKey: string; version: number | null }) => {
    if (losing === 'never') throw NO_SIGNAL
    if (!seen.has(on.idempotencyKey)) {
      if (on.version !== version) throw new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })
      for (const test of tests) put(test.test, test)
      version += 1
      seen.add(on.idempotencyKey)
    }
    if (losing === 'stored') throw NO_SIGNAL
    return saved(version, [...rows.values()])
  })
  return {
    lose: (how: 'stored' | 'never' | null) => { losing = how },
    /** Someone else's save. */
    colleague: (test: string, values: Record<string, unknown>) => { put(test, values); version += 1 },
    holds: (test: string) => rows.get(test)!,
    version: () => version,
  }
}

async function press(button: HTMLElement) {
  button.focus()
  await act(async () => { fireEvent.click(button) })
}
const heading = () => screen.getByRole('heading', { level: 1 }).textContent
const way = () => screen.getByRole('button', { name: /^Follow-up needed/ })
const list = () => screen.getByRole('list', { name: 'People waiting for a follow-up' })
const person = (name: string) => within(list()).getByRole('button', { name: new RegExp(`^${name}`) })
const region = () => screen.getByRole('region', { name: 'Sensitive tests' })
async function openPage() {
  renderDept(<Outreach />)
  await screen.findByRole('list', { name: 'Registrations' })
}
async function openList() {
  await openPage()
  await press(way())
  await waitFor(() => expect(heading()).toBe('Follow-up needed'))
}
async function openPerson(name = 'Patient One') {
  await openList()
  await press(person(name))
  await waitFor(() => expect(heading()).toBe(name))
}
const tick = (name: string) => act(() => { fireEvent.click(within(region()).getByRole('checkbox', { name })) })
const refer = (value: string) => fireEvent.change(within(region()).getByRole('textbox', { name: /Referred to/ }), { target: { value } })
const save = () => press(within(region()).getByRole('button', { name: 'Save follow-up' }))

describe('the way in to “Follow-up needed”', () => {
  it('is not there without outreach.sensitive-test.read, and nothing is asked', async () => {
    session.permissions = [...REGISTRATIONS, WRITE]
    await openPage()
    expect(screen.queryByRole('button', { name: /Follow-up needed/ })).toBeNull()
    expect(api.outreachFollowUps).not.toHaveBeenCalled()
  })

  it('reads the list only once it is opened, never on the page’s own timer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await openPage()
    expect(way()).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS * 2) })
    expect(api.outreachCasesPage.mock.calls.length).toBeGreaterThan(1)
    expect(api.outreachFollowUps).not.toHaveBeenCalled()
    await press(way())
    expect(api.outreachFollowUps).toHaveBeenCalledTimes(1)
    expect(api.outreachFollowUps.mock.calls[0]!.slice(0, 2)).toEqual([GROUP_ID, {}])
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS * 3) })
    expect(api.outreachFollowUps).toHaveBeenCalledTimes(1)
    await press(screen.getByRole('button', { name: 'Refresh' }))
    expect(api.outreachFollowUps).toHaveBeenCalledTimes(2)
  })

  it('goes once Outreach has answered 404 (an Outreach before it), and says so plainly', async () => {
    api.outreachFollowUps.mockRejectedValue(new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }))
    await openList()
    expect(await screen.findByText(FOLLOW_UPS_NOT_SERVED)).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Back to list' }))
    await screen.findByRole('list', { name: 'Registrations' })
    expect(screen.queryByRole('button', { name: /Follow-up needed/ })).toBeNull()
  })
})

describe('the list', () => {
  it('says who waits, since when and what is missing: never a test, a result, how many, or a phone number', async () => {
    await openList()
    expect(screen.getByText('2 people are waiting.')).toBeTruthy()
    const [first, second] = within(list()).getAllByRole('button')
    expect(first!.textContent).toContain('Patient One34 years · Demo health week')
    expect(first!.textContent).toContain('Follow-up not recordedStill to record: result given to them in person, post-test counselling, where they were referred.')
    expect(first!.textContent).toMatch(/Waiting since 17 Dec 2026/)
    expect(second!.textContent).toContain('Patient TwoAge not recorded')
    expect(second!.textContent).toContain('Still to record: where they were referred.')
    expect(document.body.textContent).not.toMatch(/HIV|hepatitis|syphilis|pregnan|genotype|reactive|positive|0800|2348/i)
  })

  it('never puts “Follow-up not recorded” on a card or beside a name in the registrations', async () => {
    api.outreachCasesPage.mockResolvedValue({ items: [{ ...registration, followUpNeeded: true }], nextCursor: null })
    await openPage()
    expect(within(screen.getByRole('list', { name: 'Registrations' })).queryByText(/follow-up/i)).toBeNull()
  })

  it('shows one campaign’s people when asked, and lets everyone else’s go while it is read', async () => {
    await openList()
    let answer: (page: unknown) => void = () => undefined
    api.outreachFollowUps.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Campaign' }), { target: { value: 'campaign-1' } }) })
    expect(api.outreachFollowUps.mock.calls[1]![1]).toEqual({ campaignId: 'campaign-1' })
    expect(screen.queryByText('Patient Two')).toBeNull()
    await act(async () => { answer({ items: [waitingOne], total: 1 }) })
    expect(screen.getByText('1 person is waiting.')).toBeTruthy()
    // Finished campaigns are listed too: a follow-up outlives its campaign.
    expect(within(screen.getByRole('combobox', { name: 'Campaign' })).getAllByRole('option').map(option => option.textContent)).toEqual([FOLLOW_UPS_ALL, 'Demo health week', 'Demo market day'])
  })

  it('adds the next page under the first, each person once, and stops when there is no more', async () => {
    api.outreachFollowUps.mockResolvedValueOnce({ items: [waitingOne], total: 2, nextCursor: 'cursor-1' }).mockResolvedValueOnce({ items: [waitingOne, waitingTwo], total: 2 })
    await openList()
    await press(screen.getByRole('button', { name: 'Show more' }))
    expect(api.outreachFollowUps.mock.calls[1]![1]).toEqual({ before: 'cursor-1' })
    expect(within(list()).getAllByRole('button')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
    // The button is gone: focus goes to the line that says so, never to the top of the page.
    expect(document.activeElement?.textContent).toBe(FOLLOW_UPS_END)
  })

  it('offers only the campaigns this membership is in, and says whom the list can show', async () => {
    api.outreachCampaignMembers.mockImplementation((_facility: string, id: string) => Promise.resolve(id === 'campaign-1' ? [{ membershipId: MEMBERSHIP }] : [{ membershipId: 'someone-else' }]))
    api.outreachCampaigns.mockResolvedValue([...CAMPAIGNS, campaign('campaign-3', 'Demo school day')])
    api.outreachFollowUps.mockResolvedValue({ items: [], total: 0 })
    await openList()
    expect(screen.getByText(new RegExp(FOLLOW_UPS_SCOPE))).toBeTruthy()
    expect(screen.getByText(FOLLOW_UPS_NONE)).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Campaign' })).toBeNull()
  })

  it('still offers a campaign whose members could not be read', async () => {
    api.outreachCampaignMembers.mockImplementation((_facility: string, id: string) => id === 'campaign-1' ? Promise.resolve([{ membershipId: MEMBERSHIP }]) : Promise.reject(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' })))
    await openList()
    expect(within(screen.getByRole('combobox', { name: 'Campaign' })).getAllByRole('option')).toHaveLength(3)
  })

  it.each([[403, 'PERMISSION_DENIED', FOLLOW_UPS_NOT_ALLOWED], [404, 'API_ROUTE_NOT_FOUND', FOLLOW_UPS_NOT_SERVED]])('shows no one any more once Refresh is answered %i', async (status, code, words) => {
    await openList()
    api.outreachFollowUps.mockRejectedValueOnce(new HidApiError(status, 'x', { code }))
    await press(screen.getByRole('button', { name: 'Refresh' }))
    expect(screen.getByText(words)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Patient (One|Two)|waiting\.$/)
  })

  it('keeps who it shows when Refresh fails for any other reason', async () => {
    await openList()
    api.outreachFollowUps.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }))
    await press(screen.getByRole('button', { name: 'Refresh' }))
    expect(screen.getByText(FOLLOW_UPS_UNAVAILABLE)).toBeTruthy()
    expect(person('Patient One')).toBeTruthy()
  })

  it('never puts someone back whose follow-up was saved while the list was being read', async () => {
    api.saveOutreachSensitiveTests.mockResolvedValue(saved(2, [row('syphilis', DONE)]))
    await openList()
    let answer: (page: unknown) => void = () => undefined
    api.outreachFollowUps.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    await press(screen.getByRole('button', { name: 'Refresh' }))
    await press(person('Patient One'))
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Post-test counselling given')
    await save()
    // Read before the save: they are still in it.
    await act(async () => { answer({ items: [waitingOne, waitingTwo], total: 2 }) })
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(within(list()).getAllByRole('button')).toHaveLength(1)
    expect(screen.getByText('1 person is waiting.')).toBeTruthy()
  })

  it('keeps what it shows when the next page can’t be read', async () => {
    api.outreachFollowUps.mockResolvedValueOnce({ items: [waitingOne], total: 2, nextCursor: 'cursor-1' })
      .mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'OUTREACH_LIST_CURSOR_INVALID' }))
    await openList()
    await press(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getAllByText(FOLLOW_UPS_CHANGED).length).toBeGreaterThan(0)
    expect(person('Patient One')).toBeTruthy()
  })

  it('never puts someone on another campaign’s list because their save was answered late', async () => {
    const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    const send = api.saveOutreachSensitiveTests.getMockImplementation()!
    let answer: (value?: unknown) => void = () => undefined
    api.saveOutreachSensitiveTests.mockImplementationOnce(async (...values: unknown[]) => { await new Promise(resolve => { answer = resolve }); return send(...values) })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    tick('Post-test counselling given')
    tick('Post-test counselling given')
    refer('Another clinic')
    await save()
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    api.outreachFollowUps.mockResolvedValue({ items: [{ ...waitingTwo, campaignId: 'campaign-2' }], total: 1 })
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: /Campaign/ }), { target: { value: 'campaign-2' } }) })
    expect(within(list()).getAllByRole('button')).toHaveLength(1)
    await act(async () => { answer() })
    expect(outreach.holds('syphilis').referredTo).toBe('Another clinic')
    expect(within(list()).getAllByRole('button').map(button => button.textContent)).toEqual([expect.stringContaining('Patient Two')])
    expect(screen.getByText('1 person is waiting.')).toBeTruthy()
  })

  it('says the list changed, never “everyone is shown”, when more wait than are shown', async () => {
    api.outreachFollowUps.mockResolvedValueOnce({ items: [waitingTwo], total: 3, nextCursor: 'next' })
      .mockResolvedValueOnce({ items: [{ ...waitingOne, waitingSince: '2026-12-19T09:40:00.000Z' }], total: 3 })
    await openList()
    await press(screen.getByRole('button', { name: 'Show more' }))
    expect(within(list()).getAllByRole('button')).toHaveLength(2)
    expect(screen.queryByText(FOLLOW_UPS_END)).toBeNull()
    expect(screen.getByText(FOLLOW_UPS_CHANGED)).toBe(document.activeElement)
  })

  it('keeps focus on the page when “Show more” goes because the list was refused', async () => {
    api.outreachFollowUps.mockResolvedValueOnce({ items: [waitingOne], total: 2, nextCursor: 'next' })
      .mockRejectedValueOnce(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    await openList()
    await press(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(screen.getByText(FOLLOW_UPS_NOT_ALLOWED)).toBeTruthy())
    expect(document.activeElement).not.toBe(document.body)
  })

  it('says no one is waiting', async () => {
    api.outreachFollowUps.mockResolvedValue({ items: [], total: 0 })
    await openList()
    expect(screen.getByText('No one is waiting')).toBeTruthy()
    // Announced, not only drawn.
    expect(screen.getAllByRole('status').map(line => line.textContent)).toContain('No one is waiting.')
  })

  it.each([
    ['many people are opening it', new HidApiError(503, 'x', { code: 'OUTREACH_FOLLOW_UPS_BUSY' }), FOLLOW_UPS_BUSY],
    // What the website is really sent for it: the gateway replaces the body of every 503 from Outreach.
    ['the gateway answers a 503 in its own words', new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }), FOLLOW_UPS_UNAVAILABLE],
    ['there is no signal', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), FOLLOW_UPS_NEED_SIGNAL],
    ['the role may not read it', new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }), FOLLOW_UPS_NOT_ALLOWED],
    ['anything else goes wrong', new HidApiError(500, 'Patient One is reactive', { code: 'INTERNAL' }), FOLLOW_UPS_FAILED],
  ])('when %s, says so in plain words and leaves trying again to the person', async (_why, refusal, words) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    api.outreachFollowUps.mockRejectedValueOnce(refusal)
    await openList()
    expect(screen.getByText(words)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Patient One is reactive')
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(api.outreachFollowUps).toHaveBeenCalledTimes(1)
    await press(screen.getByRole('button', { name: 'Try again' }))
    expect(person('Patient One')).toBeTruthy()
    expect(document.activeElement?.textContent).toBe('2 people are waiting.')
  })

  it('keeps no one on the device or in error reports, and lets the list go once it is left', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const openDb = globalThis.indexedDB ? vi.spyOn(globalThis.indexedDB, 'open') : null
    const reports = listenForReports()
    await openList()
    await press(person('Patient Two'))
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    // Back from a person: the list as it was, not read again.
    expect(within(list()).getAllByRole('button')).toHaveLength(2)
    expect(api.outreachFollowUps).toHaveBeenCalledTimes(1)
    await press(screen.getByRole('button', { name: 'Back to list' }))
    await screen.findByRole('list', { name: 'Registrations' })
    api.outreachFollowUps.mockReturnValueOnce(new Promise(() => undefined))
    await press(way())
    // Opened again: read again, with nobody shown from before.
    expect(api.outreachFollowUps).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).not.toMatch(/Patient (One|Two)/)
    const stored = [...setItem.mock.calls.map(call => call.join(' ')), JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), JSON.stringify(window.history.state)].join('\n')
    expect(stored).not.toMatch(/Patient (One|Two)|c0a5e000|follow-?up/i)
    expect(openDb?.mock.calls ?? []).toEqual([])
    expect(reports.sent()).not.toMatch(/Patient (One|Two)|c0a5e000/)
    reports.stop()
  })
})

describe('a person opened from the list', () => {
  it('shows how to reach them and only what is to be recorded, for someone not among the registrations loaded too', async () => {
    api.outreachSensitiveTests.mockResolvedValue(held(4, [row('hiv', { followUpMissing: ['referredTo'], resultGivenInPerson: true, posttestCounselled: true }), plain('hbsag')], ['hiv', 'hbsag', 'syphilis']))
    await openPerson('Patient Two')
    expect(api.outreachSensitiveTests.mock.calls[0]!.slice(0, 2)).toEqual([GROUP_ID, TWO])
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'HIV rapid test' })).toBeTruthy())
    expect(within(region()).getAllByRole('group')).toHaveLength(1)
    expect(within(region()).getByText('Follow-up not recorded')).toBeTruthy()
    expect(within(region()).getByText('Still to record: where they were referred.')).toBeTruthy()
    // Nothing asked when the test was done is asked again, and no other result is offered as a way off the list.
    expect(within(region()).queryByText('Read this to them first')).toBeNull()
    expect(within(region()).queryByRole('combobox')).toBeNull()
    expect(within(region()).queryByText(/Not done/)).toBeNull()
    expect(within(region()).queryByRole('textbox', { name: /Tested by/ })).toBeNull()
  })

  it('shows their phone number as one to call', async () => {
    await openPerson()
    expect(screen.getByRole('link', { name: /0800 000 0001/ }).getAttribute('href')).toBe('tel:+2348000000001')
  })

  it('saves the follow-up with who tested, counselled and agreed as they were, and takes them off the list with no new read', async () => {
    api.saveOutreachSensitiveTests.mockResolvedValue(saved(2, [row('syphilis', DONE), plain('hbsag')]))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Result given to them in person')
    tick('Post-test counselling given')
    refer(' Demo  clinic ')
    await save()
    const [facility, caseId, body, how] = api.saveOutreachSensitiveTests.mock.calls[0]!
    expect([facility, caseId, how.version]).toEqual([GROUP_ID, ONE, 1])
    // Exactly what a save may carry: Outreach refuses followUpNeeded, followUpMissing, version and the rest.
    expect(body).toEqual([{
      test: 'syphilis', result: 'reactive', consented: true, consentMethod: 'guardian', guardianName: 'Demo Guardian', hivPretestCounselled: null, repeatedAfterInvalid: false,
      resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo clinic', testerName: 'Demo Tester', counsellorName: 'Demo Counsellor',
      consentNoticeVersion: 'sensitive-2026-12-17',
    }])
    expect(within(region()).getByText(FOLLOW_UP_DONE)).toBeTruthy()
    expect(within(region()).queryByText('Follow-up not recorded')).toBeNull()
    // Still on the page, so a slip can be put right at once.
    expect((within(region()).getByRole('textbox', { name: /Referred to/ }) as HTMLInputElement).value).toBe('Demo clinic')
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(within(list()).getAllByRole('button').map(button => button.textContent)).toEqual([expect.stringContaining('Patient Two')])
    expect(screen.getByText('1 person is waiting.')).toBeTruthy()
    expect(api.outreachFollowUps).toHaveBeenCalledTimes(1)
  })

  it('saves part of it, and keeps them on the list with what is left', async () => {
    api.saveOutreachSensitiveTests.mockResolvedValue(saved(2, [row('syphilis', { resultGivenInPerson: true, followUpMissing: ['posttestCounselled', 'referredTo'] })]))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Result given to them in person')
    await save()
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([expect.objectContaining({ resultGivenInPerson: true, posttestCounselled: null, referredTo: null })])
    expect(within(region()).getByText(FOLLOW_UP_PART_SAVED)).toBeTruthy()
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(person('Patient One').textContent).toContain('Still to record: post-test counselling, where they were referred.')
  })

  it('keeps them on the list, to be kept on paper, while the test is switched off here', async () => {
    api.outreachSensitiveTests.mockResolvedValue(held(1, [row('syphilis')], ['hbsag']))
    await openPerson()
    expect(await within(region()).findByText(FOLLOW_UP_OFF)).toBeTruthy()
    expect(within(region()).queryByRole('button', { name: /^Save/ })).toBeNull()
    expect(region().textContent).not.toMatch(/Not done/)
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(person('Patient One')).toBeTruthy()
  })

  it('never lets a test switched off meanwhile stop another’s follow-up being saved', async () => {
    api.outreachSensitiveTests.mockResolvedValue(held(1, [row('hiv'), row('syphilis')]))
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'hiv' } }))
      .mockResolvedValueOnce(saved(2, [row('hiv'), row('syphilis', DONE)]))
    await openPerson()
    const block = (name: string) => within(within(region()).getByRole('group', { name }))
    await waitFor(() => expect(block('HIV rapid test')).toBeTruthy())
    for (const name of ['HIV rapid test', 'Syphilis rapid test']) {
      act(() => { fireEvent.click(block(name).getByRole('checkbox', { name: 'Post-test counselling given' })) })
    }
    await save()
    expect(within(region()).getByText(`${testOffText('HIV rapid test')} ${FOLLOW_UP_STAYS}`)).toBeTruthy()
    // What was typed for it is still there to copy; the other was saved with the same press.
    expect((block('HIV rapid test').getByRole('checkbox', { name: 'Post-test counselling given' }) as HTMLInputElement).checked).toBe(true)
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2)
    expect(api.saveOutreachSensitiveTests.mock.calls[1]![2].map((entry: { test: string }) => entry.test)).toEqual(['syphilis'])
    expect(api.saveOutreachSensitiveTests.mock.calls[1]![3].idempotencyKey).not.toBe(api.saveOutreachSensitiveTests.mock.calls[0]![3].idempotencyKey)
    // HIV still waits, so they stay on the list.
    expect(within(region()).getByText(FOLLOW_UP_PART_SAVED)).toBeTruthy()
    // It is never sent again from here.
    await save()
    expect(within(region()).getByText(`${testOffText('HIV rapid test')} ${FOLLOW_UP_STAYS}`)).toBeTruthy()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2)
    // Another save for the other test: why this one is locked is still said beside it.
    api.saveOutreachSensitiveTests.mockResolvedValueOnce(saved(3, [row('hiv'), row('syphilis', { ...DONE, referredTo: 'Other clinic' })]))
    fireEvent.change(block('Syphilis rapid test').getByRole('textbox', { name: /Referred to/ }), { target: { value: 'Other clinic' } })
    await save()
    expect(block('HIV rapid test').getByText(FOLLOW_UP_OFF)).toBeTruthy()
  })

  it('says to keep it on paper when the group is paused, and that they stay on the list', async () => {
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Post-test counselling given')
    await save()
    expect(within(region()).getByText(FOLLOW_UP_PAUSED)).toBeTruthy()
    expect(FOLLOW_UP_PAUSED).toMatch(/Keep it on paper\. They stay on the “Follow-up needed” list/)
  })

  it('says nothing is left when someone else recorded it meanwhile, and takes them off the list', async () => {
    api.outreachSensitiveTests.mockResolvedValue(held(2, [row('syphilis', DONE)]))
    await openPerson()
    expect(await within(region()).findByText(FOLLOW_UP_NOTHING_LEFT)).toBeTruthy()
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(within(list()).queryByRole('button', { name: /^Patient One/ })).toBeNull()
  })

  it('keeps them on the list while a test this page doesn’t know still needs its follow-up', async () => {
    api.outreachSensitiveTests.mockResolvedValue(held(2, [row('syphilis', DONE), row('a_later_test', { followUpMissing: ['referredTo'] })]))
    await openPerson()
    await waitFor(() => expect(region()).toBeTruthy())
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(person('Patient One').textContent).toContain('Still to record: where they were referred.')
  })

  it('is read only without outreach.sensitive-test.write', async () => {
    session.permissions = [...REGISTRATIONS, READ]
    await openPerson()
    expect(await within(region()).findByText('Follow-up not recorded')).toBeTruthy()
    expect(within(region()).queryByRole('button', { name: /^Save/ })).toBeNull()
    expect(within(region()).queryByText(/Hepatitis B/)).toBeNull()
  })

  it('with no signal, says to keep it on paper rather than guess which results wait', async () => {
    api.outreachSensitiveTests.mockRejectedValueOnce(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    await openPerson()
    expect(await within(region()).findByText(FOLLOW_UP_NEEDS_SIGNAL)).toBeTruthy()
    await press(within(region()).getByRole('button', { name: 'Try again' }))
    expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy()
  })

  it('asks before a follow-up not saved is left, and not once it is saved', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    api.saveOutreachSensitiveTests.mockResolvedValue(saved(2, [row('syphilis', DONE)]))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    await save()
    expect(within(region()).getByText(SENSITIVE_UNCHANGED)).toBeTruthy()
    tick('Post-test counselling given')
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(confirm).toHaveBeenCalledWith(FOLLOW_UP_LEAVE)
    expect(heading()).toBe('Patient One')
    // The phone's own Back asks the same.
    await act(async () => { window.history.back(); await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(heading()).toBe('Patient One')
    await save()
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(heading()).toBe('Follow-up needed')
  })

  it('never puts back a result someone else corrected meanwhile, and says why its follow-up wasn’t saved', async () => {
    const corrected = plain('syphilis')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Post-test counselling given')
    api.outreachSensitiveTests.mockResolvedValue(held(2, [corrected]))
    await save()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(within(region()).getByText(resultChangedText(['Syphilis rapid test']))).toBeTruthy()
    expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' }).textContent).toContain('Result: Non-reactive.')
    // Nothing is left for them, so they leave the list.
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(within(list()).queryByRole('button', { name: /^Patient One/ })).toBeNull()
  })

  it('keeps what someone else recorded meanwhile, together with this one', async () => {
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })).mockResolvedValueOnce(saved(3, [row('syphilis', DONE)]))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Post-test counselling given')
    api.outreachSensitiveTests.mockResolvedValue(held(2, [row('syphilis', { resultGivenInPerson: true, referredTo: 'Their clinic', testerName: 'Corrected Tester' })]))
    await save()
    const [, , body, how] = api.saveOutreachSensitiveTests.mock.calls[1]!
    expect(body).toEqual([expect.objectContaining({ resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Their clinic', testerName: 'Corrected Tester' })])
    expect(how.version).toBe(2)
    expect(how.idempotencyKey).not.toBe(api.saveOutreachSensitiveTests.mock.calls[0]![3].idempotencyKey)
    expect(within(region()).getByText(`${FOLLOW_UP_DONE} ${savedTogetherText([])}`)).toBeTruthy()
  })

  it('says so when both said where they were referred', async () => {
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })).mockResolvedValueOnce(saved(3, [row('syphilis', DONE)]))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    refer('Demo clinic')
    api.outreachSensitiveTests.mockResolvedValue(held(2, [row('syphilis', { referredTo: 'Their clinic' })]))
    await save()
    expect(within(region()).getByText(`${FOLLOW_UP_DONE} ${savedTogetherText(['Syphilis rapid test'])}`)).toBeTruthy()
  })

  it('gives up after clashing again and again, with the typing kept', async () => {
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    refer('Demo clinic')
    await save()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(3)
    expect(within(region()).getByText(FOLLOW_UP_CLASH)).toBeTruthy()
    expect((within(region()).getByRole('textbox', { name: /Referred to/ }) as HTMLInputElement).value).toBe('Demo clinic')
  })

  it('puts them back on the list when a slip is put right', async () => {
    api.saveOutreachSensitiveTests.mockResolvedValueOnce(saved(2, [row('syphilis', DONE)]))
      .mockResolvedValueOnce(saved(3, [row('syphilis', { ...DONE, posttestCounselled: false, followUpNeeded: true, followUpMissing: ['posttestCounselled'] })]))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Result given to them in person')
    await save()
    tick('Post-test counselling given')
    await save()
    expect(api.saveOutreachSensitiveTests.mock.calls[1]![2]).toEqual([expect.objectContaining({ resultGivenInPerson: true, posttestCounselled: false, referredTo: 'Demo clinic' })])
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(within(list()).getAllByRole('button').map(button => button.textContent)).toEqual([expect.stringContaining('Patient One'), expect.stringContaining('Patient Two')])
    expect(person('Patient One').textContent).toContain('Still to record: post-test counselling.')
    expect(screen.getByText('2 people are waiting.')).toBeTruthy()
  })

  it('works out what is missing itself when Outreach’s answer doesn’t say (an Outreach still being updated)', async () => {
    const { followUpNeeded: _needed, followUpMissing: _missing, ...older } = row('syphilis', { resultGivenInPerson: true })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: { caseId: ONE, version: 1, tests: [older] }, offers: { sensitiveTests: ['syphilis'] } })
    await openPerson()
    expect(await within(region()).findByText('Still to record: post-test counselling, where they were referred.')).toBeTruthy()
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(person('Patient One')).toBeTruthy()
  })

  it.each([
    ['OUTREACH_REGISTRATION_REDACTED', 409, SENSITIVE_REDACTED], ['OUTREACH_REGISTRATION_NOT_FOUND', 404, SENSITIVE_NOT_FOUND],
  ])('stops showing who they are once their registration is answered %s, on opening or on saving', async (code, status, words) => {
    const refusal = new HidApiError(status, 'x', { code })
    api.outreachSensitiveTests.mockRejectedValueOnce(refusal)
    await openList()
    await press(person('Patient One'))
    await waitFor(() => expect(heading()).toBe(FOLLOW_UP_GONE))
    expect(screen.getByText(words)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Patient One|34 years|0800/)
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(within(list()).getAllByRole('button')).toHaveLength(1)
    // The other, on saving: left without being asked, as nothing can be saved for them.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(refusal)
    await press(person('Patient Two'))
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Post-test counselling given')
    await save()
    expect(heading()).toBe(FOLLOW_UP_GONE)
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByText(FOLLOW_UPS_NONE_LEFT)).toBeTruthy()
    expect(screen.getByText(FOLLOW_UPS_CHECK_AGAIN)).toBeTruthy()
  })

  const boxed = (name: string) => within(region()).getByRole('checkbox', { name }) as HTMLInputElement
  const referral = () => within(region()).getByRole('textbox', { name: /Referred to/ }) as HTMLInputElement
  const opened = async () => { await openPerson(); await waitFor(() => expect(boxed('Post-test counselling given')).toBeTruthy()) }

  it('sends a tick taken back after an answer was lost: it is never left as recorded', async () => {
    const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
    await opened()
    tick('Post-test counselling given')
    outreach.lose('stored')
    await save()
    // It can't be told whether it was saved.
    expect(within(region()).getByText(FOLLOW_UP_NOT_SENT)).toBeTruthy()
    expect(outreach.holds('syphilis').posttestCounselled).toBe(true)
    outreach.lose(null)
    tick('Post-test counselling given')
    await save()
    expect(outreach.holds('syphilis').posttestCounselled).toBe(false)
    expect(within(region()).getByText(FOLLOW_UP_PART_SAVED)).toBeTruthy()
    // Their own lost save is not someone else's.
    expect(within(region()).queryByText(/Someone else/)).toBeNull()
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(person('Patient One')).toBeTruthy()
  })

  it('never clears where someone else has just said they were referred, and says so', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true, referredTo: 'Old clinic' }))
    await opened()
    refer('')
    tick('Result given to them in person')
    outreach.colleague('syphilis', { referredTo: 'Right clinic' })
    await save()
    expect(outreach.holds('syphilis')).toMatchObject({ referredTo: 'Right clinic', resultGivenInPerson: true })
    expect(within(region()).getByText(`${FOLLOW_UP_DONE} ${savedTogetherText([], ['Syphilis rapid test'])}`)).toBeTruthy()
    expect(referral().value).toBe('Right clinic')
  })

  it('shows where someone else said they were referred beside another typed here, once saving kept clashing', async () => {
    outreachHolding(row('syphilis', { resultGivenInPerson: true, posttestCounselled: true }))
    await opened()
    refer('Our clinic')
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    api.outreachSensitiveTests.mockResolvedValue(held(5, [row('syphilis', { resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Their clinic' })]))
    await save()
    expect(within(region()).getByText(FOLLOW_UP_CLASH)).toBeTruthy()
    expect(referral().value).toBe('Our clinic')
    const theirs = within(region()).getByText(theirReferralText('Their clinic'))
    expect(referral().getAttribute('aria-describedby')).toContain(theirs.id)
    // Saved now, on the first try: still said to have replaced theirs.
    api.saveOutreachSensitiveTests.mockReset().mockResolvedValue(saved(6, [row('syphilis', { ...DONE, referredTo: 'Our clinic' })]))
    await save()
    expect(within(region()).getByText(`${FOLLOW_UP_DONE} ${savedTogetherText(['Syphilis rapid test'])}`)).toBeTruthy()
  })

  it.each([
    ['switched off', new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'syphilis' } })],
    ['another reason', new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' })],
  ])('never says a tick taken back was saved when Health ID refuses it (%s)', async (_why, refusal) => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true, referredTo: 'Demo clinic' }))
    await opened()
    tick('Result given to them in person')
    outreach.lose('stored')
    await save()
    outreach.lose(null)
    tick('Result given to them in person')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(refusal)
    await save()
    expect(region().textContent).not.toMatch(/Saved\.|Follow-up recorded/)
    expect(within(region()).getByRole('alert').textContent).not.toBe('')
    expect(outreach.holds('syphilis').resultGivenInPerson).toBe(true)
    // Still as it was taken back here, and still not saved.
    expect(boxed('Result given to them in person').checked).toBe(false)
    expect(unsavedSensitiveTests.current).toBe(true)
  })

  it('never takes what someone else recorded meanwhile for typed here, once a save got no answer', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
    await opened()
    tick('Result given to them in person')
    outreach.colleague('syphilis', { referredTo: 'Clinic A' })
    // The first try meets theirs (412); the second, with both in it, never arrives.
    const send = api.saveOutreachSensitiveTests.getMockImplementation()!
    api.saveOutreachSensitiveTests.mockImplementationOnce(send).mockRejectedValueOnce(NO_SIGNAL)
    await save()
    expect(within(region()).getByText(FOLLOW_UP_NOT_SENT)).toBeTruthy()
    outreach.colleague('syphilis', { referredTo: 'Clinic B' })
    await save()
    expect(outreach.holds('syphilis')).toMatchObject({ resultGivenInPerson: true, referredTo: 'Clinic B' })
    expect(region().textContent).not.toMatch(/yours replaced theirs/)
    expect(referral().value).toBe('Clinic B')
  })

  it('never says it replaced where someone else said they were referred, once they have said the same', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
    await opened()
    refer('Clinic B')
    outreach.colleague('syphilis', { referredTo: 'Clinic A' })
    const send = api.saveOutreachSensitiveTests.getMockImplementation()!
    api.saveOutreachSensitiveTests.mockImplementationOnce(send).mockImplementationOnce(async (...values: unknown[]) => { outreach.colleague('syphilis', { referredTo: 'Clinic B' }); return send(...values) })
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Clinic B')
    expect(region().textContent).not.toMatch(/yours replaced theirs/)
  })

  it('asks before signing out or closing the page with a follow-up not saved', async () => {
    outreachHolding(row('syphilis'))
    await opened()
    const closing = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented }
    expect([unsavedSensitiveTests.current, closing()]).toEqual([false, false])
    tick('Post-test counselling given')
    expect([unsavedSensitiveTests.current, closing()]).toEqual([true, true])
    await save()
    expect([unsavedSensitiveTests.current, closing()]).toEqual([false, false])
  })

  it('asks before leaving when a tick is taken back after a save that got no answer: Health ID may hold it', async () => {
    const outreach = outreachHolding(row('syphilis'))
    await openPerson()
    const box = await within(region()).findByRole('checkbox', { name: 'Result given to them in person' }) as HTMLInputElement
    tick('Result given to them in person')
    outreach.lose('stored')
    await save()
    tick('Result given to them in person')
    expect([box.checked, outreach.holds('syphilis').resultGivenInPerson, unsavedSensitiveTests.current]).toEqual([false, true, true])
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(ask).toHaveBeenCalledTimes(1)
    outreach.lose(null)
    await save()
    expect([outreach.holds('syphilis').resultGivenInPerson, unsavedSensitiveTests.current]).toEqual([false, false])
  })

  it('stops showing who they are once Outreach holds no results for them any more (their details were deleted)', async () => {
    const none = { sensitiveTests: null, offers: { sensitiveTests: ['syphilis'] } }
    api.outreachSensitiveTests.mockResolvedValueOnce(none)
    await openList()
    await press(person('Patient One'))
    await waitFor(() => expect(heading()).toBe(FOLLOW_UP_GONE))
    expect(screen.getByText(SENSITIVE_REDACTED)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Patient One|34 years|0800/)
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    // The other, on saving: the save meets another version, and nothing is held any more.
    await press(person('Patient Two'))
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Post-test counselling given')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    api.outreachSensitiveTests.mockResolvedValueOnce(none)
    await save()
    expect(heading()).toBe(FOLLOW_UP_GONE)
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
  })

  it('drops their name and the whole list when a save finds their results refused (403), and says to keep it on paper', async () => {
    const outreach = outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    outreach.lose('never')
    await save()
    api.outreachSensitiveTests.mockRejectedValue(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    await save()
    await waitFor(() => expect(heading()).toBe(FOLLOW_UP_NOT_ALLOWED))
    expect(screen.getByText(`${SENSITIVE_NOT_OPENED} ${FOLLOW_UP_NOT_SAVED}`)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Patient One|0800/)
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(document.body.textContent).not.toMatch(/Patient (One|Two)/)
  })

  it('stays on the page when only recording is refused (403)', async () => {
    outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    await save()
    expect(heading()).toBe('Patient One')
    expect(boxed('Post-test counselling given').checked).toBe(true)
    expect(region().textContent).not.toMatch(/Saved\./)
  })

  it('drops their name and the whole list once their results are refused (403)', async () => {
    api.outreachSensitiveTests.mockRejectedValue(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    await openList()
    await press(person('Patient One'))
    await waitFor(() => expect(heading()).toBe(FOLLOW_UP_NOT_ALLOWED))
    expect(screen.getByText(SENSITIVE_NOT_OPENED)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Patient One|0800/)
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(screen.getByText(FOLLOW_UPS_NOT_ALLOWED)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Patient (One|Two)/)
  })

  describe('a syphilis result says to treat today if they may be pregnant', () => {
    const says = (words: string) => within(region()).queryByText(words) !== null
    const open = async (values: Record<string, unknown>, tests = [row('syphilis')]) => {
      api.outreachCasesPage.mockResolvedValue({ items: values.listed === false ? [] : [{ ...registration, ...values }], nextCursor: null })
      api.outreachFollowUps.mockResolvedValue({ items: [{ ...waitingOne, ageYears: values.ageYears ?? 34 }], total: 1 })
      api.outreachSensitiveTests.mockResolvedValue(held(1, tests))
      renderDept(<Outreach />)
      await waitFor(() => expect(way()).toBeTruthy())
      await press(way())
      await press(person('Patient One'))
      await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    }
    it.each([
      ['registered as female', { sex: 'female' }, true], ['their sex not known', { sex: 'unknown' }, true], ['their registration not loaded here', { listed: false }, true],
      ['registered as male', { sex: 'male' }, false], ['too young, their sex not known', { sex: 'unknown', ageYears: 4 }, false],
    ])('%s', async (_who, values, said) => {
      await open(values)
      expect(says(SENSITIVE_HINTS.syphilisMaybePregnant)).toBe(said)
    })
    it('and says she is pregnant when a positive pregnancy test is saved', async () => {
      await open({ sex: 'female' }, [row('syphilis'), row('pregnancy', { result: 'positive', ...DONE })])
      expect(says(SENSITIVE_HINTS.syphilisPregnant)).toBe(true)
    })
  })

  describe('with results for them already kept on this phone (Health ID Outreach’s own site)', () => {
    let store: SensitiveStore
    beforeEach(() => {
      vi.stubGlobal('location', { ...window.location, hostname: 'outreach.healthidentitydirectory.com', pathname: window.location.pathname, search: window.location.search })
      store = { ...memorySensitiveStore(), durable: true }
      setOutreachSensitiveStore(store)
    })
    afterEach(() => { vi.unstubAllGlobals() })
    const entry = (test: string, values: Record<string, unknown> = {}) => sensitiveInputOf(row(test, values) as never)
    /** Kept on the phone: stopped, each as someone else's first, unless said otherwise. */
    const keep = ({ tests = [entry('hiv')], state = 'clash', refusal, ...values }: Partial<PendingSensitiveTests>) => store.change(() => ({ put: [{
      entryId: 'entry-1', accountId: 'staff-demo-1', facilityId: GROUP_ID, target: { caseId: ONE }, tests, idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: null },
      attempted: false, savedAt: new Date().toISOString(), keptAt: new Date().toISOString(), state, ...(refusal ? { refusal } : {}),
      ...(state === 'waiting' ? {} : { stopped: Object.fromEntries(tests.map(({ test }) => [test, refusal ? { refusal } : 'clash'])) }), ...values,
    } as PendingSensitiveTests], result: undefined }))
    const ready = () => waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())

    it.each([['clash', undefined], ['refused', 'x']] as const)('leaves another test’s result that wasn’t sent (%s) where it is, and says to check it in their registration', async (state, refusal) => {
      await keep({ state, ...(refusal ? { refusal } : {}) })
      api.saveOutreachSensitiveTests.mockResolvedValue(saved(2, [row('syphilis', DONE)]))
      await openPerson()
      await ready()
      expect(within(region()).getByText(FOLLOW_UP_OTHERS_NOT_SENT)).toBeTruthy()
      tick('Post-test counselling given')
      await save()
      expect(api.saveOutreachSensitiveTests.mock.calls.map(call => call[2].map((test: { test: string }) => test.test))).toEqual([['syphilis']])
      expect(await store.list()).toMatchObject([{ tests: [{ test: 'hiv' }], state }])
      expect(within(region()).getByText(FOLLOW_UP_DONE)).toBeTruthy()
      expect(within(region()).queryByText(SENSITIVE_SENT)).toBeNull()
    })

    it('lets another test’s result still waiting to be sent go with it, and never says it was recorded here', async () => {
      await keep({ state: 'waiting' })
      // No signal for the send of what was kept; then there is.
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
      await openPerson()
      await ready()
      api.saveOutreachSensitiveTests.mockResolvedValue(saved(2, [row('syphilis', DONE)]))
      expect(within(region()).getByText(FOLLOW_UP_OTHERS_WAITING)).toBeTruthy()
      tick('Post-test counselling given')
      await save()
      expect(api.saveOutreachSensitiveTests.mock.lastCall![2].map((test: { test: string }) => test.test).sort()).toEqual(['hiv', 'syphilis'])
      expect(await store.list()).toEqual([])
      expect(within(region()).getByText(FOLLOW_UP_DONE)).toBeTruthy()
      expect(within(region()).queryByText(FOLLOW_UP_OTHERS_WAITING)).toBeNull()
      expect(within(region()).queryByText(SENSITIVE_SENT)).toBeNull()
    })

    it('never lays an older kept result over the one Health ID holds, nor sends it', async () => {
      await keep({ tests: [entry('syphilis', { result: 'non_reactive' })], base: { syphilis: null } })
      await openPerson()
      await ready()
      expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' }).textContent).toContain('Result: Reactive.')
      await save()
      expect(within(region()).getByText(SENSITIVE_UNCHANGED)).toBeTruthy()
      expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
      expect(await store.list()).toHaveLength(1)
      // With no signal, a follow-up is not kept over that result either: it goes on paper.
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
      tick('Post-test counselling given')
      await save()
      expect(await store.list()).toMatchObject([{ tests: [{ test: 'syphilis', result: 'non_reactive' }], state: 'clash' }])
    })

    it('shows a kept follow-up over what someone else recorded meanwhile, and saves both together', async () => {
      const base = entry('syphilis')
      await keep({ tests: [{ ...base, posttestCounselled: true }], base: { syphilis: base } })
      api.outreachSensitiveTests.mockResolvedValue(held(3, [row('syphilis', { referredTo: 'Their clinic', followUpMissing: ['resultGivenInPerson', 'posttestCounselled'] })]))
      api.saveOutreachSensitiveTests.mockResolvedValue(saved(4, [row('syphilis', { posttestCounselled: true, referredTo: 'Their clinic', followUpMissing: ['resultGivenInPerson'] })]))
      await openPerson()
      await ready()
      expect(within(region()).getByText(FOLLOW_UP_KEPT_CLASH)).toBeTruthy()
      expect((within(region()).getByRole('checkbox', { name: 'Post-test counselling given' }) as HTMLInputElement).checked).toBe(true)
      expect((within(region()).getByRole('textbox', { name: /Referred to/ }) as HTMLInputElement).value).toBe('Their clinic')
      await save()
      expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([expect.objectContaining({ posttestCounselled: true, referredTo: 'Their clinic' })])
      expect(await store.list()).toEqual([])
      expect(within(region()).queryByText(FOLLOW_UP_KEPT_CLASH)).toBeNull()
    })

    /** The phone's own sending, as it goes by itself once there is signal. */
    const phoneSends = () => act(async () => {
      for (const one of await store.list()) await sendSensitiveNow(one.entryId).catch(() => undefined)
      sensitiveChanged()
      await new Promise(resolve => { setTimeout(resolve, 50) })
    })

    it('sends a kept tick taken back when it may be at Health ID already, and never says nothing else has changed', async () => {
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
      await opened()
      tick('Post-test counselling given')
      outreach.lose('stored')
      await save()
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      outreach.lose(null)
      tick('Post-test counselling given')
      await save()
      expect(within(region()).queryByText(FOLLOW_UP_UNDONE)).toBeNull()
      expect(outreach.holds('syphilis').posttestCounselled).toBe(false)
      expect(await store.list()).toEqual([])
      expect(within(region()).getByText(FOLLOW_UP_PART_SAVED)).toBeTruthy()
    })

    it('while this phone’s storage can’t be read, says so, never that a kept follow-up was sent', async () => {
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
      await opened()
      outreach.lose('never')
      tick('Post-test counselling given')
      await save()
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      const reads = vi.spyOn(store, 'list').mockRejectedValue(new Error('storage'))
      await act(async () => { sensitiveChanged(); await Promise.resolve() })
      await waitFor(() => expect(within(region()).getByText(SENSITIVE_UNREADABLE)).toBeTruthy())
      expect(within(region()).queryByText(SENSITIVE_SENT)).toBeNull()
      expect((within(region()).getByRole('checkbox', { name: 'Post-test counselling given' }) as HTMLInputElement).checked).toBe(true)
      reads.mockRestore()
      outreach.lose(null)
      await phoneSends()
      await waitFor(() => expect(within(region()).getByText(SENSITIVE_SENT)).toBeTruthy())
      expect(within(region()).queryByText(SENSITIVE_UNREADABLE)).toBeNull()
      expect(outreach.holds('syphilis').posttestCounselled).toBe(true)
    })

    it('a tick taken back while there is still no signal is kept as taken back', async () => {
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
      await opened()
      tick('Post-test counselling given')
      outreach.lose('stored')
      await save()
      outreach.lose('never')
      tick('Post-test counselling given')
      await save()
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      expect(await store.list()).toMatchObject([{ tests: [{ test: 'syphilis', posttestCounselled: false }] }])
      outreach.lose(null)
      await phoneSends()
      expect(outreach.holds('syphilis').posttestCounselled).toBe(false)
      expect(await store.list()).toEqual([])
      await waitFor(() => expect(within(region()).queryByText(SENSITIVE_KEPT)).toBeNull())
    })

    it('shows where someone else said they were referred beside this phone’s own, and stands on theirs once kept again', async () => {
      const base = entry('syphilis', { resultGivenInPerson: true, posttestCounselled: true })
      await keep({ tests: [{ ...base, referredTo: 'Our clinic' }], base: { syphilis: base } })
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Their clinic' }))
      await opened()
      expect(within(region()).getByText(FOLLOW_UP_KEPT_CLASH)).toBeTruthy()
      expect(referral().value).toBe('Our clinic')
      expect(within(region()).getByText(theirReferralText('Their clinic'))).toBeTruthy()
      // Checked, and kept again for want of signal: not a clash with what was just checked.
      outreach.lose('never')
      await save()
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      expect(await store.list()).toMatchObject([{ state: 'waiting', base: { syphilis: { referredTo: 'Their clinic' } } }])
      outreach.lose(null)
      await phoneSends()
      expect(outreach.holds('syphilis').referredTo).toBe('Our clinic')
      expect(await store.list()).toEqual([])
    })

    it('a kept referral never takes the place of one someone else added since: both are kept', async () => {
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, posttestCounselled: true }))
      await opened()
      refer('Our clinic')
      outreach.lose('never')
      await save()
      outreach.colleague('syphilis', { referredTo: 'Right clinic' })
      outreach.lose(null)
      await phoneSends()
      expect(outreach.holds('syphilis').referredTo).toBe('Right clinic; Our clinic')
      expect(await store.list()).toEqual([])
      await waitFor(() => expect(within(region()).queryByText(SENSITIVE_KEPT)).toBeNull())
      expect(within(region()).queryByText(FOLLOW_UP_KEPT_CLASH)).toBeNull()
      // Both are what is shown, nothing here is not saved, and the next save keeps both.
      await waitFor(() => expect(within(region()).getByText(SENSITIVE_SENT)).toBeTruthy())
      expect(referral().value).toBe('Right clinic; Our clinic')
      expect(within(region()).queryByText(/Someone else/)).toBeNull()
      expect(unsavedSensitiveTests.current).toBe(false)
      tick('Post-test counselling given')
      await save()
      expect(outreach.holds('syphilis')).toMatchObject({ posttestCounselled: false, referredTo: 'Right clinic; Our clinic' })
    })

    it('a follow-up kept from another page meanwhile goes with what is saved here', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      const base = entry('syphilis')
      await keep({ tests: [{ ...base, referredTo: 'Demo clinic', resultGivenInPerson: true }], base: { syphilis: base }, state: 'waiting' })
      tick('Post-test counselling given')
      await save()
      expect(outreach.holds('syphilis')).toMatchObject({ posttestCounselled: true, referredTo: 'Demo clinic', resultGivenInPerson: true })
      expect(await store.list()).toEqual([])
    })

    it('says a kept tick taken back is still on the phone while its storage can’t be written', async () => {
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
      await opened()
      tick('Post-test counselling given')
      outreach.lose('never')
      await save()
      tick('Post-test counselling given')
      const writes = vi.spyOn(store, 'change').mockRejectedValue(new Error('storage'))
      await save()
      expect(within(region()).getByText(new RegExp(notTakenOffText(['Syphilis rapid test'])))).toBeTruthy()
      expect(region().textContent).not.toMatch(/Saved\.|was removed/)
      expect(await store.list()).toHaveLength(1)
      expect(boxed('Post-test counselling given').checked).toBe(false)
      writes.mockRestore()
      outreach.lose(null)
      await save()
      expect(await store.list()).toEqual([])
      expect(outreach.holds('syphilis').posttestCounselled).toBeFalsy()
    })

    it('a correction of who agreed that is kept on the phone goes with the follow-up', async () => {
      const outreach = outreachHolding(row('syphilis'))
      const base = entry('syphilis')
      await keep({ tests: [{ ...base, guardianName: 'Demo Guardian Two' }], base: { syphilis: base }, state: 'waiting' })
      outreach.lose('never')
      await opened()
      outreach.lose(null)
      tick('Post-test counselling given')
      await save()
      expect(outreach.holds('syphilis')).toMatchObject({ posttestCounselled: true, guardianName: 'Demo Guardian Two' })
      expect(await store.list()).toEqual([])
    })

    it.each([
      ['no signal', NO_SIGNAL, FOLLOW_UP_KEPT_NEEDS_SIGNAL], ['Health ID not available', new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }), FOLLOW_UP_KEPT_UNAVAILABLE],
    ])('opened again with %s, says their follow-up is on this phone, never to write it on paper', async (_why, failure, words) => {
      const base = entry('syphilis')
      await keep({ tests: [{ ...base, posttestCounselled: true }], base: { syphilis: base }, state: 'waiting' })
      api.outreachSensitiveTests.mockRejectedValue(failure)
      api.saveOutreachSensitiveTests.mockRejectedValue(failure)
      await openPerson()
      await waitFor(() => expect(within(region()).getByText(words)).toBeTruthy())
      expect(within(region()).getByText(SENSITIVE_WAITING)).toBeTruthy()
      expect(region().textContent).not.toMatch(/on paper/)
    })

    it('opened again with no signal, says so when what is on this phone was stopped', async () => {
      await keep({ tests: [entry('syphilis', { posttestCounselled: true })], base: { syphilis: entry('syphilis') } })
      api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
      await openPerson()
      await waitFor(() => expect(within(region()).getByText(FOLLOW_UP_KEPT_NOT_SENT)).toBeTruthy())
      expect(within(region()).queryByText(SENSITIVE_WAITING)).toBeNull()
    })

    describe('someone else has recorded another result since the follow-up was kept: theirs stays, nothing is left on this phone, and it is said', () => {
      const theirs = { result: 'non_reactive', testerName: 'Bisi', counsellorName: 'Bola', posttestCounselled: null, resultGivenInPerson: null, referredTo: null }
      async function keptTick() {
        const outreach = outreachHolding(row('syphilis'))
        await opened()
        tick('Post-test counselling given')
        outreach.lose('never')
        await save()
        expect(await store.list()).toHaveLength(1)
        outreach.lose(null)
        outreach.colleague('syphilis', theirs)
        return outreach
      }
      const settled = async (outreach: ReturnType<typeof outreachHolding>) => {
        expect(outreach.holds('syphilis')).toMatchObject(theirs)
        expect(await store.list()).toEqual([])
        expect(within(region()).queryByText(new RegExp(`${SENSITIVE_SENT}|You recorded another result|Open their registration`))).toBeNull()
        expect(unsavedSensitiveTests.current).toBe(false)
      }

      it('the phone sends it while the form is open', async () => {
        const outreach = await keptTick()
        await phoneSends()
        await waitFor(() => expect(within(region()).getByText(keptFollowUpPassedText(['Syphilis rapid test']))).toBeTruthy())
        await settled(outreach)
      })

      it('the form is opened again', async () => {
        const outreach = outreachHolding(row('syphilis'))
        const base = entry('syphilis')
        await openList()
        await keep({ tests: [{ ...base, posttestCounselled: true }], base: { syphilis: base }, nameOnly: ['syphilis'], state: 'waiting' })
        outreach.colleague('syphilis', theirs)
        await press(person('Patient One'))
        await waitFor(() => expect(within(region()).getByText(keptFollowUpPassedText(['Syphilis rapid test']))).toBeTruthy())
        await settled(outreach)
      })

      it('saved again on the form', async () => {
        const outreach = await keptTick()
        tick('Result given to them in person')
        await save()
        expect(within(region()).getByText(resultChangedText(['Syphilis rapid test']))).toBeTruthy()
        await settled(outreach)
      })
    })

    it('in a browser that can’t keep it after a reload, never says it is saved on this phone, and asks before the page is closed', async () => {
      store = memorySensitiveStore()
      setOutreachSensitiveStore(store)
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      tick('Post-test counselling given')
      outreach.lose('never')
      await save()
      expect(within(region()).getByText(SENSITIVE_KEPT_PAGE)).toBeTruthy()
      tick('Result given to them in person')
      tick('Result given to them in person')
      expect(within(region()).getByText(SENSITIVE_KEPT_PAGE)).toBeTruthy()
      expect(within(region()).queryByText(SENSITIVE_WAITING)).toBeNull()
      expect(unsavedSensitiveTests.current).toBe(true)
      outreach.lose(null)
      await phoneSends()
      await waitFor(() => expect(within(region()).getByText(SENSITIVE_SENT)).toBeTruthy())
      expect(unsavedSensitiveTests.current).toBe(false)
    })

    it('keeps what was last sent, on what was last read, when the signal goes after someone else’s save', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      tick('Post-test counselling given')
      outreach.colleague('syphilis', { resultGivenInPerson: true })
      const send = api.saveOutreachSensitiveTests.getMockImplementation()!
      api.saveOutreachSensitiveTests.mockImplementationOnce(send).mockImplementationOnce(async () => { throw NO_SIGNAL })
      await save()
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      expect(await store.list()).toMatchObject([{ sentOn: 2, attempted: true, idempotencyKey: api.saveOutreachSensitiveTests.mock.calls[1]![3].idempotencyKey,
        base: { syphilis: { resultGivenInPerson: true } }, tests: [{ resultGivenInPerson: true, posttestCounselled: true }] }])
      await phoneSends()
      expect(outreach.holds('syphilis')).toMatchObject({ resultGivenInPerson: true, posttestCounselled: true })
    })

    it('opened while the phone is sending their follow-up, says it was sent, never “waiting” or “removed”', async () => {
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
      const base = entry('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' })
      await keep({ tests: [{ ...base, posttestCounselled: true }], base: { syphilis: base }, state: 'waiting' })
      let sent: (value?: unknown) => void = () => undefined
      const send = api.saveOutreachSensitiveTests.getMockImplementation()!
      api.saveOutreachSensitiveTests.mockImplementationOnce(async (...values: unknown[]) => { await new Promise(resolve => { sent = resolve }); return send(...values) })
      await openList()
      const sending = store.list().then(([one]) => sendSensitiveNow(one!.entryId))
      await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
      await press(person('Patient One'))
      await act(async () => { sent(); await sending; sensitiveChanged() })
      await waitFor(() => expect(within(region()).getByText(SENSITIVE_SENT)).toBeTruthy())
      expect(region().textContent).not.toMatch(/Waiting to send/)
      expect(outreach.holds('syphilis').posttestCounselled).toBe(true)
      expect(boxed('Post-test counselling given').checked).toBe(true)
    })

    it('keeps what is being typed when the phone sends the first part meanwhile', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      tick('Post-test counselling given')
      outreach.lose('never')
      await save()
      outreach.lose(null)
      refer('Demo clinic')
      await phoneSends()
      await waitFor(() => expect(outreach.holds('syphilis').posttestCounselled).toBe(true))
      expect(referral().value).toBe('Demo clinic')
      await waitFor(() => expect(within(region()).getByText(`${SENSITIVE_SENT} ${notSavedYetText(['Syphilis rapid test'])}`)).toBeTruthy())
      tick('Result given to them in person')
      await save()
      expect(outreach.holds('syphilis')).toMatchObject({ resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo clinic' })
      expect(within(region()).queryByText(/Someone else/)).toBeNull()
    })

    const parts = (test: unknown) => { const { resultGivenInPerson, posttestCounselled, referredTo } = test as Record<string, unknown>; return [resultGivenInPerson === true, posttestCounselled === true, referredTo || ''] }
    const GIVEN = 'Result given to them in person'
    const COUNSELLED = 'Post-test counselling given'
    const leave = () => press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)

    it.each(['stored', 'never'] as const)('what someone else recorded, joined to this one by the phone with no answer (%s), is never wiped by saving again', async how => {
      const outreach = outreachHolding(row('syphilis'))
      await openPerson()
      await ready()
      tick(GIVEN)
      outreach.lose('never')
      await save()
      outreach.colleague('syphilis', { posttestCounselled: true, referredTo: 'General Hospital' })
      outreach.lose(how)
      await phoneSends()
      outreach.lose(null)
      await save()
      expect(parts(outreach.holds('syphilis'))).toEqual([true, true, 'General Hospital'])
      expect(await store.list()).toEqual([])
    })

    it('a place joined to someone else’s by the phone, its answer lost, stays beside theirs when a tick is saved', async () => {
      const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
      await openPerson()
      await ready()
      refer('Our clinic')
      outreach.lose('never')
      await save()
      outreach.colleague('syphilis', { referredTo: 'General Hospital' })
      outreach.lose('stored')
      await phoneSends()
      expect(outreach.holds('syphilis').referredTo).toBe('General Hospital; Our clinic')
      outreach.lose(null)
      tick(GIVEN)
      await save()
      expect(parts(outreach.holds('syphilis'))).toEqual([true, true, 'General Hospital; Our clinic'])
      expect(region().textContent).not.toMatch(/yours replaced theirs/)
      expect(referral().value).toBe('General Hospital; Our clinic')
    })

    it.each(['Teaching Hospital', null])('a place the phone has sent and this page shows is Health ID’s: someone else’s correction of it (%s) stands', async corrected => {
      const outreach = outreachHolding(row('syphilis'))
      await openPerson()
      await ready()
      refer('Our clinic')
      outreach.lose('never')
      await save()
      outreach.colleague('syphilis', { referredTo: 'General Hospital' })
      outreach.lose(null)
      await phoneSends()
      await waitFor(() => expect(within(region()).getByText(SENSITIVE_SENT)).toBeTruthy())
      expect([referral().value, unsavedSensitiveTests.current]).toEqual(['General Hospital; Our clinic', false])
      outreach.colleague('syphilis', { referredTo: corrected })
      tick(COUNSELLED)
      await save()
      expect(parts(outreach.holds('syphilis'))).toEqual([false, true, corrected ?? ''])
      expect(region().textContent).not.toMatch(/yours replaced theirs/)
    })

    it.each(['by this version', 'by an earlier one'])('what was sent before (kept %s) is never compared with what someone else recorded since', async kept => {
      const outreach = outreachHolding(row('syphilis'))
      if (kept === 'by an earlier one') {
        const base = entry('syphilis')
        await keep({ tests: [{ ...base, resultGivenInPerson: true }], base: { syphilis: base } as never, state: 'waiting', attempted: true, sentOn: 1 })
        outreach.colleague('syphilis', { posttestCounselled: true, referredTo: 'General Hospital' })
        outreach.lose('never')
        await openPerson()
        await ready()
        await save()
      } else {
        await openPerson()
        await ready()
        tick(GIVEN)
        outreach.lose('never')
        await save()
        outreach.colleague('syphilis', { posttestCounselled: true, referredTo: 'General Hospital' })
        outreach.lose(null)
        api.saveOutreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL)
        await save()
        await leave()
        outreach.lose('never')
        await press(person('Patient One'))
        await ready()
      }
      expect([boxed(GIVEN).checked, boxed(COUNSELLED).checked, referral().value]).toEqual([true, true, 'General Hospital'])
      outreach.colleague('syphilis', { referredTo: 'Teaching Hospital' })
      outreach.lose(null)
      await save()
      expect(parts(outreach.holds('syphilis'))).toEqual([true, true, 'Teaching Hospital'])
      expect(region().textContent).not.toMatch(/yours replaced theirs/)
    })

    it('a tick taken back once the phone has sent it isn’t saved yet, though what Health ID holds couldn’t be read: leaving asks', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await openPerson()
      await ready()
      tick(GIVEN)
      outreach.lose('never')
      await save()
      expect(unsavedSensitiveTests.current).toBe(false)
      tick(GIVEN)
      outreach.lose(null)
      api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
      await phoneSends()
      expect([parts(outreach.holds('syphilis'))[0], boxed(GIVEN).checked, unsavedSensitiveTests.current]).toEqual([true, false, true])
      const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
      await leave()
      expect(ask).toHaveBeenCalledTimes(1)
      expect(heading()).toBe('Patient One')
    })

    it('what another page of this phone added to a follow-up shown here goes with what is saved here', async () => {
      const base = entry('syphilis')
      await keep({ tests: [{ ...base, resultGivenInPerson: true }], base: { syphilis: base } as never, state: 'waiting' })
      const outreach = outreachHolding(row('syphilis'))
      outreach.lose('never')
      await openPerson()
      await ready()
      const [now] = await store.list()
      await store.change(() => ({ put: [{ ...now!, idempotencyKey: 'key-other-page', tests: [{ ...now!.tests[0]!, resultGivenInPerson: false, referredTo: 'Our clinic' }] }], result: undefined }))
      tick(COUNSELLED)
      await save()
      // What the other page took back is taken back too.
      expect((await store.list()).map(one => one.tests.map(parts))).toEqual([[[false, true, 'Our clinic']]])
      expect([boxed(GIVEN).checked, boxed(COUNSELLED).checked, referral().value]).toEqual([false, true, 'Our clinic'])
      outreach.lose(null)
      await phoneSends()
      expect(parts(outreach.holds('syphilis'))).toEqual([false, true, 'Our clinic'])
    })

    it('what another page kept stays on screen, and is saved, when the first save with it is refused', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await openPerson()
      await ready()
      const base = entry('syphilis')
      await keep({ tests: [{ ...base, referredTo: 'Our clinic' }], base: { syphilis: base } as never, state: 'waiting' })
      tick(COUNSELLED)
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
      await save()
      expect([boxed(COUNSELLED).checked, referral().value]).toEqual([true, 'Our clinic'])
      await save()
      expect(parts(outreach.holds('syphilis'))).toEqual([false, true, 'Our clinic'])
      expect(await store.list()).toEqual([])
    })

    it.each([['more typed here', true], ['nothing more typed', false]])('their results refused (403) as the phone sends by itself, with %s: says to keep it on paper only where it isn’t saved', async (_what, more) => {
      const outreach = outreachHolding(row('syphilis'))
      await openPerson()
      await ready()
      tick(GIVEN)
      outreach.lose('never')
      await save()
      if (more) refer('Our clinic')
      const no = new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' })
      api.outreachSensitiveTests.mockRejectedValue(no)
      api.saveOutreachSensitiveTests.mockRejectedValue(no)
      await phoneSends()
      await waitFor(() => expect(heading()).toBe(FOLLOW_UP_NOT_ALLOWED))
      expect(document.body.textContent!.includes(FOLLOW_UP_NOT_SAVED)).toBe(more)
    })

    it('opened with no signal, says to keep it on paper when what is on this phone is another result', async () => {
      await keep({ tests: [entry('hbsag', { result: 'non_reactive' })], base: { hbsag: null }, state: 'waiting' })
      api.outreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
      api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
      await openPerson()
      expect(await within(region()).findByText(FOLLOW_UP_NEEDS_SIGNAL)).toBeTruthy()
    })

    it('a tick taken back that left this phone without being sent is never said to be sent', async () => {
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true }))
      await openPerson()
      await ready()
      tick(GIVEN)
      outreach.lose('never')
      await save()
      await store.change(all => ({ remove: all.map(one => one.entryId), result: undefined }))
      await phoneSends()
      expect(within(region()).queryByText(SENSITIVE_SENT, { exact: false })).toBeNull()
      expect([outreach.holds('syphilis').resultGivenInPerson, boxed(GIVEN).checked, unsavedSensitiveTests.current]).toEqual([true, false, true])
    })

    it('takes a kept follow-up off the phone when it is put back as it was', async () => {
      const base = entry('syphilis')
      await keep({ tests: [{ ...base, posttestCounselled: true }, entry('hiv')], base: { syphilis: base, hiv: null } })
      await openPerson()
      await ready()
      tick('Post-test counselling given')
      await save()
      expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
      expect(within(region()).getByText(FOLLOW_UP_UNDONE)).toBeTruthy()
      expect(await store.list()).toMatchObject([{ tests: [{ test: 'hiv' }] }])
    })
  })

  it('on Health ID Outreach’s own site keeps a save with no signal on the phone, without what the list said', async () => {
    vi.stubGlobal('location', { ...window.location, hostname: 'outreach.healthidentitydirectory.com', pathname: window.location.pathname, search: window.location.search })
    try {
      const store: SensitiveStore = { ...memorySensitiveStore(), durable: true }
      setOutreachSensitiveStore(store)
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
      await openPerson()
      await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
      tick('Post-test counselling given')
      await save()
      expect(within(region()).getByText(SENSITIVE_KEPT)).toBeTruthy()
      const [kept] = await store.list()
      expect(kept).toMatchObject({ target: { caseId: ONE }, baseVersion: 1, tests: [{ test: 'syphilis', posttestCounselled: true, testerName: 'Demo Tester' }] })
      expect(JSON.stringify(kept)).not.toMatch(/followUp|recordedAt|membership-demo-2|Patient One/)
      // What waits on the phone is no longer said to be missing.
      expect(within(region()).getByText('Still to record: result given to them in person, where they were referred.')).toBeTruthy()
    } finally { vi.unstubAllGlobals() }
  })
})

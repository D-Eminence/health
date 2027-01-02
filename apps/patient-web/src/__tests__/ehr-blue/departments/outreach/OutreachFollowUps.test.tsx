import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { AUTO_REFRESH_MS, Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import {
  agreedByText, FOLLOW_UP_CALL, FOLLOW_UP_GONE, FOLLOW_UP_LEAVE, FOLLOW_UP_NOT_ALLOWED, FOLLOW_UP_SCREEN, FOLLOW_UP_UNDER_18, FOLLOW_UPS_ABOUT, FOLLOW_UPS_ALL, FOLLOW_UPS_BUSY,
  FOLLOW_UPS_CHANGED, FOLLOW_UPS_CHECK_AGAIN, FOLLOW_UPS_END, FOLLOW_UPS_END_HERE, FOLLOW_UPS_FAILED, FOLLOW_UPS_NEED_SIGNAL, FOLLOW_UPS_NO_ONE, FOLLOW_UPS_NO_ONE_HERE, FOLLOW_UPS_NONE,
  FOLLOW_UPS_NONE_LEFT, FOLLOW_UPS_NONE_LEFT_HERE, FOLLOW_UPS_NOT_ALLOWED,
  FOLLOW_UPS_NOT_SERVED, FOLLOW_UPS_ON_PHONE, FOLLOW_UPS_PHONE_UNREAD, FOLLOW_UPS_SCOPE, FOLLOW_UPS_SLOW, FOLLOW_UPS_TODAY, FOLLOW_UPS_UNAVAILABLE, usePhoneResults,
} from '../../../../ehr-blue/departments/outreach/OutreachFollowUps'
import {
  FOLLOW_UP_ALREADY, FOLLOW_UP_CLASH, FOLLOW_UP_DONE, FOLLOW_UP_DOWN, FOLLOW_UP_GIVEN, FOLLOW_UP_GIVEN_CHILD, FOLLOW_UP_LATE, FOLLOW_UP_MAYBE_NOT_SAVED, FOLLOW_UP_NEEDS_SIGNAL, FOLLOW_UP_NOT_SAVED, FOLLOW_UP_NOT_SENT, FOLLOW_UP_NOTHING_LEFT, FOLLOW_UP_ON_PHONE, FOLLOW_UP_PART_SAVED,
  FOLLOW_UP_READ_SLOW, FOLLOW_UP_REFERRED, FOLLOW_UP_SLOW, FOLLOW_UP_TICKS, FOLLOW_UP_UNAVAILABLE, FOLLOW_UP_WRONG_RESULT, lookFirstText, nowReferralText,
  nowTickText, resultChangedText, savedTogetherText, theirReferralText, referralStaysText,
} from '../../../../ehr-blue/departments/outreach/FollowUpTests'
import { FOLLOW_UP_HBSAG_PREGNANT, FOLLOW_UP_HIV_PREGNANT, FOLLOW_UP_OFF, FOLLOW_UP_PARTNERS, FOLLOW_UP_STAYS } from '../../../../ehr-blue/departments/outreach/followUpWords'
import { forgetOwnFollowUps, OWN_AFTER_OPENING_MS, sinceOpening } from '../../../../ehr-blue/departments/outreach/followUpOwn'
import { CAMPAIGN_ENDED_READ_ONLY, CAMPAIGN_ENDED_REFUSED_PAGE } from '../../../../ehr-blue/departments/outreach/screening'
import { SENSITIVE_GROUP_PAUSED, SENSITIVE_HINTS, SENSITIVE_NOT_OPENED, SENSITIVE_UNCHANGED, testOffText } from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import { FOLLOW_UPS_AGAIN_MS, forgetOutreachServed, outreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import {
  memorySensitiveStore, SENSITIVE_INVALID, SENSITIVE_NOT_ALLOWED, SENSITIVE_NOT_FOUND, SENSITIVE_REDACTED, sensitiveChanged, sensitiveInputOf, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { unsavedSensitiveTests } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { fakeIndexedDb } from '../../../fakeIndexedDb'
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
  forgetOwnFollowUps()
  // The site has been open for a while, so that nothing sent before it was opened is on its way any more.
  vi.spyOn(sinceOpening, 'ms').mockReturnValue(OWN_AFTER_OPENING_MS)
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
 * one key once, and says what is still missing. `lose`: there is no signal for an answer any more, a save stored first or
 * never received.
 */
function outreachHolding(...first: ReturnType<typeof row>[]) {
  let version = 1
  let losing: 'stored' | 'never' | null = null
  const rows = new Map(first.map(entry => [entry.test, entry]))
  const seen = new Set<string>()
  // Each result has a version of its own, that rises only when that result is changed (48.8).
  const put = (test: string, values: Record<string, unknown>) => {
    const next = { ...rows.get(test)!, ...values, version: rows.get(test)!.version + 1 }
    const missing = ['reactive', 'positive'].includes(next.result) ? ['resultGivenInPerson', 'posttestCounselled', 'referredTo'].filter(part => !next[part as keyof typeof next]) : []
    rows.set(test, { ...next, followUpNeeded: missing.length > 0, followUpMissing: missing })
  }
  api.outreachSensitiveTests.mockImplementation(async () => {
    if (losing) throw NO_SIGNAL
    return held(version, [...rows.values()])
  })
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
  /** The next save gets no answer, and is taken only once this is called, if nobody has saved since. */
  const late = () => {
    let arrive = () => undefined as void
    const take = api.saveOutreachSensitiveTests.getMockImplementation()!
    api.saveOutreachSensitiveTests.mockImplementationOnce(async (...sent: unknown[]) => {
      arrive = () => { void (take(...sent) as Promise<unknown>).catch(() => undefined) }
      throw NO_SIGNAL
    })
    return () => arrive()
  }
  /** The next save is taken and answered only once this is called: until then it is on its way. */
  const slow = () => {
    let arrive = () => undefined as void
    const take = api.saveOutreachSensitiveTests.getMockImplementation()!
    api.saveOutreachSensitiveTests.mockImplementationOnce((...sent: unknown[]) => new Promise((resolve, reject) => {
      arrive = () => { (take(...sent) as Promise<unknown>).then(resolve, reject) }
    }))
    return () => arrive()
  }
  return {
    late,
    slow,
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
/** What a screen reader is told by itself. */
const announced = () => screen.getAllByRole('status').map(line => line.textContent ?? '')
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

describe('what this phone keeps', () => {
  it('is never answered with another group’s answer, while its storage hasn’t answered for this one', async () => {
    let answers = true
    setOutreachSensitiveStore({ ...memorySensitiveStore(), durable: true, list: () => (answers ? Promise.resolve([]) : new Promise<never>(() => undefined)) })
    const none: never[] = []
    const { result, rerender } = renderHook(({ group }) => usePhoneResults('staff-demo-1', group, true, none), { initialProps: { group: 'group-1' } })
    await waitFor(() => expect(result.current.held).toBe(false))
    answers = false
    rerender({ group: 'group-2' })
    expect(result.current.held).toBeNull()
  })
})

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

  it('comes back some minutes after that, as the list may be served by now', async () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    api.outreachFollowUps.mockRejectedValueOnce(new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }))
    await openList()
    expect(outreachServed().followUps).toBe(false)
    now += FOLLOW_UPS_AGAIN_MS - 1
    expect(outreachServed().followUps).toBe(false)
    now += 2
    expect(outreachServed().followUps).toBe(true)
    await press(screen.getByRole('button', { name: 'Back to list' }))
    await press(way())
    expect(person('Patient One')).toBeTruthy()
  })

  it('is back at once when the list is served after all', async () => {
    api.outreachFollowUps.mockRejectedValueOnce(new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }))
    await openList()
    await press(screen.getByRole('button', { name: 'Try again' }))
    expect(person('Patient One')).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Back to list' }))
    expect(way()).toBeTruthy()
  })
})

describe('the list', () => {
  it('says who waits, since when and what is missing: never a test, a result, how many, or a phone number', async () => {
    await openList()
    expect(screen.getByText('2 people are waiting.')).toBeTruthy()
    const [first, second] = within(list()).getAllByRole('button')
    expect(first!.textContent).toContain('Patient One34 years · Demo health week')
    expect(first!.textContent).toContain('Follow-up not recordedStill to record: result given to them in person, post-test counselling, where they were referred.')
    expect(first!.textContent).toMatch(/On this list since 17 Dec 2026/)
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
    // Others may be waiting elsewhere.
    expect(announced()).toContain('1 person is waiting in this campaign.')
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
    expect(screen.getByText('1 person is waiting in this campaign.')).toBeTruthy()
  })

  describe('with one campaign chosen, where nobody waits while others do', () => {
    const choose = (id: string) => act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Campaign' }), { target: { value: id } }) })

    it('says so of that campaign only, as the heading and to a screen reader', async () => {
      await openList()
      expect(announced()).toContain('2 people are waiting.')
      api.outreachFollowUps.mockResolvedValueOnce({ items: [], total: 0 })
      await choose('campaign-2')
      expect(FOLLOW_UPS_NO_ONE_HERE).toBe('No one you can see in this campaign is waiting')
      expect(screen.getByText(FOLLOW_UPS_NO_ONE_HERE)).toBeTruthy()
      expect(announced()).toContain(`${FOLLOW_UPS_NO_ONE_HERE}.`)
      expect(document.body.textContent).not.toContain(FOLLOW_UPS_NO_ONE)
      expect(document.body.textContent).not.toContain(FOLLOW_UPS_NONE)
      await choose('')
      expect(announced()).toContain('2 people are waiting.')
    })

    it('and once the last of its people was recorded here', async () => {
      outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
      await openList()
      api.outreachFollowUps.mockResolvedValueOnce({ items: [waitingOne], total: 1 })
      await choose('campaign-1')
      await press(person('Patient One'))
      await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
      tick('Post-test counselling given')
      await save()
      await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
      expect(FOLLOW_UPS_NONE_LEFT_HERE).toBe('No one in this campaign is left on this list')
      expect(screen.getByText(FOLLOW_UPS_NONE_LEFT_HERE)).toBeTruthy()
      expect(announced()).toContain(`${FOLLOW_UPS_NONE_LEFT_HERE}.`)
      expect(document.body.textContent).not.toContain(FOLLOW_UPS_NONE_LEFT)
    })

    it('and at the end of its list', async () => {
      await openList()
      api.outreachFollowUps.mockResolvedValueOnce({ items: [waitingOne], total: 2, nextCursor: 'next' }).mockResolvedValueOnce({ items: [{ ...waitingTwo, campaignId: 'campaign-1' }], total: 2 })
      await choose('campaign-1')
      await press(screen.getByRole('button', { name: 'Show more' }))
      expect(FOLLOW_UPS_END_HERE).toBe('Everyone you can see who is waiting in this campaign is shown.')
      expect(document.activeElement?.textContent).toBe(FOLLOW_UPS_END_HERE)
      expect(announced()).toContain('2 people are waiting in this campaign.')
    })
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

  it('says that no one it can show is waiting, on screen and for a screen reader', async () => {
    api.outreachFollowUps.mockResolvedValue({ items: [], total: 0 })
    await openList()
    expect(screen.getByText('No one you can see is waiting')).toBeTruthy()
    expect(announced()).toContain('No one you can see is waiting.')
    expect(document.body.textContent).not.toContain('No one is waiting')
  })

  it('says first what to do with it', async () => {
    await openList()
    expect(FOLLOW_UPS_ABOUT).toBe('Open each person, do what is missing, then record it.')
    expect(screen.getByText(FOLLOW_UPS_ABOUT)).toBeTruthy()
  })

  it('says only that a Refresh failed when no one was on it: who waits now isn’t known', async () => {
    api.outreachFollowUps.mockResolvedValueOnce({ items: [], total: 0 }).mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }))
    await openList()
    await press(screen.getByRole('button', { name: 'Refresh' }))
    expect(screen.getAllByText(FOLLOW_UPS_UNAVAILABLE)).toHaveLength(1)
    expect(document.body.textContent).not.toMatch(/No one/)
    expect(announced().filter(Boolean)).toEqual([])
    await press(screen.getByRole('button', { name: 'Try again' }))
    expect(person('Patient One')).toBeTruthy()
  })

  describe('while this phone holds sensitive results that were not sent', () => {
    let store: SensitiveStore
    /** Stopped, so that nothing sends them by itself: someone else's result came first. */
    const keep = (target: PendingSensitiveTests['target']) => store.change(() => ({ put: [{
      entryId: 'entry-1', accountId: 'staff-demo-1', facilityId: GROUP_ID, target, tests: [sensitiveInputOf(row('hiv') as never)], idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: null },
      attempted: false, savedAt: new Date().toISOString(), keptAt: new Date().toISOString(), state: 'clash', stopped: { hiv: 'clash' },
    } as PendingSensitiveTests], result: undefined }))
    const sent = async () => { await act(async () => { await store.change(() => ({ remove: ['entry-1'], result: undefined })); sensitiveChanged() }) }
    beforeEach(() => {
      vi.stubGlobal('location', { ...window.location, hostname: 'outreach.healthidentitydirectory.com', pathname: window.location.pathname, search: window.location.search })
      store = { ...memorySensitiveStore(), durable: true }
      setOutreachSensitiveStore(store)
    })
    afterEach(() => { vi.unstubAllGlobals() })

    it('never says that no one is waiting, nor once they are sent, until the list is read again', async () => {
      await keep({ caseId: TWO })
      api.outreachFollowUps.mockResolvedValue({ items: [], total: 0 })
      await openList()
      expect(FOLLOW_UPS_ON_PHONE).toBe('Results still on this phone aren’t on this list yet. Send them, then press Refresh.')
      await waitFor(() => expect(announced()).toContain(FOLLOW_UPS_ON_PHONE))
      expect(screen.getAllByText(FOLLOW_UPS_ON_PHONE)).toHaveLength(2)
      expect(document.body.textContent).not.toMatch(/No one|Everyone this list can show/)
      await sent()
      expect(document.body.textContent).not.toMatch(/No one|Everyone this list can show/)
      expect(announced()).toContain(FOLLOW_UPS_CHECK_AGAIN)
      await press(screen.getByRole('button', { name: 'Refresh' }))
      expect(announced()).toContain(`${FOLLOW_UPS_NO_ONE}.`)
    })

    it('nor when they are sent while the list is being read: it may have been read before them', async () => {
      await keep({ caseId: TWO })
      await openPage()
      await waitFor(() => expect(screen.getAllByText(/Sensitive results/).length).toBeGreaterThan(0))
      let answer: (page: unknown) => void = () => undefined
      api.outreachFollowUps.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
      await press(way())
      await sent()
      await act(async () => { answer({ items: [], total: 0 }) })
      expect(document.body.textContent).not.toMatch(/No one|Everyone this list can show/)
      expect(announced()).toContain(FOLLOW_UPS_CHECK_AGAIN)
    })

    it('doesn’t say that everyone is shown, nor once they are sent, and keeps the focus on the page', async () => {
      await keep({ caseId: TWO })
      api.outreachFollowUps.mockResolvedValueOnce({ items: [waitingOne], total: 2, nextCursor: 'cursor-1' }).mockResolvedValueOnce({ items: [waitingTwo], total: 2 })
      await openList()
      await waitFor(() => expect(screen.getByText(FOLLOW_UPS_ON_PHONE)).toBeTruthy())
      await press(screen.getByRole('button', { name: 'Show more' }))
      expect(within(list()).getAllByRole('button')).toHaveLength(2)
      expect(document.body.textContent).not.toMatch(/Everyone you can see who|Everyone waiting/)
      expect(document.activeElement?.textContent).toBe('2 people are waiting.')
      await sent()
      expect(screen.getByText(FOLLOW_UPS_CHECK_AGAIN)).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/Everyone you can see who|Everyone waiting/)
    })

    it('says so above those who are on it too', async () => {
      await keep({ caseId: TWO })
      await openList()
      await waitFor(() => expect(screen.getByText(FOLLOW_UPS_ON_PHONE)).toBeTruthy())
      expect(person('Patient One')).toBeTruthy()
      // Beside their name as on their card in the registrations, never which results.
      expect(person('Patient Two').textContent).toMatch(/More results not sent/)
      expect(person('Patient One').textContent).not.toMatch(/More results/)
      expect(document.body.textContent).not.toMatch(/HIV|reactive/i)
    })

    it('points to their registration on their own page, and says nothing of it on anyone else’s', async () => {
      await keep({ caseId: ONE })
      await openPerson()
      expect(FOLLOW_UP_ON_PHONE).toBe('Results for this person on this phone haven’t been sent. Open their registration to check them.')
      await waitFor(() => expect(within(region()).getByText(FOLLOW_UP_ON_PHONE)).toBeTruthy())
      expect(region().textContent).not.toMatch(/not kept on this device/)
      expect(region().textContent).toMatch(/Only your outreach team and the nurses and clinicians caring for them can see these results\.(?! )/)
      await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
      await press(person('Patient Two'))
      await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
      expect(screen.queryByText(FOLLOW_UP_ON_PHONE)).toBeNull()
    })

    it('leaves them on the phone as they are when their follow-up is saved here', async () => {
      await keep({ caseId: ONE })
      const outreach = outreachHolding(row('syphilis'))
      const before = JSON.stringify(await store.list())
      await openPerson()
      await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
      tick('Post-test counselling given')
      outreach.lose('never')
      await save()
      expect(within(region()).getByText(FOLLOW_UP_NOT_SENT)).toBeTruthy()
      outreach.lose(null)
      await save()
      expect(outreach.holds('syphilis').posttestCounselled).toBe(true)
      expect(api.saveOutreachSensitiveTests.mock.calls.every(call => call[2].every((test: { test: string }) => test.test === 'syphilis'))).toBe(true)
      expect(JSON.stringify(await store.list())).toBe(before)
    })

    it('doesn’t call what Health ID holds meanwhile someone else’s: this phone may have sent them by itself', async () => {
      await keep({ caseId: ONE })
      const outreach = outreachHolding(row('syphilis'))
      await openPerson()
      await waitFor(() => expect(within(region()).getByText(FOLLOW_UP_ON_PHONE)).toBeTruthy())
      refer('Demo clinic')
      outreach.colleague('syphilis', { referredTo: 'Clinic Theirs' })
      await save()
      expect(within(region()).getByText('Health ID now has: Clinic Theirs. Saving puts yours in its place.')).toBeTruthy()
      expect(region().textContent).not.toMatch(/Someone else/)
    })
  })

  describe('while this phone’s own storage can’t be read', () => {
    const unread = (list: SensitiveStore['list']) => {
      vi.stubGlobal('location', { ...window.location, hostname: 'outreach.healthidentitydirectory.com', pathname: window.location.pathname, search: window.location.search })
      setOutreachSensitiveStore({ ...memorySensitiveStore(), durable: true, list })
    }
    afterEach(() => { vi.unstubAllGlobals() })

    it.each([
      ['it fails', () => Promise.reject(new Error('UnknownError'))], ['it hasn’t answered yet', () => new Promise<never>(() => undefined)],
    ])('%s: says that it couldn’t be checked, never that no one is waiting', async (_why, list) => {
      unread(list)
      api.outreachFollowUps.mockResolvedValue({ items: [], total: 0 })
      await openList()
      expect(FOLLOW_UPS_PHONE_UNREAD).toBe('We couldn’t check this phone for results that aren’t sent yet.')
      await waitFor(() => expect(announced()).toContain(FOLLOW_UPS_PHONE_UNREAD))
      expect(document.body.textContent).not.toMatch(/No one|Everyone this list can show/)
    })

    it('says so above those who are on the list, and never that everyone is shown, until Refresh can read it', async () => {
      let broken = true
      unread(() => (broken ? Promise.reject(new Error('UnknownError')) : Promise.resolve([])))
      await openList()
      await waitFor(() => expect(screen.getByText(FOLLOW_UPS_PHONE_UNREAD)).toBeTruthy())
      expect(person('Patient One')).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/Everyone you can see who|Everyone waiting/)
      await press(person('Patient One'))
      await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
      expect(region().textContent).not.toMatch(/not kept on this device/)
      await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
      broken = false
      api.outreachFollowUps.mockResolvedValue({ items: [], total: 0 })
      await press(screen.getByRole('button', { name: 'Refresh' }))
      await waitFor(() => expect(announced()).toContain(`${FOLLOW_UPS_NO_ONE}.`))
      expect(screen.queryByText(FOLLOW_UPS_PHONE_UNREAD)).toBeNull()
    })
  })

  it.each([
    ['many people are opening it', new HidApiError(503, 'x', { code: 'OUTREACH_FOLLOW_UPS_BUSY' }), FOLLOW_UPS_BUSY],
    // What the website is really sent for it: the gateway replaces the body of every 503 from Outreach.
    ['the gateway answers a 503 in its own words', new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }), FOLLOW_UPS_UNAVAILABLE],
    ['there is no signal', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), FOLLOW_UPS_NEED_SIGNAL],
    ['the answer takes too long', new HidApiError(408, 'x', { code: 'REQUEST_TIMEOUT' }), FOLLOW_UPS_SLOW],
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
      resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo clinic', testerName: 'Demo Tester', counsellorName: 'Demo Counsellor', testerTrained: false,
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
    // Pressed again: whether it is on again is looked at first, and it isn't sent while it is off.
    api.outreachSensitiveTests.mockResolvedValue(held(2, [row('hiv'), row('syphilis', DONE)], ['syphilis']))
    await save()
    expect(within(region()).getByText(`${testOffText('HIV rapid test')} ${FOLLOW_UP_STAYS}`)).toBeTruthy()
    expect(block('HIV rapid test').getByText(FOLLOW_UP_OFF)).toBeTruthy()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2)
    // On again: what was typed for it goes with the next press.
    api.outreachSensitiveTests.mockResolvedValue(held(2, [row('hiv'), row('syphilis', DONE)]))
    api.saveOutreachSensitiveTests.mockResolvedValueOnce(saved(3, [row('hiv', { posttestCounselled: true, followUpMissing: ['resultGivenInPerson', 'referredTo'] }), row('syphilis', DONE)]))
    await save()
    expect(api.saveOutreachSensitiveTests.mock.calls[2]![2]).toEqual([expect.objectContaining({ test: 'hiv', posttestCounselled: true, resultGivenInPerson: null })])
    expect(within(region()).getByText(FOLLOW_UP_PART_SAVED)).toBeTruthy()
  })

  it('says to keep it on paper when the group is paused, and that they stay on the list', async () => {
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Post-test counselling given')
    await save()
    expect(`${SENSITIVE_GROUP_PAUSED} ${FOLLOW_UP_STAYS}`).toMatch(/Keep it on paper\. They stay on the “Follow-up needed” list/)
    expect(within(region()).getByText(`${SENSITIVE_GROUP_PAUSED} ${FOLLOW_UP_STAYS}`)).toBeTruthy()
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

  it('says so too when the result was withdrawn meanwhile, and nothing of theirs is left to show', async () => {
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Post-test counselling given')
    api.outreachSensitiveTests.mockResolvedValue(held(2, [plain('hbsag')]))
    await save()
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(within(document.activeElement as HTMLElement).getByRole('alert').textContent).toBe(resultChangedText(['Syphilis rapid test']))
    expect(within(region()).queryByRole('button', { name: /^Save/ })).toBeNull()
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
    expect(within(region()).getByText(`${FOLLOW_UP_DONE} ${savedTogetherText()}`)).toBeTruthy()
  })

  it('asks once when both said where they were referred: theirs is shown, and the next save puts this one in its place', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    refer('Demo clinic')
    tick('Result given to them in person')
    outreach.colleague('syphilis', { referredTo: 'Their clinic' })
    await save()
    // The rest is saved; theirs stays until this person has seen it.
    expect(outreach.holds('syphilis')).toMatchObject({ referredTo: 'Their clinic', resultGivenInPerson: true })
    expect(within(region()).getByText(lookFirstText(['Syphilis rapid test']))).toBeTruthy()
    const box = within(region()).getByRole('textbox', { name: /Referred to/ }) as HTMLInputElement
    const theirs = within(region()).getByText(theirReferralText('Their clinic', 'Demo clinic'))
    expect([box.value, box.getAttribute('aria-describedby')?.split(' ').includes(theirs.id)]).toEqual(['Demo clinic', true])
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Demo clinic')
    expect(within(region()).getByText(FOLLOW_UP_DONE)).toBeTruthy()
    expect(region().textContent).not.toMatch(/Someone else/)
  })

  it('lets theirs stay when this person then empties their own box, says so, and clears it only when it is emptied again', async () => {
    const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, posttestCounselled: true }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    const box = () => within(region()).getByRole('textbox', { name: /Referred to/ }) as HTMLInputElement
    refer('Demo clinic')
    outreach.colleague('syphilis', { referredTo: 'Clinic Theirs' })
    await save()
    expect(within(region()).getByText('Someone else recorded: Clinic Theirs. Saving puts yours in its place.')).toBeTruthy()
    refer('')
    expect(within(region()).getByText('Someone else recorded: Clinic Theirs. If you leave this empty, theirs stays.')).toBeTruthy()
    const sent = api.saveOutreachSensitiveTests.mock.calls.length
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Clinic Theirs')
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(sent)
    expect(box().value).toBe('Clinic Theirs')
    const line = within(region()).getByText('This referral stays: Clinic Theirs. To remove it, empty it again, then save.')
    expect(announced().some(text => text.includes(line.textContent!))).toBe(true)
    expect(region().textContent).not.toMatch(/Someone else recorded|Saved\./)
    expect(unsavedSensitiveTests.current).toBe(false)
    refer('')
    await save()
    expect(outreach.holds('syphilis').referredTo).toBeNull()
    expect(box().value).toBe('')
    expect(within(region()).getByText(new RegExp(FOLLOW_UP_PART_SAVED))).toBeTruthy()
  })

  it('saves the rest beside a referral that stays, by what Health ID holds then', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    refer('Demo clinic')
    outreach.colleague('syphilis', { referredTo: 'Clinic Theirs' })
    await save()
    refer('  ')
    tick('Result given to them in person')
    outreach.colleague('syphilis', { referredTo: 'Clinic Newer' })
    await save()
    expect(outreach.holds('syphilis')).toMatchObject({ referredTo: 'Clinic Newer', resultGivenInPerson: true })
    expect(within(region()).getByText(`${FOLLOW_UP_DONE} ${savedTogetherText()} ${referralStaysText('Clinic Newer')}`)).toBeTruthy()
  })

  /** A colleague's referral was shown in place of this person's, who saved theirs over it with no answer, and then empties the box. */
  async function savedOverTheirs(how: 'never' | 'stored') {
    const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, posttestCounselled: true }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    refer('Demo clinic')
    outreach.colleague('syphilis', { referredTo: 'Clinic Theirs' })
    await save()
    outreach.lose(how)
    await save()
    outreach.lose(null)
    refer('')
    return outreach
  }
  const referralBox = () => within(region()).getByRole('textbox', { name: /Referred to/ }) as HTMLInputElement

  it('looks at Health ID first when the referral typed before had no answer: what never arrived leaves theirs there, and the page says so', async () => {
    const outreach = await savedOverTheirs('never')
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Clinic Theirs')
    expect(referralBox().value).toBe('Clinic Theirs')
    expect(region().textContent).toContain('This referral stays: Clinic Theirs. To remove it, empty it again, then save.')
    expect(region().textContent).not.toMatch(/Saved\./)
    // The earlier one can still arrive: the page says so, and asks before it is left.
    expect(within(region()).getByText(new RegExp(FOLLOW_UP_LATE))).toBeTruthy()
    expect(unsavedSensitiveTests.current).toBe(true)
    refer('')
    await save()
    expect(outreach.holds('syphilis').referredTo).toBeNull()
    expect(unsavedSensitiveTests.current).toBe(false)
  })

  it('the same just after the site was opened, where it can’t know whose it is', async () => {
    vi.mocked(sinceOpening.ms).mockReturnValue(60_000)
    const outreach = await savedOverTheirs('never')
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Clinic Theirs')
    expect(referralBox().value).toBe('Clinic Theirs')
    expect(region().textContent).toContain('This referral stays: Clinic Theirs. To remove it, empty it again, then save.')
  })

  it('never ends a save without a word: once somebody has saved since, nothing is left to save, and it says so', async () => {
    const outreach = await savedOverTheirs('never')
    await save()
    outreach.colleague('syphilis', { testerName: 'Demo Tester Two' })
    await save()
    expect(within(region()).getByText(SENSITIVE_UNCHANGED)).toBeTruthy()
    expect(unsavedSensitiveTests.current).toBe(false)
    expect(outreach.holds('syphilis').referredTo).toBe('Clinic Theirs')
  })

  it('and where it did arrive, the emptied box is this person’s own: asked once, then cleared', async () => {
    const outreach = await savedOverTheirs('stored')
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Demo clinic')
    expect(within(region()).getByText('Health ID now has: Demo clinic. Saving clears it.')).toBeTruthy()
    await save()
    expect(outreach.holds('syphilis').referredTo).toBeNull()
    expect(region().textContent).not.toMatch(/referral stays/)
  })

  it('never brings back a referral a colleague has cleared since, unless this person saves theirs after seeing it', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true, referredTo: 'Old clinic' }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    // Not typed here: only the tick is this person's.
    tick('Result given to them in person')
    outreach.colleague('syphilis', { referredTo: null, testerName: null })
    await save()
    expect(outreach.holds('syphilis')).toMatchObject({ referredTo: null, testerName: null, resultGivenInPerson: true })
    expect((within(region()).getByRole('textbox', { name: /Referred to/ }) as HTMLInputElement).value).toBe('')
    expect(within(region()).getByText(`${FOLLOW_UP_PART_SAVED} ${savedTogetherText()}`)).toBeTruthy()
    // Typed here while a colleague clears it again.
    refer('Demo clinic')
    outreach.colleague('syphilis', { referredTo: 'Wrong clinic' })
    await save()
    outreach.colleague('syphilis', { referredTo: null })
    await save()
    expect(outreach.holds('syphilis').referredTo).toBeNull()
    expect(within(region()).getByText(theirReferralText('', 'Demo clinic'))).toBeTruthy()
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Demo clinic')
  })

  it('shows a tick a colleague has taken back since, and sends this one only after that', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true, resultGivenInPerson: true }))
    await openPerson()
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    tick('Result given to them in person')
    await save()
    tick('Result given to them in person')
    outreach.lose('stored')
    await save()
    expect(outreach.holds('syphilis').resultGivenInPerson).toBe(true)
    outreach.colleague('syphilis', { resultGivenInPerson: false })
    outreach.lose(null)
    await save()
    expect(outreach.holds('syphilis').resultGivenInPerson).toBe(false)
    expect(within(region()).getByText(nowTickText(false))).toBeTruthy()
    await save()
    expect(outreach.holds('syphilis').resultGivenInPerson).toBe(true)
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
    // A colleague may have recorded the very same, so it is shown first. Their own lost save is never called someone else's.
    expect(within(region()).getByText(nowTickText(true))).toBeTruthy()
    expect(region().textContent).not.toMatch(/Someone|Saved\./)
    await save()
    expect(outreach.holds('syphilis').posttestCounselled).toBe(false)
    expect(within(region()).getByText(FOLLOW_UP_PART_SAVED)).toBeTruthy()
    expect(region().textContent).not.toMatch(/Someone/)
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
    expect(within(region()).getByText(`${FOLLOW_UP_DONE} ${savedTogetherText(['Syphilis rapid test'])}`)).toBeTruthy()
    expect(referral().value).toBe('Right clinic')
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
    expect(region().textContent).not.toMatch(/Saving puts yours/)
    expect(referral().value).toBe('Clinic B')
  })

  it('asks nothing more once a colleague has said the same', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
    await opened()
    refer('Clinic B')
    outreach.colleague('syphilis', { referredTo: 'Clinic A' })
    await save()
    expect(within(region()).getByText(theirReferralText('Clinic A', 'Clinic B'))).toBeTruthy()
    outreach.colleague('syphilis', { referredTo: 'Clinic B' })
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Clinic B')
    expect(region().textContent).not.toMatch(/Saving puts yours/)
    expect(unsavedSensitiveTests.current).toBe(false)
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
    // Shown, and not taken back yet.
    expect([outreach.holds('syphilis').resultGivenInPerson, unsavedSensitiveTests.current]).toEqual([true, true])
    await save()
    expect([outreach.holds('syphilis').resultGivenInPerson, unsavedSensitiveTests.current]).toEqual([false, false])
  })

  const group = (name: string) => within(within(region()).getByRole('group', { name }))

  it('never undoes what a colleague recorded because it is the same as what was sent from here before, with no answer', async () => {
    const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true }))
    await opened()
    tick('Post-test counselling given')
    refer('General Hospital')
    outreach.lose('never')
    await save()
    outreach.lose(null)
    tick('Post-test counselling given')
    refer('Clinic B')
    outreach.colleague('syphilis', { posttestCounselled: true, referredTo: 'General Hospital' })
    await save()
    expect(outreach.holds('syphilis')).toMatchObject({ posttestCounselled: true, referredTo: 'General Hospital' })
    expect(nowReferralText('General Hospital', 'Clinic B')).toBe('Health ID now has: General Hospital. Saving puts yours in its place.')
    expect(nowTickText(true)).toBe('Health ID now has this as done. Save again only if it hasn’t been done.')
    const question = within(region()).getByText(nowReferralText('General Hospital', 'Clinic B'))
    expect(referral().getAttribute('aria-describedby')?.split(' ')).toContain(question.id)
    expect(within(region()).getByText(nowTickText(true))).toBeTruthy()
    expect(within(region()).getByText(lookFirstText(['Syphilis rapid test']))).toBeTruthy()
    // It can't be told whose it is, so nobody is named.
    expect(region().textContent).not.toMatch(/Someone|Saved\./)
    await save()
    expect(outreach.holds('syphilis')).toMatchObject({ posttestCounselled: false, referredTo: 'Clinic B' })
  })

  it('asks the same before it clears a referral of which it got no answer', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
    await opened()
    refer('Clinic A')
    outreach.lose('stored')
    await save()
    outreach.lose(null)
    refer('')
    await save()
    expect(nowReferralText('Clinic A', '')).toBe('Health ID now has: Clinic A. Saving clears it.')
    expect(within(region()).getByText(nowReferralText('Clinic A', ''))).toBeTruthy()
    expect(outreach.holds('syphilis').referredTo).toBe('Clinic A')
    await save()
    expect(outreach.holds('syphilis').referredTo).toBeNull()
  })

  it('never says that someone changed a referral when others have only saved another test', async () => {
    const outreach = outreachHolding(row('hiv'), row('syphilis'))
    await openPerson()
    await waitFor(() => expect(within(region()).getAllByRole('group')).toHaveLength(2))
    fireEvent.change(group('HIV rapid test').getByRole('textbox', { name: /Referred to/ }), { target: { value: 'Demo clinic' } })
    outreach.lose('never')
    await save()
    outreach.lose(null)
    outreach.colleague('syphilis', { resultGivenInPerson: true })
    outreach.colleague('syphilis', { posttestCounselled: true })
    await save()
    expect(outreach.holds('hiv').referredTo).toBe('Demo clinic')
    expect(region().textContent).not.toMatch(/Not saved yet|cleared|Saving puts/)
    expect(within(region()).getByText(`${FOLLOW_UP_PART_SAVED} ${savedTogetherText()}`)).toBeTruthy()
  })

  it('nor that someone else recorded what was saved from here with no answer', async () => {
    const outreach = outreachHolding(row('hiv'), row('syphilis'))
    await openPerson()
    await waitFor(() => expect(within(region()).getAllByRole('group')).toHaveLength(2))
    const box = () => group('HIV rapid test').getByRole('textbox', { name: /Referred to/ })
    fireEvent.change(box(), { target: { value: 'Clinic A' } })
    outreach.lose('stored')
    await save()
    outreach.lose(null)
    outreach.colleague('syphilis', { resultGivenInPerson: true })
    fireEvent.change(box(), { target: { value: 'Clinic B' } })
    await save()
    expect(group('HIV rapid test').getByText(nowReferralText('Clinic A', 'Clinic B'))).toBeTruthy()
    expect(group('HIV rapid test').queryByText(/Someone/)).toBeNull()
    await save()
    expect(outreach.holds('hiv').referredTo).toBe('Clinic B')
  })

  it('says that what it sent may have been taken off, where a colleague cleared it after an answer was lost', async () => {
    const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
    await opened()
    refer('Wrong clinic')
    outreach.lose('stored')
    await save()
    outreach.colleague('syphilis', { referredTo: null })
    outreach.lose(null)
    await save()
    expect(outreach.holds('syphilis').referredTo).toBeNull()
    expect(nowReferralText('', 'Wrong clinic')).toBe('Health ID now has nothing for where they were referred. Someone may have cleared it. Save again only if yours is right.')
    expect(within(region()).getByText(nowReferralText('', 'Wrong clinic'))).toBeTruthy()
  })

  it.each([
    ['their registration is gone (404)', new HidApiError(404, 'x', { code: 'OUTREACH_REGISTRATION_NOT_FOUND' }), FOLLOW_UP_GONE, SENSITIVE_NOT_FOUND],
    ['their results are refused (403)', new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }), FOLLOW_UP_NOT_ALLOWED, SENSITIVE_NOT_OPENED],
  ])('never says that a follow-up wasn’t saved whose answer was lost, once %s', async (_why, refusal, title, words) => {
    const outreach = outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    outreach.lose('stored')
    await save()
    api.outreachSensitiveTests.mockRejectedValue(refusal)
    await save()
    expect(heading()).toBe(title)
    expect(outreach.holds('syphilis').posttestCounselled).toBe(true)
    expect(FOLLOW_UP_MAYBE_NOT_SAVED).toBe('This follow-up may not have been saved. Keep it on paper.')
    expect(screen.getByText(`${words} ${FOLLOW_UP_MAYBE_NOT_SAVED}`)).toBeTruthy()
    expect(document.body.textContent).not.toContain(FOLLOW_UP_NOT_SAVED)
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
    // One sent before it got no answer, so it isn't known.
    expect(screen.getByText(`${SENSITIVE_NOT_OPENED} ${FOLLOW_UP_MAYBE_NOT_SAVED}`)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Patient One|0800/)
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    expect(document.body.textContent).not.toMatch(/Patient (One|Two)/)
  })

  it('nor of a result that someone changed after it', async () => {
    const outreach = outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    outreach.lose('stored')
    await save()
    outreach.lose(null)
    outreach.colleague('syphilis', { result: 'invalid' })
    await save()
    // Theirs is shown, with the counselling this page had stored before it.
    expect(outreach.holds('syphilis')).toMatchObject({ result: 'invalid', posttestCounselled: true })
    expect(within(region()).getByText(resultChangedText(['Syphilis rapid test']))).toBeTruthy()
    expect(region().textContent).not.toMatch(/wasn’t saved/)
  })

  it('says plainly that it wasn’t saved when everything sent was refused', async () => {
    outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    api.outreachSensitiveTests.mockRejectedValue(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    await save()
    await waitFor(() => expect(heading()).toBe(FOLLOW_UP_NOT_ALLOWED))
    expect(screen.getByText(`${SENSITIVE_NOT_OPENED} ${FOLLOW_UP_NOT_SAVED} ${FOLLOW_UP_STAYS}`)).toBeTruthy()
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

  it.each([
    ['403', new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }), SENSITIVE_NOT_ALLOWED], ['400', new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }), SENSITIVE_INVALID],
  ])('refused with %s: says to keep it on paper, and that they stay on the list', async (_status, refusal, words) => {
    outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(refusal)
    await save()
    expect(within(region()).getByText(`${words} Keep it on paper. They stay on the “Follow-up needed” list.`)).toBeTruthy()
  })

  it.each([
    ['refused', new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }), `${SENSITIVE_INVALID} Keep it on paper.`],
    ['the group is paused', new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }), SENSITIVE_GROUP_PAUSED],
    ['the test is switched off', new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'syphilis' } }), testOffText('Syphilis rapid test')],
  ])('%s: says only to keep it on paper where nothing is left to record for them', async (_why, refusal, words) => {
    outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    tick('Result given to them in person')
    fireEvent.change(referral(), { target: { value: 'Demo clinic' } })
    await save()
    tick('Post-test counselling given')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(refusal)
    await save()
    expect(within(region()).getByText(words)).toBeTruthy()
    expect(region().textContent).not.toContain(FOLLOW_UP_STAYS)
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

  it('says to check the screen, and under a number what not to say on the phone', async () => {
    await openPerson()
    expect(FOLLOW_UP_SCREEN).toBe('Check that no one else can see your screen.')
    expect(FOLLOW_UP_CALL).toBe('If you call, don’t mention a test or a result: someone else may be listening. Ask to meet them, and give the result in person and in private.')
    expect(screen.getByText(FOLLOW_UP_SCREEN)).toBeTruthy()
    const number = screen.getByRole('link', { name: /0800/ })
    expect(number.compareDocumentPosition(screen.getByText(FOLLOW_UP_CALL)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('On this list since')).toBeTruthy()
    await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
    // Patient Two has no number.
    await press(person('Patient Two'))
    expect(screen.queryByText(FOLLOW_UP_CALL)).toBeNull()
  })

  it('says what to write and tick for someone who said no or can’t be reached', async () => {
    await opened()
    expect(FOLLOW_UP_REFERRED).toBe('The clinic or service. If they said no, were treated here or already have a clinic, write that.')
    expect(FOLLOW_UP_TICKS).toBe('Tick only what has been done. If you can’t reach them, or they don’t want to hear it, leave it empty so they stay on this list, and tell your clinical lead.')
    const describedBy = (field: HTMLElement) => field.getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)?.textContent)
    expect(describedBy(referral())).toEqual([FOLLOW_UP_REFERRED])
    expect(describedBy(boxed('Result given to them in person'))).toEqual([FOLLOW_UP_TICKS])
    expect(describedBy(boxed('Post-test counselling given'))).toEqual([FOLLOW_UP_TICKS])
  })

  it.each([[1, FOLLOW_UP_GIVEN_CHILD], [17, FOLLOW_UP_GIVEN_CHILD], [18, FOLLOW_UP_GIVEN], [null, FOLLOW_UP_GIVEN]])('aged %s: names who is given the result', async (ageYears, label) => {
    expect([FOLLOW_UP_GIVEN, FOLLOW_UP_GIVEN_CHILD]).toEqual(['Result given to them in person', 'Result given in person (for a young child: to their parent or legal guardian)'])
    api.outreachFollowUps.mockResolvedValue({ items: [{ ...waitingOne, ageYears }], total: 1 })
    await opened()
    expect(boxed(label).checked).toBe(false)
    expect(within(region()).getAllByRole('checkbox')).toHaveLength(2)
  })

  it.each([[17, true], [18, false], [null, false]])('aged %s: says to follow the safeguarding policy first, with who agreed for them', async (ageYears, said) => {
    api.outreachFollowUps.mockResolvedValue({ items: [{ ...waitingOne, ageYears }], total: 1 })
    api.outreachSensitiveTests.mockResolvedValue(held(1, [row('hiv'), row('syphilis', { guardianName: ' Demo  Guardian ' }), row('hepatitis_c', { consentMethod: 'self', guardianName: null })]))
    await openPerson()
    await waitFor(() => expect(within(region()).getAllByRole('group').length).toBeGreaterThan(1))
    expect(FOLLOW_UP_UNDER_18).toBe('They are under 18. Follow your facility’s safeguarding policy before anyone is told.')
    expect(screen.queryByText(FOLLOW_UP_UNDER_18) !== null).toBe(said)
    expect(screen.queryAllByText(agreedByText('Demo Guardian'))).toHaveLength(said ? 1 : 0)
    // Said once, not beside each result too.
    expect(document.body.textContent!.split(/safeguarding policy/).length - 1).toBe(said ? 1 : 0)
  })

  it('says it before their results are read too, and with no name where none was saved', async () => {
    api.outreachFollowUps.mockResolvedValue({ items: [{ ...waitingOne, ageYears: 15 }], total: 1 })
    api.outreachSensitiveTests.mockRejectedValueOnce(NO_SIGNAL).mockResolvedValue(held(1, [row('syphilis', { consentMethod: 'self', guardianName: null })]))
    await openPerson()
    await within(region()).findByText(FOLLOW_UP_NEEDS_SIGNAL)
    expect(screen.getByText(FOLLOW_UP_UNDER_18)).toBeTruthy()
    await press(within(region()).getByRole('button', { name: 'Try again' }))
    expect(screen.getByText(FOLLOW_UP_UNDER_18)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Who agreed/)
  })

  it('says to correct a wrong result only where it can be corrected, and never because a later test differed', async () => {
    await opened()
    expect(within(region()).getByText(FOLLOW_UP_WRONG_RESULT)).toBeTruthy()
    expect(FOLLOW_UP_WRONG_RESULT).toMatch(/typed wrong.*Don’t change it because a later test differed/)
  })
  it.each([
    ['this membership can’t record results', () => { session.permissions = [...REGISTRATIONS, READ] }],
    ['it can’t open registrations', () => { session.permissions = ['outreach.campaign.read', READ, WRITE] }],
    ['the test is switched off here', () => { api.outreachSensitiveTests.mockResolvedValue(held(1, [row('syphilis')], ['hbsag'])) }],
    ['the campaign has ended', () => { api.outreachCampaigns.mockResolvedValue([{ ...CAMPAIGNS[0]!, status: 'closed' }, CAMPAIGNS[1]!]) }],
  ])('and not where %s', async (_why, arrange) => {
    arrange()
    renderDept(<Outreach />)
    await waitFor(() => expect(way()).toBeTruthy())
    await waitFor(() => expect(api.outreachCampaigns).toHaveBeenCalled())
    await press(way())
    await press(person('Patient One'))
    await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    expect(within(region()).queryByText(FOLLOW_UP_WRONG_RESULT)).toBeNull()
  })

  it('puts what a save came to right above the button pressed and gives it focus; pressed again, says it is saved already', async () => {
    outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    await save()
    const button = () => within(region()).getByRole('button', { name: 'Save follow-up' })
    const area = document.activeElement as HTMLElement
    expect(area.textContent).toContain(FOLLOW_UP_PART_SAVED)
    expect(area.compareDocumentPosition(button()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(boxed('Post-test counselling given').compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(area).getByRole('status').textContent).toContain(FOLLOW_UP_PART_SAVED)
    // Nothing new: said, not as a mistake, and nothing is sent.
    await save()
    expect(within(region()).getByText(FOLLOW_UP_ALREADY)).toBeTruthy()
    expect(within(region()).queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(area)
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    // A mistake is said there too.
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    tick('Result given to them in person')
    await save()
    expect(within(document.activeElement as HTMLElement).getByRole('alert').textContent).not.toBe('')
  })

  it.each([
    ['takes too long', new HidApiError(408, 'x', { code: 'REQUEST_TIMEOUT' }), FOLLOW_UP_READ_SLOW, FOLLOW_UP_SLOW],
    ['has no signal', NO_SIGNAL, FOLLOW_UP_NEEDS_SIGNAL, FOLLOW_UP_NOT_SENT],
    ['finds Health ID down', new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }), FOLLOW_UP_UNAVAILABLE, FOLLOW_UP_DOWN],
  ])('says which it was when a read or a save %s, and keeps what is typed', async (_why, caught, reading, saving) => {
    api.outreachSensitiveTests.mockRejectedValueOnce(caught)
    await openPerson()
    expect(await within(region()).findByText(reading)).toBeTruthy()
    await press(within(region()).getByRole('button', { name: 'Try again' }))
    refer('Demo clinic')
    api.saveOutreachSensitiveTests.mockRejectedValue(caught)
    await save()
    expect(within(region()).getByText(saving)).toBeTruthy()
    expect(referral().value).toBe('Demo clinic')
    expect(unsavedSensitiveTests.current).toBe(true)
  })

  it('says that nothing was saved when their registration is gone while saving', async () => {
    outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(404, 'x', { code: 'OUTREACH_REGISTRATION_NOT_FOUND' }))
    await save()
    expect(heading()).toBe(FOLLOW_UP_GONE)
    expect(screen.getByText(`${SENSITIVE_NOT_FOUND} ${FOLLOW_UP_NOT_SAVED}`)).toBeTruthy()
  })

  it('never says that a save whose answer was lost has failed, nor sends it twice', async () => {
    const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, referredTo: 'Demo clinic' }))
    await opened()
    tick('Post-test counselling given')
    // Stored, and only its answer lost: what Health ID holds is read at once.
    const send = api.saveOutreachSensitiveTests.getMockImplementation()!
    api.saveOutreachSensitiveTests.mockImplementationOnce(async (...values: unknown[]) => { await send(...values); throw NO_SIGNAL })
    await save()
    expect(within(region()).getByText(FOLLOW_UP_DONE)).toBeTruthy()
    expect(within(region()).queryByRole('alert')).toBeNull()
    expect([outreach.version(), api.saveOutreachSensitiveTests.mock.calls.length, unsavedSensitiveTests.current]).toEqual([2, 1, false])
  })

  it('lets a tap on their number leave the page for the call without asking, and asks again after it', async () => {
    outreachHolding(row('syphilis'))
    await opened()
    tick('Post-test counselling given')
    let now = 5_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const closing = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented }
    expect(closing()).toBe(true)
    const number = screen.getByRole('link', { name: /0800/ })
    number.addEventListener('click', event => event.preventDefault())
    await press(number)
    expect(closing()).toBe(false)
    now += 60_000
    expect(closing()).toBe(true)
  })

  it('writes nothing of it to the phone and puts nothing of it in error reports, saved or not', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const openDb = globalThis.indexedDB ? vi.spyOn(globalThis.indexedDB, 'open') : null
    const reports = listenForReports()
    const store = memorySensitiveStore()
    setOutreachSensitiveStore(store)
    const outreach = outreachHolding(row('syphilis'))
    await opened()
    refer('Demo clinic')
    outreach.lose('never')
    await save()
    outreach.lose(null)
    await save()
    expect(outreach.holds('syphilis').referredTo).toBe('Demo clinic')
    const stored = [...setItem.mock.calls.map(call => call.join(' ')), JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), JSON.stringify(window.history.state)].join('\n')
    expect(stored).not.toMatch(/Patient One|c0a5e000|follow-?up|syphilis|Demo clinic/i)
    expect(await store.list()).toEqual([])
    expect(openDb?.mock.calls ?? []).toEqual([])
    expect(reports.sent()).not.toMatch(/Patient One|c0a5e000|syphilis|Demo clinic/i)
    reports.stop()
  })

  describe('once their campaign has ended', () => {
    const ended = () => api.outreachCampaigns.mockResolvedValue([{ ...CAMPAIGNS[0]!, status: 'closed' }, CAMPAIGNS[1]!])
    it('takes what is still missing, and leaves what is recorded as it is', async () => {
      ended()
      const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
      await opened()
      expect(within(region()).getByText(CAMPAIGN_ENDED_READ_ONLY)).toBeTruthy()
      expect([boxed('Post-test counselling given').disabled, boxed('Result given to them in person').disabled]).toEqual([true, false])
      tick('Result given to them in person')
      refer('Demo clinic')
      await save()
      expect(outreach.holds('syphilis')).toMatchObject({ resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Demo clinic' })
      expect(within(region()).getByText(FOLLOW_UP_DONE)).toBeTruthy()
      // Emptied, it is left as it was recorded, and said so in the words the health checks use.
      refer('')
      await save()
      expect(outreach.holds('syphilis').referredTo).toBe('Demo clinic')
      expect(within(region()).getByText(CAMPAIGN_ENDED_REFUSED_PAGE)).toBeTruthy()
      expect(referral().value).toBe('Demo clinic')
    })
    it('learns it from Health ID’s refusal, which names the test and the field, and puts back what was recorded', async () => {
      const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
      await opened()
      tick('Post-test counselling given')
      tick('Result given to them in person')
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_ENDED', details: { test: 'syphilis', field: 'posttestCounselled' } }))
      await save()
      expect(within(region()).getByText(CAMPAIGN_ENDED_REFUSED_PAGE)).toBeTruthy()
      // What was missing went; the tick stays as recorded, and can't be taken back any more.
      expect(outreach.holds('syphilis')).toMatchObject({ resultGivenInPerson: true, posttestCounselled: true })
      expect([boxed('Post-test counselling given').checked, boxed('Post-test counselling given').disabled]).toEqual([true, true])
      expect(within(region()).getByText(CAMPAIGN_ENDED_READ_ONLY)).toBeTruthy()
    })
    it('lets a campaign manager still correct it', async () => {
      ended()
      session.permissions = [...REGISTRATIONS, READ, WRITE, 'outreach.campaign.write']
      const outreach = outreachHolding(row('syphilis', { posttestCounselled: true }))
      await opened()
      expect(within(region()).queryByText(CAMPAIGN_ENDED_READ_ONLY)).toBeNull()
      tick('Post-test counselling given')
      await save()
      expect(outreach.holds('syphilis').posttestCounselled).toBe(false)
    })
  })

  describe('someone who is pregnant, once her pregnancy’s own follow-up is recorded', () => {
    const PREGNANT = row('pregnancy', { result: 'positive', ...DONE })
    const words = (test: string) => [...within(region()).getByRole('group', { name: test }).querySelectorAll('p')].map(line => line.textContent)
    const openWith = async (...tests: ReturnType<typeof row>[]) => {
      api.outreachSensitiveTests.mockResolvedValue(held(1, tests))
      await openPerson()
      await waitFor(() => expect(within(region()).getAllByRole('group').length).toBeGreaterThan(0))
    }
    it('is said to be, beside a reactive HIV or hepatitis B test, before anything else', async () => {
      await openWith(row('hiv'), row('hbsag'), PREGNANT)
      expect(FOLLOW_UP_HIV_PREGNANT).toBe('She is pregnant: refer her today to antenatal care, where the HIV test is confirmed and treatment can start.')
      expect(FOLLOW_UP_HBSAG_PREGNANT).toBe('She is pregnant: refer her to antenatal care, and tell them about this test, so that her baby can be vaccinated within 24 hours of birth.')
      const [hiv, hepatitis] = [words('HIV rapid test'), words('Hepatitis B rapid test (HBsAg)')]
      expect(hiv.indexOf(FOLLOW_UP_HIV_PREGNANT)).toBeGreaterThan(-1)
      expect(hiv.indexOf(FOLLOW_UP_HIV_PREGNANT)).toBeLessThan(hiv.indexOf(SENSITIVE_HINTS.confirm))
      expect(hepatitis.indexOf(FOLLOW_UP_HBSAG_PREGNANT)).toBeGreaterThan(-1)
      expect(hepatitis.indexOf(FOLLOW_UP_HBSAG_PREGNANT)).toBeLessThan(hepatitis.indexOf(SENSITIVE_HINTS.confirm))
    })
    it('and not without a positive pregnancy test', async () => {
      await openWith(row('hiv'), row('hbsag'), row('pregnancy', { result: 'negative', ...DONE }))
      expect(region().textContent).not.toMatch(/She is pregnant/)
    })
  })

  describe('what needs care today', () => {
    const order = () => within(region()).getAllByRole('group').map(group => group.getAttribute('aria-label') ?? document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent)
    it.each([
      ['a pregnant woman’s syphilis and HIV', [row('hbsag'), row('anti_hcv'), row('hiv'), row('syphilis'), row('pregnancy', { result: 'positive', ...DONE })], [/^HIV/, /^Syphilis/, /^Hepatitis B/, /^Hepatitis C/]],
      ['a recent hepatitis A infection', [row('hbsag'), row('hiv'), row('anti_hav_igm')], [/^Hepatitis A/, /^HIV/, /^Hepatitis B/]],
      ['syphilis where she may be pregnant, after what is certain', [row('hiv'), row('syphilis')], [/^Syphilis/, /^HIV/]],
    ])('comes first on their page: %s', async (_what, tests, names) => {
      api.outreachSensitiveTests.mockResolvedValue(held(1, tests))
      await openPerson()
      await waitFor(() => expect(within(region()).getAllByRole('group')).toHaveLength(names.length))
      expect(order()).toEqual(names.map(name => expect.stringMatching(name)))
    })
    it('and the list says under its first line to look at the newest ones too', async () => {
      await openList()
      expect(FOLLOW_UPS_TODAY).toBe('Some people need care the same day. Look at the newest ones too: they are at the end.')
      const line = screen.getByText(FOLLOW_UPS_TODAY)
      expect(line.nextElementSibling!.textContent).toContain(FOLLOW_UPS_SCOPE)
    })
  })

  it('says how partners are told of a syphilis result', async () => {
    await opened()
    expect(FOLLOW_UP_PARTNERS).toBe('Ask them to tell their partners, or to agree how the partners will be told, so that they can be tested and treated.')
    expect(within(region()).getByText(FOLLOW_UP_PARTNERS)).toBeTruthy()
    expect(region().textContent).not.toContain(SENSITIVE_HINTS.syphilisReactive)
  })

  describe('a tick taken back after a save with no answer that hasn’t arrived', () => {
    const takenBack = async () => {
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true }))
      await opened()
      tick('Post-test counselling given')
      const arrive = outreach.late()
      await save()
      expect(within(region()).getByText(FOLLOW_UP_NOT_SENT)).toBeTruthy()
      tick('Post-test counselling given')
      await save()
      return { outreach, arrive }
    }
    it('is told that it may still arrive, and asked before the page is left', async () => {
      const { outreach, arrive } = await takenBack()
      expect(FOLLOW_UP_LATE).toBe('An earlier save had no answer and may still arrive. Open this person again in a few minutes and check what is recorded.')
      expect(outreach.holds('syphilis').posttestCounselled).toBeNull()
      expect(within(region()).getByText(FOLLOW_UP_LATE)).toBeTruthy()
      expect(unsavedSensitiveTests.current).toBe(true)
      // It arrives: the next save shows what is there, and the one after takes it back.
      await act(async () => { arrive() })
      expect(outreach.holds('syphilis').posttestCounselled).toBe(true)
      await save()
      expect(within(region()).getByText(nowTickText(true))).toBeTruthy()
      await save()
      expect(outreach.holds('syphilis').posttestCounselled).toBe(false)
      expect(region().textContent).not.toContain(FOLLOW_UP_LATE)
      expect(unsavedSensitiveTests.current).toBe(false)
    })
    it('and no more once somebody has saved since: it is refused then', async () => {
      const { outreach, arrive } = await takenBack()
      outreach.colleague('syphilis', { testerName: 'Demo Tester Two' })
      await save()
      await act(async () => { arrive() })
      expect(outreach.holds('syphilis').posttestCounselled).toBeNull()
      expect(region().textContent).not.toContain(FOLLOW_UP_LATE)
      expect(unsavedSensitiveTests.current).toBe(false)
    })
  })

  describe('where the page can’t know who wrote what is there', () => {
    const NEUTRAL = 'Health ID now has: Clinic Theirs. Saving puts yours in its place.'
    /** Typed here, while another referral is saved for the same result. */
    const meet = async (outreach: ReturnType<typeof outreachHolding>) => {
      refer('Demo clinic')
      outreach.colleague('syphilis', { referredTo: 'Clinic Theirs' })
      await save()
    }
    const neutral = () => {
      expect(within(region()).getByText(NEUTRAL)).toBeTruthy()
      expect(region().textContent).not.toMatch(/Someone else|at the same time/)
    }
    it('says someone else did where it does know', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      await meet(outreach)
      expect(within(region()).getByText(theirReferralText('Clinic Theirs', 'Demo clinic'))).toBeTruthy()
    })
    it('the site was opened only minutes ago: what was sent before that may arrive yet', async () => {
      vi.mocked(sinceOpening.ms).mockReturnValue(OWN_AFTER_OPENING_MS - 1)
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      await meet(outreach)
      neutral()
    })
    it('leaves it there when the box is emptied after that, and clears it only when it is emptied once more', async () => {
      vi.mocked(sinceOpening.ms).mockReturnValue(60_000)
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, posttestCounselled: true }))
      await opened()
      await meet(outreach)
      neutral()
      refer('')
      expect(within(region()).getByText('Health ID now has: Clinic Theirs. If you leave this empty, it stays.')).toBeTruthy()
      const sent = api.saveOutreachSensitiveTests.mock.calls.length
      await save()
      expect(outreach.holds('syphilis').referredTo).toBe('Clinic Theirs')
      expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(sent)
      expect(referral().value).toBe('Clinic Theirs')
      expect(within(region()).getByText(referralStaysText('Clinic Theirs'))).toBeTruthy()
      expect(unsavedSensitiveTests.current).toBe(false)
      refer('')
      await save()
      expect(outreach.holds('syphilis').referredTo).toBeNull()
    })
    it('leaves a newer one there when only the old one was emptied, at the first save and at the next', async () => {
      vi.mocked(sinceOpening.ms).mockReturnValue(60_000)
      const outreach = outreachHolding(row('syphilis', { resultGivenInPerson: true, posttestCounselled: true, referredTo: 'Clinic Old' }))
      await opened()
      refer('')
      outreach.colleague('syphilis', { referredTo: 'Clinic Theirs' })
      await save()
      expect(outreach.holds('syphilis').referredTo).toBe('Clinic Theirs')
      expect(referral().value).toBe('Clinic Theirs')
      expect(within(region()).getByText(referralStaysText('Clinic Theirs'))).toBeTruthy()
      expect(region().textContent).not.toMatch(/Someone else|Saving clears it/)
      await save()
      expect(outreach.holds('syphilis').referredTo).toBe('Clinic Theirs')
    })
    it.each([['someone else saved, where it does know', 60 * 60_000, true], ['nothing of anyone else, where it doesn’t', OWN_AFTER_OPENING_MS - 1, false]])('says beside what was saved: %s', async (_what, since, said) => {
      vi.mocked(sinceOpening.ms).mockReturnValue(since)
      const outreach = outreachHolding(row('syphilis'), row('hiv'))
      await openPerson()
      const syphilis = within(await waitFor(() => within(region()).getByRole('group', { name: 'Syphilis rapid test' })))
      act(() => { fireEvent.click(syphilis.getByRole('checkbox', { name: 'Post-test counselling given' })) })
      outreach.colleague('hiv', { referredTo: 'Clinic Theirs' })
      await save()
      expect(outreach.holds('syphilis').posttestCounselled).toBe(true)
      expect(/Someone else/.test(region().textContent ?? '')).toBe(said)
    })
    it('the person was opened again while a save with no answer was on its way', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      refer('Clinic Theirs')
      const arrive = outreach.late()
      await save()
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
      await press(person('Patient One'))
      await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
      refer('Demo clinic')
      await act(async () => { arrive() })
      await save()
      neutral()
      // Settled by then: from here on it is someone else again.
      await save()
      outreach.colleague('syphilis', { referredTo: 'Clinic Newer' })
      refer('Clinic Mine')
      await save()
      expect(within(region()).getByText(theirReferralText('Clinic Newer', 'Clinic Mine'))).toBeTruthy()
    })
    /** Left while it isn't saved, and opened again. */
    const openAgain = async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      await press(screen.getAllByRole('button', { name: 'Back to Follow-up needed' })[0]!)
      await press(person('Patient One'))
      await waitFor(() => expect(within(region()).getByRole('group', { name: 'Syphilis rapid test' })).toBeTruthy())
    }
    it('the person was opened again while a save wasn’t answered yet', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      refer('Clinic Theirs')
      const arrive = outreach.slow()
      await save()
      await openAgain()
      refer('Demo clinic')
      await act(async () => { arrive() })
      await save()
      neutral()
    })
    it('but not after a save that was refused: nothing of it is on its way', async () => {
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      refer('Clinic Mine')
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
      await save()
      await openAgain()
      await meet(outreach)
      expect(within(region()).getByText(theirReferralText('Clinic Theirs', 'Demo clinic'))).toBeTruthy()
    })
    it('this phone keeps results that the page’s own list doesn’t have, as its storage couldn’t be opened at first', async () => {
      vi.stubGlobal('location', { ...window.location, hostname: 'outreach.healthidentitydirectory.com', pathname: window.location.pathname, search: window.location.search })
      const phone = fakeIndexedDb('entryId')
      phone.rows.set('entry-1', { entryId: 'entry-1', accountId: 'staff-demo-1', facilityId: GROUP_ID, target: { caseId: ONE }, tests: [sensitiveInputOf(row('hiv') as never)], idempotencyKey: 'key-1',
        baseVersion: 1, base: { hiv: null }, attempted: false, savedAt: '2026-12-31T09:00:00.000Z', keptAt: '2026-12-31T09:00:00.000Z', state: 'waiting' })
      vi.stubGlobal('indexedDB', phone.factory)
      setOutreachSensitiveStore(memorySensitiveStore())
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      await meet(outreach)
      neutral()
      expect(region().textContent).not.toMatch(/not kept on this device/)
      vi.unstubAllGlobals()
    })
    it('they were saved in another tab meanwhile', async () => {
      const heard: ((event: { data: unknown }) => void)[] = []
      const told: unknown[] = []
      vi.stubGlobal('BroadcastChannel', class {
        set onmessage(listener: (event: { data: unknown }) => void) { heard.push(listener) }
        postMessage(data: unknown) { told.push(data) }
        close() { heard.length = 0 }
      })
      const outreach = outreachHolding(row('syphilis'))
      await opened()
      for (const listener of heard) listener({ data: TWO })
      refer('Demo clinic')
      outreach.colleague('syphilis', { referredTo: 'Clinic Other' })
      await save()
      expect(within(region()).getByText(theirReferralText('Clinic Other', 'Demo clinic'))).toBeTruthy()
      for (const listener of heard) listener({ data: ONE })
      outreach.colleague('syphilis', { referredTo: 'Clinic Theirs' })
      await save()
      neutral()
      // Only whom it was for is said to the other tabs.
      expect(new Set(told)).toEqual(new Set([ONE]))
      vi.unstubAllGlobals()
    })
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
})

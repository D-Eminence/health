import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import type * as ProductHostname from '../../../../productHostname'
import { renderDept } from '../harness'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { claimSend, memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore, type OutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { HOSPITAL_KEEP_OPEN, HOSPITAL_OPENS_OFFLINE } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { OUTREACH_SNAPSHOT_KEY, outreachSnapshotOf, readOutreachSnapshot, saveOutreachSnapshot } from '../../../../ehr-blue/departments/outreach/offlineStart'

/*
 * Outreach with no signal: the Outreach page of an outreach group, open with a confirmed session on Health ID Outreach's
 * own site, keeps the few facts "No signal" mode opens from (offlineStart.ts): the volunteer, the group, and the
 * campaigns they are a member of. On the hospital EHR's site (owner, 14 December 2026), so does a hospital outreach team
 * member who may register people there, and the page then starts the offline app shell itself. Anyone else, or any
 * other site, keeps none. Fictional data only.
 */
const where = vi.hoisted(() => ({ site: 'outreach' as 'outreach' | 'ehr' | null, roles: ['outreach_volunteer'] as string[],
  permissions: ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write'] }))
vi.mock('../../../../productHostname', async importOriginal => {
  const actual = await importOriginal<typeof ProductHostname>()
  return { ...actual, offlineShellSite: () => where.site, offlineShellHere: () => where.site !== null, offlineShellAtStart: () => where.site === 'outreach' }
})
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(where.permissions, { id: 'group-1', name: 'Ilorin Health Volunteers', roles: where.roles })),
  }
})
const shell = vi.hoisted(() => ({ startOutreachShell: vi.fn(async (): Promise<boolean> => true), keepOpenedApp: vi.fn(async () => undefined), somethingWaits: vi.fn(async () => undefined) }))
vi.mock('../../../../outreachShell', () => shell)
const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), outreachScreening: vi.fn(),
  createOutreachCase: vi.fn(), outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(), outreachInvitations: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const MEMBER = { id: 'c-member', name: 'Ilorin health day', status: 'active', services: ['registration'], startsAt: '2026-11-14T07:00:00.000Z',
  endsAt: '2099-11-14T18:00:00.000Z', rowVersion: 1 }
const NOT_MEMBER = { ...MEMBER, id: 'c-other', name: 'Another group day' }

beforeEach(() => {
  // What Outreach serves is remembered for the session (outreachServed.ts): each test starts knowing nothing.
  forgetOutreachServed()
  // The last test's page is unmounted only after its own afterEach cleared storage: a save it made in between goes too.
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  where.site = 'outreach'
  where.roles = ['outreach_volunteer']
  where.permissions = ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write']
  setOutreachQueueStore(memoryQueueStore())
  api.outreachCasesPage.mockResolvedValue({ items: [], nextCursor: null })
  api.outreachCases.mockResolvedValue([])
  api.outreachScreening.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'API_ROUTE_NOT_FOUND' }))
  api.outreachCampaigns.mockResolvedValue([MEMBER, NOT_MEMBER])
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockImplementation(async (_facility: string, campaignId: string) => campaignId === MEMBER.id
    ? [{ id: 'm-1', campaignId, membershipId: 'membership-demo-1', role: 'enumerator', createdAt: '2026-11-01T00:00:00.000Z' }] : [])
  api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'enumerator', people: [] })
})
afterEach(() => {
  setOutreachQueueStore(null)
  sessionStorage.clear()
  localStorage.clear()
})

describe('the facts "No signal" mode opens from', () => {
  it('are kept at an outreach group on Outreach\'s site: the volunteer, the group and their campaigns, with dates', async () => {
    renderDept(<Outreach />)
    await screen.findByRole('heading', { level: 1, name: 'Outreach' })
    await waitFor(() => expect(readOutreachSnapshot()?.campaigns.map(campaign => campaign.id)).toEqual(['c-member']))
    expect(readOutreachSnapshot()).toMatchObject({ actorId: 'staff-demo-1', displayName: 'Demo Scientist', facilityId: 'group-1',
      facilityName: 'Ilorin Health Volunteers', campaigns: [{ id: 'c-member', name: 'Ilorin health day', startsAt: MEMBER.startsAt, endsAt: MEMBER.endsAt }] })
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).not.toMatch(/@|token/i)
  })

  // Kept an hour ago, from a visit whose members reads all answered: this volunteer is in the "Ilorin health day" campaign.
  const keptEarlier = () => {
    const earlier = Date.now() - 60 * 60 * 1000
    saveOutreachSnapshot(outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Scientist', facilityId: 'group-1',
      facilityName: 'Ilorin Health Volunteers', healthChecksServed: false, campaigns: [MEMBER], now: earlier }))
    return earlier
  }

  it.each([
    ['still on its way (weak signal)', () => new Promise(() => undefined)],
    ['with no signal', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['refused', () => Promise.reject(new HidApiError(503, 'Unavailable', { code: 'UNAVAILABLE' }))],
  ])('keep the campaigns kept before while a campaign\'s members read is %s, and start their 24 hours again', async (_name, answer) => {
    const earlier = keptEarlier()
    api.outreachCampaignMembers.mockImplementation(answer)
    renderDept(<Outreach />)
    await screen.findByRole('heading', { level: 1, name: 'Outreach' })
    await waitFor(() => expect(readOutreachSnapshot()!.savedAt).toBeGreaterThan(earlier))
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(2))
    expect(readOutreachSnapshot()).toMatchObject({ actorId: 'staff-demo-1', facilityId: 'group-1', campaigns: [{ id: 'c-member', name: 'Ilorin health day' }] })
    expect(readOutreachSnapshot()?.campaignsUnread).toBeUndefined()
  })

  it('with one campaign\'s members read answered and another\'s not: what was answered counts, and the rest keeps what was kept before', async () => {
    const earlier = keptEarlier()
    // Another campaign's read answers that the volunteer is in it; their own earlier campaign's read never answers.
    api.outreachCampaignMembers.mockImplementation((_facility: string, campaignId: string) => campaignId === NOT_MEMBER.id
      ? Promise.resolve([{ id: 'm-1', campaignId: NOT_MEMBER.id, membershipId: 'membership-demo-1', role: 'enumerator', createdAt: '2026-11-13T08:00:00.000Z' }])
      : new Promise(() => undefined))
    renderDept(<Outreach />)
    await screen.findByRole('heading', { level: 1, name: 'Outreach' })
    await waitFor(() => expect(readOutreachSnapshot()!.savedAt).toBeGreaterThan(earlier))
    await waitFor(() => expect(readOutreachSnapshot()?.campaigns.map(campaign => campaign.id).sort()).toEqual(['c-member', 'c-other']))
    expect(readOutreachSnapshot()?.campaignsUnread).toBeUndefined()
  })

  it('with the volunteer\'s own campaign answering they left it and another not answered: the one they left is not kept', async () => {
    const earlier = keptEarlier()
    api.outreachCampaignMembers.mockImplementation((_facility: string, campaignId: string) => campaignId === MEMBER.id ? Promise.resolve([]) : new Promise(() => undefined))
    renderDept(<Outreach />)
    await screen.findByRole('heading', { level: 1, name: 'Outreach' })
    await waitFor(() => expect(readOutreachSnapshot()!.savedAt).toBeGreaterThan(earlier))
    await waitFor(() => expect(readOutreachSnapshot()).toMatchObject({ campaigns: [], campaignsUnread: true }))
  })

  it('with no earlier copy and a members read that failed, say the campaigns are not known, not that there are none', async () => {
    api.outreachCampaignMembers.mockRejectedValue(new TypeError('Failed to fetch'))
    renderDept(<Outreach />)
    await screen.findByRole('heading', { level: 1, name: 'Outreach' })
    await waitFor(() => expect(readOutreachSnapshot()).toMatchObject({ facilityId: 'group-1', campaigns: [], campaignsUnread: true }))
  })

  it('are not kept on any other site', async () => {
    where.site = null
    renderDept(<Outreach />)
    await screen.findByText('Ilorin health day')
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(sessionStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  it('are not kept for a hospital\'s outreach team on Outreach\'s own site', async () => {
    where.roles = ['nurse']
    renderDept(<Outreach />)
    await screen.findByText('Ilorin health day')
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  it('on Outreach\'s own site, leave the offline app shell as the page started it: only the files loaded are named to it', async () => {
    renderDept(<Outreach />)
    await waitFor(() => expect(shell.keepOpenedApp).toHaveBeenCalled())
    expect(shell.startOutreachShell).not.toHaveBeenCalled()
  })
})

describe('the facts on the hospital EHR\'s site', () => {
  beforeEach(() => {
    where.site = 'ehr'
    where.roles = ['nurse']
  })

  it('are kept for a hospital outreach team member who may register people, and the page starts the offline app shell', async () => {
    renderDept(<Outreach />)
    await screen.findByRole('heading', { level: 1, name: 'Outreach' })
    await waitFor(() => expect(readOutreachSnapshot()?.campaigns.map(campaign => campaign.id)).toEqual(['c-member']))
    expect(readOutreachSnapshot()).toMatchObject({ actorId: 'staff-demo-1', displayName: 'Demo Scientist', facilityId: 'group-1',
      facilityName: 'Ilorin Health Volunteers', campaigns: [{ id: 'c-member', name: 'Ilorin health day' }] })
    const kept = localStorage.getItem(OUTREACH_SNAPSHOT_KEY)!
    expect(kept).not.toMatch(/@|token|permission|outreach\.registration|nurse/i)
    expect(Object.keys(JSON.parse(kept) as object).sort()).toEqual(['actorId', 'campaigns', 'displayName', 'facilityId', 'facilityName',
      'healthChecksServed', 'savedAt', 'version'])
    // Opened perhaps long ago: that it starts this only now is said with it.
    await waitFor(() => expect(shell.startOutreachShell).toHaveBeenCalledWith(true))
    // Once it runs, it hears that Outreach has opened: this release is then the one opened with no signal.
    await waitFor(() => expect(shell.keepOpenedApp).toHaveBeenCalled())
    expect(sessionStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  it('are not kept for a hospital membership that only reads registrations, and the shell is not started', async () => {
    where.permissions = ['outreach.campaign.read', 'outreach.registration.read']
    renderDept(<Outreach />)
    await screen.findByText('Ilorin health day')
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(shell.startOutreachShell).not.toHaveBeenCalled()
  })

  it('are not kept for an outreach group\'s membership (its own site keeps them)', async () => {
    where.roles = ['outreach_volunteer']
    renderDept(<Outreach />)
    await screen.findByText('Ilorin health day')
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(shell.startOutreachShell).not.toHaveBeenCalled()
  })
})

/*
 * What a hospital outreach team's "Saved on this device" says about opening the EHR with no signal (review nit): the
 * 24-hour start is promised only once this member's facts are kept on this browser and the offline app shell runs.
 * Otherwise it says, as before, that the EHR can't be opened again with no signal.
 */
describe('"Saved on this device" on the hospital EHR\'s site', () => {
  let queue: OutreachQueueStore
  beforeEach(async () => {
    where.site = 'ehr'
    where.roles = ['nurse']
    queue = { ...memoryQueueStore(), durable: true }
    setOutreachQueueStore(queue)
    setOutreachChecksStore({ ...memoryChecksStore(), durable: true })
    // Still no connection for it: it stays on the device while the page is open.
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    await queue.put({ localCommandId: 'cmd-1', temporaryPatientId: 'tmp_1', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41 }, savedAt: new Date().toISOString(), state: 'waiting' })
  })
  afterEach(() => {
    setOutreachChecksStore(null)
    shell.startOutreachShell.mockResolvedValue(true)
  })

  it('says the EHR opens Outreach with no signal once the facts are kept and the offline app shell runs', async () => {
    renderDept(<Outreach />)
    await waitFor(() => expect(shell.startOutreachShell).toHaveBeenCalled())
    const panel = await screen.findByRole('region', { name: 'Saved on this device' })
    await waitFor(() => expect(panel.textContent).toContain(HOSPITAL_OPENS_OFFLINE))
    expect(panel.textContent).not.toContain(HOSPITAL_KEEP_OPEN)
  })

  it('that something waits is told to the worker there too only once this page has been sending nothing for two seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    const told = () => (shell.keepOpenedApp.mock.calls as unknown[][]).filter(([nothingWaits]) => nothingWaits !== undefined)
    let release: Awaited<ReturnType<typeof claimSend>> = null
    try {
      release = await claimSend('cmd-form')
      renderDept(<Outreach />)
      await waitFor(() => expect(shell.keepOpenedApp).toHaveBeenCalled())
      await wait(10_000)
      expect(told()).toEqual([])
      await act(async () => { release!() })
      await wait(1_900)
      expect(told()).toEqual([])
      await wait(200)
      expect(told()).toEqual([[false, false]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('says it can\'t open again with no signal where the offline app shell does not run (no worker in this browser)', async () => {
    shell.startOutreachShell.mockResolvedValue(false)
    renderDept(<Outreach />)
    await waitFor(() => expect(shell.startOutreachShell).toHaveBeenCalled())
    await waitFor(() => expect(readOutreachSnapshot()).not.toBeNull())
    const panel = await screen.findByRole('region', { name: 'Saved on this device' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(panel.textContent).toContain(HOSPITAL_KEEP_OPEN)
    expect(panel.textContent).not.toContain(HOSPITAL_OPENS_OFFLINE)
  })

  it('says it can\'t open again with no signal for a member who may register people but not read campaigns (no facts kept)', async () => {
    where.permissions = ['outreach.registration.read', 'outreach.registration.write']
    renderDept(<Outreach />)
    const panel = await screen.findByRole('region', { name: 'Saved on this device' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(shell.startOutreachShell).not.toHaveBeenCalled()
    expect(panel.textContent).toContain(HOSPITAL_KEEP_OPEN)
    expect(panel.textContent).not.toContain(HOSPITAL_OPENS_OFFLINE)
  })
})

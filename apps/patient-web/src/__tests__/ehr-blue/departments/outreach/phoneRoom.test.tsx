import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProductHostname from '../../../../productHostname'
import { HidApiError } from '@hid/http'
const host = vi.hoisted(() => ({ site: 'outreach' as 'outreach' | 'ehr' }))
vi.mock('../../../../productHostname', async importOriginal => ({ ...await importOriginal<typeof ProductHostname>(), offlineShellSite: () => host.site, offlineShellHere: () => true }))
const shell = vi.hoisted(() => ({ full: false, told: [] as (boolean | undefined)[] }))
vi.mock('../../../../outreachShell', () => ({ phoneFull: async () => shell.full, startOutreachShell: async () => false,
  keepOpenedApp: async (nothingWaits?: boolean) => { shell.told.push(nothingWaits) }, somethingWaits: async () => { shell.told.push(false) } }))
const api = vi.hoisted(() => ({
  session: vi.fn(), outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), outreachScreening: vi.fn(), createOutreachCase: vi.fn(),
  outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(), outreachInvitations: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write'],
    { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Ajegunle Health Volunteers', roles: ['outreach_volunteer'] })) }
})
import { fakeIndexedDb } from '../../../fakeIndexedDb'
import { renderDept, staffContext, fakeFacility } from '../harness'
import {
  keptUnreadable, outreachQueueStore, setOutreachChecksStore, setOutreachQueueStore, useOutreachQueue, type PendingHealthChecks, type PendingRegistration,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { setOutreachSensitiveStore, type PendingSensitiveTests } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { KEPT_UNREAD, PHONE_FULL, PhoneRoomNote } from '../../../../ehr-blue/departments/outreach/phoneRoom'
import { OutreachQueuePanel } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { OfflineOutreach } from '../../../../ehr-blue/departments/outreach/OfflineOutreach'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { outreachSnapshotOf } from '../../../../ehr-blue/departments/outreach/offlineStart'

/*
 * A phone with no room left: what is saved on it is never said to be nothing because it can't be read just now, it is
 * read again once it can be, recording goes on meanwhile, and the page says when the phone is almost full. Fictional
 * data only.
 */
const ACCOUNT = staffContext(fakeFacility([])).state.session!.actor.id
const GROUP = '0e7c0000-0000-4000-8000-000000000001'
const NOTHING = 'Nothing is waiting on this device.'
const saved = () => new Date(Date.now() - 60 * 60 * 1000).toISOString()
const registration = (n: number, values: Partial<PendingRegistration> = {}): PendingRegistration => ({ localCommandId: `cmd-${n}`, temporaryPatientId: `tmp-${n}`, accountId: ACCOUNT,
  facilityId: GROUP, savedAt: saved(), state: 'waiting', input: { fullName: `Person ${n}`, sex: 'female', ageYears: 30 }, ...values })
const READING = { bpSystolic: 128, bpDiastolic: 82 } as unknown as PendingHealthChecks['input']
const checks = (): PendingHealthChecks => ({ entryId: 'h-1', accountId: ACCOUNT, facilityId: GROUP, target: { caseId: 'case-1' }, personName: 'Person 5', input: READING, idempotencyKey: 'h-key',
  baseVersion: null, base: null, form: keptForm(formOfInput(READING)), attempted: false, savedAt: saved(), state: 'waiting' })
const results = (): PendingSensitiveTests => ({ entryId: 's-1', accountId: ACCOUNT, facilityId: GROUP, target: { caseId: 'case-2' }, idempotencyKey: 's-key', baseVersion: null, base: {}, attempted: false,
  savedAt: saved(), keptAt: saved(), state: 'waiting', tests: [{ test: 'hiv', result: 'reactive', consented: false, consentMethod: null, guardianName: null, hivPretestCounselled: true,
    repeatedAfterInvalid: false, resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: 'Demo Tester', counsellorName: null, testerTrained: true, consentNoticeVersion: null }] })

/** The phone's three databases, with what the version before saved in them. */
function phone() {
  const databases = { 'hid-outreach-offline': fakeIndexedDb('localCommandId'), 'hid-outreach-offline-checks': fakeIndexedDb('entryId'), 'hid-outreach-offline-sensitive': fakeIndexedDb('entryId') }
  const [queue, healthChecks, sensitive] = Object.values(databases) as [ReturnType<typeof fakeIndexedDb>, ReturnType<typeof fakeIndexedDb>, ReturnType<typeof fakeIndexedDb>]
  vi.stubGlobal('indexedDB', { open: (name: keyof typeof databases) => (databases[name].factory as unknown as { open: () => unknown }).open() })
  const all = [queue, healthChecks, sensitive]
  return { queue, healthChecks, sensitive, all, refuse: (which = all) => { for (const one of which) one.refuses.open = () => true }, room: () => { for (const one of all) one.refuses.open = () => false },
    bytes: () => JSON.stringify(all.map(one => [...one.rows])) }
}
const withWork = () => {
  const here = phone()
  here.queue.rows.set('cmd-1', registration(1))
  here.healthChecks.rows.set('h-1', checks())
  here.sensitive.rows.set('s-1', results())
  return here
}
const snapshot = () => outreachSnapshotOf({ actorId: ACCOUNT, displayName: 'Demo Volunteer', facilityId: GROUP, facilityName: 'Ajegunle Health Volunteers', healthChecksServed: true, campaigns: [] })
const offlinePage = () => render(<MemoryRouter><OfflineOutreach snapshot={snapshot()} onSignal={() => undefined} /></MemoryRouter>)
const online = { value: false }

beforeEach(() => {
  host.site = 'outreach'
  shell.full = false
  shell.told = []
  online.value = false
  sessionStorage.clear()
  localStorage.clear()
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online.value })
  for (const call of Object.values(api)) call.mockReset().mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
  setOutreachQueueStore(null)
  setOutreachChecksStore(null)
  setOutreachSensitiveStore(null)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'onLine')
  setOutreachQueueStore(null)
  setOutreachChecksStore(null)
  setOutreachSensitiveStore(null)
})

describe('what is saved on this phone can’t be read just now', () => {
  it('with no signal, says so, never that nothing waits; read again by itself, it is all there as it was', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const here = withWork()
    const before = here.bytes()
    here.refuse()
    offlinePage()
    expect(await screen.findByText(KEPT_UNREAD)).toBeTruthy()
    expect(screen.queryByText(NOTHING)).toBeNull()
    // Nothing blocks recording.
    expect(screen.getByRole('button', { name: 'New registration' })).toBeTruthy()
    here.room()
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(await screen.findByText('Person 1')).toBeTruthy()
    expect(screen.queryByText(KEPT_UNREAD)).toBeNull()
    expect(screen.queryByText(NOTHING)).toBeNull()
    expect(here.bytes()).toBe(before)
  })

  it.each([['registrations', 0], ['health checks', 1], ['sensitive results', 2]] as const)('says so where only the %s can’t be', async (_, which) => {
    const here = phone()
    here.refuse([here.all[which]!])
    offlinePage()
    expect(await screen.findByText(KEPT_UNREAD)).toBeTruthy()
    expect(screen.queryByText(NOTHING)).toBeNull()
  })

  it('says that nothing waits once all could be read and nothing does', async () => {
    phone()
    offlinePage()
    // Not before it was looked at.
    expect(screen.queryByText(NOTHING)).toBeNull()
    expect(await screen.findByText(NOTHING)).toBeTruthy()
    expect(screen.queryByText(KEPT_UNREAD)).toBeNull()
  })

  it('a registration recorded meanwhile is kept by the page, then on the phone beside the ones there', async () => {
    const here = withWork()
    const one = structuredClone(here.queue.rows.get('cmd-1'))
    here.refuse()
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined, { offline: true }))
    await waitFor(() => expect(result.current.unread).toBe(true))
    await act(async () => { await result.current.add({ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', input: { fullName: 'Person 2', sex: 'male', ageYears: 41 } }) })
    expect(result.current.entries.map(entry => entry.input.fullName)).toEqual(['Person 2'])
    expect([result.current.durable, result.current.unread]).toEqual([false, true])
    const held = await outreachQueueStore()
    here.room()
    expect((await outreachQueueStore()).durable).toBe(true)
    expect([...here.queue.rows.keys()].sort()).toEqual(['cmd-1', 'cmd-2'])
    expect(here.queue.rows.get('cmd-1')).toEqual(one)
    expect(await keptUnreadable()).toBe(false)
    // Whoever asked for the store before then writes to the phone too.
    await held.put(registration(3))
    expect([...here.queue.rows.keys()].sort()).toEqual(['cmd-1', 'cmd-2', 'cmd-3'])
  })

  it('with signal: says so, counts nothing as 0, and sends it once it can be read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    online.value = true
    const here = withWork()
    here.refuse()
    api.outreachCampaigns.mockResolvedValue([])
    const listed = { items: [{ id: 'case-9', status: 'identity_resolution_pending', fullName: 'Person 9', ageYears: 30, sex: 'female', temporaryPatientId: 'tmp_9', createdAt: saved(), rowVersion: 1 }], nextCursor: null }
    api.outreachCasesPage.mockResolvedValue(listed)
    api.createOutreachCase.mockResolvedValue({ id: 'case-new', status: 'identity_resolution_pending', rowVersion: 1 })
    renderDept(<Outreach />)
    expect(await screen.findByText(KEPT_UNREAD)).toBeTruthy()
    expect((await screen.findByRole('region', { name: 'Registration numbers' })).textContent).not.toContain('Waiting on this device')
    expect(api.createOutreachCase).not.toHaveBeenCalled()
    here.room()
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    await waitFor(() => expect(screen.queryByText(KEPT_UNREAD)).toBeNull())
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    expect(here.queue.rows.size).toBe(0)
  })

  it('a registration isn’t removed then: what would go with it can’t be said', () => {
    const refused = [registration(1, { state: 'refused', refusal: 'Not accepted.' })]
    const panel = (unread: boolean) => <OutreachQueuePanel entries={refused} durable syncing={false} onSync={() => undefined} onDiscard={() => undefined} unread={unread} />
    const { rerender } = render(panel(true))
    expect(screen.queryByRole('button', { name: /^Remove from this device/ })).toBeNull()
    rerender(panel(false))
    expect(screen.getByRole('button', { name: /^Remove from this device/ })).toBeTruthy()
  })
})

describe('what the worker is told of what waits: it keeps another release only when nothing does', () => {
  const group = () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    online.value = true
    api.outreachCampaigns.mockResolvedValue([])
    api.outreachCasesPage.mockResolvedValue({ items: [], nextCursor: null })
  }

  it('that something does, as long as it isn’t sent; that nothing does once all is', async () => {
    group()
    const here = phone()
    here.queue.rows.set('cmd-1', registration(1))
    renderDept(<Outreach />)
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(shell.told).toContain(false)
    expect(shell.told).not.toContain(true)
    api.createOutreachCase.mockResolvedValue({ id: 'case-new', status: 'identity_resolution_pending', rowVersion: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    await waitFor(() => expect(here.queue.rows.size).toBe(0))
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    await waitFor(() => expect(shell.told.at(-1)).toBe(true))
  })

  it.each([['somebody else’s registration', 0], ['somebody else’s sensitive result', 2]] as const)('that something does where it is %s', async (_, which) => {
    group()
    const here = phone()
    here.all[which]!.rows.set('theirs', which === 0 ? registration(7, { accountId: 'someone-else', state: 'refused' }) : { ...results(), accountId: 'someone-else' })
    renderDept(<Outreach />)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    await waitFor(() => expect(shell.told).toContain(false))
    expect(shell.told).not.toContain(true)
  })

  it.each([['registrations', 0], ['health checks', 1], ['sensitive results', 2]] as const)('never that nothing does where the %s can’t be read', async (_, which) => {
    group()
    const here = phone()
    here.refuse([here.all[which]!])
    renderDept(<Outreach />)
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    await waitFor(() => expect(shell.told).toContain(false))
    expect(shell.told).not.toContain(true)
  })

  it('with no signal, at once that something was saved, and never that nothing waits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    withWork()
    offlinePage()
    await screen.findByText('Person 1')
    await waitFor(() => expect(shell.told).toEqual([false]))
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(shell.told).toEqual([false])
  })
})

describe('this phone is almost full', () => {
  it('says so while the worker finds it so, and stops once there is room', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    shell.full = true
    phone()
    offlinePage()
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    const notice = (await screen.findByText(PHONE_FULL)).closest('[role]')!
    expect(within(notice as HTMLElement).getByText('This phone is almost full')).toBeTruthy()
    shell.full = false
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(screen.queryByText(PHONE_FULL)).toBeNull()
  })

  it('one notice at a time, what can’t be read first; “device” on the hospital EHR’s site', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    shell.full = true
    const { rerender } = render(<PhoneRoomNote unread />)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    expect(screen.getByText(KEPT_UNREAD)).toBeTruthy()
    expect(screen.queryByText(PHONE_FULL)).toBeNull()
    host.site = 'ehr'
    rerender(<PhoneRoomNote unread={false} />)
    expect(await screen.findByText('This device is almost full')).toBeTruthy()
  })
})

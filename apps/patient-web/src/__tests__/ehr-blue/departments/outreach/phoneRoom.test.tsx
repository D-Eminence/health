import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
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
  outreachQueueStore, setOutreachChecksStore, setOutreachQueueStore, useOutreachQueue, type PendingHealthChecks, type PendingRegistration,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { setOutreachSensitiveStore, type PendingSensitiveTests } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { CHECKS_ORPHANED, formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { COMPUTER_FULL, KEPT_ON_PAGE, KEPT_UNREAD, PHONE_FULL, PhoneRoomNote } from '../../../../ehr-blue/departments/outreach/phoneRoom'
import { checksClashText, OutreachQueuePanel } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { CHECKS_UNREADABLE, forgetLastReadChecks, HealthChecks, SCREENING_QUEUED, SCREENING_QUEUED_PAGE, SCREENING_SAVED } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'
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
const CAMPAIGN = { id: 'campaign-1', name: 'Demo health day', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', rowVersion: 1 }
const snapshot = () => outreachSnapshotOf({ actorId: ACCOUNT, displayName: 'Demo Volunteer', facilityId: GROUP, facilityName: 'Ajegunle Health Volunteers', healthChecksServed: true, campaigns: [CAMPAIGN as never] })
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
  forgetLastReadChecks()
  forgetOutreachTab()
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

  it.each([['registrations', 0], ['health checks', 1], ['sensitive results', 2]] as const)('at any moment of its opening: the page looks at the %s again, and never says for good that nothing waits', async (_, which) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    for (let time = 1; time <= 6; time += 1) {
      setOutreachQueueStore(null)
      setOutreachChecksStore(null)
      setOutreachSensitiveStore(null)
      const here = phone()
      here.all[which]!.rows.set('here', which === 0 ? { ...registration(1), localCommandId: 'here' } : { ...(which === 1 ? checks() : results()), entryId: 'here' })
      let asked = 0
      here.all[which]!.refuses.open = () => (asked += 1) === time
      const { result, unmount } = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined, { offline: true }))
      const listed = () => [result.current.entries, result.current.checks, result.current.sensitive][which]!.length
      await waitFor(() => expect(result.current.unread).toBeDefined())
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect([time, listed() === 1 || result.current.unread]).toEqual([time, true])
      await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
      expect([time, listed(), result.current.unread]).toEqual([time, 1, false])
      unmount()
    }
  })

  it('in a browser that lets no page ask for its databases, the page keeps what is recorded', async () => {
    vi.stubGlobal('indexedDB', undefined)
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get: () => { throw new DOMException('Not allowed here.', 'SecurityError') } })
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined, { offline: true }))
    await act(async () => { await result.current.add({ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', input: { fullName: 'Person 2', sex: 'male', ageYears: 41 } }) })
    expect(result.current.entries.map(entry => entry.input.fullName)).toEqual(['Person 2'])
    expect(result.current.durable).toBe(false)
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

/*
 * Recorded while what the phone keeps can't be read: the page keeps it and sends it first, what the phone keeps is never
 * changed by it, and is used again once the page holds nothing.
 */
describe('recorded while what is saved on this phone can’t be read', () => {
  const NULLS = { bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null, glucoseUnit: null, glucoseTiming: null, malariaRdt: null,
    hearingLeft: null, hearingRight: null, mainComplaint: null, seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null }
  type Checks = Record<string, unknown> & { readonly version: number }
  /** Health ID as outreach-api keeps health checks: one version for each case, saved only on the version held. */
  function healthId() {
    const held = new Map<string, Checks>()
    const sent: Record<string, unknown>[] = []
    online.value = true
    api.outreachScreening.mockImplementation(async (_facility: string, caseId: string) => ({ screening: held.get(caseId) ?? null }))
    api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string, input: Record<string, unknown>, { version }: { version?: number }) => {
      const before = held.get(caseId)
      if (before && version === undefined) throw new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' })
      if (before && version !== before.version) throw new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })
      const at = new Date().toISOString()
      held.set(caseId, { ...NULLS, ...input, caseId, version: (before?.version ?? 0) + 1, recordedAt: at, updatedAt: at, recordedByMembershipId: 'membership-demo-1' })
      sent.push(Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null && value !== undefined)))
      return { screening: held.get(caseId) }
    })
    return { held, sent }
  }
  const OLDER = { ...NULLS, bpSystolic: 190, bpDiastolic: 120, pulseBpm: 104 } as unknown as PendingHealthChecks['input']
  const older = (values: Partial<PendingHealthChecks> = {}): PendingHealthChecks => ({ ...checks(), input: OLDER, form: keptForm(formOfInput(OLDER)), ...values })
  const form = (values: { readonly caseId?: string; readonly pending?: { readonly localCommandId: string; readonly temporaryPatientId: string } } = { caseId: 'case-1' }) =>
    renderDept(<HealthChecks facilityId={GROUP} canWrite ageYears={30} sex="female" keepOffline keepSensitive={false} accountId={ACCOUNT} personName="Person 5" {...values} />)
  const region = () => screen.getByRole('region', { name: 'Health checks' })
  const box = (name: RegExp) => within(region()).getByRole('textbox', { name }) as HTMLInputElement
  const type = (name: RegExp, value: string) => fireEvent.change(box(name), { target: { value } })
  const save = () => act(async () => { fireEvent.click(await within(region()).findByRole('button', { name: 'Save health checks' })) })
  /** The page's own sending, as it goes by itself once there is signal. */
  const pageSends = async () => {
    const page = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined))
    for (let round = 0; round < 4; round += 1) await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    return page.result
  }

  it('a registration: the page keeps it and sends it, then sends those on the phone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const here = withWork()
    const before = here.bytes()
    here.refuse()
    const { result, unmount } = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined, { offline: true }))
    await waitFor(() => expect(result.current.unread).toBe(true))
    expect(result.current.onPage).toBe(false)
    await act(async () => { await result.current.add({ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', input: { fullName: 'Person 2', sex: 'male', ageYears: 41 } }) })
    expect(result.current.entries.map(entry => entry.input.fullName)).toEqual(['Person 2'])
    expect([result.current.durable, result.current.unread, result.current.onPage]).toEqual([false, true, true])
    here.room()
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect([result.current.durable, result.current.unread, result.current.onPage]).toEqual([false, true, true])
    expect(here.bytes()).toBe(before)
    unmount()
    healthId()
    api.createOutreachCase.mockImplementation(async (_facility: string, input: { fullName: string }) => ({ id: `case-${input.fullName}`, status: 'identity_resolution_pending', rowVersion: 1 }))
    const page = await pageSends()
    expect(api.createOutreachCase.mock.calls.map(([, input]) => (input as { fullName: string }).fullName)).toEqual(['Person 2', 'Person 1'])
    expect([page.current.entries, page.current.unread, page.current.onPage]).toEqual([[], false, false])
    expect(here.queue.rows.size).toBe(0)
  })

  it('whoever asked for the page’s copy before then may still write to it: that is used first again', async () => {
    const here = withWork()
    here.refuse()
    const held = await outreachQueueStore()
    expect(held.durable).toBe(false)
    here.room()
    expect((await outreachQueueStore()).durable).toBe(true)
    await held.put(registration(3))
    expect((await (await outreachQueueStore()).list()).map(entry => entry.localCommandId)).toEqual(['cmd-3'])
    await held.remove('cmd-3')
    expect((await (await outreachQueueStore()).list()).map(entry => entry.localCommandId)).toEqual(['cmd-1'])
    expect([...here.queue.rows.keys()]).toEqual(['cmd-1'])
  })

  it.each([['before', true], ['only after', false]] as const)('health checks for the same person: those on the phone stay as they are, and both reach Health ID (room made %s the save)', async (_, first) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const here = phone()
    here.healthChecks.rows.set('h-1', older())
    const before = here.bytes()
    here.refuse()
    form()
    expect(await within(await screen.findByRole('region', { name: 'Health checks' })).findByText(CHECKS_UNREADABLE)).toBeTruthy()
    expect(region().textContent).not.toContain('kept on this device')
    if (first) here.room()
    type(/^Weight/, '70')
    await save()
    expect(await within(region()).findByText(SCREENING_QUEUED_PAGE)).toBeTruthy()
    here.room()
    expect(here.bytes()).toBe(before)
    cleanup()
    const { sent, held } = healthId()
    await pageSends()
    expect(sent[0]).toEqual({ weightKg: 70 })
    expect(held.get('case-1')).toMatchObject({ weightKg: 70, bpSystolic: 190, bpDiastolic: 120, pulseBpm: 104 })
    expect(here.healthChecks.rows.size).toBe(0)
  })

  it('the same check recorded again: the newer one is saved, and the one on the phone is shown to check, never put over it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const here = phone()
    here.healthChecks.rows.set('h-1', older())
    here.refuse()
    form()
    await screen.findByText(CHECKS_UNREADABLE)
    here.room()
    type(/^Pulse/, '80')
    await save()
    cleanup()
    const { held } = healthId()
    const page = await pageSends()
    expect(held.get('case-1')).toMatchObject({ pulseBpm: 80, bpSystolic: null })
    expect(page.current.checks.map(entry => [entry.entryId, entry.state, entry.input.bpSystolic])).toEqual([['h-1', 'clash', 190]])
    render(<MemoryRouter><OutreachQueuePanel entries={[]} durable syncing={false} onSync={() => undefined} onDiscard={() => undefined} checks={page.current.checks} /></MemoryRouter>)
    expect(screen.getByText(checksClashText('Person 5'))).toBeTruthy()
  })

  it('health checks for a registration still waiting: the ones on the phone stay there and are shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const here = phone()
    here.queue.rows.set('cmd-1', registration(1))
    here.healthChecks.rows.set('h-1', older({ target: { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' } }))
    here.refuse([here.healthChecks])
    form({ pending: { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' } })
    await screen.findByText(CHECKS_UNREADABLE)
    here.room()
    type(/^Weight/, '70')
    await save()
    expect(await within(region()).findByText(SCREENING_QUEUED_PAGE)).toBeTruthy()
    cleanup()
    const { sent } = healthId()
    api.createOutreachCase.mockResolvedValue({ id: 'case-1', status: 'identity_resolution_pending', rowVersion: 1 })
    const page = await pageSends()
    expect(sent).toEqual([{ weightKg: 70 }])
    expect(page.current.checks.map(entry => [entry.entryId, entry.refusal, entry.input.bpSystolic])).toEqual([['h-1', CHECKS_ORPHANED, 190]])
  })

  it('saved at once with signal: the ones on the phone stay, and go on top', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const here = phone()
    here.healthChecks.rows.set('h-1', older())
    const { held } = healthId()
    here.refuse()
    form()
    await screen.findByText(CHECKS_UNREADABLE)
    here.room()
    type(/^Weight/, '70')
    await save()
    expect(await within(region()).findByText(SCREENING_SAVED)).toBeTruthy()
    expect(here.healthChecks.rows.size).toBe(1)
    cleanup()
    await pageSends()
    expect(held.get('case-1')).toMatchObject({ weightKg: 70, bpSystolic: 190, pulseBpm: 104 })
  })

  it('where the phone turns out to keep none for them, they are saved on the phone', async () => {
    const here = phone()
    here.healthChecks.rows.set('h-9', older({ entryId: 'h-9', target: { caseId: 'case-9' } }))
    here.refuse()
    form()
    await screen.findByText(CHECKS_UNREADABLE)
    here.room()
    type(/^Weight/, '70')
    await save()
    expect(await within(region()).findByText(SCREENING_QUEUED)).toBeTruthy()
    expect(screen.queryByText(CHECKS_UNREADABLE)).toBeNull()
    expect([...here.healthChecks.rows.values()].map(entry => (entry as PendingHealthChecks).input.weightKg)).toEqual([null, 70])
  })

  it('is said to be on this page only, to keep it open and make room; never that it is saved on this device', async () => {
    withWork().refuse()
    offlinePage()
    await screen.findByText(KEPT_UNREAD)
    expect(KEPT_UNREAD).toMatch(/keep this page open/)
    expect(KEPT_UNREAD).not.toMatch(/open Outreach again/)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    fireEvent.click(document.getElementById('outreach-consent-method-verbal_read_aloud')!)
    fireEvent.change(document.getElementById('outreach-case-name')!, { target: { value: 'Person 2' } })
    fireEvent.change(document.getElementById('outreach-case-age')!, { target: { value: '41' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save registration' })) })
    expect(await screen.findByText(KEPT_ON_PAGE)).toBeTruthy()
    expect(screen.getByText('Keep this page open')).toBeTruthy()
    expect(screen.queryByText(KEPT_UNREAD)).toBeNull()
    expect(screen.getByText(/^No connection: Person 2’s registration is saved on this page only\. It is sent when you are back online\. Keep this page open until then\./)).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Not sent yet' })).getByText('Person 2')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/saved on this device|stays on this phone/i)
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
    // It may be the hospital's computer: nobody is asked to delete photos there.
    expect(screen.getByText(COMPUTER_FULL)).toBeTruthy()
    rerender(<PhoneRoomNote unread onPage />)
    expect(screen.getByText(KEPT_ON_PAGE.replaceAll('phone', 'device'))).toBeTruthy()
  })
})

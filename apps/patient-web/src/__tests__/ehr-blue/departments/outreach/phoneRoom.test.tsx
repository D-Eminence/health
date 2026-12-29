import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProductHostname from '../../../../productHostname'
import { HidApiError } from '@hid/http'
const host = vi.hoisted(() => ({ site: 'outreach' as 'outreach' | 'ehr' }))
vi.mock('../../../../productHostname', async importOriginal => ({ ...await importOriginal<typeof ProductHostname>(), offlineShellSite: () => host.site, offlineShellHere: () => true }))
const shell = vi.hoisted(() => ({ full: false, again: false as boolean | Promise<boolean>, told: [] as (boolean | undefined)[], repeats: [] as boolean[] }))
vi.mock('../../../../outreachShell', () => ({ phoneFull: async () => shell.full, startOutreachShell: async () => false,
  keepOpenedApp: async (nothingWaits?: boolean, again = false) => { shell.told.push(nothingWaits); shell.repeats.push(again); return nothingWaits !== undefined && shell.again }, somethingWaits: async () => { shell.told.push(false) } }))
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
  claimSend, memoryChecksStore, memoryQueueStore, outreachChecksStore, outreachQueueStore, setOutreachChecksStore, setOutreachQueueStore, useOutreachQueue, type PendingHealthChecks, type PendingRegistration,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { memorySensitiveStore, outreachSensitiveStore, setOutreachSensitiveStore, type PendingSensitiveTests } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { COMPUTER_FULL, KEPT_HERE_ON_PAGE, KEPT_ON_PAGE, KEPT_BEFORE, KEPT_UNREAD, PHONE_FULL, PhoneRoomNote } from '../../../../ehr-blue/departments/outreach/phoneRoom'
import { forgetLastReadChecks, HealthChecks, SCREENING_KEEP_FAILED, SCREENING_QUEUED, SCREENING_QUEUED_PAGE } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { KEPT_FOR_OTHERS } from '../../../../ehr-blue/departments/outreach/noSignal'
import { forgetOutreachTab, keepNewRegistration } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { OfflineOutreach } from '../../../../ehr-blue/departments/outreach/OfflineOutreach'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { outreachSnapshotOf } from '../../../../ehr-blue/departments/outreach/offlineStart'

/*
 * A phone with no room left: what is saved on it is never said to be nothing because it can't be read just now, what is
 * recorded meanwhile is said to be on this page only, and the page says when the phone is almost full. What is kept, read
 * and sent, and where, never depends on what is said. Fictional data only.
 */
const ACCOUNT = staffContext(fakeFacility([])).state.session!.actor.id
const GROUP = '0e7c0000-0000-4000-8000-000000000001'
const NOTHING = 'Nothing is waiting on this device.'
const REOPEN = /open Outreach again|close this page/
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
/** As the page is once it is opened again: what it held in its own memory is gone, and the phone's storage is opened anew. */
function openedAgain() {
  cleanup()
  setOutreachQueueStore(null)
  setOutreachChecksStore(null)
  setOutreachSensitiveStore(null)
}

beforeEach(() => {
  host.site = 'outreach'
  shell.full = false
  shell.told = []
  shell.again = false
  online.value = false
  sessionStorage.clear()
  localStorage.clear()
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online.value })
  for (const call of Object.values(api)) call.mockReset().mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
  forgetLastReadChecks()
  forgetOutreachTab()
  openedAgain()
})
afterEach(async () => {
  vi.useRealTimers()
  // A phone that takes writes, as after a reload: that one refused a write is forgotten.
  openedAgain()
  phone()
  const [queue, healthChecks, sensitive] = await Promise.all([outreachQueueStore(), outreachChecksStore(), outreachSensitiveStore()])
  await Promise.all([queue.put(registration(1)), healthChecks.change(() => ({ put: [checks()], result: undefined })), sensitive.change(() => ({ put: [results()], result: undefined }))])
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'onLine')
  openedAgain()
})

describe('what is saved on this phone can’t be read just now', () => {
  it('with no signal, says so, never that nothing waits; it is all there once Outreach is opened again with room', async () => {
    const here = withWork()
    const before = here.bytes()
    here.refuse()
    offlinePage()
    expect(await screen.findByText(KEPT_UNREAD)).toBeTruthy()
    expect(KEPT_UNREAD).toBe('What is saved on this phone can’t be read just now. Make room on the phone, then close this page and open Outreach again. Don’t sign out or clear the browser until then.')
    expect(screen.queryByText(NOTHING)).toBeNull()
    // Nothing blocks recording.
    expect(screen.getByRole('button', { name: 'New registration' })).toBeTruthy()
    here.room()
    openedAgain()
    offlinePage()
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

  it.each([['registrations', 0], ['health checks', 1], ['sensitive results', 2]] as const)('at any moment of its opening: the %s are listed or said not to be readable, and listed once Outreach is opened again', async (_, which) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    for (let time = 1; time <= 6; time += 1) {
      openedAgain()
      const here = phone()
      here.all[which]!.rows.set('here', which === 0 ? { ...registration(1), localCommandId: 'here' } : { ...(which === 1 ? checks() : results()), entryId: 'here' })
      let asked = 0
      here.all[which]!.refuses.open = () => (asked += 1) === time
      const opened = () => renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined, { offline: true })).result
      const listed = (result: ReturnType<typeof opened>) => [result.current.entries, result.current.checks, result.current.sensitive][which]!.length
      const first = opened()
      await waitFor(() => expect(first.current.unread).toBeDefined())
      for (const wait of [1_000, 31_000]) {
        await act(async () => { await vi.advanceTimersByTimeAsync(wait) })
        expect([time, listed(first) === 1 || first.current.unread]).toEqual([time, true])
      }
      here.room()
      openedAgain()
      const second = opened()
      await waitFor(() => expect([time, listed(second), second.current.unread]).toEqual([time, 1, false]))
    }
  })

  it('in a browser that lets no page ask for its databases, the page keeps what is recorded, and no phone is said to be full', async () => {
    vi.stubGlobal('indexedDB', undefined)
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get: () => { throw new DOMException('Not allowed here.', 'SecurityError') } })
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined, { offline: true }))
    await act(async () => { await result.current.add({ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', input: { fullName: 'Person 2', sex: 'male', ageYears: 41 } }) })
    expect(result.current.entries.map(entry => entry.input.fullName)).toEqual(['Person 2'])
    expect([result.current.durable, result.current.unread, result.current.onPage]).toEqual([false, false, false])
  })

  it('with signal: says so and counts nothing as 0; it is sent once Outreach is opened again with room', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    online.value = true
    const here = withWork()
    const before = here.bytes()
    here.refuse()
    api.outreachCampaigns.mockResolvedValue([])
    const listed = { items: [{ id: 'case-9', status: 'identity_resolution_pending', fullName: 'Person 9', ageYears: 30, sex: 'female', temporaryPatientId: 'tmp_9', createdAt: saved(), rowVersion: 1 }], nextCursor: null }
    api.outreachCasesPage.mockResolvedValue(listed)
    api.createOutreachCase.mockResolvedValue({ id: 'case-new', status: 'identity_resolution_pending', rowVersion: 1 })
    renderDept(<Outreach />)
    expect(await screen.findByText(KEPT_UNREAD)).toBeTruthy()
    expect((await screen.findByRole('region', { name: 'Registration numbers' })).textContent).not.toContain('Waiting on this device')
    here.room()
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect([api.createOutreachCase.mock.calls.length, here.bytes()]).toEqual([0, before])
    expect(screen.getByText(KEPT_UNREAD)).toBeTruthy()
    openedAgain()
    renderDept(<Outreach />)
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(here.queue.rows.size).toBe(0))
    expect(screen.queryByText(KEPT_UNREAD)).toBeNull()
  })
})

/** Recorded while the phone's storage can't be opened: this page keeps it until it is sent, and says so. */
describe('recorded while what is saved on this phone can’t be read', () => {
  const NULLS = { bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null, glucoseUnit: null, glucoseTiming: null, malariaRdt: null,
    hearingLeft: null, hearingRight: null, mainComplaint: null, seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null }
  const OLDER = { ...NULLS, bpSystolic: 190, bpDiastolic: 120, pulseBpm: 104 } as unknown as PendingHealthChecks['input']
  const older = (): PendingHealthChecks => ({ ...checks(), input: OLDER, form: keptForm(formOfInput(OLDER)) })
  /** Health ID as outreach-api keeps one person's health checks. `busy`: what it answers with instead, after the next save. */
  function healthId() {
    const here = { held: null as Record<string, unknown> | null, sent: [] as Record<string, unknown>[], busy: null as HidApiError | null, gone: false }
    const answers = () => { if (!online.value) throw new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }); if (here.gone) throw here.busy! }
    api.outreachScreening.mockImplementation(async () => { answers(); return { screening: here.held } })
    api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string, input: Record<string, unknown>, { version }: { version?: number }) => {
      answers()
      if (here.held && version !== here.held.version) throw new HidApiError(version === undefined ? 409 : 412, 'x', { code: version === undefined ? 'OUTREACH_SCREENING_EXISTS' : 'VERSION_CONFLICT' })
      const at = new Date().toISOString()
      here.held = { ...NULLS, ...input, caseId, version: Number(here.held?.version ?? 0) + 1, recordedAt: at, updatedAt: at, recordedByMembershipId: 'membership-demo-1' }
      here.sent.push(Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null && value !== undefined)))
      here.gone = here.busy !== null
      return { screening: here.held }
    })
    return here
  }
  /** One person's health checks, below the page that sends. */
  function Checks() {
    useOutreachQueue(ACCOUNT, GROUP, () => undefined)
    return <HealthChecks facilityId={GROUP} caseId="case-1" canWrite ageYears={30} sex="female" keepOffline keepSensitive={false} accountId={ACCOUNT} personName="Person 5" />
  }
  const region = () => screen.getByRole('region', { name: 'Health checks' })
  const box = (name: RegExp) => within(region()).getByRole('textbox', { name }) as HTMLInputElement
  const type = (name: RegExp, value: string) => fireEvent.change(box(name), { target: { value } })
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const save = async () => { await act(async () => { fireEvent.click(await within(region()).findByRole('button', { name: 'Save health checks' })) }); await wait(300) }
  const opened = async () => { renderDept(<Checks />); await wait(2_500) }
  const signalBack = async () => { online.value = true; await act(async () => { window.dispatchEvent(new Event('online')) }); await wait(3_000) }
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })

  it('a registration: this page keeps and sends it; those on the phone stay as they are until Outreach is opened again', async () => {
    const here = withWork()
    const before = structuredClone([...here.queue.rows, ...here.healthChecks.rows])
    here.refuse()
    const first = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined)).result
    await waitFor(() => expect(first.current.unread).toBe(true))
    expect(first.current.onPage).toBe(false)
    await act(async () => { await first.current.add({ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', input: { fullName: 'Person 2', sex: 'male', ageYears: 41 } }) })
    expect(first.current.entries.map(entry => entry.input.fullName)).toEqual(['Person 2'])
    expect([first.current.durable, first.current.unread, first.current.onPage]).toEqual([false, true, true])
    here.room()
    api.createOutreachCase.mockImplementation(async (_facility: string, input: { fullName: string }) => ({ id: `case-${input.fullName}`, status: 'identity_resolution_pending', rowVersion: 1 }))
    const sent = () => api.createOutreachCase.mock.calls.map(([, input]) => (input as { fullName: string }).fullName)
    api.createOutreachCase.mockClear()
    await signalBack()
    // Sent: this page holds nothing more, and what the phone keeps still can't be read here.
    expect([sent(), first.current.entries, first.current.unread, first.current.onPage]).toEqual([['Person 2'], [], true, false])
    expect([...here.queue.rows, ...here.healthChecks.rows]).toEqual(before)
    openedAgain()
    const second = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined)).result
    await wait(3_000)
    expect(sent()).toEqual(['Person 2', 'Person 1'])
    expect([second.current.entries, second.current.unread, second.current.onPage, here.queue.rows.size]).toEqual([[], false, false, 0])
  })

  it('is said to be on this page only, to keep it open and make room; never that it is saved on this device', async () => {
    withWork().refuse()
    offlinePage()
    await screen.findByText(KEPT_UNREAD)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    fireEvent.click(document.getElementById('outreach-consent-method-verbal_read_aloud')!)
    fireEvent.change(document.getElementById('outreach-case-name')!, { target: { value: 'Person 2' } })
    fireEvent.change(document.getElementById('outreach-case-age')!, { target: { value: '41' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save registration' })) })
    expect(await screen.findByText(`${KEPT_ON_PAGE} ${KEPT_BEFORE}`)).toBeTruthy()
    expect(KEPT_ON_PAGE).toBe('Some of what you recorded is on this page only. Keep this page open until it is sent, and don’t sign out or clear the browser.')
    expect(KEPT_BEFORE).toBe('Make room on the phone. What was saved on it before can’t be read just now.')
    expect(document.body.textContent).not.toMatch(REOPEN)
    expect(screen.getByText('Keep this page open')).toBeTruthy()
    expect(screen.queryByText(KEPT_UNREAD)).toBeNull()
    expect(screen.getByText(/^No connection: Person 2’s registration is saved on this page only\. It is sent when you are back online\. Keep this page open until then\./)).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Not sent yet' })).getByText('Person 2')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/saved on this device|stays on this phone/i)
  })

  it('health checks: the section says that they are on this page only, and what the phone keeps can’t be read', async () => {
    const here = phone()
    here.healthChecks.rows.set('h-1', older())
    const before = here.bytes()
    healthId()
    here.refuse()
    await opened()
    expect(within(region()).getByText(KEPT_HERE_ON_PAGE)).toBeTruthy()
    expect(KEPT_HERE_ON_PAGE).toBe('What is saved on this phone can’t be read just now. What you record here is on this page only until it is sent.')
    expect(region().textContent).not.toMatch(/(kept|saved) on this device/)
    type(/^Weight/, '70')
    await save()
    expect(within(region()).getByText(SCREENING_QUEUED_PAGE)).toBeTruthy()
    expect(region().textContent).not.toMatch(/(kept|saved) on this device/)
    expect(here.bytes()).toBe(before)
    host.site = 'ehr'
    cleanup()
    await opened()
    expect(within(region()).getByText(KEPT_HERE_ON_PAGE.replaceAll('phone', 'device'))).toBeTruthy()
  })

  it('on a phone that keeps them, the section says none of it', async () => {
    const here = phone()
    healthId()
    await opened()
    type(/^Weight/, '70')
    await save()
    expect(within(region()).getByText(SCREENING_QUEUED)).toBeTruthy()
    expect(screen.queryByText(KEPT_HERE_ON_PAGE)).toBeNull()
    expect(here.healthChecks.rows.size).toBe(1)
  })

  it.each([['no signal', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })], ['Health ID busy', new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' })]] as const)(
    'health checks on the phone stay as they are whatever this page saves and sends for the same person, and go once Outreach is opened again (%s after the first)', async (_, busy) => {
      const here = phone()
      here.healthChecks.rows.set('h-1', older())
      const before = here.bytes()
      const health = healthId()
      here.refuse()
      await opened()
      type(/^Temperature/, '37')
      await save()
      here.room()
      health.busy = busy
      await signalBack()
      expect(health.sent).toEqual([{ temperatureC: 37 }])
      type(/^Weight/, '71')
      await save()
      expect(box(/^Weight/).value).toBe('71')
      expect(here.bytes()).toBe(before)
      health.busy = null
      health.gone = false
      openedAgain()
      renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined))
      for (let round = 0; round < 3; round += 1) await wait(31_000)
      expect(health.held).toMatchObject({ temperatureC: 37, bpSystolic: 190, bpDiastolic: 120, pulseBpm: 104 })
      expect(here.healthChecks.rows.size).toBe(0)
    })

  it('what is typed and not saved yet stays on screen when what this page saved before is sent', async () => {
    const here = phone()
    here.healthChecks.rows.set('h-1', older())
    const health = healthId()
    here.refuse()
    await opened()
    type(/^Pulse/, '80')
    await save()
    type(/^Weight/, '71')
    here.room()
    await signalBack()
    expect(health.held).toMatchObject({ pulseBpm: 80, weightKg: null })
    for (const later of [0, 65_000]) {
      await wait(later)
      expect([box(/^Weight/).value, box(/^Pulse/).value]).toEqual(['71', '80'])
    }
    await save()
    expect(health.held).toMatchObject({ pulseBpm: 80, weightKg: 71 })
  })

  it('where the phone kept them when the page opened and refuses later, nothing is promised: only that this wasn’t saved', async () => {
    const here = phone()
    healthId()
    await opened()
    here.refuse()
    for (const one of here.all) one.close()
    cleanup()
    await opened()
    expect(screen.queryByText(KEPT_HERE_ON_PAGE)).toBeNull()
    type(/^Weight/, '70')
    await save()
    expect(within(region()).getAllByText(SCREENING_KEEP_FAILED).length).toBeGreaterThan(0)
    expect(region().textContent).not.toMatch(/on this page only/)
    expect(box(/^Weight/).value).toBe('70')
  })
})

describe('something on this page only that isn’t this volunteer’s, or was recorded at another place', () => {
  const OTHER_PLACE = '0e7c0000-0000-4000-8000-000000000002'
  /** Recorded on this page, whose storage can't be opened, by `account` at `place`; then the page is this volunteer's. */
  async function recordedBy(account: string, place: string) {
    const before = renderHook(() => useOutreachQueue(account, place, () => undefined, { offline: true }))
    await act(async () => { await before.result.current.add({ localCommandId: 'cmd-9', temporaryPatientId: 'tmp-9', input: { fullName: 'Person 9', sex: 'male', ageYears: 41 } }) })
    before.unmount()
  }
  const notice = async () => (await screen.findByText('Keep this page open')).closest<HTMLElement>('[role]')!.textContent

  it.each([['someone else', 'someone-else', GROUP], ['the same volunteer at another place', ACCOUNT, OTHER_PLACE]] as const)('is kept until it is sent (%s): the page says to keep it open, never to open Outreach again, and names nobody', async (_, account, place) => {
    phone().refuse()
    await recordedBy(account, place)
    offlinePage()
    expect(await notice()).toContain(`${KEPT_FOR_OTHERS} ${KEPT_BEFORE}`)
    expect(KEPT_FOR_OTHERS).toBe('Something recorded here by someone else, or at another place, is on this page only. Keep this page open, and don’t clear the browser: it is sent once the person who recorded it is signed in here again at the same place.')
    expect(document.body.textContent).not.toMatch(REOPEN)
    expect(document.body.textContent).not.toMatch(/Person 9|Nothing is waiting/)
    cleanup()
    // As said: once they are signed in here again, it is sent, and this page holds nothing more.
    online.value = true
    api.createOutreachCase.mockResolvedValue({ id: 'case-9', status: 'identity_resolution_pending', rowVersion: 1 })
    const again = renderHook(() => useOutreachQueue(account, place, () => undefined)).result
    await waitFor(() => expect(again.current.entries).toEqual([]))
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    online.value = false
    cleanup()
    offlinePage()
    expect(await screen.findByText(KEPT_UNREAD)).toBeTruthy()
  })

  it('beside this volunteer’s own: both are said, in one notice', async () => {
    phone().refuse()
    await recordedBy('someone-else', GROUP)
    await outreachQueueStore().then(store => store.put(registration(2)))
    offlinePage()
    expect(await notice()).toContain(`${KEPT_ON_PAGE} ${KEPT_FOR_OTHERS} ${KEPT_BEFORE}`)
    expect(screen.getByText('Person 2')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(REOPEN)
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

  it.each([['registrations', 0, 'opened'], ['health checks', 1, 'opened'], ['sensitive results', 2, 'opened'], ['registrations', 0, 'listed'], ['health checks', 1, 'listed'], ['sensitive results', 2, 'listed']] as const)('never that nothing does where the %s can’t be read (%s)', async (_, which, how) => {
    group()
    const here = phone()
    if (how === 'opened') here.refuse([here.all[which]!])
    else {
      const lost = () => Promise.reject(new Error('IndexedDB request failed'))
      if (which === 0) setOutreachQueueStore({ ...memoryQueueStore(), durable: true, list: lost })
      if (which === 1) setOutreachChecksStore({ ...memoryChecksStore(), durable: true, list: lost })
      if (which === 2) setOutreachSensitiveStore({ ...memorySensitiveStore(), durable: true, list: lost })
    }
    renderDept(<Outreach />)
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    await waitFor(() => expect(shell.told).toContain(false))
    expect(shell.told).not.toContain(true)
  })

  describe('and that it is sending nothing', () => {
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    /** A phone with somebody else's registration on it, which this page never sends: what is said since, two seconds after it opened. */
    async function opened() {
      group()
      phone().queue.rows.set('theirs', registration(7, { accountId: 'someone-else', state: 'refused' }))
      renderDept(<Outreach />)
      await wait(5_000)
      await waitFor(() => expect(shell.told.filter(said => said === false)).toHaveLength(1))
      shell.told.length = 0
    }

    it('is not said while this page sends something, not only in a round: the form sends by itself; two seconds after that it is', async () => {
      await opened()
      let release: Awaited<ReturnType<typeof claimSend>> = null
      await act(async () => { release = await claimSend('cmd-form') })
      await wait(20_000)
      expect(shell.told).toEqual([])
      await act(async () => { release!() })
      await wait(1_900)
      expect(shell.told).toEqual([])
      await wait(200)
      expect(shell.told).toEqual([false])
    })

    it('is not said once something is being sent, though it was about to be', async () => {
      await opened()
      let release: Awaited<ReturnType<typeof claimSend>> = null
      await act(async () => { release = await claimSend('cmd-form') })
      await act(async () => { release!() })
      await wait(1_900)
      await act(async () => { release = await claimSend('cmd-another') })
      await wait(20_000)
      expect(shell.told).toEqual([])
      await act(async () => { release!() })
    })

    it('is not said once something is being sent as this page was still looking at what is kept', async () => {
      await opened()
      let release: Awaited<ReturnType<typeof claimSend>> = null
      await act(async () => { release = await claimSend('cmd-form') })
      const kept = await outreachQueueStore()
      let found: () => void = () => undefined
      const looked = new Promise<void>(resolve => { found = resolve })
      const list = vi.fn(async (...args: Parameters<typeof kept.list>) => { await looked; return kept.list(...args) })
      setOutreachQueueStore({ ...kept, list })
      await act(async () => { release!() })
      await wait(2_100)
      expect(list).toHaveBeenCalled()
      await act(async () => { release = await claimSend('cmd-another') })
      await act(async () => { found() })
      await wait(20_000)
      expect(shell.told).toEqual([])
      await act(async () => { release!() })
    })

    it('is said again half a minute later for as long as it is to be, though nothing is sent in between', async () => {
      shell.again = true
      await opened()
      shell.repeats.length = 0
      await wait(29_000)
      expect(shell.told).toEqual([])
      await wait(2_000)
      expect(shell.told).toEqual([false])
      shell.again = false
      await wait(30_000)
      expect(shell.told).toEqual([false, false])
      await wait(120_000)
      expect(shell.told).toEqual([false, false])
      // As one said again: the worker isn't told anew what hasn't changed.
      expect(shell.repeats).toEqual([true, true])
    })

    it('where that is known only later, as a new worker takes the page over long after: again half a minute after that, and not by what has been left since', async () => {
      let known: (again: boolean) => void = () => undefined
      shell.again = new Promise(resolve => { known = resolve })
      await opened()
      await wait(3_000)
      // A form sends something: this page is quiet anew after it, and says so once more.
      let release: Awaited<ReturnType<typeof claimSend>> = null
      await act(async () => { release = await claimSend('cmd-form') })
      await act(async () => { release!() })
      await wait(120_000)
      expect(shell.told).toEqual([false])
      await act(async () => { known(true) })
      shell.again = false
      await wait(29_000)
      expect(shell.told).toHaveLength(1)
      await wait(120_000)
      expect(shell.told).toEqual([false, false])
    })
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
    // Back from another page of Outreach, it is there at once: it hasn't gone.
    cleanup()
    offlinePage()
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(screen.getByText(PHONE_FULL)).toBeTruthy()
    shell.full = false
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(screen.queryByText(PHONE_FULL)).toBeNull()
  })

  it('a registration on the phone is said to stay there when only the health checks, of which none are listed, can’t be read', async () => {
    const here = phone()
    here.queue.rows.set('cmd-1', registration(1))
    here.refuse([here.healthChecks])
    offlinePage()
    expect(await screen.findByText('Person 1')).toBeTruthy()
    expect(await screen.findByText(KEPT_UNREAD)).toBeTruthy()
    expect(document.body.textContent).toContain('even after a reload')
    expect(document.body.textContent).not.toContain('stay on this page until they are sent')
  })

  it('what is listed is never said to stay after a reload where the phone doesn’t keep it', async () => {
    phone().refuse()
    offlinePage()
    await screen.findByText(KEPT_UNREAD)
    await act(async () => { await (await outreachQueueStore()).put(registration(1)) })
    cleanup()
    offlinePage()
    expect(await screen.findByText('Person 1')).toBeTruthy()
    expect(document.body.textContent).not.toContain('even after a reload')
  })

  it.each([['registrations', 0], ['health checks', 1], ['sensitive results', 2]] as const)('says so as soon as the phone refuses a write to the %s, while they wait; once there is room they are sent once each, and it stops', async (_, which) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    online.value = true
    const here = withWork()
    const waiting = here.all[which]!
    waiting.refuses.put = () => true
    waiting.refuses.delete = () => true
    api.outreachCampaigns.mockResolvedValue([])
    api.outreachCasesPage.mockResolvedValue({ items: [], nextCursor: null })
    api.outreachScreening.mockResolvedValue(null)
    api.outreachSensitiveTests.mockResolvedValue({ caseId: 'case-2', version: 0, tests: [] })
    const keys = { registrations: new Set<unknown>(), checks: new Set<unknown>(), results: new Set<unknown>() }
    api.createOutreachCase.mockImplementation(async (_place, input) => { keys.registrations.add(JSON.stringify(input)); return { id: 'case-new', status: 'identity_resolution_pending', rowVersion: 1 } })
    api.saveOutreachScreening.mockImplementation(async (_place, caseId, input, sent) => { keys.checks.add(sent.idempotencyKey); return { screening: { ...input, caseId, version: 1 } } })
    api.saveOutreachSensitiveTests.mockImplementation(async (_place, caseId, tests, sent) => { keys.results.add(sent?.idempotencyKey); return { caseId, version: 1, tests } })
    renderDept(<Outreach />)
    expect(await screen.findByText(PHONE_FULL)).toBeTruthy()
    expect(PHONE_FULL).toBe('Make room, for example by deleting photos or videos, then close this page and open Outreach again with signal. Don’t clear the browser’s data.')
    expect(screen.queryByText(KEPT_UNREAD)).toBeNull()
    // Still on the phone, whatever Health ID heard.
    expect(waiting.rows.size).toBe(1)
    // And goes on saying so for as long as it is so, whatever else the page looks up or finds nothing to write for.
    for (let second = 0; second < 40; second += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect(screen.queryByText(PHONE_FULL), `after ${second + 1} s`).toBeTruthy()
    }
    waiting.refuses.put = () => false
    waiting.refuses.delete = () => false
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    await waitFor(() => expect(here.all.map(one => one.rows.size)).toEqual([0, 0, 0]))
    expect(Object.values(keys).map(each => each.size)).toEqual([1, 1, 1])
    expect(screen.queryByText(PHONE_FULL)).toBeNull()
  })

  it.each([['health checks', 1], ['sensitive results', 2]] as const)('says nothing on a phone with room when the browser gives up a look through the %s that had nothing to write', async (_, which) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    online.value = true
    const here = phone()
    const looked = here.all[which]!
    api.outreachCampaigns.mockResolvedValue([CAMPAIGN])
    api.outreachCasesPage.mockResolvedValue({ items: [], nextCursor: null })
    renderDept(<Outreach />)
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    let givenUp = 0
    looked.refuses.begun = () => (givenUp += 1) === 1
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    for (let second = 0; second < 40; second += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect(screen.queryByText(PHONE_FULL), `after ${second + 1} s`).toBeNull()
    }
    expect(givenUp).toBeGreaterThan(0)
  })

  it('says so when the phone refuses what is saved with no signal, and to close the page only once nothing is typed on it', async () => {
    const here = phone()
    here.queue.refuses.put = () => true
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, GROUP, () => undefined, { offline: true }))
    render(<PhoneRoomNote unread={false} accountId={ACCOUNT} />)
    const add = () => act(async () => { await result.current.add({ localCommandId: 'cmd-2', temporaryPatientId: 'tmp-2', input: { fullName: 'Person 2', sex: 'male', ageYears: 41 } }).catch(() => undefined) })
    keepNewRegistration(ACCOUNT, GROUP, { fields: { fullName: 'Person 2' } } as never)
    await add()
    expect(screen.getByText('This phone is almost full')).toBeTruthy()
    expect(document.body.textContent).toMatch(/, then open Outreach again with signal/)
    expect(document.body.textContent).not.toContain('close this page')
    here.queue.refuses.put = () => false
    await add()
    expect(screen.queryByText('This phone is almost full')).toBeNull()
  })

  it('one notice at a time, what can’t be read first; “device” on the hospital EHR’s site', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    shell.full = true
    vi.stubGlobal('indexedDB', {})
    const { rerender } = render(<PhoneRoomNote unread />)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    // Too full for Outreach to open without signal, maybe: only with signal, then.
    expect(screen.getByText(KEPT_UNREAD.replace('open Outreach again.', 'open Outreach again with signal.'))).toBeTruthy()
    expect(screen.queryByText(PHONE_FULL)).toBeNull()
    host.site = 'ehr'
    rerender(<PhoneRoomNote unread={false} />)
    expect(await screen.findByText('This device is almost full')).toBeTruthy()
    // It may be the hospital's computer: nobody is asked to delete photos there.
    expect(screen.getByText(COMPUTER_FULL)).toBeTruthy()
    rerender(<PhoneRoomNote unread onPage />)
    expect(screen.getByText(`${KEPT_ON_PAGE} ${KEPT_BEFORE}`.replaceAll('phone', 'device'))).toBeTruthy()
    rerender(<PhoneRoomNote unread onPage others />)
    expect(screen.getByText(`${KEPT_ON_PAGE} ${KEPT_FOR_OTHERS} ${KEPT_BEFORE}`.replaceAll('phone', 'device'))).toBeTruthy()
    rerender(<PhoneRoomNote unread others />)
    expect(screen.getByText(`${KEPT_FOR_OTHERS} ${KEPT_BEFORE}`.replaceAll('phone', 'device'))).toBeTruthy()
  })

  it('to close this page is said only where nothing on it would be lost: not while something is typed in this tab', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    shell.full = true
    vi.stubGlobal('indexedDB', {})
    const note = (unread: boolean) => <PhoneRoomNote unread={unread} accountId={ACCOUNT} />
    const { rerender } = render(note(true))
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    const says = () => document.body.textContent
    expect(says()).toContain('can’t be read just now. Make room on the phone, then close this page and open Outreach again with signal.')
    rerender(note(false))
    expect(says()).toContain('then close this page and open Outreach again with signal.')
    keepNewRegistration(ACCOUNT, GROUP, { fields: { fullName: 'Person 2' } } as never)
    for (const unread of [true, false]) {
      rerender(note(unread))
      expect(says()).toMatch(/, then open Outreach again/)
      expect(says()).not.toContain('close this page')
    }
    forgetOutreachTab()
    // A browser with no databases: the page may hold what was recorded.
    vi.stubGlobal('indexedDB', undefined)
    rerender(note(false))
    expect(says()).not.toContain('close this page')
  })
})

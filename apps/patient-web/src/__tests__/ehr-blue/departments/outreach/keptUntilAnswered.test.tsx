/* An answer from before a result’s 14 days ran out is not one about clearing it: it is tried once more first. Fictional data only. */
import { act, configure, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { HealthChecks } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore, sweepOutreachQueue, useOutreachQueue } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { memorySensitiveStore, setOutreachSensitiveStore, type SensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { SENSITIVE_EXPIRED } from '../../../../ehr-blue/departments/outreach/SensitiveTests'
import { clearedFor, forgetCleared, forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(['outreach.registration.read', 'outreach.registration.write', 'outreach.sensitive-test.read', 'outreach.sensitive-test.write'],
    { id: 'f-1', name: 'Demo Outreach', roles: ['clinician'] })) }
})
const api = vi.hoisted(() => ({ outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const ACCOUNT = 'staff-demo-1'
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-28T09:00:00.000Z')
const OFFERS = { sensitiveTests: ['hiv', 'syphilis'] }
const PAUSED = new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' })
let store: SensitiveStore
let made = 0
const keepHiv = (days: number) => store.change(() => ({ put: [{ entryId: `e-${++made}`, accountId: ACCOUNT, facilityId: 'f-1', target: { caseId: 'case-1' }, idempotencyKey: 'key-1', baseVersion: 'unknown' as const, base: null,
  attempted: false, savedAt: new Date(NOW - days * DAY).toISOString(), keptAt: new Date(NOW - days * DAY).toISOString(), state: 'waiting' as const,
  tests: [{ test: 'hiv', result: 'reactive', consented: false, consentMethod: null, guardianName: null, hivPretestCounselled: true, repeatedAfterInvalid: false, resultGivenInPerson: false,
    posttestCounselled: false, referredTo: null, testerName: 'Demo Tester', counsellorName: null, consentNoticeVersion: null } as never] }], result: undefined }))
const kept = async () => (await store.list()).flatMap(one => one.tests.map(({ test, result }) => `${test} ${result}`)).sort()
const sent = () => api.saveOutreachSensitiveTests.mock.calls.map(call => (call[2] as { test: string; result: string }[]).map(one => `${one.test} ${one.result}`).join(', '))
const takes = async (_f: string, caseId: string, tests: unknown) => ({ sensitiveTests: { caseId, version: 1, tests } })
const openQueue = () => renderHook(() => useOutreachQueue(ACCOUNT, 'f-1', () => undefined))
const pause = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset()
  api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [], ...OFFERS } })
  api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null, offers: OFFERS })
  api.saveOutreachSensitiveTests.mockImplementation(takes)
  forgetOutreachTab(); localStorage.clear(); sessionStorage.clear(); forgetCleared(ACCOUNT)
  store = { ...memorySensitiveStore(), durable: true }
  setOutreachQueueStore({ ...memoryQueueStore(), durable: true }); setOutreachChecksStore({ ...memoryChecksStore(), durable: true }); setOutreachSensitiveStore(store)
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
})
afterEach(() => { vi.useRealTimers(); setOutreachQueueStore(null); setOutreachChecksStore(null); setOutreachSensitiveStore(null); localStorage.clear() })

async function pausedEvening() {
  await keepHiv(13.8)
  api.saveOutreachSensitiveTests.mockRejectedValue(PAUSED)
  const evening = openQueue()
  await waitFor(() => expect(sent()).toHaveLength(1))
  await waitFor(() => expect(evening.result.current.syncing).toBe(false))
  evening.unmount()
  vi.setSystemTime(NOW + 0.6 * DAY)
  api.saveOutreachSensitiveTests.mockReset().mockImplementation(takes)
}

it('Outreach opened again the next morning: sent', async () => {
  await pausedEvening()
  openQueue()
  await pause(50)
  expect({ sent: sent(), cleared: clearedFor(ACCOUNT) }).toEqual({ sent: ['hiv reactive'], cleared: null })
})

it('signed in again the next morning: sent, and never counted as cleared', async () => {
  await pausedEvening()
  let arrive: () => void = () => undefined
  api.saveOutreachSensitiveTests.mockImplementation((_f: string, caseId: string, tests: unknown) => new Promise(resolve => { arrive = () => resolve({ sensitiveTests: { caseId, version: 1, tests } }) }))
  let sweep: Promise<void> = Promise.resolve()
  act(() => { sweep = sweepOutreachQueue(ACCOUNT) })
  await waitFor(() => expect(sent()).toHaveLength(1))
  openQueue()
  await pause(50)
  await act(async () => { arrive(); await sweep })
  expect({ sent: sent(), cleared: clearedFor(ACCOUNT) }).toEqual({ sent: ['hiv reactive'], cleared: null })
})

it('the page left open overnight: its own round, not a new opening, meets the open group', async () => {
  await keepHiv(13.8)
  api.saveOutreachSensitiveTests.mockRejectedValue(PAUSED)
  const evening = openQueue()
  await waitFor(() => expect(sent()).toHaveLength(1))
  await waitFor(() => expect(evening.result.current.syncing).toBe(false))
  vi.setSystemTime(NOW + 0.6 * DAY)
  api.saveOutreachSensitiveTests.mockReset().mockImplementation(takes)
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await pause(50)
  expect({ sent: sent(), cleared: clearedFor(ACCOUNT) }).toEqual({ sent: ['hiv reactive'], cleared: null })
})

it('reloaded overnight (a new page): sent', async () => {
  await pausedEvening()
  vi.resetModules()
  const fresh = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
  const freshSensitive = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
  fresh.setOutreachQueueStore({ ...memoryQueueStore(), durable: true }); fresh.setOutreachChecksStore({ ...memoryChecksStore(), durable: true }); freshSensitive.setOutreachSensitiveStore(store)
  renderHook(() => fresh.useOutreachQueue(ACCOUNT, 'f-1', () => undefined))
  await pause(50)
  expect({ sent: sent(), cleared: clearedFor(ACCOUNT) }).toEqual({ sent: ['hiv reactive'], cleared: null })
})

it('another test saved for the same person while it waits its turn: it stays', async () => {
  await keepHiv(15)
  let answer: () => void = () => undefined
  api.outreachSensitiveTests.mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve({ sensitiveTests: null, offers: OFFERS }) }))
  let sweep: Promise<void> = Promise.resolve()
  act(() => { sweep = sweepOutreachQueue(ACCOUNT) })
  await waitFor(() => expect(api.outreachSensitiveTests).toHaveBeenCalledTimes(1))
  renderDept(<HealthChecks facilityId="f-1" caseId="case-1" canWrite ageYears={30} sex="female" keepOffline keepSensitive accountId={ACCOUNT} />)
  const region = () => screen.getByRole('region', { name: 'Sensitive tests' })
  const box = (name: string) => within(region()).getByRole('combobox', { name: `${name} result` }) as HTMLSelectElement
  await waitFor(() => expect(box('HIV rapid test').value).toBe('reactive'))
  fireEvent.change(box('Syphilis rapid test'), { target: { value: 'non_reactive' } })
  await act(async () => { fireEvent.click(within(region()).getByRole('button', { name: 'Save results' })) })
  await waitFor(async () => expect(await kept()).toEqual(['hiv reactive', 'syphilis non_reactive']), { timeout: 5000 })
  await act(async () => { answer(); await sweep })
  await pause(50)
  expect({ kept: await kept(), sent: sent(), cleared: clearedFor(ACCOUNT), saysNeverSent: region().textContent!.includes(SENSITIVE_EXPIRED) })
    .toEqual({ kept: ['hiv reactive', 'syphilis non_reactive'], sent: [], cleared: null, saysNeverSent: false })
}, 10_000)

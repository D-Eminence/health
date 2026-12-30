/* The 14 days on a phone whose clock was wrong, and on one that can’t open all it kept. Fictional data only. */
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
const api = vi.hoisted(() => ({ createOutreachCase: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore, sweepOutreachQueue, useOutreachQueue } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { memorySensitiveStore, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { clearedFor, forgetCleared, forgetOutreachTab, noteHeard } from '../../../../ehr-blue/departments/outreach/tabMemory'

const ACCOUNT = 'staff-demo-1'
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-28T09:00:00.000Z')
let store: SensitiveStore
const keep = (values: Partial<PendingSensitiveTests>) => store.change(() => ({ put: [{
  entryId: 'e-1', accountId: ACCOUNT, facilityId: 'f-1', target: { caseId: 'case-1' }, idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false, savedAt: new Date(NOW).toISOString(),
  keptAt: new Date(NOW).toISOString(), state: 'waiting', tests: [{ test: 'hiv', result: 'reactive' } as never], ...values }], result: undefined }))
const kept = async () => (await store.list()).map(one => one.entryId)
/** Looked at when the phone's clock reads `ms`, with the time at Health ID heard: the same, unless the phone's is `ahead`. */
const lookAt = async (ms: number, ahead = 0) => { vi.setSystemTime(ms); noteHeard(new Date(ms - ahead).toISOString()); await act(async () => { await sweepOutreachQueue(ACCOUNT) }) }

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset()
  forgetOutreachTab(); localStorage.clear(); for (const account of [ACCOUNT, 'staff-demo-2']) forgetCleared(account)
  store = { ...memorySensitiveStore(), durable: true }
  setOutreachQueueStore({ ...memoryQueueStore(), durable: true }); setOutreachChecksStore({ ...memoryChecksStore(), durable: true }); setOutreachSensitiveStore(store)
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); setOutreachQueueStore(null); setOutreachChecksStore(null); setOutreachSensitiveStore(null); localStorage.clear() })

// 'null': as sweepStore() answers where the registrations' database fails to open as the session starts (no page of its own yet).
it.each(['session, memory', 'session, null', 'page, memory'])('registrations that can’t be opened say nothing of their results (%s)', async (where) => {
  setOutreachQueueStore(where === 'session, null' ? null : memoryQueueStore())
  const checks = { ...memoryChecksStore(), durable: true }
  setOutreachChecksStore(checks)
  const old = new Date(NOW - 15 * DAY).toISOString()
  const target = { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' }
  await keep({ entryId: `e-${where}`, target, savedAt: old, keptAt: old })
  await checks.change(() => ({ put: [{ entryId: 'c-1', accountId: ACCOUNT, facilityId: 'f-1', target, personName: 'Demo Person', input: {} as never, idempotencyKey: 'k', baseVersion: null, base: null,
    form: {} as never, attempted: false, savedAt: old, keptAt: old, state: 'waiting' }], result: undefined }))
  if (where !== 'page, memory') await lookAt(NOW)
  else {
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, 'f-1', () => undefined))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    await waitFor(() => expect(result.current.syncing).toBe(false))
  }
  expect({ kept: await kept(), checks: (await checks.list()).length, cleared: clearedFor(ACCOUNT) }).toEqual({ kept: [`e-${where}`], checks: 1, cleared: null })
})

it.each([1, 7, 14, 15, 30])('clock once ahead: looked at every %s days', async (days) => {
  await lookAt(NOW + 400 * DAY, 400 * DAY)
  vi.setSystemTime(NOW)
  await keep({ accountId: 'staff-demo-2' })
  for (let day = 0; day <= 180; day += days) await lookAt(NOW + day * DAY)
  expect(await kept()).toEqual([])
})
it('clock once ahead: every 30 days, but one week of daily use and a look a week later, once', async () => {
  await lookAt(NOW + 400 * DAY, 400 * DAY)
  vi.setSystemTime(NOW)
  await keep({ accountId: 'staff-demo-2' })
  for (const day of [0, 30, 60, 61, 62, 63, 70, 75, 105]) await lookAt(NOW + day * DAY)
  expect(await kept()).toEqual([])
})

it('a clock at 2015, put right, then 20 days behind is still behind', async () => {
  await lookAt(NOW)
  await lookAt(Date.parse('2015-01-01T00:00:00Z'))
  await lookAt(NOW + DAY)
  await lookAt(NOW - 20 * DAY)
  await keep({ accountId: 'staff-demo-2', savedAt: new Date(NOW - 20 * DAY).toISOString() })
  await lookAt(NOW + 2 * DAY)
  expect(await kept()).toEqual(['e-1'])
})

const full = () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
it('localStorage full: a result saved a minute ago, while the clock was behind, is not cleared as old', async () => {
  await lookAt(NOW)
  full()
  api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }))
  await lookAt(NOW - 20 * DAY)
  await keep({ savedAt: new Date(NOW - 20 * DAY).toISOString() })
  await lookAt(NOW + 60_000)
  expect(await kept()).toEqual(['e-1'])
})
it('localStorage full: one dated before anything could be kept is cleared one day', async () => {
  full()
  await keep({ accountId: 'staff-demo-2', savedAt: '2015-01-01T00:00:00.000Z' })
  for (let week = 0; week < 26; week += 1) await lookAt(NOW + week * 7 * DAY)
  expect(await kept()).toEqual([])
})

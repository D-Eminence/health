import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { HidApiError } from '@hid/http'
const api = vi.hoisted(() => ({
  createOutreachCase: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
import {
  forgetOutreachSendOrder, indexedDbChecksStore, indexedDbQueueStore, memoryChecksStore, memoryQueueStore, purgeExpiredOutreachQueue, QUEUE_MAX_AGE_MS,
  removeOutreachQueueEntriesFor, sendSensitiveNow, sendWaitingOutreachEntriesFor, sensitiveSendable, setOutreachChecksStore, setOutreachQueueStore,
  useOutreachQueue,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import {
  attachSensitive, clashingTests, clearSentSensitive, deliverSensitive, incompleteNamed, indexedDbSensitiveStore, changeSensitive, judgeResult, keepsSensitiveHere, memorySensitiveStore, outreachSensitiveStore, removeSensitiveEntriesFor, removeSensitiveTests,
  moreResultsText, sameTestResult, sensitiveEntriesLeftFor, sensitiveInputOf, sensitiveKeptFor, sensitiveWaitingText, SENSITIVE_INVALID, stopOf,
  SENSITIVE_ORPHANED, SENSITIVE_PREGNANCY_NOT_APPLICABLE, SENSITIVE_REDACTED, testSwitchedOff,
  setOutreachSensitiveStore, type SensitiveChange, type SensitiveStore, type PendingSensitiveTests,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { SENSITIVE_TEST_OFF } from '../../../../ehr-blue/departments/outreach/screening'
import { queueSyncText } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { forgetOutreachTab, noteHeard } from '../../../../ehr-blue/departments/outreach/tabMemory'
import type { OutreachSensitiveTestInput } from '../../../../staff/api'
import { listenForReports } from '../../../reports'
import { fakeIndexedDb } from '../../../fakeIndexedDb'

/*
 * Sensitive results kept on the phone until sent (owner, 17 Dec 2026: "the save on the device should be auto"): in a
 * store of their own, sent with the health checks' rules, checked test by test against someone else's save. Fictional
 * data only.
 */

const ACCOUNT = 'staff-demo-1'
const FACILITY = 'f-1'
const test = (code: OutreachSensitiveTestInput['test'], values: Partial<OutreachSensitiveTestInput> = {}): OutreachSensitiveTestInput => ({
  test: code, result: 'non_reactive', consented: true, consentMethod: 'self', guardianName: null, hivPretestCounselled: code === 'hiv' ? true : null,
  repeatedAfterInvalid: false, resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: 'Demo Tester',
  counsellorName: ['hiv', 'syphilis', 'hbsag', 'anti_hcv'].includes(code) ? 'Demo Counsellor' : null,
  testerTrained: ['hiv', 'syphilis', 'hbsag', 'anti_hcv'].includes(code) ? true : null,
  consentNoticeVersion: 'outreach-sensitive-notice-2026-12-17b', ...values,
})
const held = (version: number, tests: OutreachSensitiveTestInput[]) => ({ caseId: 'case-1', version, tests })
/** Results kept as a save keeps them (sensitiveSave.ts), under this key, and as sent with no answer where `attempted`. */
async function keepSensitiveTests({ idempotencyKey, attempted, ...change }: SensitiveChange & { readonly idempotencyKey: string; readonly attempted: boolean }) {
  const kept = await outreachSensitiveStore()
  const { entry } = await changeSensitive(kept, change)
  // What says that these were typed on this very version names their key.
  const named = { ...entry!, idempotencyKey, attempted, ...(entry!.straight ? { straight: { ...entry!.straight, key: idempotencyKey } } : {}) }
  await kept.change(() => ({ put: [named], result: undefined }))
  return { entry: named, durable: kept.durable }
}

let store: SensitiveStore
beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset()
  forgetOutreachSendOrder()
  forgetOutreachTab()
  store = memorySensitiveStore()
  setOutreachSensitiveStore(store)
  setOutreachQueueStore(memoryQueueStore())
  setOutreachChecksStore(memoryChecksStore())
})
afterEach(() => {
  setOutreachSensitiveStore(null)
  setOutreachQueueStore(null)
  setOutreachChecksStore(null)
})

describe('sensitive results kept on the phone', () => {
  it('keeps one entry a registration, adding a later save’s tests, and keeping what Health ID held when each was first typed', async () => {
    const first = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: 2, base: { hiv: null }, attempted: true })
    const second = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' },
      tests: [test('hiv', { result: 'reactive' }), test('syphilis')], idempotencyKey: 'key-2', baseVersion: 3,
      base: { syphilis: null }, attempted: false })
    expect(second.entry.entryId).toBe(first.entry.entryId)
    expect(second.entry.tests.map(row => [row.test, row.result])).toEqual([['hiv', 'reactive'], ['syphilis', 'non_reactive']])
    // HIV was first typed on nothing held: that stays its base (its own copy was on screen since). The earlier send may have
    // landed: what Health ID holds is read before any of it goes.
    expect(second.entry.base).toEqual({ hiv: null, syphilis: null })
    expect(second.entry.baseVersion).toBe('unknown')
    expect(second.entry.previous).toEqual({ tests: [test('hiv')], idempotencyKey: 'key-1', version: 2 })
    expect(second.durable).toBe(false)
    expect(await store.list()).toHaveLength(1)
    // Another account's on the same phone are its own, and never shown to this one.
    await keepSensitiveTests({ accountId: 'staff-demo-2', facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hbsag')],
      idempotencyKey: 'key-3', baseVersion: null, base: {}, attempted: false })
    expect(await sensitiveKeptFor(ACCOUNT, FACILITY, { caseId: 'case-1' })).toMatchObject({ tests: [{ test: 'hiv' }, { test: 'syphilis' }] })
    expect((await sensitiveEntriesLeftFor('staff-demo-2')).map(entry => entry.tests.length)).toEqual([1])
  })

  it('is said only as waiting, with a count of tests: never which tests or their results', () => {
    const said = sensitiveWaitingText({ tests: [test('hiv', { result: 'reactive' }), test('genotype', { result: 'SS' })], state: 'waiting' })
    expect(said).toBe('Sensitive results waiting to send: 2')
    expect(sensitiveWaitingText({ tests: [test('hiv')], state: 'clash' })).not.toMatch(/hiv|reactive|SS/i)
  })

  it('beside a name says only “More results waiting to send”: no count, no “sensitive” (the clinical lead’s final check of #399)', () => {
    expect(moreResultsText({ state: 'waiting' })).toBe('More results waiting to send')
    for (const entry of [{ state: 'clash' as const }, { state: 'refused' as const, refusal: SENSITIVE_ORPHANED }, { state: 'refused' as const, refusal: SENSITIVE_INVALID }]) {
      expect(moreResultsText(entry)).toMatch(/^More results not sent/)
      expect(moreResultsText(entry)).not.toMatch(/\d|sensitive/i)
    }
  })

  it('sends a first save with no If-Match and takes it off the phone', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null }, attempted: false })
    api.saveOutreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(1, [test('hiv')]) })
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledWith(FACILITY, 'case-1', [test('hiv')], { idempotencyKey: 'key-1', version: null })
    expect(await store.list()).toEqual([])
  })

  it('tells the pages that have this person open, in any tab, that it is on its way: only whom it is for', async () => {
    const told: unknown[] = []
    const closed = vi.fn()
    vi.stubGlobal('BroadcastChannel', class { postMessage(data: unknown) { told.push(data) } close = closed })
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null }, attempted: false })
    api.saveOutreachSensitiveTests.mockImplementation(async () => { expect(told).toEqual(['case-1']); return { sensitiveTests: held(1, [test('hiv')]) } })
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    expect(told).toEqual(['case-1'])
    expect(closed).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('typed with no read: read first, sent on its version when no test of these was saved by someone else, kept to check otherwise', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: 'unknown', base: null, attempted: false })
    // Someone else recorded hepatitis B meanwhile: each test is its own row, so HIV goes on their version.
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(4, [test('hbsag', { testerName: 'Other Tester' })]) })
    api.saveOutreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(5, [test('hbsag'), test('hiv')]) })
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![3]).toEqual({ idempotencyKey: 'key-1', version: 4 })

    const again = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-2' }, tests: [test('syphilis')],
      idempotencyKey: 'key-2', baseVersion: 'unknown', base: null, attempted: false })
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [test('syphilis', { result: 'reactive', testerName: 'Other Tester' })]) })
    expect(await deliverSensitive(store, again.entry)).toEqual({ kind: 'clash' })
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect((await store.list())[0]).toMatchObject({ state: 'clash' })
  })

  it('an earlier send that landed is done without sending again; a clash is read and sent once more with a new key when it isn’t theirs', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv', { result: 'invalid' })],
      idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: null }, attempted: true })
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [test('hiv')]) })
    // Kept again after a lost answer: the earlier send is looked for, and what Health ID holds is this one already.
    const { entry: newer } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1b', baseVersion: 1, base: { hiv: null }, attempted: false })
    expect(newer.previous?.idempotencyKey).toBe('key-1')
    expect(await deliverSensitive(store, newer)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    expect(entry.entryId).toBe(newer.entryId)
    expect(await store.list()).toEqual([])

    const { entry: other } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-3' }, tests: [test('anti_hcv')],
      idempotencyKey: 'key-3', baseVersion: 1, base: { anti_hcv: null }, attempted: true })
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [test('genotype', { result: 'AA' })]) })
    api.saveOutreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(3, [test('genotype', { result: 'AA' }), test('anti_hcv')]) })
    expect(await deliverSensitive(store, other)).toMatchObject({ kind: 'sent' })
    const [first, second] = api.saveOutreachSensitiveTests.mock.calls.map(call => call[3] as { idempotencyKey: string; version: number })
    expect(first).toEqual({ idempotencyKey: 'key-3', version: 1 })
    expect(second!.version).toBe(2)
    expect(second!.idempotencyKey).not.toBe('key-3')
    expect(await store.list()).toEqual([])
  })

  it('judges what Health ID holds test by test', () => {
    const entry = { tests: [test('hiv', { result: 'reactive' })], base: { hiv: test('hiv') }, previous: undefined, savedAt: '2026-12-28T08:00:00.000Z' }
    expect(clashingTests(held(3, [test('hiv')]), entry)).toEqual([])
    expect(clashingTests(held(3, [test('hiv', { result: 'invalid' })]), entry)).toEqual(['hiv'])
    expect(clashingTests(null, { tests: [test('hiv')], base: {}, previous: undefined, savedAt: '2026-12-28T08:00:00.000Z' })).toEqual([])
  })

  it('keeps Health ID’s refusal in fixed words: a test switched off at the facility', async () => {
    const reports = listenForReports()
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('syphilis', { result: 'reactive' })],
      idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(409, 'The syphilis rapid test reactive', { code: 'OUTREACH_SENSITIVE_TEST_OFF' }))
    expect(await deliverSensitive(store, entry)).toEqual({ kind: 'refused', refusal: SENSITIVE_TEST_OFF })
    expect((await store.list())[0]).toMatchObject({ state: 'refused', refusal: SENSITIVE_TEST_OFF })
    expect(reports.sent()).not.toMatch(/syphilis|reactive|Demo Tester/i)
    reports.stop()
  })

  it('reads which test is switched off only from its own refusal', () => {
    expect(testSwitchedOff(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'hiv' } }))).toBe('hiv')
    for (const other of [new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF' }), new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: [] }),
      new HidApiError(409, 'x', { code: 'VERSION_CONFLICT', details: { test: 'hiv' } }), new Error('x')]) expect(testSwitchedOff(other)).toBeNull()
  })

  it('takes from a saved result only what a save carries, so nothing Outreach only answers is kept or sent', () => {
    const saved = { ...test('hiv', { result: 'reactive' }), version: 3, recordedAt: '2026-12-17T09:40:00.000Z', recordedByMembershipId: 'membership-demo-2',
      updatedAt: '2026-12-17T09:40:00.000Z' }
    expect(sensitiveInputOf(saved)).toEqual(test('hiv', { result: 'reactive' }))
  })

  it('with no signal, still waits; sent now with signal', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    expect(await sendSensitiveNow(entry.entryId)).toEqual({ kind: 'unsent', reason: 'connection' })
    expect((await store.list())[0]).toMatchObject({ state: 'waiting', attempted: true })
    api.saveOutreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(1, [test('hiv')]) })
    expect(await sendSensitiveNow(entry.entryId)).toMatchObject({ kind: 'sent' })
    // The same key both times: saved once.
    expect(api.saveOutreachSensitiveTests.mock.calls.map(call => (call[3] as { idempotencyKey: string }).idempotencyKey)).toEqual(['key-1', 'key-1'])
    expect(await store.list()).toEqual([])
  })

  it('for a registration still on the phone: sent after it, named by the case Health ID made', async () => {
    const queue = memoryQueueStore()
    setOutreachQueueStore(queue)
    await queue.put({ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', accountId: ACCOUNT, facilityId: FACILITY, savedAt: new Date().toISOString(),
      state: 'waiting', input: { fullName: 'Ada Bello', sex: 'female', ageYears: 30 } })
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' },
      tests: [test('pregnancy', { result: 'negative' })], idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    api.createOutreachCase.mockResolvedValue({ id: 'case-9' })
    api.saveOutreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(1, [test('pregnancy', { result: 'negative' })]) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledWith(FACILITY, 'case-9', [test('pregnancy', { result: 'negative' })], { idempotencyKey: 'key-1', version: null })
    expect(await store.list()).toEqual([])
  })

  it('merges a registration’s results into those kept for its case', async () => {
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-9' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' },
      tests: [test('hbsag')], idempotencyKey: 'key-2', baseVersion: null, base: {}, attempted: false })
    await attachSensitive(store, { accountId: ACCOUNT, facilityId: FACILITY, localCommandId: 'cmd-1' }, 'case-9')
    const [only, ...rest] = await store.list()
    expect(rest).toEqual([])
    expect(only!.target).toEqual({ caseId: 'case-9' })
    expect(only!.tests.map(row => row.test).sort()).toEqual(['hbsag', 'hiv'])
  })

  it('deletes them after 14 days, with a registration gone from the phone, and on signing out', async () => {
    const now = Date.now()
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    // Kept by an earlier version of the site: one date for the whole entry.
    await store.change(all => ({ put: all.map(({ since: _since, ...entry }) => ({ ...entry, savedAt: new Date(now - QUEUE_MAX_AGE_MS - 1000).toISOString(), keptAt: new Date(now - QUEUE_MAX_AGE_MS - 1000).toISOString() })), result: undefined }))
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { localCommandId: 'gone', temporaryPatientId: 'tmp' }, tests: [test('hiv')],
      idempotencyKey: 'key-2', baseVersion: null, base: {}, attempted: false })
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-2' }, tests: [test('hiv')],
      idempotencyKey: 'key-3', baseVersion: null, base: {}, attempted: false })
    noteHeard(new Date(now).toISOString())
    expect(await purgeExpiredOutreachQueue(now)).toBe(1)
    expect(await store.list()).toHaveLength(2)
    expect(await removeOutreachQueueEntriesFor(ACCOUNT)).toBe(2)
    expect(await store.list()).toEqual([])
    expect(await removeSensitiveEntriesFor(ACCOUNT)).toBe(0)
  })

  it('signing out: what couldn’t be deleted the first time is tried once more', async () => {
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    const change = store.change
    let failed = 0
    setOutreachSensitiveStore({ ...store, change: async apply => { if (!failed) { failed += 1; throw new Error('stopped') } return change(apply) } })
    expect(await removeSensitiveEntriesFor(ACCOUNT)).toBe(1)
    expect([failed, await store.list()]).toEqual([1, []])
  })

  it('a save for a registration sent meanwhile goes to the case Health ID made for it, and is sent (review blocker)', async () => {
    const queue = memoryQueueStore()
    setOutreachQueueStore(queue)
    await queue.put({ localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1', accountId: ACCOUNT, facilityId: FACILITY, savedAt: new Date().toISOString(),
      state: 'waiting', input: { fullName: 'Ada Bello', sex: 'female', ageYears: 30 } })
    const pending = { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' }
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: pending, tests: [test('hbsag')], idempotencyKey: 'key-1',
      baseVersion: null, base: {}, attempted: false })
    api.createOutreachCase.mockResolvedValue({ id: 'case-1' })
    api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, _case: string, _tests: unknown, { version }: { version: number | null }) => {
      if (api.saveOutreachSensitiveTests.mock.calls.length === 1) return { sensitiveTests: held(1, [test('hbsag')]) }
      // Health ID holds the first save now: a second save on nothing is someone else's first.
      if (version === null) throw new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' })
      return { sensitiveTests: held(2, [test('hbsag'), test('syphilis')]) }
    })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(await store.list()).toEqual([])
    // Saved again on the registration as typed for: kept for the case it became, never under a registration gone from here.
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: pending, tests: [test('syphilis')], idempotencyKey: 'key-2',
      baseVersion: null, base: {}, attempted: false })
    expect(entry.target).toEqual({ caseId: 'case-1' })
    expect((await store.list()).map(kept => kept.target)).toEqual([{ caseId: 'case-1' }])
    expect(sensitiveSendable(entry, [])).toBe(true)
    // The section, still open on the registration, finds them there.
    expect(await sensitiveKeptFor(ACCOUNT, FACILITY, pending)).toMatchObject({ entryId: entry.entryId })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(1, [test('hbsag')]), offers: { sensitiveTests: ['hbsag', 'syphilis'] } })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    // Typed on nothing read for the case: read first, then sent on the version Health ID holds.
    expect(api.saveOutreachSensitiveTests).toHaveBeenLastCalledWith(FACILITY, 'case-1', [test('syphilis')], { idempotencyKey: 'key-2', version: 1 })
    expect(await store.list()).toEqual([])
  })

  it('keeps a refusal naming a missing field (only an older Outreach names one) in the general fixed words: no "trained" rule', async () => {
    const reports = listenForReports()
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' },
      tests: [test('hiv', { counsellorName: null, testerTrained: null })], idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(422, 'Name who tested Demo', {
      code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE', details: { test: 'hiv', field: 'counsellorName' } }))
    expect(await deliverSensitive(store, entry)).toEqual({ kind: 'refused', refusal: SENSITIVE_INVALID })
    expect(SENSITIVE_INVALID).not.toMatch(/trained|Demo/)
    // A pregnancy result refused (only for someone registered as male, outreach-api 0171) says so.
    expect(SENSITIVE_PREGNANCY_NOT_APPLICABLE).toBe('A pregnancy test can’t be recorded for someone registered as male.')
    // Any other field missing: the general words.
    const other = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-2' }, tests: [test('syphilis')],
      idempotencyKey: 'key-2', baseVersion: null, base: {}, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(422, 'x', {
      code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE', details: { test: 'syphilis', field: 'referredTo' } }))
    expect(await deliverSensitive(store, other.entry)).toEqual({ kind: 'refused', refusal: SENSITIVE_INVALID })
    expect(reports.sent()).not.toMatch(/Demo|hiv|syphilis/i)
    reports.stop()
  })

  it('reads a field as missing only from OUTREACH_SENSITIVE_TEST_INCOMPLETE (review nit)', () => {
    const named = { code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE', details: { test: 'hiv', field: 'counsellorName' } }
    expect(incompleteNamed(new HidApiError(422, 'x', named))).toEqual({ field: 'counsellorName', test: 'hiv' })
    for (const code of ['OUTREACH_SENSITIVE_TEST_RESULT_INVALID', 'VALIDATION_FAILED']) {
      expect(incompleteNamed(new HidApiError(422, 'x', { ...named, code }))).toBeNull()
    }
    expect(incompleteNamed(new Error('OUTREACH_SENSITIVE_TEST_INCOMPLETE'))).toBeNull()
    expect(incompleteNamed(new HidApiError(422, 'x', { code: 'OUTREACH_SENSITIVE_TEST_INCOMPLETE' }))).toBeNull()
  })

  it('a save made on the page goes on top of what Health ID holds: only this volunteer’s tests, and those someone else recorded otherwise are named', async () => {
    const mine = [test('hiv', { result: 'reactive' }), test('syphilis', { result: 'reactive' }), test('genotype', { result: 'AS' })]
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: mine,
      idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: test('hiv'), syphilis: test('syphilis'), genotype: null }, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    // Since then: someone else changed syphilis to invalid, and recorded the same genotype this volunteer did.
    const now = held(2, [test('hiv'), test('syphilis', { result: 'invalid' }), test('genotype', { result: 'AS' })])
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: now })
    api.saveOutreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(3, mine) })
    const onRead = vi.fn()
    expect(await deliverSensitive(store, entry, { insist: new Set(['hiv', 'syphilis', 'genotype']), onRead })).toEqual({ kind: 'sent', saved: held(3, mine), over: ['syphilis'] })
    expect((api.saveOutreachSensitiveTests.mock.calls[1]![2] as OutreachSensitiveTestInput[]).map(row => [row.test, row.result])).toEqual([['hiv', 'reactive'], ['syphilis', 'reactive']])
    expect(onRead.mock.calls).toEqual([[now]])
    expect(await store.list()).toEqual([])
  })
  it('judges each result by one rule: there already, free to go, or someone else’s that nobody here has seen', () => {
    const mine = test('hiv', { testerName: 'Tester A' })
    expect(judgeResult(undefined, mine, null)).toBe('free')
    expect(judgeResult(mine, mine, null)).toBe('there')
    // What was on screen when it was typed, or this device's own earlier result.
    expect(judgeResult(test('hiv', { result: 'invalid' }), mine, test('hiv', { result: 'invalid' }))).toBe('free')
    expect(judgeResult(test('hiv', { result: 'invalid' }), mine, null, [test('hiv', { result: 'reactive' }), test('hiv', { result: 'invalid' })])).toBe('free')
    // Another test's own row says nothing of this one.
    expect(judgeResult(test('hiv', { result: 'invalid' }), mine, null, [{ ...test('hiv', { result: 'invalid' }), test: 'syphilis' }])).toBe('theirs')
    // The same result by another tester, or with another follow-up, is not a clash: both are kept. Another result is.
    expect(judgeResult(test('hiv', { testerName: 'Tester B' }), mine, null)).toBe('free')
    expect(judgeResult(test('hiv', { result: 'reactive' }), mine, null)).toBe('theirs')
    expect(judgeResult(test('hiv', { referredTo: 'Demo clinic' }), mine, null)).toBe('free')
    // Typed on nothing read: anything else there was never seen.
    expect(judgeResult(test('hiv', { result: 'invalid' }), mine, undefined)).toBe('theirs')
    expect(clashingTests(held(2, [test('hiv', { testerName: 'Tester B' })]), { tests: [mine], base: { hiv: null }, savedAt: '2026-12-28T08:00:00.000Z' })).toEqual([])
    expect(clashingTests(held(2, [test('hiv', { result: 'reactive' })]), { tests: [mine], base: { hiv: null }, savedAt: '2026-12-28T08:00:00.000Z' })).toEqual(['hiv'])
  })
  it('compares who tested and counselled, and the tick, test by test; one kept or answered without them is as not given', () => {
    expect(sameTestResult(test('hiv'), test('hiv', { counsellorName: 'Someone Else' }))).toBe(false)
    expect(sameTestResult(test('hiv'), test('hiv', { testerTrained: false }))).toBe(false)
    const { counsellorName: _name, testerTrained: _trained, ...older } = test('genotype', { result: 'SS' })
    expect(sameTestResult(older, test('genotype', { result: 'SS' }))).toBe(true)
    expect(sameTestResult(test('genotype', { result: 'SS', testerTrained: false }), test('genotype', { result: 'SS' }))).toBe(true)
  })

  it('takes only the tests a save settled off the phone, and judges the rest before they are sent', async () => {
    const target = { caseId: 'case-1' }
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target, tests: [test('hiv', { result: 'reactive' }), test('syphilis')],
      idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: null, syphilis: null }, attempted: true })
    const [before] = await store.list()
    const left = await removeSensitiveTests(store, ACCOUNT, FACILITY, target, new Set(['syphilis', 'genotype'])) as PendingSensitiveTests
    expect(left).toMatchObject({ entryId: before!.entryId, savedAt: before!.savedAt, state: 'waiting', baseVersion: 'unknown', base: { hiv: null }, attempted: false,
      // Sent once with no answer: it may be stored, so it is looked for first.
      previous: { idempotencyKey: 'key-1', version: 1, tests: before!.tests } })
    expect(left.tests.map(row => row.test)).toEqual(['hiv'])
    expect(left.idempotencyKey).not.toBe('key-1')
    // Someone else recorded HIV meanwhile: kept to check, never sent over theirs.
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(3, [test('hiv', { result: 'invalid' }), test('syphilis')]) })
    expect(await deliverSensitive(store, left)).toEqual({ kind: 'clash' })
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    // A test that isn't kept changes nothing; the last one takes the entry with it. Another account's is never touched.
    expect(await removeSensitiveTests(store, ACCOUNT, FACILITY, target, new Set(['syphilis']))).toMatchObject({ state: 'clash' })
    expect(await removeSensitiveTests(store, 'staff-demo-2', FACILITY, target, new Set(['hiv']))).toBeNull()
    expect(await store.list()).toHaveLength(1)
    expect(await removeSensitiveTests(store, ACCOUNT, FACILITY, target, new Set(['hiv']))).toBeNull()
    expect(await store.list()).toEqual([])
  })

  it('a save given up: only what it wrote goes, never a result typed since, and one not written yet never is', async () => {
    const target = { caseId: 'case-1' }
    const change = { accountId: ACCOUNT, facilityId: FACILITY, target, base: null, baseVersion: null }
    const first = (await changeSensitive(store, { ...change, tests: [test('hiv', { result: 'reactive' }), test('syphilis')] })).entry!
    await new Promise(done => { setTimeout(done, 5) })
    await changeSensitive(store, { ...change, tests: [test('hiv', { result: 'invalid' })] })
    await removeSensitiveTests(store, ACCOUNT, FACILITY, target, new Set(['hiv', 'syphilis']), first)
    expect((await store.list()).flatMap(entry => entry.tests.map(row => [row.test, row.result]))).toEqual([['hiv', 'invalid']])
    const written = vi.fn()
    expect((await changeSensitive(store, { ...change, tests: [test('genotype', { result: 'SS' })], wanted: () => false, onWrite: written })).entry).toBeNull()
    expect((await store.list()).flatMap(entry => entry.tests.map(row => row.test))).toEqual(['hiv'])
    expect(written).not.toHaveBeenCalled()
  })

  it('sends the results nobody else touched, and stops only the one someone else recorded otherwise', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' },
      tests: [test('hiv', { result: 'reactive' }), test('syphilis')], idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: null, syphilis: null }, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [test('hiv', { result: 'invalid', testerName: 'Other Tester' })]) })
    api.saveOutreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(3, [test('hiv', { result: 'invalid' }), test('syphilis')]) })
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests.mock.calls.map(call => (call[2] as OutreachSensitiveTestInput[]).map(row => row.test))).toEqual([['hiv', 'syphilis'], ['syphilis']])
    const [left] = await store.list()
    expect(left).toMatchObject({ state: 'clash', tests: [{ test: 'hiv', result: 'reactive' }] })
    expect(stopOf(left!, 'hiv')).toBe('clash')
    expect(stopOf(left!, 'syphilis')).toBeUndefined()
    // Nothing of it goes again by itself.
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2)
  })

  it('says what waits and what doesn’t when only some were stopped; a new save of the others leaves the stopped one stopped', async () => {
    const target = { caseId: 'case-1' }
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target, tests: [test('hiv', { result: 'reactive' })],
      idempotencyKey: 'key-1', baseVersion: 'unknown', base: null, attempted: false })
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [test('hiv', { result: 'invalid' })]) })
    expect(await deliverSensitive(store, entry)).toEqual({ kind: 'clash' })
    const { entry: more } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target, tests: [test('syphilis')],
      idempotencyKey: 'key-2', baseVersion: 2, base: { syphilis: null }, attempted: false })
    expect(more.state).toBe('waiting')
    expect([stopOf(more, 'hiv'), stopOf(more, 'syphilis')]).toEqual(['clash', undefined])
    expect(sensitiveWaitingText(more)).toBe('Sensitive results waiting to send: 1. Not sent: 1 (open this person’s registration with signal to check them)')
    expect(moreResultsText(more)).toMatch(/^More results not sent/)
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(2, [test('hiv', { result: 'invalid' })]) })
    api.saveOutreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(3, [test('hiv', { result: 'invalid' }), test('syphilis')]) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachSensitiveTests.mock.calls.map(call => (call[2] as OutreachSensitiveTestInput[]).map(row => row.test))).toEqual([['syphilis']])
    expect((await store.list()).map(kept => [kept.state, kept.tests.map(row => row.test)])).toEqual([['clash', ['hiv']]])
    // Saved again after it was checked: it stands on what was read since, and goes.
    const { entry: again } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target, tests: [test('hiv', { result: 'reactive' })],
      idempotencyKey: 'key-3', baseVersion: 3, base: { hiv: test('hiv', { result: 'invalid' }) }, attempted: false })
    expect(stopOf(again, 'hiv')).toBeUndefined()
    expect(again.base).toEqual({ hiv: test('hiv', { result: 'invalid' }) })
  })

  it('a test switched off here since never stops the others: it is stopped, and they are sent', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' },
      tests: [test('hiv'), test('genotype', { result: 'AS' })], idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null, genotype: null }, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'genotype' } }))
    api.saveOutreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(1, [test('hiv')]) })
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    const [first, second] = api.saveOutreachSensitiveTests.mock.calls
    expect((second![2] as OutreachSensitiveTestInput[]).map(row => row.test)).toEqual(['hiv'])
    expect((second![3] as { idempotencyKey: string }).idempotencyKey).not.toBe((first![3] as { idempotencyKey: string }).idempotencyKey)
    const [left] = await store.list()
    expect(left).toMatchObject({ state: 'refused', refusal: SENSITIVE_TEST_OFF, tests: [{ test: 'genotype' }] })
    expect(stopOf(left!, 'genotype')).toEqual({ refusal: SENSITIVE_TEST_OFF })
  })

  it('takes back only what was never sent: one sent with no answer may be at Health ID', async () => {
    const target = { caseId: 'case-1' }
    const change = { accountId: ACCOUNT, facilityId: FACILITY, target, tests: [], base: null, baseVersion: 'unknown' as const }
    await keepSensitiveTests({ ...change, tests: [test('hiv')], idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null }, attempted: true })
    await changeSensitive(store, { ...change, tests: [test('syphilis')], base: { syphilis: null } })
    const first = await changeSensitive(store, { ...change, back: [{ test: 'syphilis', to: null }] })
    expect([first.taken, first.recalled]).toEqual([['syphilis'], []])
    expect(first.entry!.tests.map(row => row.test)).toEqual(['hiv'])
    const second = await changeSensitive(store, { ...change, back: [{ test: 'hiv', to: null }] })
    expect([second.taken, second.recalled, second.entry]).toEqual([[], ['hiv'], null])
    expect(second.own).toEqual([test('hiv')])
    expect(await store.list()).toEqual([])
    // Being sent just now, nothing was "never sent".
    await changeSensitive(store, { ...change, tests: [test('syphilis')], base: { syphilis: null } })
    expect(await changeSensitive(store, { ...change, back: [{ test: 'syphilis', to: null }], sending: true })).toMatchObject({ taken: [], recalled: ['syphilis'], own: [test('syphilis')] })
  })
  it('the same result with no names never wipes the tester or the agreement someone else recorded', async () => {
    const theirs = held(2, [test('hiv', { testerName: 'Tester B', counsellorName: 'Counsellor B', consentMethod: 'guardian', guardianName: 'Demo Parent' })])
    const bare = test('hiv', { testerName: null, counsellorName: null, testerTrained: null, consented: false, consentMethod: null, consentNoticeVersion: null })
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [bare],
      idempotencyKey: 'key-1', baseVersion: 'unknown', base: null, attempted: false })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: theirs })
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    expect(await store.list()).toEqual([])
  })

  it('never takes this volunteer’s own earlier saves, whose answers were lost, for someone else’s: the last, or one before it', async () => {
    const target = { caseId: 'case-1' }
    const typed = (result: 'invalid' | 'non_reactive' | 'reactive', idempotencyKey: string, attempted: boolean) => keepSensitiveTests({
      accountId: ACCOUNT, facilityId: FACILITY, target, tests: [test('hiv', { result })], idempotencyKey, baseVersion: null, base: { hiv: null }, attempted })
    await typed('invalid', 'key-1', true)
    await typed('non_reactive', 'key-2', true)
    const { entry } = await typed('reactive', 'key-3', false)
    // The first one landed; the second never did.
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(1, [test('hiv', { result: 'invalid' })]) })
    api.saveOutreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(2, [test('hiv', { result: 'reactive' })]) })
    expect(await deliverSensitive(store, entry)).toEqual({ kind: 'sent', saved: held(2, [test('hiv', { result: 'reactive' })]) })
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledWith(FACILITY, 'case-1', [test('hiv', { result: 'reactive' })], { idempotencyKey: 'key-3', version: 1 })
  })

  it('a save that went over someone else’s result on the page and got no answer is never sent over it again by the phone', async () => {
    const lost = new TypeError('offline')
    const save = async () => {
      const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
        idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null }, attempted: false })
      api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' })).mockRejectedValueOnce(lost)
      api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(1, [test('hiv', { result: 'reactive', testerName: 'Other Tester' })]) })
      await expect(deliverSensitive(store, entry, { insist: new Set(['hiv']) })).rejects.toBe(lost)
      const [kept] = await store.list()
      // What it was typed on stays: nothing held, never the other person's result.
      expect(kept).toMatchObject({ base: { hiv: null }, baseVersion: 'unknown', over: ['hiv'], state: 'waiting' })
      return kept!
    }
    // It never arrived: theirs is still there, so it is stopped and shown for checking.
    const first = await save()
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(1, [test('hiv', { result: 'reactive', testerName: 'Other Tester' })]) })
    expect(await deliverSensitive(store, first)).toEqual({ kind: 'clash' })
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(2)
    await removeSensitiveEntriesFor(ACCOUNT)
    // It did arrive: done, and still known to have gone over theirs.
    const second = await save()
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [test('hiv')]) })
    expect(await deliverSensitive(store, second)).toMatchObject({ kind: 'sent', over: ['hiv'] })
    expect(await store.list()).toEqual([])
  })

  it('a result put back as it was goes only over this device’s own slip, never over someone else’s newer result', async () => {
    const change = { accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, baseVersion: 'unknown' as const }
    const before = test('hiv', { testerName: 'Demo Nurse' })
    const slip = test('hiv', { result: 'invalid' })
    const putBack = async () => {
      await keepSensitiveTests({ ...change, tests: [slip], base: { hiv: before }, idempotencyKey: 'key-1', attempted: true })
      return (await changeSensitive(store, { ...change, tests: [], base: null, back: [{ test: 'hiv', to: before }] })).entry!
    }
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [slip]) })
    api.saveOutreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(3, [before]) })
    expect(await deliverSensitive(store, await putBack())).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests.mock.calls[0]![2]).toEqual([before])
    // Someone else recorded reactive since: it stays, and nothing is left to send.
    const newer = held(4, [test('hiv', { result: 'reactive', testerName: 'Other Tester' })])
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: newer })
    expect(await deliverSensitive(store, await putBack())).toEqual({ kind: 'sent', saved: newer, left: ['hiv'] })
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(await store.list()).toEqual([])
  })

  it('a save made while an earlier one is on its way is read and judged before it goes', async () => {
    const change = { accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, base: null, baseVersion: 'unknown' as const }
    const { entry } = await keepSensitiveTests({ ...change, tests: [test('hiv')], idempotencyKey: 'key-1', attempted: false })
    const theirs = test('syphilis', { result: 'reactive', testerName: 'Other Tester' })
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(1, [theirs]) })
    api.saveOutreachSensitiveTests.mockImplementationOnce(async () => {
      await changeSensitive(store, { ...change, tests: [test('syphilis')], sending: true })
      return { sensitiveTests: held(2, [theirs, test('hiv')]) }
    })
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    const [left] = await store.list()
    expect(left).toMatchObject({ baseVersion: 'unknown', state: 'waiting' })
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [theirs, test('hiv')]) })
    expect(await deliverSensitive(store, left!)).toEqual({ kind: 'clash' })
    // HIV landed, so only the one someone else recorded otherwise is kept, to check.
    expect((await store.list()).map(kept => kept.tests.map(row => row.test))).toEqual([['syphilis']])
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
  })

  it('other people’s saves of other tests, one after another, never make a result look like someone else’s: it waits', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null }, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    let version = 0
    api.outreachSensitiveTests.mockImplementation(async () => ({ sensitiveTests: held(version += 1, [test('hbsag')]) }))
    expect(await deliverSensitive(store, entry)).toEqual({ kind: 'waiting', crowded: true })
    const [left] = await store.list()
    expect([left!.state, stopOf(left!, 'hiv')]).toEqual(['waiting', undefined])
  })

  it.each([
    ['PHC Ward 12', 'PHC Ward 1', 'PHC Ward 12; PHC Ward 1'],
    ['PHC Ward 1', 'PHC Ward 12', 'PHC Ward 1; PHC Ward 12'],
    ['PHC Ward 12; Demo Clinic', 'Demo Clinic', 'PHC Ward 12; Demo Clinic'],
    ['Demo Clinic', 'PHC Ward 1; Demo Clinic', 'PHC Ward 1; Demo Clinic'],
    ['Demo Clinic; PHC Ward 1', 'PHC Ward 2; Demo Clinic', 'Demo Clinic; PHC Ward 1; PHC Ward 2'],
    ['Demo Clinic', 'Demo Clinic ; PHC Ward 1', 'Demo Clinic ; PHC Ward 1'],
    ['Demo Clinic; PHC Ward 2', 'Demo Clinic;PHC Ward 1;', 'Demo Clinic; PHC Ward 2; PHC Ward 1'],
  ])('two people referred them: %s there and %s here become %s, each a whole name', async (theirs, mine, both) => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' },
      tests: [test('hiv', { result: 'reactive', referredTo: mine })], idempotencyKey: 'key-1', baseVersion: 'unknown', base: { hiv: null }, attempted: false })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(2, [test('hiv', { result: 'reactive', referredTo: theirs })]) })
    api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, _case: string, tests: OutreachSensitiveTestInput[]) => ({ sensitiveTests: held(3, tests) }))
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests.mock.calls.map(call => (call[2] as OutreachSensitiveTestInput[])[0]!.referredTo)).toEqual(theirs === both ? [] : [both])
  })

  it.each([
    ['A; B', 'A', 'A; B; D', 'A; D'],
    ['A', 'B', 'A; D', 'D; B'],
    ['A', '', 'A; D', 'D'],
    ['A; B', 'A; B; C', 'B', 'B; C'],
    ['A', 'A', 'A; D', 'A; D'],
    ['A', 'A', '', null],
    ['A', 'A; B', '', 'B'],
    ['A; B', 'A', 'B', null],
  ])('a place either took off stays off: seen %s, typed %s here, %s there now: %s', async (seen, mine, theirs, both) => {
    const row = (referredTo: string) => test('hiv', { result: 'reactive', referredTo: referredTo || null })
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' },
      tests: [{ ...row(mine), posttestCounselled: true }], idempotencyKey: 'key-1', baseVersion: 'unknown', base: { hiv: row(seen) }, attempted: false })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(2, [row(theirs)]) })
    api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, _case: string, tests: OutreachSensitiveTestInput[]) => ({ sensitiveTests: held(3, tests) }))
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests.mock.calls.map(call => (call[2] as OutreachSensitiveTestInput[])[0]!.referredTo)).toEqual([both])
  })

  it.each(['the result', 'the name'])('a result and a name alone, kept apart and joined with %s the newer: the result is kept, as a result', async newer => {
    const pending = { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' }
    const name = { accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv', { testerName: 'Ada' })], nameOnly: new Set(['hiv']), idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: test('hiv') }, attempted: false }
    const result = { accountId: ACCOUNT, facilityId: FACILITY, target: pending, tests: [test('hiv', { result: 'reactive' })], idempotencyKey: 'key-2', baseVersion: null, base: { hiv: null }, attempted: false }
    await keepSensitiveTests(name)
    await keepSensitiveTests(result)
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    await store.change(all => ({ put: all.map(entry => ({ ...entry, keptAt: at(('caseId' in entry.target) === (newer === 'the name') ? 1 : 5) })), result: undefined }))
    await attachSensitive(store, { accountId: ACCOUNT, facilityId: FACILITY, localCommandId: 'cmd-1' }, 'case-1')
    const [joined, ...more] = await store.list()
    expect([more, joined!.tests.map(row => row.result), joined!.nameOnly, joined!.base]).toEqual([[], ['reactive'], undefined, { hiv: null }])
    // Someone else recorded another since: it is stopped, to be checked, never dropped.
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(3, [test('hiv', { result: 'invalid', testerName: 'Other Tester' })]) })
    expect(await deliverSensitive(store, joined!)).toEqual({ kind: 'clash' })
    expect((await store.list()).map(entry => entry.tests.map(row => row.result))).toEqual([['reactive']])
  })

  it('only a name was to go, and someone else has recorded another result since: the list never says that results were sent', async () => {
    const told = vi.fn()
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined, { onPassed: told }))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv', { testerName: 'Ada' })], nameOnly: new Set(['hiv']),
      idempotencyKey: 'key-1', baseVersion: 'unknown', base: { hiv: test('hiv') }, attempted: false })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(3, [test('hiv', { result: 'reactive', testerName: 'Other Tester' })]) })
    // By itself, as once there is signal: the list is told too.
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(told).toHaveBeenCalledTimes(1))
    expect(queueSyncText(told.mock.calls[0]![0])).toBe('What you added to 1 person’s sensitive results wasn’t saved: someone else has recorded another result since.')
    expect([api.saveOutreachSensitiveTests.mock.calls.length, await store.list()]).toEqual([0, []])
  })

  it('results today’s version said Health ID couldn’t accept are tried once more; refused then, they stay so', async () => {
    await store.change(() => ({ put: [{ entryId: 'old', accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv', { result: 'reactive' })], idempotencyKey: 'key-1', baseVersion: null, base: {},
      attempted: true, savedAt: new Date().toISOString(), keptAt: new Date().toISOString(), state: 'refused', refusal: SENSITIVE_INVALID } as PendingSensitiveTests], result: undefined }))
    const [old] = await store.list()
    expect(sensitiveSendable(old!, [])).toBe(true)
    // Judged against what Health ID holds first, never sent straight over it.
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null })
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    expect(await sendSensitiveNow('old')).toMatchObject({ kind: 'refused' })
    expect(api.outreachSensitiveTests).toHaveBeenCalledTimes(1)
    const [after] = await store.list()
    expect(stopOf(after!, 'hiv')).toEqual({ refusal: SENSITIVE_INVALID })
    expect(sensitiveSendable(after!, [])).toBe(false)
  })

  it('only who tested goes with a result sent before: never over another result recorded since, and only while that is unsent is it one', async () => {
    const names = { accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, nameOnly: new Set(['hiv']), baseVersion: 1, attempted: false } as const
    const passed = vi.fn()
    const { entry } = await keepSensitiveTests({ ...names, tests: [test('hiv', { testerName: 'Ada' })], base: { hiv: test('hiv', { testerName: null }) }, idempotencyKey: 'key-1' })
    expect(entry.nameOnly).toEqual(['hiv'])
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(2, [test('hiv', { result: 'reactive', testerName: 'Other Tester' })]) })
    expect(clashingTests(held(2, [test('hiv', { result: 'reactive', testerName: 'Other Tester' })]) as never, entry)).toEqual([])
    expect(await deliverSensitive(store, entry, { onPassed: passed })).toMatchObject({ kind: 'sent' })
    expect(passed.mock.calls).toEqual([[['hiv']]])
    expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1)
    expect(await store.list()).toEqual([])
    // A result typed here that is still unsent stays one, whatever is corrected in it: someone else's is asked about.
    await keepSensitiveTests({ ...names, nameOnly: undefined, target: { caseId: 'case-2' }, tests: [test('hiv')], base: { hiv: null }, baseVersion: 'unknown', idempotencyKey: 'key-2' })
    const { entry: corrected } = await keepSensitiveTests({ ...names, target: { caseId: 'case-2' }, tests: [test('hiv', { testerName: 'Ada' })], base: { hiv: null }, idempotencyKey: 'key-3' })
    expect(corrected.nameOnly).toBeUndefined()
    expect(await deliverSensitive(store, corrected)).toEqual({ kind: 'clash' })
    // And one whose result is typed after its name is a result again.
    await keepSensitiveTests({ ...names, target: { caseId: 'case-3' }, tests: [test('hiv', { testerName: 'Ada' })], base: { hiv: test('hiv') }, idempotencyKey: 'key-4' })
    const { entry: typed } = await keepSensitiveTests({ ...names, nameOnly: undefined, target: { caseId: 'case-3' }, tests: [test('hiv', { result: 'reactive', testerName: 'Ada' })], base: { hiv: test('hiv') }, idempotencyKey: 'key-5' })
    expect(typed.nameOnly).toBeUndefined()
  })

  it('a follow-up kept with no names by an earlier version of the site never wipes those it was typed on', async () => {
    const row = test('hiv', { result: 'reactive', testerName: 'Demo Nurse', counsellorName: 'Demo Counsellor', consentMethod: 'guardian', guardianName: 'Demo Parent', resultGivenInPerson: false })
    const bare = { ...row, testerName: null, counsellorName: null, consented: false, consentMethod: null, guardianName: null, consentNoticeVersion: null, resultGivenInPerson: true }
    await store.change(() => ({ put: [{ entryId: 'entry-1', accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [bare], idempotencyKey: 'key-1', baseVersion: 1,
      base: { hiv: row }, attempted: false, savedAt: '2026-12-18T09:00:00.000Z', keptAt: '2026-12-18T09:00:00.000Z', state: 'waiting' }], result: undefined }))
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(1, [row]) })
    api.saveOutreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(2, [{ ...row, resultGivenInPerson: true }]) })
    expect(await sendSensitiveNow('entry-1')).toMatchObject({ kind: 'sent' })
    expect(sameTestResult(api.saveOutreachSensitiveTests.mock.calls[0]![2][0], { ...row, resultGivenInPerson: true })).toBe(true)
  })

  it('an entry an earlier version stopped whole is judged test by test: only someone else’s is held back', async () => {
    await store.change(() => ({ put: [{ entryId: 'entry-1', accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv'), test('syphilis', { result: 'reactive' })],
      idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: null, syphilis: null }, attempted: true, savedAt: '2026-12-18T09:00:00.000Z', keptAt: '2026-12-18T09:00:00.000Z', state: 'clash' }], result: undefined }))
    const theirs = test('hiv', { result: 'reactive', testerName: 'Other Tester' })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(2, [theirs]) })
    api.saveOutreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(3, [theirs, test('syphilis', { result: 'reactive' })]) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachSensitiveTests.mock.calls.map(call => (call[2] as OutreachSensitiveTestInput[]).map(row => row.test))).toEqual([['syphilis']])
    expect((await store.list()).map(kept => [kept.state, kept.tests.map(row => row.test), kept.stopped])).toEqual([['clash', ['hiv'], { hiv: 'clash' }]])
  })

  it('an entry with any test stopped never says a version it can be sent on: a tab still on an earlier build reads first', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv'), test('syphilis')],
      idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: null, syphilis: null }, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })).mockRejectedValueOnce(new TypeError('offline'))
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [test('hiv', { result: 'reactive' })]) })
    await expect(deliverSensitive(store, entry)).rejects.toThrow('offline')
    expect((await store.list())[0]).toMatchObject({ state: 'waiting', stopped: { hiv: 'clash' }, attempted: true, sentOn: 2, baseVersion: 'unknown' })
  })

  it('results typed for a registration, moved to its case, are judged first, and are no longer said to have lost it', async () => {
    const pending = { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' }
    const registration = { accountId: ACCOUNT, facilityId: FACILITY, localCommandId: 'cmd-1' }
    // Another page, which didn't know it was sent, said the registration was gone.
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: pending, tests: [test('hiv')], idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null }, attempted: false })
    await store.change(all => ({ put: all.map(entry => ({ ...entry, state: 'refused' as const, refusal: SENSITIVE_ORPHANED })), result: undefined }))
    await attachSensitive(store, registration, 'case-1')
    const [moved] = await store.list()
    expect(moved).toMatchObject({ target: { caseId: 'case-1' }, state: 'waiting', baseVersion: 'unknown' })
    expect(moved!.refusal).toBeUndefined()
    await store.change(all => ({ remove: all.map(entry => entry.entryId), result: undefined }))
    // Merged into one kept for the case on a version: what was typed on nothing read never goes on it unread.
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('syphilis')], idempotencyKey: 'key-2', baseVersion: 1, base: { syphilis: null }, attempted: false })
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: pending, tests: [test('hiv')], idempotencyKey: 'key-3', baseVersion: null, base: { hiv: null }, attempted: false })
    await attachSensitive(store, registration, 'case-1')
    expect(await store.list()).toEqual([expect.objectContaining({ baseVersion: 'unknown', state: 'waiting' })])
    expect((await store.list())[0]!.tests.map(row => row.test).sort()).toEqual(['hiv', 'syphilis'])
  })

  it('results typed for a registration, joined to a later tick on the same result kept for its case, have that tick too', async () => {
    const registration = { accountId: ACCOUNT, facilityId: FACILITY, localCommandId: 'cmd-1' }
    const nurse = test('hiv', { result: 'non_reactive', hivPretestCounselled: false })
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' }, tests: [nurse], idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null }, attempted: false })
    await store.change(all => ({ put: all.map(entry => ({ ...entry, keptAt: '2026-12-17T09:00:00.000Z' })), result: undefined }))
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [{ ...nurse, hivPretestCounselled: true }], nameOnly: new Set(['hiv']), idempotencyKey: 'key-2', baseVersion: 1, base: { hiv: nurse }, attempted: false })
    await attachSensitive(store, registration, 'case-1')
    const [joined, ...more] = await store.list()
    expect(more).toEqual([])
    // Still a result of this volunteer's own.
    expect(joined!.nameOnly ?? []).toEqual([])
    expect(joined!.tests).toEqual([expect.objectContaining({ test: 'hiv', result: 'non_reactive', hivPretestCounselled: true })])
  })

  it('says a person’s details were deleted, where opening the registration could show nothing', () => {
    const entry = { tests: [test('hiv')], state: 'refused' as const, refusal: SENSITIVE_REDACTED }
    expect(moreResultsText(entry)).toBe('More results not sent (this person’s details were deleted)')
    expect(sensitiveWaitingText(entry)).toBe('Sensitive results not sent: 1 (this person’s details were deleted)')
  })
  it('says results whose registration is no longer on this device are not sent, never waiting', async () => {
    const queue = memoryQueueStore()
    setOutreachQueueStore(queue)
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { localCommandId: 'c-gone', temporaryPatientId: 'tmp_gone' },
      tests: [test('hiv')], idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined, { offline: true }))
    await waitFor(() => expect(result.current.sensitive.map(entry => entry.state)).toEqual(['refused']))
    expect(result.current.sensitive[0]!.refusal).toBe(SENSITIVE_ORPHANED)
    expect(sensitiveWaitingText(result.current.sensitive[0]!)).toBe('Sensitive results not sent: 1 (the registration they belong to is no longer on this device)')
    expect(sensitiveWaitingText(result.current.sensitive[0]!)).not.toMatch(/waiting/i)
    // Kept still (deleted after 14 days, or on signing out), never sent by themselves.
    expect(await store.list()).toHaveLength(1)
    expect(sensitiveSendable(result.current.sensitive[0]!, [])).toBe(false)
  })

  it('never says results lost their registration from a list of registrations that failed to load', async () => {
    const queue = memoryQueueStore()
    queue.list = () => Promise.reject(new Error('unreadable'))
    setOutreachQueueStore(queue)
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { localCommandId: 'c-1', temporaryPatientId: 'tmp_1' },
      tests: [test('hiv')], idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined, { offline: true }))
    await waitFor(() => expect(result.current.sensitive).toHaveLength(1))
    expect(result.current.sensitive[0]!.state).toBe('waiting')
  })

  it('keeps them in an IndexedDB database of their own, never the registrations’ or the health checks’', async () => {
    const opened: string[] = []
    const factory = { open: (name: string) => {
      opened.push(name)
      const opening = {} as IDBOpenDBRequest
      queueMicrotask(() => opening.onerror?.(new Event('error')))
      return opening
    } } as unknown as IDBFactory
    expect(await indexedDbSensitiveStore(factory)).toBeNull()
    await indexedDbQueueStore(factory)
    await indexedDbChecksStore(factory)
    expect(opened[0]).toBe('hid-outreach-offline-sensitive')
    expect(opened).toHaveLength(3)
    expect(new Set(opened).size).toBe(3)
  })
})

describe('whether this phone keeps results that were not sent, for a page that would say no one is waiting', () => {
  const entry = { entryId: 'entry-1', accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')], idempotencyKey: 'key-kept', baseVersion: null, attempted: false,
    savedAt: '2026-12-17T09:40:00.000Z', keptAt: '2026-12-17T09:40:00.000Z', state: 'waiting' } as unknown as PendingSensitiveTests
  /** A phone whose storage fails: on opening it, or as one where nothing was ever kept. */
  const failing = (never: boolean) => ({ open: () => {
    const opening = { transaction: { abort: () => undefined }, error: null } as unknown as IDBOpenDBRequest
    queueMicrotask(() => {
      if (never) opening.onupgradeneeded?.({ oldVersion: 0 } as IDBVersionChangeEvent)
      opening.onerror?.(new Event('error'))
    })
    return opening
  } }) as unknown as IDBFactory
  beforeEach(() => { setOutreachSensitiveStore(null) })
  afterEach(() => { vi.unstubAllGlobals() })

  it('reads them without the page’s queue, for this account and group only', async () => {
    const phone = fakeIndexedDb('entryId')
    vi.stubGlobal('indexedDB', phone.factory)
    expect(await keepsSensitiveHere(ACCOUNT, FACILITY)).toBe(false)
    phone.rows.set('entry-1', entry)
    expect(await keepsSensitiveHere(ACCOUNT, FACILITY)).toBe(true)
    expect([await keepsSensitiveHere('someone-else', FACILITY), await keepsSensitiveHere(ACCOUNT, 'another-group')]).toEqual([false, false])
  })

  it('tells a phone that never kept any from one whose storage can’t be opened', async () => {
    expect(await keepsSensitiveHere(ACCOUNT, FACILITY)).toBe(false)
    vi.stubGlobal('indexedDB', failing(true))
    expect(await keepsSensitiveHere(ACCOUNT, FACILITY)).toBe(false)
    vi.stubGlobal('indexedDB', failing(false))
    expect(await keepsSensitiveHere(ACCOUNT, FACILITY)).toBeNull()
  })

  it('never takes the page’s memory for the phone, where the storage couldn’t be opened when the page was', async () => {
    vi.stubGlobal('indexedDB', failing(false))
    const held = memorySensitiveStore()
    setOutreachSensitiveStore(held)
    expect(await keepsSensitiveHere(ACCOUNT, FACILITY)).toBeNull()
    await held.change(() => ({ put: [entry], result: undefined }))
    expect(await keepsSensitiveHere(ACCOUNT, FACILITY)).toBe(true)
  })
})

describe('a result that was sent, where this phone’s storage couldn’t take it off', () => {
  // Each its own, as on a phone: what couldn't be written is remembered by the key it was sent with.
  let round = 0
  const key = (n: number) => `key-${round}-${n}`
  beforeEach(() => { round += 1 })
  /** HIV waits for case 1 (syphilis too, stopped, with `stopped`) and for case 2; case 1 is sent, and then writes fail. */
  async function sentThen(refuse: (phone: ReturnType<typeof fakeIndexedDb>) => void, stopped = false) {
    const phone = fakeIndexedDb('entryId')
    store = (await indexedDbSensitiveStore(phone.factory))!
    setOutreachSensitiveStore(store)
    for (const [n, tests] of [[1, stopped ? [test('hiv'), test('syphilis')] : [test('hiv')]], [2, [test('hiv')]]] as const) {
      await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: `case-${n}` }, tests: [...tests], idempotencyKey: key(n), baseVersion: null, base: {}, attempted: false })
    }
    const entry = (await store.list()).find(one => one.idempotencyKey === key(1))!
    if (stopped) await store.change(() => ({ put: [{ ...entry, stopped: { syphilis: 'clash' } }], result: undefined }))
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: stopped ? held(1, [test('syphilis', { result: 'reactive', testerName: 'Other Tester' })]) : null })
    api.saveOutreachSensitiveTests.mockImplementation(async (_case: string, input: { tests: OutreachSensitiveTestInput[] }) => {
      refuse(phone)
      return { sensitiveTests: held(2, input.tests) }
    })
    expect(await deliverSensitive(store, (await store.list()).find(one => one.entryId === entry.entryId)!)).toMatchObject({ kind: 'sent' })
    expect(phone.rows.size).toBe(2)
    return phone
  }

  it('is not asked about at sign-out, and signing out takes it off', async () => {
    const phone = await sentThen(({ refuses }) => { refuses.delete = () => true })
    expect((await sensitiveEntriesLeftFor(ACCOUNT)).map(entry => entry.idempotencyKey)).toEqual([key(2)])
    phone.refuses.delete = () => false
    await clearSentSensitive()
    expect([...phone.rows.values()]).toEqual([expect.objectContaining({ idempotencyKey: key(2) })])
  })

  it('with a stopped test left, never keeps a full phone from deleting what the sign-out question listed', async () => {
    const phone = await sentThen(({ refuses }) => { refuses.put = () => true }, true)
    expect((await sensitiveEntriesLeftFor(ACCOUNT)).map(entry => entry.tests.map(row => row.test))).toEqual([['syphilis'], ['hiv']])
    expect(await removeSensitiveEntriesFor(ACCOUNT)).toBe(2)
    expect(phone.rows.size).toBe(0)
  })

  it('is asked about and deleted at sign-out though the browser closed the phone’s storage as it failed', async () => {
    const phone = await sentThen(({ refuses }) => { refuses.put = () => true; refuses.closes = true }, true)
    expect((await sensitiveEntriesLeftFor(ACCOUNT)).map(entry => entry.tests.map(row => row.test))).toEqual([['syphilis'], ['hiv']])
    expect(await removeSensitiveEntriesFor(ACCOUNT)).toBe(2)
    expect(phone.rows.size).toBe(0)
  })

  it('goes at sign-out with nothing listed, though the browser closed the phone’s storage as it failed', async () => {
    const phone = await sentThen(({ refuses }) => { refuses.delete = () => true; refuses.closes = true })
    phone.refuses.delete = () => false
    await clearSentSensitive()
    expect([...phone.rows.values()]).toEqual([expect.objectContaining({ idempotencyKey: key(2) })])
  })

  it('with a stopped test left on a full phone, never fails a registration that has no results of its own', async () => {
    await sentThen(({ refuses }) => { refuses.put = () => true }, true)
    await expect(attachSensitive(store, { accountId: ACCOUNT, facilityId: FACILITY, localCommandId: 'c-9' }, 'case-9')).resolves.toBeUndefined()
  })

  it('found at Health ID after a lost answer, no longer waits on a full phone while a stopped test beside it stays', async () => {
    const phone = fakeIndexedDb('entryId')
    store = (await indexedDbSensitiveStore(phone.factory))!
    setOutreachSensitiveStore(store)
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv'), test('syphilis')], idempotencyKey: key(1), baseVersion: 'unknown', base: {}, attempted: true })
    const [entry] = await store.list()
    await store.change(() => ({ put: [{ ...entry!, stopped: { syphilis: 'clash' } }], result: undefined }))
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(2, [test('hiv'), test('syphilis', { result: 'reactive', testerName: 'Other Tester' })]) })
    phone.refuses.put = () => true
    expect(await deliverSensitive(store, (await store.list())[0]!)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    const [left] = await sensitiveEntriesLeftFor(ACCOUNT)
    expect(left!.tests.map(row => row.test)).toEqual(['syphilis'])
    expect(sensitiveSendable(left!, [])).toBe(false)
  })
})

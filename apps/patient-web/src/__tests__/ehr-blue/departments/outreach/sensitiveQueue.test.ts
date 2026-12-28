import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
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
  attachSensitive, clashingTests, deliverSensitive, incompleteNamed, indexedDbSensitiveStore, keepSensitiveTests, memorySensitiveStore, removeSensitiveEntriesFor, removeSensitiveTestsFor,
  moreResultsText, rebaseSensitiveSave, sameTestResult, sensitiveEntriesLeftFor, sensitiveInputOf, sensitiveKeptFor, sensitiveWaitingText, SENSITIVE_INVALID, stopOf,
  SENSITIVE_ORPHANED, SENSITIVE_PAUSED, SENSITIVE_PREGNANCY_NOT_APPLICABLE, testSwitchedOff,
  setOutreachSensitiveStore, type SensitiveStore,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { SENSITIVE_TEST_OFF } from '../../../../ehr-blue/departments/outreach/screening'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'
import type { OutreachSensitiveTestInput } from '../../../../staff/api'
import { listenForReports } from '../../../reports'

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

let store: SensitiveStore
beforeEach(() => {
  vi.clearAllMocks()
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
  it('keeps one entry a registration, adding a later save’s tests, keeping when first kept and what Health ID held when first typed', async () => {
    const first = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: 2, base: { hiv: null }, attempted: true })
    const second = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' },
      tests: [test('hiv', { result: 'reactive' }), test('syphilis')], idempotencyKey: 'key-2', baseVersion: 3,
      base: { hiv: test('hiv', { result: 'invalid' }), syphilis: null }, attempted: false })
    expect(second.entry.entryId).toBe(first.entry.entryId)
    expect(second.entry.savedAt).toBe(first.entry.savedAt)
    expect(second.entry.tests.map(row => [row.test, row.result])).toEqual([['hiv', 'reactive'], ['syphilis', 'non_reactive']])
    // HIV was first typed on nothing held: that stays its base. The earlier send may have landed: looked for first.
    expect(second.entry.base).toEqual({ hiv: null, syphilis: null })
    expect(second.entry.previous).toEqual({ tests: [test('hiv')], idempotencyKey: 'key-1', version: 2 })
    expect(second.durable).toBe(false)
    expect(await store.list()).toHaveLength(1)
    // Another account's on the same phone are its own, and never shown to this one.
    await keepSensitiveTests({ accountId: 'staff-demo-2', facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hbsag')],
      idempotencyKey: 'key-3', baseVersion: null, base: {}, attempted: false })
    expect((await sensitiveKeptFor(ACCOUNT, FACILITY, { caseId: 'case-1' }))?.tests.map(row => row.test)).toEqual(['hiv', 'syphilis'])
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
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('hiv')],
      idempotencyKey: 'key-1', baseVersion: 1, base: { hiv: null }, attempted: true })
    api.outreachSensitiveTests.mockResolvedValueOnce({ sensitiveTests: held(2, [test('hiv')]) })
    // Kept again after a lost answer: the earlier send is looked for, and it is what Health ID holds.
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
    const entry = { tests: [test('hiv', { result: 'reactive' })], base: { hiv: test('hiv') }, previous: undefined }
    expect(clashingTests(held(3, [test('hiv')]), entry)).toEqual([])
    expect(clashingTests(held(3, [test('hiv', { result: 'invalid' })]), entry)).toEqual(['hiv'])
    expect(clashingTests(null, { tests: [test('hiv')], base: {}, previous: undefined })).toEqual([])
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

  it('keeps a paused group’s refusal in fixed words: on paper, and nobody waiting for a follow-up is lost', async () => {
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [test('syphilis', { result: 'reactive' })],
      idempotencyKey: 'key-1', baseVersion: null, base: {}, attempted: false })
    api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }))
    expect(await deliverSensitive(store, entry)).toEqual({ kind: 'refused', refusal: SENSITIVE_PAUSED })
  })

  it('reads which test is switched off only from its own refusal', () => {
    expect(testSwitchedOff(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: { test: 'hiv' } }))).toBe('hiv')
    for (const other of [new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF' }), new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TEST_OFF', details: [] }),
      new HidApiError(409, 'x', { code: 'VERSION_CONFLICT', details: { test: 'hiv' } }), new Error('x')]) expect(testSwitchedOff(other)).toBeNull()
  })

  it('takes from a saved result only what a save carries, so nothing Outreach only answers is kept or sent', () => {
    const saved = { ...test('hiv', { result: 'reactive' }), version: 3, recordedAt: '2026-12-17T09:40:00.000Z', recordedByMembershipId: 'membership-demo-2',
      updatedAt: '2026-12-17T09:40:00.000Z', followUpNeeded: true, followUpMissing: ['referredTo' as const] }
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
    await store.change(all => ({ put: all.map(entry => ({ ...entry, savedAt: new Date(now - QUEUE_MAX_AGE_MS - 1000).toISOString() })), result: undefined }))
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { localCommandId: 'gone', temporaryPatientId: 'tmp' }, tests: [test('hiv')],
      idempotencyKey: 'key-2', baseVersion: null, base: {}, attempted: false })
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-2' }, tests: [test('hiv')],
      idempotencyKey: 'key-3', baseVersion: null, base: {}, attempted: false })
    expect(await purgeExpiredOutreachQueue(now)).toBe(1)
    expect(await store.list()).toHaveLength(2)
    expect(await removeOutreachQueueEntriesFor(ACCOUNT)).toBe(2)
    expect(await store.list()).toEqual([])
    expect(await removeSensitiveEntriesFor(ACCOUNT)).toBe(0)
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
    expect((await sensitiveKeptFor(ACCOUNT, FACILITY, pending))?.entryId).toBe(entry.entryId)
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

  it('puts a save that clashed on top of what Health ID holds: only this volunteer’s tests go, and those both changed are named', () => {
    const read = held(1, [test('hiv'), test('syphilis')])
    const mine = [test('hiv', { result: 'reactive' }), test('syphilis', { result: 'reactive' }), test('genotype', { result: 'AS' })]
    // Since then: someone else changed syphilis to invalid, and recorded the same genotype this volunteer did.
    const now = held(2, [test('hiv'), test('syphilis', { result: 'invalid' }), test('genotype', { result: 'AS' })])
    const rebased = rebaseSensitiveSave(now, mine, read)
    expect(rebased.tests.map(row => [row.test, row.result])).toEqual([['hiv', 'reactive'], ['syphilis', 'reactive']])
    expect(rebased.both).toEqual(['syphilis'])
    // Health ID holds all of them already: nothing more to send.
    expect(rebaseSensitiveSave(held(3, mine), mine, read)).toEqual({ tests: [], both: [] })
    // Nothing read before (a first save): a test someone else recorded since is one both recorded.
    expect(rebaseSensitiveSave(held(1, [test('hiv', { result: 'invalid' })]), [test('hiv')], null).both).toEqual(['hiv'])
  })

  it('does not call the same result recorded by two testers a clash, on the page or on the phone', () => {
    // The other station saved HIV non-reactive with tester B; this volunteer, HIV non-reactive with tester A.
    const theirs = held(2, [test('hiv', { testerName: 'Tester B' })])
    const mine = [test('hiv', { testerName: 'Tester A' })]
    const rebased = rebaseSensitiveSave(theirs, mine, null)
    expect(rebased.tests).toEqual(mine)
    expect(rebased.both).toEqual([])
    expect(clashingTests(theirs, { tests: mine, base: { hiv: null }, previous: undefined })).toEqual([])
    // Another result, or another follow-up, is still one both recorded.
    expect(rebaseSensitiveSave(held(2, [test('hiv', { result: 'reactive' })]), mine, null).both).toEqual(['hiv'])
    expect(rebaseSensitiveSave(held(2, [test('hiv', { referredTo: 'Demo clinic' })]), mine, null).both).toEqual(['hiv'])
    expect(clashingTests(held(2, [test('hiv', { result: 'reactive' })]), { tests: mine, base: { hiv: null }, previous: undefined })).toEqual(['hiv'])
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
    const { left, taken } = await removeSensitiveTestsFor(ACCOUNT, FACILITY, target, new Set(['syphilis', 'genotype']))
    expect([...taken]).toEqual(['syphilis'])
    expect(left).toMatchObject({ entryId: before!.entryId, savedAt: before!.savedAt, state: 'waiting', baseVersion: 1, base: { hiv: null }, attempted: false,
      // Sent once with no answer: it may be stored, so it is looked for first.
      previous: { idempotencyKey: 'key-1', version: 1, tests: before!.tests } })
    expect(left!.tests.map(row => row.test)).toEqual(['hiv'])
    expect(left!.idempotencyKey).not.toBe('key-1')
    // Someone else recorded HIV meanwhile: kept to check, never sent over theirs.
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: held(3, [test('hiv', { result: 'invalid' }), test('syphilis')]) })
    expect(await deliverSensitive(store, left!)).toEqual({ kind: 'clash' })
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    // A test that isn't kept changes nothing; the last one takes the entry with it. Another account's is never touched.
    expect(await removeSensitiveTestsFor(ACCOUNT, FACILITY, target, new Set(['syphilis']))).toMatchObject({ left: { state: 'clash' }, taken: new Set() })
    expect(await removeSensitiveTestsFor('staff-demo-2', FACILITY, target, new Set(['hiv']))).toMatchObject({ left: null })
    expect(await store.list()).toHaveLength(1)
    expect(await removeSensitiveTestsFor(ACCOUNT, FACILITY, target, new Set(['hiv']))).toMatchObject({ left: null })
    expect(await store.list()).toEqual([])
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

  it('takes off only what was never sent when asked: one sent with no answer stays', async () => {
    const target = { caseId: 'case-1' }
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target, tests: [test('hiv')], idempotencyKey: 'key-1', baseVersion: null, base: { hiv: null }, attempted: true })
    await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target, tests: [test('syphilis')], idempotencyKey: 'key-2', baseVersion: null, base: { syphilis: null }, attempted: false })
    const { left, taken } = await removeSensitiveTestsFor(ACCOUNT, FACILITY, target, new Set(['hiv', 'syphilis']), { unsentOnly: true })
    expect([...taken]).toEqual(['syphilis'])
    expect(left!.tests.map(row => row.test)).toEqual(['hiv'])
  })

  it('the same result with no names never wipes the tester or the agreement someone else recorded', async () => {
    const theirs = held(2, [test('hiv', { testerName: 'Tester B', counsellorName: 'Counsellor B', consentMethod: 'guardian', guardianName: 'Demo Parent' })])
    const bare = test('hiv', { testerName: null, counsellorName: null, testerTrained: null, consented: false, consentMethod: null, consentNoticeVersion: null })
    // On the page, after a clash: Health ID holds it already with their names, so nothing goes.
    expect(rebaseSensitiveSave(theirs, [bare], null)).toEqual({ tests: [], both: [] })
    // And from the phone.
    const { entry } = await keepSensitiveTests({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests: [bare],
      idempotencyKey: 'key-1', baseVersion: 'unknown', base: null, attempted: false })
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: theirs })
    expect(await deliverSensitive(store, entry)).toMatchObject({ kind: 'sent' })
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    expect(await store.list()).toEqual([])
  })

  it('never names this volunteer’s own earlier save, whose answer was lost, as someone else’s', () => {
    const first = test('hiv', { result: 'reactive', referredTo: 'Demo Clinic' })
    const now = held(1, [first])
    const mine = [test('hiv', { result: 'reactive', referredTo: 'Demo Hospital' })]
    expect(rebaseSensitiveSave(now, mine, null).both).toEqual(['hiv'])
    expect(rebaseSensitiveSave(now, mine, null, [first])).toEqual({ tests: mine, both: [] })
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

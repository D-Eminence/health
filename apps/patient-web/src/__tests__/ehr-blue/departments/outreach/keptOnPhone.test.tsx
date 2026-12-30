import { act, configure, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
const api = vi.hoisted(() => ({
  createOutreachCase: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
import {
  forgetOutreachSendOrder, memoryChecksStore, memoryQueueStore, purgeExpiredOutreachQueue, QUEUE_MAX_AGE_MS, sendHealthChecksNow, sendWaitingOutreachEntriesFor, setOutreachChecksStore,
  setOutreachQueueStore, sweepOutreachQueue, useOutreachQueue, type HealthChecksStore, type OutreachQueueStore, type PendingHealthChecks, type PendingRegistration,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import {
  changeSensitive, memorySensitiveStore, setOutreachSensitiveStore, typedAt, type PendingSensitiveTests, type SensitiveStore,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { clearedText } from '../../../../ehr-blue/departments/outreach/clearedText'
import { OutreachClearedNote } from '../../../../ehr-blue/departments/outreach/OutreachClearedNote'
import { queueSyncText, removeText } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { clearedFor, forgetCleared, forgetOutreachTab, noteCleared, noteHeard } from '../../../../ehr-blue/departments/outreach/tabMemory'
import type { OutreachSensitiveTestInput } from '../../../../staff/api'

/*
 * How long what is saved on a phone stays there, and what becomes of it: each result has 14 days of its own; a phone
 * opened after a long time sends first, then says what it had to clear; a paused outreach group's work waits; and what
 * today's version of the site kept is all still there, sent once. Fictional data only.
 */
const ACCOUNT = 'staff-demo-1'
const OTHER = 'staff-demo-2'
const FACILITY = 'f-1'
const DAY = 24 * 60 * 60 * 1000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const LONG_AGO = () => ago(QUEUE_MAX_AGE_MS + DAY)
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
const PAUSED = [new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }), new HidApiError(423, 'x', { code: 'PLATFORM_PORTAL_DISABLED' })]
const NOTHING_CLEARED = { registrations: 0, checks: 0, sensitive: 0 }

const test = (code: OutreachSensitiveTestInput['test'], values: Partial<OutreachSensitiveTestInput> = {}): OutreachSensitiveTestInput => ({
  test: code, result: 'non_reactive', consented: false, consentMethod: null, guardianName: null, hivPretestCounselled: code === 'hiv' ? true : null, repeatedAfterInvalid: false,
  resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: 'Demo Tester', counsellorName: null, testerTrained: true, consentNoticeVersion: null, ...values,
})
/** As the version of the site before this one kept results: one date for them all, no word of what each was typed on. */
const entry = (n: number, tests: OutreachSensitiveTestInput[], values: Partial<PendingSensitiveTests> = {}): PendingSensitiveTests => ({
  entryId: `e-${n}`, accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: `case-${n}` }, tests, idempotencyKey: `key-${n}`, baseVersion: null, base: {},
  attempted: false, savedAt: ago(DAY), keptAt: values.savedAt ?? ago(DAY), state: 'waiting', ...values,
})
const registration = (n: number, values: Partial<PendingRegistration> = {}): PendingRegistration => ({
  localCommandId: `cmd-${n}`, temporaryPatientId: `tmp-${n}`, accountId: ACCOUNT, facilityId: FACILITY, savedAt: ago(DAY), state: 'waiting',
  input: { campaignId: 'campaign-1', fullName: `Person ${n}`, sex: 'female', ageYears: 30 }, ...values,
})
const READING = { bpSystolic: 128, bpDiastolic: 82 } as unknown as PendingHealthChecks['input']
const checks = (n: number, values: Partial<PendingHealthChecks> = {}): PendingHealthChecks => ({
  entryId: `h-${n}`, accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: `case-${n}` }, personName: `Person ${n}`, input: READING, idempotencyKey: `h-key-${n}`,
  baseVersion: null, base: null, form: keptForm(formOfInput(READING)), attempted: false, savedAt: ago(DAY), state: 'waiting', ...values,
})

let queue: OutreachQueueStore
let checksStore: HealthChecksStore
let store: SensitiveStore
const online = { value: true }
const keep = (...entries: PendingSensitiveTests[]) => store.change(() => ({ put: entries, result: undefined }))
const keepChecks = (...entries: PendingHealthChecks[]) => checksStore.change(() => ({ put: entries, result: undefined }))
/** Health ID answered with the time it is there. */
const heard = (at = Date.now()) => noteHeard(new Date(at).toISOString())
/** Cleared at that time, by this phone's clock and by Health ID's. */
const purgeAt = async (at: number) => {
  vi.useFakeTimers({ now: at, toFake: ['Date'] })
  try { heard(at); return await purgeExpiredOutreachQueue(at) } finally { vi.useRealTimers() }
}
const kept = async () => (await store.list()).flatMap(one => one.tests.map(({ test: code, result }) => `${one.entryId} ${code} ${result}`)).sort()
const sent = () => api.saveOutreachSensitiveTests.mock.calls.map(call => `${call[1] as string}: ${(call[2] as OutreachSensitiveTestInput[]).map(row => `${row.test} ${row.result}`).join(', ')}`)
const openQueue = () => renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset()
  api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null })
  api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string, tests: unknown) => ({ sensitiveTests: { caseId, version: 1, tests } }))
  forgetOutreachSendOrder()
  forgetOutreachTab()
  localStorage.clear()
  heard()
  for (const account of [ACCOUNT, OTHER]) forgetCleared(account)
  online.value = true
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online.value })
  queue = memoryQueueStore()
  checksStore = memoryChecksStore()
  store = memorySensitiveStore()
  setOutreachQueueStore(queue)
  setOutreachChecksStore(checksStore)
  setOutreachSensitiveStore(store)
})
afterEach(() => {
  setOutreachQueueStore(null)
  setOutreachChecksStore(null)
  setOutreachSensitiveStore(null)
  Reflect.deleteProperty(navigator, 'onLine')
  localStorage.clear()
})

describe('each result has 14 days of its own', () => {
  const save = async (...tests: OutreachSensitiveTestInput[]) => (await changeSensitive(store, {
    accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests, base: null, baseVersion: 'unknown' })).entry!

  it('from the day it was typed, though an older one waits for the same person', async () => {
    await keep(entry(1, [test('hiv', { result: 'reactive' })], { savedAt: ago(QUEUE_MAX_AGE_MS - DAY), keptAt: ago(QUEUE_MAX_AGE_MS - DAY) }))
    await save(test('syphilis'))
    // Two days on: the older one is past its 14 days, today's has 12 more.
    expect(await purgeAt(Date.now() + 2 * DAY)).toBe(1)
    expect(await kept()).toEqual(['e-1 syphilis non_reactive'])
    expect(await purgeAt(Date.now() + 13 * DAY)).toBe(0)
    expect(await purgeAt(Date.now() + 15 * DAY)).toBe(1)
    expect(await kept()).toEqual([])
  })

  it('kept by the version before this one, which wrote only when the first and the last were saved: none is cleared early', async () => {
    await keep(entry(1, [test('hiv'), test('syphilis')], { savedAt: LONG_AGO(), keptAt: ago(2 * DAY) }))
    expect(await purgeAt(Date.now())).toBe(0)
    expect(await kept()).toEqual(['e-1 hiv non_reactive', 'e-1 syphilis non_reactive'])
    expect(await purgeAt(Date.now() + 13 * DAY)).toBe(1)
    expect(await kept()).toEqual([])
  })

  it('cleared, every copy of it goes: the one sent before, and the one this phone knows for its own', async () => {
    const [old, today] = [ago(QUEUE_MAX_AGE_MS - DAY), ago(DAY)]
    await keep(entry(1, [test('hiv', { result: 'reactive' }), test('syphilis')], { savedAt: today, keptAt: today, since: { hiv: old, syphilis: today },
      previous: { tests: [test('hiv', { result: 'invalid' }), test('syphilis', { result: 'reactive' })], idempotencyKey: 'key-0', version: null },
      own: [test('hiv', { result: 'invalid' }), test('hiv', { result: 'reactive' }), test('syphilis', { result: 'reactive' })],
      sentAs: [{ row: test('hiv', { result: 'reactive' }) }, { row: test('syphilis') }] }))
    expect(await purgeAt(Date.now() + 2 * DAY)).toBe(1)
    const [left] = await store.list()
    expect(left).toMatchObject({ tests: [{ test: 'syphilis' }], previous: { idempotencyKey: 'key-0', tests: [{ test: 'syphilis' }] }, own: [{ test: 'syphilis' }], sentAs: [{ row: { test: 'syphilis' } }] })
    expect(JSON.stringify(left)).not.toContain('"hiv"')
    expect(await purgeAt(Date.now() + 15 * DAY)).toBe(1)
    expect(await store.list()).toEqual([])
  })

  it('saved again unchanged it keeps its day; changed, it has 14 days from then', async () => {
    const day = ago(10 * DAY)
    await keep(entry(1, [test('hiv'), test('syphilis')], { savedAt: day, keptAt: day }))
    const again = await save(test('hiv'), test('syphilis', { result: 'reactive' }))
    expect(typedAt(again, 'hiv')).toBe(day)
    expect(Date.parse(typedAt(again, 'syphilis'))).toBeGreaterThan(Date.now() - DAY)
    // A tab still on the version before this one clears by this date alone: never before the newest is past its own.
    expect(again.savedAt).toBe(typedAt(again, 'syphilis'))
  })
})

describe('a phone opened after a long time', () => {
  it('sends what is past its 14 days before it clears anything', async () => {
    await queue.put(registration(9, { savedAt: LONG_AGO() }))
    await keepChecks(checks(2, { savedAt: LONG_AGO() }))
    await keep(entry(1, [test('hiv', { result: 'reactive' })], { savedAt: LONG_AGO() }), entry(3, [test('syphilis')]))
    api.createOutreachCase.mockResolvedValue({ id: 'case-9' })
    api.saveOutreachScreening.mockResolvedValue({ screening: { version: 1 } })
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    // Anything not past them goes as it always does, from the Outreach page.
    expect(sent()).toEqual(['case-1: hiv reactive'])
    expect(await kept()).toEqual(['e-3 syphilis non_reactive'])
    expect(clearedFor(ACCOUNT)).toBeNull()
  })

  it.each([['the browser knows it is offline', false], ['the send never arrives', true]] as const)('with no signal nothing is cleared (%s)', async (_how, says) => {
    online.value = says
    await queue.put(registration(9, { savedAt: LONG_AGO() }))
    await keep(entry(1, [test('hiv')], { savedAt: LONG_AGO() }), entry(2, [test('hbsag')], { savedAt: LONG_AGO() }))
    api.createOutreachCase.mockRejectedValue(NO_SIGNAL)
    api.saveOutreachSensitiveTests.mockRejectedValue(NO_SIGNAL)
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect(await kept()).toEqual(['e-1 hiv non_reactive', 'e-2 hbsag non_reactive'])
    expect(await queue.list()).toHaveLength(1)
    // Nor on the Outreach page itself.
    const { result } = openQueue()
    await waitFor(() => expect(result.current.sensitive).toHaveLength(2))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    expect(await kept()).toHaveLength(2)
    expect(result.current.cleared).toBeNull()
  })

  it('what Health ID still doesn’t take is cleared, and said until it is read', async () => {
    await keep(entry(1, [test('hiv')], { savedAt: LONG_AGO() }), entry(2, [test('hbsag')], { savedAt: LONG_AGO() }))
    api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string, tests: unknown) => {
      if (caseId === 'case-1') throw new HidApiError(404, 'x', { code: 'OUTREACH_CASE_NOT_FOUND' })
      return { sensitiveTests: { caseId, version: 1, tests } }
    })
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect(sent()).toEqual(['case-1: hiv non_reactive', 'case-2: hbsag non_reactive'])
    expect(await kept()).toEqual([])
    const { result } = openQueue()
    await waitFor(() => expect(result.current.cleared).toEqual({ ...NOTHING_CLEARED, sensitive: 1 }))
    act(() => result.current.dismissCleared())
    expect(result.current.cleared).toBeNull()
    expect(clearedFor(ACCOUNT)).toBeNull()
    expect(Object.keys(localStorage)).toEqual(['hid-outreach:heard'])
  })

  it('on the sign-in page nothing is sent or cleared: it goes once its owner signs in', async () => {
    await keep(entry(1, [test('hiv')], { savedAt: LONG_AGO() }))
    await sweepOutreachQueue(null)
    expect(await kept()).toEqual(['e-1 hiv non_reactive'])
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect(sent()).toEqual(['case-1: hiv non_reactive'])
  })

  it('another account’s are never sent from this one: cleared, and said to their owner alone', async () => {
    await queue.put(registration(9, { accountId: OTHER, savedAt: LONG_AGO() }))
    await keep(entry(1, [test('hiv')], { accountId: OTHER, savedAt: LONG_AGO() }), entry(2, [test('hiv')], { accountId: OTHER }))
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect(api.createOutreachCase).not.toHaveBeenCalled()
    expect(api.saveOutreachSensitiveTests).not.toHaveBeenCalled()
    expect(await kept()).toEqual(['e-2 hiv non_reactive'])
    expect(clearedFor(ACCOUNT)).toBeNull()
    expect(clearedFor(OTHER)).toEqual({ registrations: 1, checks: 0, sensitive: 1 })
    // Counts only: nothing of a person is in the browser's storage.
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/hiv|reactive|Person|case-|cmd-/)
  })

  it('the note says what went, and what to do, until it is read', () => {
    const cleared = { registrations: 2, checks: 1, sensitive: 3 }
    expect(clearedText(cleared)).toBe('Health ID never took these in the 14 days they can stay on this device: 2 registrations, health checks for 1 person and sensitive results for 3 people. If you have them on paper, record them again.')
    const onRead = vi.fn()
    const { rerender } = render(<OutreachClearedNote cleared={cleared} onRead={onRead} />)
    expect(screen.getByText('Removed from this device')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'OK, I’ve read this' }))
    expect(onRead).toHaveBeenCalledTimes(1)
    rerender(<OutreachClearedNote cleared={null} onRead={onRead} />)
    expect(screen.queryByText('Removed from this device')).toBeNull()
  })

  it('counts are kept where the browser refuses storage, for this page', () => {
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('refused') })
    noteCleared(ACCOUNT, 'sensitive')
    noteCleared(ACCOUNT, 'checks')
    refuse.mockRestore()
    expect(clearedFor(ACCOUNT)).toEqual({ registrations: 0, checks: 1, sensitive: 1 })
  })
})

describe('a paused outreach group, or Outreach switched off for a time', () => {
  it.each(PAUSED)('registrations, health checks and results wait, and go once it is back on (%s)', async refusal => {
    await queue.put(registration(9))
    await keepChecks(checks(2))
    await keep(entry(1, [test('hiv', { result: 'reactive' })]))
    for (const call of [api.createOutreachCase, api.saveOutreachScreening, api.saveOutreachSensitiveTests]) call.mockRejectedValue(refusal)
    const { result } = openQueue()
    await waitFor(() => expect(result.current.sensitive).toHaveLength(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(outcome).toMatchObject({ sent: 0, waiting: 1, refused: 0, checksWaiting: 1, checksNotSent: 0, sensitiveWaiting: 1, sensitiveNotSent: 0, reason: 'paused' })
    expect((await queue.list()).map(one => one.state)).toEqual(['waiting'])
    expect((await checksStore.list()).map(one => one.state)).toEqual(['waiting'])
    expect((await store.list()).map(one => one.state)).toEqual(['waiting'])

    api.createOutreachCase.mockResolvedValue({ id: 'case-9' })
    api.saveOutreachScreening.mockResolvedValue({ screening: { version: 1 } })
    api.saveOutreachSensitiveTests.mockResolvedValue({ sensitiveTests: null })
    await act(async () => { outcome = await result.current.sync() })
    expect(outcome).toMatchObject({ sent: 1, checksSent: 1, sensitiveSent: 1, waiting: 0, checksWaiting: 0, sensitiveWaiting: 0 })
    expect([await queue.list(), await checksStore.list(), await store.list()]).toEqual([[], [], []])
  })
})

describe('someone in two outreach groups, one of them paused', () => {
  const [PAUSED_GROUP, OPEN_GROUP] = ['f-9', FACILITY]
  it('what waits for the paused one never stops the other’s results, asked twice at most', async () => {
    for (const n of [1, 2, 3]) await queue.put(registration(n, { facilityId: PAUSED_GROUP }))
    await keepChecks(checks(4, { facilityId: PAUSED_GROUP }))
    await keep(entry(5, [test('hiv')], { facilityId: PAUSED_GROUP }), entry(6, [test('hiv', { result: 'reactive' })], { facilityId: OPEN_GROUP }))
    api.createOutreachCase.mockRejectedValue(PAUSED[0])
    api.saveOutreachScreening.mockRejectedValue(PAUSED[0])
    api.saveOutreachSensitiveTests.mockImplementation(async (facility: string, caseId: string, tests: unknown) => {
      if (facility === PAUSED_GROUP) throw PAUSED[0]
      return { sensitiveTests: { caseId, version: 1, tests } }
    })
    // "Send now" at sign-out.
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(sent()).toEqual(['case-6: hiv reactive'])
    expect(api.createOutreachCase).toHaveBeenCalledTimes(2)
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    expect(await kept()).toEqual(['e-5 hiv non_reactive'])
    expect(await queue.list()).toHaveLength(3)
  })
})

describe('an answer that names no reason (a release under way, or something between this phone and Health ID)', () => {
  // As the client reads one with no code of its own.
  const NAMELESS = [new HidApiError(404, 'x'), new HidApiError(403, 'x'), new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }), new HidApiError(410, 'x')]
  it.each(NAMELESS)('nothing is said to be refused, or cleared past its 14 days: it goes later (%s)', async refusal => {
    await queue.put(registration(9, { savedAt: LONG_AGO() }))
    await keepChecks(checks(2, { savedAt: LONG_AGO() }))
    await keep(entry(1, [test('hiv', { result: 'reactive' })], { savedAt: LONG_AGO() }))
    const calls = [api.createOutreachCase, api.saveOutreachScreening, api.saveOutreachSensitiveTests]
    for (const call of calls) call.mockRejectedValue(refusal)
    for (let round = 0; round < 3; round += 1) await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    for (const one of [await queue.list(), await checksStore.list(), await store.list()]) expect(one.map(({ state }) => state)).toEqual(['waiting'])
    expect(clearedFor(ACCOUNT)).toBeNull()
    api.createOutreachCase.mockResolvedValue({ id: 'case-9' })
    api.saveOutreachScreening.mockResolvedValue({ screening: { version: 1 } })
    api.saveOutreachSensitiveTests.mockResolvedValue({ sensitiveTests: null })
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect([await queue.list(), await checksStore.list(), await store.list()]).toEqual([[], [], []])
    expect(clearedFor(ACCOUNT)).toBeNull()
  })
})

describe('one that gets no reason, time after time', () => {
  it.each([new HidApiError(403, 'x'), new HidApiError(404, 'x'), new HidApiError(409, 'x')])('never holds up health checks and results, nor the other registrations for long (%s)', async refusal => {
    for (const n of [1, 2, 3]) await queue.put(registration(n, { savedAt: ago(DAY - n) }))
    await keepChecks(checks(4))
    await keep(entry(5, [test('hiv', { result: 'reactive' })]))
    api.createOutreachCase.mockImplementation(async (_facility: string, input: { fullName: string }) => {
      if (input.fullName === 'Person 3') return { id: 'case-3' }
      throw refusal
    })
    api.saveOutreachScreening.mockResolvedValue({ screening: { version: 1 } })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(sent()).toEqual(['case-5: hiv reactive'])
    expect(await checksStore.list()).toEqual([])
    expect(api.createOutreachCase).toHaveBeenCalledTimes(2)
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect((await queue.list()).map(one => [one.localCommandId, one.state])).toEqual([['cmd-1', 'waiting'], ['cmd-2', 'waiting']])
  })
})

describe('when this phone’s storage fails for a moment', () => {
  const FAILED = new DOMException('Connection to Indexed Database server lost', 'UnknownError')
  /** The write that fails, counted from the first; the others work. */
  const writeFails = (which: number) => {
    const change = store.change.bind(store)
    let writes = 0
    vi.spyOn(store, 'change').mockImplementation(update => { writes += 1; return writes === which ? Promise.reject(FAILED) : change(update) })
  }

  // The first write is before it is sent; the second takes it off the phone once it was, and is tried again at once.
  it.each([[1, ['e-1 hiv reactive']], [2, []]] as const)('a result past its 14 days is cleared only once Health ID has answered about it (write %s fails)', async (which, after) => {
    await keep(entry(1, [test('hiv', { result: 'reactive' })], { savedAt: LONG_AGO(), keptAt: LONG_AGO() }))
    writeFails(which)
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect(await kept()).toEqual(after)
    expect(clearedFor(ACCOUNT)).toBeNull()
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect(await kept()).toEqual([])
    expect(clearedFor(ACCOUNT)).toBeNull()
    expect(new Set(sent())).toEqual(new Set(['case-1: hiv reactive']))
  })

  it('a registration Health ID took is never said to be refused: it goes again, registered once', async () => {
    await queue.put(registration(1))
    api.createOutreachCase.mockResolvedValue({ id: 'case-1' })
    vi.spyOn(queue, 'remove').mockRejectedValueOnce(FAILED)
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect((await queue.list()).map(one => one.state)).toEqual(['waiting'])
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(await queue.list()).toEqual([])
    // The same registration both times: Health ID answers the second as it did the first.
    expect(new Set(api.createOutreachCase.mock.calls.map(call => JSON.stringify(call))).size).toBe(1)
  })

  it('a registration Health ID refused, that a full phone can’t mark so, never holds up the others', async () => {
    await queue.put(registration(1, { savedAt: ago(2 * DAY) }))
    await queue.put(registration(2))
    await keep(entry(5, [test('hiv', { result: 'reactive' })]))
    api.createOutreachCase.mockImplementation(async (_facility: string, input: { fullName: string }) => {
      if (input.fullName === 'Person 1') throw new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_NOT_ACCEPTING_REGISTRATIONS' })
      return { id: 'case-2' }
    })
    vi.spyOn(queue, 'put').mockRejectedValue(new DOMException('full', 'QuotaExceededError'))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect((await queue.list()).map(one => [one.localCommandId, one.state])).toEqual([['cmd-1', 'waiting']])
    expect(sent()).toEqual(['case-5: hiv reactive'])
  })

  it('health checks that never went are not said to be refused: they go again', async () => {
    await keepChecks(checks(1))
    api.saveOutreachScreening.mockResolvedValue({ screening: { version: 1 } })
    vi.spyOn(checksStore, 'change').mockRejectedValueOnce(FAILED)
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect((await checksStore.list()).map(one => one.state)).toEqual(['waiting'])
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(await checksStore.list()).toEqual([])
  })
})

describe('health checks opened while the outreach group is paused', () => {
  it.each(PAUSED)('are never said to be refused, and go once it is open again (%#)', async (answer) => {
    await keepChecks(checks(1))
    api.saveOutreachScreening.mockRejectedValue(answer)
    expect(await sendHealthChecksNow('h-1')).toEqual({ kind: 'unsent', reason: 'unavailable' })
    expect((await checksStore.list()).map(one => one.state)).toEqual(['waiting'])
    api.saveOutreachScreening.mockReset().mockResolvedValue({ screening: { version: 1 } })
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(await checksStore.list()).toEqual([])
  })
})

describe('what today’s version of the site kept', () => {
  it('is all still there after the update, and each is sent once', async () => {
    const pending = registration(9)
    await queue.put(pending)
    await keep(
      entry(1, [test('hiv', { result: 'reactive' }), test('syphilis')]),
      entry(2, [test('hbsag')], { target: { localCommandId: pending.localCommandId, temporaryPatientId: pending.temporaryPatientId } }),
      // Sent before with no answer, though Health ID has it: found there, never sent again.
      entry(3, [test('anti_hcv')], { attempted: true, baseVersion: 'unknown' }),
      // On a version that version of the site wrote after a clash: what Health ID holds is read first.
      entry(4, [test('genotype', { result: 'AS' })], { baseVersion: 6, base: { genotype: null } }),
    )
    api.createOutreachCase.mockResolvedValue({ id: 'case-9' })
    api.outreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string) => ({ sensitiveTests: caseId === 'case-3' ? { caseId, version: 1, tests: [test('anti_hcv')] }
      : caseId === 'case-4' ? { caseId, version: 6, tests: [test('genotype', { result: 'SS', testerName: 'Other Tester' })] } : null }))
    await act(async () => { await sweepOutreachQueue(ACCOUNT) })
    expect(await kept()).toHaveLength(5)
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(sent().sort()).toEqual(['case-1: hiv reactive, syphilis non_reactive', 'case-9: hbsag non_reactive'])
    // Someone else's different result was never sent over: kept, to be checked.
    expect((await store.list()).map(one => [one.entryId, one.state])).toEqual([['e-4', 'clash']])
    await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
    expect(sent()).toHaveLength(2)
  })
})

/**
 * A phone's clock can be wrong: one whose battery ran out starts days or years back, and is put right once it has signal.
 * What was saved meanwhile is dated long ago, though it was saved a moment before.
 */
describe('a phone whose clock was wrong', () => {
  const clock = (ms: number) => { vi.setSystemTime(ms) }
  const NOW = Date.parse('2026-12-28T09:00:00.000Z')
  beforeEach(() => { localStorage.clear(); vi.useFakeTimers({ toFake: ['Date'] }); clock(NOW) })
  afterEach(() => { vi.useRealTimers() })
  const save = (...tests: OutreachSensitiveTestInput[]) => changeSensitive(store, {
    accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, tests, base: null, baseVersion: 'unknown' })
  /** The group is paused, so nothing leaves the phone: only its age can clear it. */
  const look = () => act(async () => { heard(); await sweepOutreachQueue(ACCOUNT) })
  beforeEach(() => {
    api.saveOutreachSensitiveTests.mockRejectedValue(PAUSED[0])
    // As a phone's own storage says of itself.
    store = { ...store, durable: true }
    queue = { ...queue, durable: true }
    setOutreachSensitiveStore(store)
    setOutreachQueueStore(queue)
  })

  it.each([['days back', NOW - 20 * DAY], ['years back', Date.parse('2015-01-01T00:00:00.000Z')]])('%s: a result saved then has 14 days from when it is put right', async (_when, wrong) => {
    await look()
    clock(wrong)
    await save(test('hiv', { result: 'reactive' }))
    await look()
    expect(await kept()).toHaveLength(1)
    clock(NOW + 60_000)
    await look()
    expect(await kept()).toHaveLength(1)
    expect(clearedFor(ACCOUNT)).toBeNull()
    clock(NOW + 13 * DAY)
    await look()
    expect(await kept()).toHaveLength(1)
    clock(NOW + 15 * DAY)
    await look()
    expect(await kept()).toEqual([])
    expect(clearedFor(ACCOUNT)).toEqual({ ...NOTHING_CLEARED, sensitive: 1 })
  })

  it('a date before anything could be kept is never taken as its age, on a phone looked at for the first time', async () => {
    await keep(entry(1, [test('hiv')], { savedAt: '2015-01-01T00:00:00.000Z', keptAt: '2015-01-01T00:00:00.000Z' }))
    await look()
    expect(await kept()).toHaveLength(1)
    clock(NOW + 15 * DAY)
    await look()
    expect(await kept()).toEqual([])
  })

  it('ahead: once it is put right, a result saved then doesn’t stay for good', async () => {
    clock(NOW + 400 * DAY)
    await save(test('hiv'))
    for (const day of [0, 7, 15]) { clock(NOW + day * DAY); await look() }
    expect(await kept()).toHaveLength(1)
    clock(NOW + 30 * DAY)
    await look()
    expect(await kept()).toEqual([])
  })

  it('one saved with the clock right keeps its own 14 days, whatever the clock did since', async () => {
    await save(test('hiv'))
    clock(NOW - 300 * DAY)
    await look()
    clock(NOW + 13 * DAY)
    await look()
    expect(await kept()).toHaveLength(1)
    clock(NOW + 14 * DAY + 60_000)
    await look()
    expect(await kept()).toEqual([])
  })

  it('a registration too', async () => {
    await look()
    api.createOutreachCase.mockRejectedValue(PAUSED[0])
    clock(NOW - 20 * DAY)
    const { result } = openQueue()
    const { accountId: _account, facilityId: _facility, savedAt: _saved, state: _state, ...typed } = registration(1)
    await act(async () => { await result.current.add(typed) })
    clock(NOW + 60_000)
    await look()
    expect(await queue.list()).toHaveLength(1)
    clock(NOW + 15 * DAY)
    await look()
    expect(await queue.list()).toEqual([])
  })
})

describe('what the page says of these results', () => {
  const round = { sent: 0, waiting: 0, refused: 0 }
  it.each([
    [{ ...round, sensitiveSent: 2 }, 'Sent sensitive results for 2 people.'],
    [{ ...round, sensitiveWaiting: 1, reason: 'connection' as const }, 'Sensitive results for 1 person couldn’t be sent yet because there is no connection. They stay on this device and will be tried again.'],
    [{ ...round, sensitiveWaiting: 1, reason: 'paused' as const }, 'Sensitive results for 1 person couldn’t be sent yet because Outreach is paused right now. They stay on this device and will be tried again.'],
    [{ ...round, sensitiveWaiting: 1, reason: 'session' as const }, 'Sensitive results for 1 person couldn’t be sent yet. Sign in again to send them: they stay on this device until then.'],
    [{ ...round, sensitiveNotSent: 1 }, 'Sensitive results for 1 person couldn’t be sent: see below.'],
    [round, 'Nothing was waiting to be sent.'],
  ])('“Send now” (%#)', (result, text) => { expect(queueSyncText(result)).toBe(text) })

  it('“Send now” says too that one of a person’s results needs checking, and once only', async () => {
    await keep(entry(1, [test('hiv', { result: 'reactive' }), test('syphilis')]))
    api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: { caseId: 'case-1', version: 4, tests: [test('hiv', { testerName: 'Other Tester' })] } })
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SENSITIVE_TESTS_EXIST' }))
    online.value = false
    const { result } = openQueue()
    await waitFor(() => expect(result.current.sensitive).toHaveLength(1))
    online.value = true
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(outcome).toMatchObject({ sensitiveSent: 1, sensitiveNotSent: 1, sensitiveWaiting: 0 })
    expect(queueSyncText(outcome!)).toBe('Sent sensitive results for 1 person. Sensitive results for 1 person couldn’t be sent: see below.')
    await act(async () => { outcome = await result.current.sync() })
    expect(outcome).toMatchObject({ sensitiveSent: 0, sensitiveNotSent: 0 })
  })

  it('removing a registration says that its results go too', () => {
    expect(removeText(false, false)).toBe('Remove from this device')
    expect(removeText(true, false)).toBe('Remove from this device, with their health checks')
    expect(removeText(false, true)).toBe('Remove from this device, with their other results')
    expect(removeText(true, true)).toBe('Remove from this device, with their health checks and other results')
  })
})

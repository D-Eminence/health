import { act, configure, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
const api = vi.hoisted(() => ({
  createOutreachCase: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
import { claimSend, forgetOutreachSendOrder, useOutreachQueue, memoryChecksStore, memoryQueueStore, clearEndedOutreach, QUEUE_MAX_AGE_MS, setOutreachChecksStore, setOutreachQueueStore, sweepOutreachQueue, type HealthChecksStore, type OutreachQueueStore, type PendingHealthChecks, type PendingRegistration } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { memorySensitiveStore, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { clearedFor, ENDED_SURE_MS, forgetAccessEnded, forgetCleared, forgetEveryAccessEnded, forgetOutreachTab, accessEndedFor, noteAccessEnded, noteCleared } from '../../../../ehr-blue/departments/outreach/tabMemory'
import type { OutreachSensitiveTestInput } from '../../../../staff/api'

/*
 * What someone removed from their outreach group had saved on the phone: it can't be sent any more, and it stays there no
 * longer than its 14 days (the owner's answer, 30 December 2026), with signal or without, signed in or out. Never for
 * anyone who still works there. Fictional data only.
 */
const ACCOUNT = 'staff-demo-1'
const OTHER = 'staff-demo-2'
const FACILITY = 'f-1'
const DAY = 24 * 60 * 60 * 1000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const LONG_AGO = () => ago(QUEUE_MAX_AGE_MS + DAY)
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })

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

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset()
  api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null })
  api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string, tests: unknown) => ({ sensitiveTests: { caseId, version: 1, tests } }))
  forgetOutreachSendOrder()
  forgetOutreachTab()
  localStorage.clear()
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


const HOSPITAL = 'f-9'
const ENDED = new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' })
const EVERY = [api.createOutreachCase, api.saveOutreachScreening, api.saveOutreachSensitiveTests, api.outreachScreening, api.outreachSensitiveTests]
const fill = async (n: number, savedAt: string, from = 1) => {
  for (let i = from; i < from + n; i += 1) {
    await queue.put(registration(i, { savedAt }))
    await keepChecks(checks(i, { savedAt }))
    await keep(entry(i, [test('hiv', { result: 'reactive' })], { savedAt }))
  }
}
const left = async () => [(await queue.list()).length, (await checksStore.list()).length, (await store.list()).length]
const start = (account: string | null, facilities?: readonly string[]) => act(async () => { await sweepOutreachQueue(account, facilities) })
const signedOut = () => act(async () => { await clearEndedOutreach() })
/** Their session showed the group gone some time ago already. */
const goneSince = (ms = ENDED_SURE_MS, account = ACCOUNT) => noteAccessEnded(account, FACILITY, Date.now() - ms)
/** The same, this much later by the phone's clock. */
const later = async (ms: number, run: () => Promise<void>) => {
  vi.useFakeTimers({ now: Date.now() + ms, toFake: ['Date'] })
  try { await run() } finally { vi.useRealTimers() }
}

describe('someone removed from their group', () => {
  it.each([['with signal', true], ['with no signal', false]])('%s: all of it past the 14 days goes, and nothing of it is tried', async (_name, signal) => {
    goneSince()
    await fill(5, LONG_AGO())
    await fill(2, ago(13 * DAY), 11)
    online.value = signal
    for (const call of EVERY) call.mockRejectedValue(signal ? ENDED : NO_SIGNAL)
    await start(ACCOUNT, [HOSPITAL])
    expect(await left()).toEqual([2, 2, 2])
    expect(api.createOutreachCase).not.toHaveBeenCalled()
    expect(clearedFor(ACCOUNT)).toEqual({ registrations: 5, checks: 5, sensitive: 5 })
  })

  it('works at no facility any more: the same', async () => {
    goneSince()
    await fill(3, LONG_AGO())
    await start(ACCOUNT, [])
    expect(await left()).toEqual([0, 0, 0])
  })

  it('signed out: what passes its 14 days later goes on the sign-in page too', async () => {
    await fill(3, ago(13 * DAY))
    await start(ACCOUNT, [HOSPITAL])
    forgetOutreachTab()
    await signedOut()
    expect(await left()).toEqual([3, 3, 3])
    vi.useFakeTimers({ now: Date.now() + 2 * DAY, toFake: ['Date'] })
    try { await signedOut() } finally { vi.useRealTimers() }
    expect(await left()).toEqual([0, 0, 0])
    expect(clearedFor(ACCOUNT)).toEqual({ registrations: 3, checks: 3, sensitive: 3 })
  })

  it('let in again, though past the 14 days: it is sent first, and stays while Health ID can\u2019t take it', async () => {
    await fill(2, ago(13 * DAY))
    await start(ACCOUNT, [HOSPITAL])
    expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(true)
    vi.useFakeTimers({ now: Date.now() + 2 * DAY, toFake: ['Date'] })
    try {
      for (const call of EVERY) call.mockRejectedValue(NO_SIGNAL)
      await start(ACCOUNT, [HOSPITAL, FACILITY])
      expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(false)
      await signedOut()
      expect(await left()).toEqual([2, 2, 2])
      api.createOutreachCase.mockImplementation(async (_facility: string, _input: unknown, { localCommandId }: { localCommandId: string }) => ({ id: `made-${localCommandId}` }))
      api.outreachScreening.mockResolvedValue({ screening: null })
      api.saveOutreachScreening.mockResolvedValue({ screening: { version: 1 } })
      api.outreachSensitiveTests.mockResolvedValue({ sensitiveTests: null })
      api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string, tests: unknown) => ({ sensitiveTests: { caseId, version: 1, tests } }))
      await start(ACCOUNT, [HOSPITAL, FACILITY])
    } finally { vi.useRealTimers() }
    expect(await left()).toEqual([0, 0, 0])
    expect(clearedFor(ACCOUNT)).toBeNull()
    expect(api.createOutreachCase).toHaveBeenCalledWith(FACILITY, expect.anything(), expect.anything())
  })
})

describe('nothing goes early', () => {
  it('one session without the group deletes nothing: only one that still lacks it an hour later', async () => {
    await fill(2, LONG_AGO())
    await start(ACCOUNT, [HOSPITAL])
    await signedOut()
    expect(await left()).toEqual([2, 2, 2])
    // Back in the next answer: what waits is tried, and nothing is held against them later.
    for (const call of EVERY) call.mockRejectedValue(NO_SIGNAL)
    await later(2 * ENDED_SURE_MS, () => start(ACCOUNT, [HOSPITAL, FACILITY]))
    await later(3 * ENDED_SURE_MS, signedOut)
    expect(await left()).toEqual([2, 2, 2])
    await later(4 * ENDED_SURE_MS, () => start(ACCOUNT, [HOSPITAL]))
    await later(6 * ENDED_SURE_MS, () => start(ACCOUNT, [HOSPITAL]))
    expect(await left()).toEqual([0, 0, 0])
  })

  it('let in again in one tab: another tab, still on its older page, deletes nothing', async () => {
    await fill(3, LONG_AGO())
    goneSince()
    vi.resetModules()
    const other = await import('../../../../ehr-blue/departments/outreach/tabMemory')
    expect(other.accessEndedFor(ACCOUNT, FACILITY)).toBe(true)
    other.forgetAccessEnded(ACCOUNT, [FACILITY])
    await signedOut()
    expect(await left()).toEqual([3, 3, 3])
  })

  it('an invitation accepted here, before any session shows the group: the sign-in page deletes nothing', async () => {
    await fill(1, LONG_AGO())
    for (const forget of [() => forgetAccessEnded(null, [FACILITY]), forgetEveryAccessEnded]) {
      goneSince()
      forget()
      await signedOut()
      expect(await left()).toEqual([1, 1, 1])
    }
  })

  it('a full phone still drops the mark, and one that can\u2019t note it deletes nothing', async () => {
    await fill(1, LONG_AGO())
    goneSince()
    goneSince(ENDED_SURE_MS, OTHER)
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('x', 'QuotaExceededError') })
    try {
      for (const call of EVERY) call.mockRejectedValue(NO_SIGNAL)
      await start(ACCOUNT, [FACILITY])
      expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(false)
      await signedOut()
      expect(await left()).toEqual([1, 1, 1])
      await start(ACCOUNT, [HOSPITAL])
      await signedOut()
      expect(await left()).toEqual([1, 1, 1])
    } finally { full.mockRestore() }
  })

  it('the group shown again while the phone\u2019s stores don\u2019t open: the mark goes all the same', async () => {
    goneSince()
    setOutreachQueueStore(null)
    setOutreachChecksStore(null)
    setOutreachSensitiveStore(null)
    await start(ACCOUNT, [FACILITY])
    expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(false)
  })

  it('an older session start still reading as a newer one shows the group notes nothing', async () => {
    await fill(1, LONG_AGO())
    let go: () => void = () => undefined
    const held = new Promise<void>(resolve => { go = resolve })
    const list = queue.list.bind(queue)
    vi.spyOn(queue, 'list').mockImplementationOnce(async () => { await held; return list() })
    for (const call of EVERY) call.mockRejectedValue(NO_SIGNAL)
    await act(async () => {
      const older = sweepOutreachQueue(ACCOUNT, [HOSPITAL])
      await sweepOutreachQueue(ACCOUNT, [FACILITY])
      go()
      await older
    })
    expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(false)
    expect(await left()).toEqual([1, 1, 1])
  })

  it('the page open at the group says they are in it, whatever another tab noted', async () => {
    await fill(1, LONG_AGO())
    goneSince()
    for (const call of EVERY) call.mockRejectedValue(NO_SIGNAL)
    const page = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 50) }) })
    page.unmount()
    expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(false)
    expect(await left()).toEqual([1, 1, 1])
  })

  it('while a registration is on its way, what waits for it stays with it', async () => {
    goneSince()
    await queue.put(registration(1, { savedAt: LONG_AGO() }))
    await keepChecks(checks(1, { savedAt: LONG_AGO(), target: { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' } }))
    await keep(entry(1, [test('hiv', { result: 'reactive' })], { savedAt: LONG_AGO(), target: { localCommandId: 'cmd-1', temporaryPatientId: 'tmp-1' } }))
    const done = await claimSend('cmd-1')
    await signedOut()
    expect(await left()).toEqual([1, 1, 1])
    done?.()
    await signedOut()
    expect(await left()).toEqual([0, 0, 0])
  })

  it('what was cleared is not said again here once it was read in another tab', async () => {
    noteCleared(ACCOUNT, 'checks')
    expect(clearedFor(ACCOUNT)?.checks).toBe(1)
    vi.resetModules()
    const other = await import('../../../../ehr-blue/departments/outreach/tabMemory')
    other.forgetCleared(ACCOUNT)
    expect(clearedFor(ACCOUNT)).toBeNull()
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('x', 'QuotaExceededError') })
    try { noteCleared(ACCOUNT, 'checks'); noteCleared(ACCOUNT, 'checks') } finally { full.mockRestore() }
    expect(clearedFor(ACCOUNT)?.checks).toBe(2)
  })

  it('who was removed is kept here no longer than something of theirs is, also where no result was ever kept', async () => {
    await fill(1, LONG_AGO())
    goneSince()
    await signedOut()
    setOutreachSensitiveStore(null)
    goneSince()
    await signedOut()
    expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(false)
  })

  it('who was removed is kept here no longer than something of theirs is', async () => {
    await fill(1, LONG_AGO())
    goneSince()
    goneSince(ENDED_SURE_MS, OTHER)
    await signedOut()
    expect(await left()).toEqual([0, 0, 0])
    expect(Object.keys(localStorage).filter(key => key.includes('ended'))).toEqual([])
  })
})

describe('anyone else', () => {
  it('who still works there keeps what waits past its 14 days until Health ID has answered, signed in or out', async () => {
    await fill(3, LONG_AGO())
    for (const call of EVERY) call.mockRejectedValue(NO_SIGNAL)
    await start(ACCOUNT, [FACILITY])
    await signedOut()
    expect(await left()).toEqual([3, 3, 3])
  })

  it('on the same phone is not touched on the sign-in page by the one removed', async () => {
    goneSince()
    await fill(1, LONG_AGO())
    await queue.put(registration(8, { savedAt: LONG_AGO(), accountId: OTHER }))
    await start(ACCOUNT, [FACILITY])
    goneSince()
    await queue.put(registration(9, { savedAt: LONG_AGO(), accountId: OTHER }))
    await queue.put(registration(7, { savedAt: ago(DAY), facilityId: 'f-2' }))
    await start(ACCOUNT, [HOSPITAL])
    await queue.put(registration(9, { savedAt: LONG_AGO(), accountId: OTHER }))
    await signedOut()
    expect((await queue.list()).map(({ localCommandId }) => localCommandId).sort()).toEqual(['cmd-7', 'cmd-9'])
  })
})

describe('a round', () => {
  it('counts every answer that their access has ended, not only the last', async () => {
    await fill(2, LONG_AGO())
    for (const call of EVERY) call.mockRejectedValue(ENDED)
    await start(ACCOUNT)
    expect((await left())[0]).toBe(0)
  })
})

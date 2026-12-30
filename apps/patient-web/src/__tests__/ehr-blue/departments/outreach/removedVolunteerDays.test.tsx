import { act, configure, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
const api = vi.hoisted(() => ({
  createOutreachCase: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
import { claimSend, forgetOutreachSendOrder, useOutreachQueue, memoryChecksStore, memoryQueueStore, clearEndedOutreach, purgeExpiredOutreachQueue, QUEUE_MAX_AGE_MS, setOutreachChecksStore, setOutreachQueueStore, sweepOutreachQueue, type HealthChecksStore, type OutreachQueueStore, type PendingHealthChecks, type PendingRegistration } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { memorySensitiveStore, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { clearedFor, ENDED_SURE_MS, forgetAccessEnded, forgetCleared, forgetEveryAccessEnded, forgetOutreachTab, accessEndedFor, noteAccessAnswer, noteAccessEnded, noteCleared, noteHeard } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { noteOutreachAccess } from '../../../../staff/outreachAccess'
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
/** Health ID answered just now, with the time it is there: by this phone's clock, or `ahead` of it. */
const heard = (ahead = 0) => noteHeard(new Date(Date.now() + ahead).toISOString())
const keep = (...entries: PendingSensitiveTests[]) => store.change(() => ({ put: entries, result: undefined }))
const keepChecks = (...entries: PendingHealthChecks[]) => checksStore.change(() => ({ put: entries, result: undefined }))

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
/** Their session showed the group gone some time ago already, and again an hour later. */
const goneSince = (ms = ENDED_SURE_MS, account = ACCOUNT) => { for (const at of [2 * ms, ms]) noteAccessEnded(account, FACILITY, Date.now() - at) }
/** This much later by the phone's clock; Health ID is heard from then too, unless there is no `signal`. */
const later = async (ms: number, run: () => Promise<void>, signal = true) => {
  vi.useFakeTimers({ now: Date.now() + ms, toFake: ['Date'] })
  try { if (signal) heard(); await run() } finally { vi.useRealTimers() }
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
    await later(2 * ENDED_SURE_MS, () => start(ACCOUNT, [HOSPITAL]))
    forgetOutreachTab()
    await signedOut()
    expect(await left()).toEqual([3, 3, 3])
    await later(2 * DAY, signedOut)
    expect(await left()).toEqual([0, 0, 0])
    expect(clearedFor(ACCOUNT)).toEqual({ registrations: 3, checks: 3, sensitive: 3 })
  })

  it('let in again, though past the 14 days: it is sent first, and stays while Health ID can\u2019t take it', async () => {
    await fill(2, ago(13 * DAY))
    await start(ACCOUNT, [HOSPITAL])
    expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(true)
    vi.useFakeTimers({ now: Date.now() + 2 * DAY, toFake: ['Date'] })
    heard()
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

describe('a send that was stopped', () => {
  it('is no answer: once let in again, what waits past its 14 days stays when the session ends under the send', async () => {
    noteOutreachAccess(ENDED, { 'X-Facility-Id': FACILITY })
    await fill(3, LONG_AGO())
    for (const call of EVERY) call.mockRejectedValue(new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }))
    await start(ACCOUNT, [HOSPITAL, FACILITY])
    expect(api.createOutreachCase).toHaveBeenCalled()
    expect(await left()).toEqual([3, 3, 3])
    expect(clearedFor(ACCOUNT)).toBeNull()
  })

  it('takes back an older answer about it too', async () => {
    await queue.put(registration(1, { savedAt: LONG_AGO() }))
    // Heard as the signal went: nothing is cleared then.
    api.createOutreachCase.mockImplementation(async () => { online.value = false; throw ENDED })
    await start(ACCOUNT, [HOSPITAL, FACILITY])
    online.value = true
    noteOutreachAccess(ENDED, { 'X-Facility-Id': FACILITY })
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }))
    await start(ACCOUNT, [HOSPITAL, FACILITY])
    expect(await left()).toEqual([1, 0, 0])
  })
})

describe('the phone\u2019s clock and Health ID\u2019s', () => {
  it.each([['signed in', () => start(ACCOUNT, [HOSPITAL])], ['on the sign-in page', signedOut]])('15 days ahead, yesterday\u2019s work stays, heard from Health ID or not: %s', async (_name, look) => {
    await fill(2, ago(DAY))
    goneSince()
    const now = Date.now()
    for (const signal of [false, true]) {
      await later(15 * DAY, async () => { if (signal) noteHeard(new Date(now + 60_000).toISOString()); await look() }, false)
      expect(await left()).toEqual([2, 2, 2])
    }
    expect(clearedFor(ACCOUNT)).toBeNull()
  })

  describe.each([['ahead', 2], ['a year ahead', 365], ['behind', -3], ['far behind', -400]] as const)('always %s', (_, off) => {
    const real = Date.now()
    /** On this day, by a clock that is so far off; `signal`: Health ID is heard. */
    const on = (day: number, signal = true) => { vi.setSystemTime(real + (off + day) * DAY); if (signal) noteHeard(new Date(real + day * DAY).toISOString()) }
    beforeEach(() => {
      localStorage.clear()
      vi.useFakeTimers({ now: real + off * DAY, toFake: ['Date'] })
      queue = { ...memoryQueueStore(), durable: true }
      setOutreachQueueStore(queue)
    })
    afterEach(() => { vi.useRealTimers() })
    const colleague = () => queue.put(registration(1, { accountId: OTHER, savedAt: ago(0) }))

    it('a colleague’s work on the same phone goes too, 14 days after the first answer that came once it was there', async () => {
      on(0)
      await colleague()
      for (const [day, kept] of [[0, 1], [1, 1], [8, 1], [14.9, 1], [15.1, 0]] as const) {
        on(day)
        await start(ACCOUNT, [FACILITY])
        expect(await left()).toEqual([kept, 0, 0])
      }
    })

    it.each([3, 8, 13, 20])('saved %i days after Health ID was last heard, it has 14 days from the next answer', async (saved) => {
      on(0)
      on(saved, false)
      await colleague()
      await purgeExpiredOutreachQueue()
      for (const [days, kept] of [[0.1, 1], [1, 1], [14, 1], [14.2, 0]] as const) {
        on(saved + days)
        await start(ACCOUNT, [FACILITY])
        expect(await left()).toEqual([kept, 0, 0])
      }
    })

    it('one’s own is not cleared on the first answer after days without signal', async () => {
      on(0)
      on(15, false)
      await queue.put(registration(1, { savedAt: ago(0) }))
      await purgeExpiredOutreachQueue(Date.now(), ACCOUNT)
      api.createOutreachCase.mockRejectedValue(new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }))
      on(15.1)
      const page = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
      await act(async () => { await vi.waitFor(() => { expect(api.createOutreachCase).toHaveBeenCalled() }) })
      page.unmount()
      await start(ACCOUNT, [FACILITY])
      expect(await left()).toEqual([1, 0, 0])
    })

    it('a look by the phone’s own clock, with no signal, never counts by Health ID’s', async () => {
      on(0)
      on(3, false)
      await colleague()
      for (const day of [3.1, 4, 5]) {
        on(day, false)
        vi.resetModules()
        const reloaded = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
        reloaded.setOutreachQueueStore(queue)
        await reloaded.purgeExpiredOutreachQueue()
      }
      for (const day of [6, 13, 17]) {
        on(day)
        await start(ACCOUNT, [FACILITY])
        expect(await left()).toEqual([1, 0, 0])
      }
      on(27.2)
      await start(ACCOUNT, [FACILITY])
      expect(await left()).toEqual([0, 0, 0])
    })
  })

  it('right, with no signal for a while: it goes once Health ID is heard again, and is remembered over a reload', async () => {
    await fill(2, ago(DAY))
    goneSince()
    await later(15 * DAY, signedOut, false)
    expect(await left()).toEqual([2, 2, 2])
    await later(15 * DAY, async () => {
      heard()
      vi.resetModules()
      const reloaded = await import('../../../../ehr-blue/departments/outreach/tabMemory')
      expect(reloaded.clockRight(Date.now())).toBe(true)
      expect(reloaded.clockRight(Date.now() + 2 * DAY)).toBe(false)
      await signedOut()
    }, false)
    expect(await left()).toEqual([0, 0, 0])
  })

  it('days behind Health ID\u2019s as something is kept: its 14 days start once the clock is right', async () => {
    localStorage.clear()
    vi.useFakeTimers({ now: Date.now() - 20 * DAY, toFake: ['Date'] })
    try {
      heard(20 * DAY)
      queue = { ...memoryQueueStore(), durable: true }
      setOutreachQueueStore(queue)
      await start(ACCOUNT, [HOSPITAL])
      await queue.put(registration(1, { savedAt: new Date().toISOString() }))
      await start(ACCOUNT, [HOSPITAL])
    } finally { vi.useRealTimers() }
    heard()
    goneSince()
    await signedOut()
    await later(13 * DAY, signedOut)
    expect(await left()).toEqual([1, 0, 0])
    await later(15 * DAY, signedOut)
    expect(await left()).toEqual([0, 0, 0])
  })

  it('days behind Health ID\u2019s for weeks, then put right: what was kept meanwhile has its 14 days from then', async () => {
    localStorage.clear()
    const now = Date.now()
    queue = { ...memoryQueueStore(), durable: true }
    setOutreachQueueStore(queue)
    vi.useFakeTimers({ now: now - 5 * DAY, toFake: ['Date'] })
    try {
      heard(5 * DAY)
      await start(OTHER, [FACILITY])
      vi.setSystemTime(now + 7 * DAY)
      heard(5 * DAY)
      await start(OTHER, [FACILITY])
      await queue.put(registration(1, { savedAt: new Date().toISOString() }))
      vi.setSystemTime(now + 10 * DAY)
      heard(5 * DAY)
      await start(OTHER, [FACILITY])
    } finally { vi.useRealTimers() }
    // Put right on the 15th day: kept 3 days before by Health ID\u2019s time, 8 by its date.
    for (const day of [15, 22, 28]) await later(day * DAY, () => start(OTHER, [FACILITY]))
    expect(await left()).toEqual([1, 0, 0])
    await later(29 * DAY + 60_000, () => start(OTHER, [FACILITY]))
    expect(await left()).toEqual([0, 0, 0])
  })

  it('someone removed whose clock is right, and who opens the app with signal every day: all of it goes after its 14 days', async () => {
    await fill(2, ago(0))
    for (const call of EVERY) call.mockRejectedValue(ENDED)
    for (let day = 0; day <= 13; day += 1) await later(day * DAY + 1000, () => start(ACCOUNT, [HOSPITAL]))
    expect(await left()).toEqual([2, 2, 2])
    await later(14 * DAY + 60_000, () => start(ACCOUNT, [HOSPITAL]))
    expect(await left()).toEqual([0, 0, 0])
    expect(EVERY.every(call => call.mock.calls.length === 0)).toBe(true)
  })

  it.each([['5 days behind', -5], ['5 days ahead', 5], ['years behind', -2000]])('never put right, %s: what someone removed kept goes 14 days after the first answer without the group', async (_name, off) => {
    const now = Date.now()
    vi.useFakeTimers({ now: now + off * DAY, toFake: ['Date'] })
    const on = async (day: number, look: () => Promise<void>, signal = true) => {
      vi.setSystemTime(now + (day + off) * DAY)
      if (signal) heard(-off * DAY)
      await look()
    }
    try {
      await fill(2, ago(0))
      await queue.put(registration(9, { accountId: OTHER }))
      await on(1, () => start(ACCOUNT, [HOSPITAL]))
      for (const day of [2, 10, 14.9]) await on(day, signedOut)
      expect(await left()).toEqual([3, 2, 2])
      await on(15.1, signedOut)
      // A colleague's, who may still work there, stays.
      expect((await queue.list()).map(one => one.accountId)).toEqual([OTHER])
      expect(await left()).toEqual([1, 0, 0])
    } finally { vi.useRealTimers() }
  })

  it('5 days behind: an answer that shows the group again takes it back, however long ago the first was', async () => {
    const now = Date.now()
    vi.useFakeTimers({ now: now - 5 * DAY, toFake: ['Date'] })
    const on = async (day: number, look: () => Promise<void>) => { vi.setSystemTime(now + (day - 5) * DAY); heard(5 * DAY); await look() }
    try {
      await fill(1, ago(0))
      await on(1, () => start(ACCOUNT, [HOSPITAL]))
      await on(3, async () => noteAccessAnswer(ACCOUNT, [HOSPITAL, FACILITY]))
      await on(30, signedOut)
      expect(await left()).toEqual([1, 1, 1])
    } finally { vi.useRealTimers() }
  })

  it('days behind, with a mark the version before this one wrote by that clock: it counts from when it is first looked at', async () => {
    const now = Date.now()
    vi.useFakeTimers({ now: now - 400 * DAY, toFake: ['Date'] })
    try {
      await fill(1, ago(0))
      localStorage.setItem(`hid-outreach:ended:${ACCOUNT}:${FACILITY}`, String(Date.now()))
      for (const [day, kept] of [[0, 1], [5, 1], [13.9, 1], [14.1, 0]] as const) {
        vi.setSystemTime(now + (day - 400) * DAY)
        heard(400 * DAY)
        await signedOut()
        expect(await left()).toEqual([kept, kept, kept])
      }
    } finally { vi.useRealTimers() }
  })
})

describe('two answers without the group', () => {
  it('one deletes nothing on the sign-in page for 14 days; it is enough once nothing has said otherwise in that time', async () => {
    await fill(2, LONG_AGO())
    await start(ACCOUNT, [HOSPITAL])
    for (const since of [2 * ENDED_SURE_MS, 13 * DAY]) await later(since, signedOut)
    // The phone\u2019s own clock doesn\u2019t count here, only when Health ID was last heard.
    await later(14 * DAY + 60_000, signedOut, false)
    expect(await left()).toEqual([2, 2, 2])
    await later(14 * DAY + 60_000, signedOut)
    expect(await left()).toEqual([0, 0, 0])
  })

  it('one that a later answer took back is never enough, however long ago', async () => {
    await fill(1, LONG_AGO())
    await start(ACCOUNT, [HOSPITAL])
    await later(DAY, async () => noteAccessAnswer(ACCOUNT, [HOSPITAL, FACILITY]))
    await later(20 * DAY, signedOut)
    expect(await left()).toEqual([1, 1, 1])
  })

  it('the time between them is Health ID\u2019s, whatever the phone\u2019s clock reads', async () => {
    await fill(1, LONG_AGO())
    await start(ACCOUNT, [HOSPITAL])
    // A minute later, by a clock two hours ahead.
    await later(2 * ENDED_SURE_MS, async () => { heard(60_000 - 2 * ENDED_SURE_MS); noteAccessAnswer(ACCOUNT, [HOSPITAL]); await signedOut() }, false)
    await later(2 * 60_000, signedOut)
    expect(await left()).toEqual([1, 1, 1])
    // A first answer by a clock 20 hours behind, and a second a minute after it with the clock right.
    forgetAccessEnded(ACCOUNT, [FACILITY])
    await later(4 * ENDED_SURE_MS, async () => { heard(20 * ENDED_SURE_MS); noteAccessEnded(ACCOUNT, FACILITY) }, false)
    await later(24 * ENDED_SURE_MS + 60_000, async () => { noteAccessAnswer(ACCOUNT, [HOSPITAL]); await signedOut() })
    expect(await left()).toEqual([1, 1, 1])
  })

  it('a second less than an hour after it deletes nothing either; one later does', async () => {
    await fill(2, LONG_AGO())
    await start(ACCOUNT, [HOSPITAL])
    await later(ENDED_SURE_MS / 2, () => start(ACCOUNT, [HOSPITAL]))
    await later(2 * ENDED_SURE_MS, signedOut)
    expect(await left()).toEqual([2, 2, 2])
    await later(3 * ENDED_SURE_MS, () => start(ACCOUNT, [HOSPITAL]))
    expect(await left()).toEqual([0, 0, 0])
    expect(Object.keys(localStorage).filter(key => key.includes('ended'))).toEqual([])
  })

  it('the first is written as the version of the site before this one reads it', async () => {
    await fill(1, ago(DAY))
    await start(ACCOUNT, [HOSPITAL])
    await later(2 * ENDED_SURE_MS, () => start(ACCOUNT, [HOSPITAL]))
    expect(Number(localStorage.getItem(`hid-outreach:ended:${ACCOUNT}:${FACILITY}`))).toBeGreaterThan(0)
  })

  it('a later answer in the same session counts too, unless one between them shows the group', async () => {
    await fill(1, LONG_AGO())
    await start(ACCOUNT, [HOSPITAL])
    await later(2 * ENDED_SURE_MS, async () => noteAccessAnswer(ACCOUNT, [HOSPITAL, FACILITY]))
    await later(3 * ENDED_SURE_MS, async () => { noteAccessAnswer(ACCOUNT, [HOSPITAL]); await signedOut() })
    expect(await left()).toEqual([1, 1, 1])
    await start(ACCOUNT, [HOSPITAL])
    await later(4 * ENDED_SURE_MS, async () => { noteAccessAnswer(OTHER, [HOSPITAL]); await signedOut() })
    expect(await left()).toEqual([1, 1, 1])
    await later(5 * ENDED_SURE_MS, async () => { noteAccessAnswer(ACCOUNT, [HOSPITAL]); await signedOut() })
    expect(await left()).toEqual([0, 0, 0])
  })

  it('let in again between them: they are not two', async () => {
    await fill(1, LONG_AGO())
    goneSince()
    forgetAccessEnded(ACCOUNT, [FACILITY])
    await start(ACCOUNT, [HOSPITAL])
    await later(2 * ENDED_SURE_MS, signedOut)
    expect(await left()).toEqual([1, 1, 1])
  })
})

describe('the page that was sending as the access ended', () => {
  it('leaves the mark, once it has gone: what it kept still goes after its 14 days', async () => {
    await fill(1, ago(DAY))
    let answer: (error: unknown) => void = () => undefined
    api.createOutreachCase.mockImplementation(() => new Promise((_resolve, reject) => { answer = reject }))
    const page = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
    await vi.waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    page.unmount()
    await start(ACCOUNT, [HOSPITAL])
    for (const call of EVERY) call.mockRejectedValue(ENDED)
    await act(async () => { answer(ENDED); await new Promise(resolve => { setTimeout(resolve, 50) }) })
    expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(true)
  })

  it('so does one that shows another group by then', async () => {
    await fill(1, ago(DAY))
    let answer: (error: unknown) => void = () => undefined
    api.createOutreachCase.mockImplementation(() => new Promise((_resolve, reject) => { answer = reject }))
    const page = renderHook(({ at }) => useOutreachQueue(ACCOUNT, at, () => undefined), { initialProps: { at: FACILITY } })
    await vi.waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    page.rerender({ at: 'f-2' })
    await start(ACCOUNT, [HOSPITAL, 'f-2'])
    for (const call of EVERY) call.mockRejectedValue(ENDED)
    await act(async () => { answer(ENDED); await new Promise(resolve => { setTimeout(resolve, 50) }) })
    page.unmount()
    expect(accessEndedFor(ACCOUNT, FACILITY)).toBe(true)
  })
})

describe('a registration the phone would not delete', () => {
  it('is counted once, when it has gone', async () => {
    await queue.put(registration(1, { savedAt: LONG_AGO() }))
    goneSince()
    vi.spyOn(queue, 'remove').mockRejectedValueOnce(new Error('storage'))
    await signedOut()
    expect([(await left())[0], clearedFor(ACCOUNT)]).toEqual([1, null])
    goneSince()
    await signedOut()
    expect([(await left())[0], clearedFor(ACCOUNT)?.registrations]).toEqual([0, 1])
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

import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
const api = vi.hoisted(() => ({
  createOutreachCase: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
import {
  forgetOutreachSendOrder, memoryChecksStore, memoryQueueStore, purgeExpiredOutreachQueue, QUEUE_MAX_AGE_MS, sendWaitingOutreachEntriesFor, setOutreachChecksStore,
  setOutreachQueueStore, sweepOutreachQueue, useOutreachQueue, type HealthChecksStore, type OutreachQueueStore, type PendingHealthChecks, type PendingRegistration,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import {
  changeSensitive, memorySensitiveStore, setOutreachSensitiveStore, typedAt, type PendingSensitiveTests, type SensitiveStore,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { clearedText, OutreachClearedNote, queueSyncText, removeText } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { clearedFor, forgetCleared, forgetOutreachTab, noteCleared } from '../../../../ehr-blue/departments/outreach/tabMemory'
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
  attempted: false, savedAt: ago(DAY), keptAt: ago(DAY), state: 'waiting', ...values,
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
    expect(await purgeExpiredOutreachQueue(Date.now() + 2 * DAY)).toBe(1)
    expect(await kept()).toEqual(['e-1 syphilis non_reactive'])
    expect(await purgeExpiredOutreachQueue(Date.now() + 13 * DAY)).toBe(0)
    expect(await purgeExpiredOutreachQueue(Date.now() + 15 * DAY)).toBe(1)
    expect(await kept()).toEqual([])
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
    expect(localStorage.length).toBe(0)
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

  it('removing a registration says that its results go too', () => {
    expect(removeText(false, false)).toBe('Remove from this device')
    expect(removeText(true, false)).toBe('Remove from this device, with their health checks')
    expect(removeText(false, true)).toBe('Remove from this device, with their other results')
    expect(removeText(true, true)).toBe('Remove from this device, with their health checks and other results')
  })
})

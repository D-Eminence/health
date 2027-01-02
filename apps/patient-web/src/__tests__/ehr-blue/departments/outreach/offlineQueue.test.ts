import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
const api = vi.hoisted(() => ({ createOutreachCase: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
import {
  claimSend, forgetOutreachSendOrder, healthIdUnavailable, indexedDbQueueStore, memoryQueueStore, noConnection, noConnectionAtAll, purgeExpiredOutreachQueue, QUEUE_MAX_AGE_MS, QUEUE_RETRY_MS,
  removeOutreachQueueEntriesFor, removeRefusedOutreachEntriesFor, sendWaitingOutreachEntriesFor, setOutreachQueueStore, useOutreachQueue,
  waitingOutreachEntriesFor, waitsForNetwork, waitsForSignIn, type OutreachQueueStore, type PendingRegistration, type QueueSyncResult,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import {
  checksEntriesLeftFor, healthChecksEntry, healthChecksKeptFor, indexedDbChecksStore, keepHealthChecks, memoryChecksStore, moveHealthChecks, removeOutreachChecksEntries,
  setOutreachChecksStore, undoHealthChecks, type HealthChecksStore, type PendingHealthChecks,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachTab, noteHeard } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { CHECKS_ORPHANED, formOfInput, keptForm, SCREENING_INCOMPLETE, SCREENING_INVALID, SCREENING_NOT_FOUND, SCREENING_REDACTED, SENSITIVE_TEST_OFF } from '../../../../ehr-blue/departments/outreach/screening'
import { STORAGE_LOCK_MS, tabId } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { listenForReports, withoutRandom } from '../../../reports'
import { fakeIndexedDb } from '../../../fakeIndexedDb'

/** The offline queue's rules (open sign-up on outreach., plan PR-5): what waits for the network, and where it is kept. */
describe('the offline queue', () => {
  it.each([
    [new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), true],
    [new HidApiError(0, 'x', { code: 'REQUEST_TIMEOUT' }), true],
    [new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }), true],
    [new HidApiError(429, 'x', { code: 'RATE_LIMITED' }), true],
    [new TypeError('Failed to fetch'), true],
    [new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }), false],
    [new HidApiError(422, 'x', { code: 'OUTREACH_CONSENT_GUARDIAN_REQUIRED' }), false],
    [new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' }), false],
    [new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }), false],
    [new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }), false],
  ])('%s waits for the network: %s', (error, waits) => {
    expect(waitsForNetwork(error)).toBe(waits)
  })

  it.each([
    [new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), true, true],
    [new TypeError('Failed to fetch'), true, true],
    [new HidApiError(408, 'x', { code: 'REQUEST_TIMEOUT' }), true, false],
    [new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }), false, false],
    [new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }), false, false],
  ])('%s is no connection: %s; no connection at all (the hospital EHR\'s "No signal" start): %s', (error, none, noneAtAll) => {
    expect(noConnection(error)).toBe(none)
    expect(noConnectionAtAll(error)).toBe(noneAtAll)
  })

  it.each([
    [new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' }), true],
    [new HidApiError(403, 'x', { code: 'CSRF_VALIDATION_FAILED' }), true],
    [new HidApiError(403, 'x', { code: 'STAFF_MFA_REQUIRED' }), true],
    [new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }), false],
    [new HidApiError(422, 'x', { code: 'OUTREACH_CONSENT_REQUIRED' }), false],
    [new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }), false],
  ])('%s waits for the person to sign in again: %s', (error, waits) => {
    expect(waitsForSignIn(error)).toBe(waits)
  })

  it('deletes entries older than 14 days whoever saved them, and a signed-out account’s own entries, outside any outreach page', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    try {
      const now = Date.now()
      noteHeard(new Date(now).toISOString())
      const entry = (id: string, accountId: string, age: number): PendingRegistration => ({ localCommandId: id, temporaryPatientId: `tmp_${id}`,
        accountId, facilityId: 'f', savedAt: new Date(now - age).toISOString(), state: 'waiting', input: { fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } })
      await store.put(entry('old', 'account-b', QUEUE_MAX_AGE_MS + 1000))
      await store.put(entry('a-1', 'account-a', 1000))
      await store.put(entry('a-2', 'account-a', 2000))
      await store.put(entry('b-1', 'account-b', 1000))
      expect(await purgeExpiredOutreachQueue(now)).toBe(1)
      expect((await store.list()).map(item => item.localCommandId).sort()).toEqual(['a-1', 'a-2', 'b-1'])
      // Signing out account A leaves none of A's registrations on this device.
      expect(await removeOutreachQueueEntriesFor('account-a')).toBe(2)
      expect((await store.list()).map(item => item.localCommandId)).toEqual(['b-1'])
    } finally {
      setOutreachQueueStore(null)
    }
  })

  it('reports a queue it cannot read or clear by a fixed code, and nothing of an entry', async () => {
    const reports = listenForReports()
    const store = memoryQueueStore()
    const entry: PendingRegistration = { localCommandId: 'old', temporaryPatientId: 'tmp_old', accountId: 'account-a', facilityId: 'f',
      savedAt: new Date(Date.now() - QUEUE_MAX_AGE_MS - 1000).toISOString(), state: 'refused', input: { fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } }
    await store.put(entry)
    noteHeard(new Date().toISOString())
    try {
      setOutreachQueueStore({ ...store, remove: () => Promise.reject(new Error('IndexedDB request failed')) })
      // Still here, so not counted as removed.
      expect(await purgeExpiredOutreachQueue()).toBe(0)
      expect(await removeRefusedOutreachEntriesFor('account-a')).toBe(1)
      setOutreachQueueStore({ ...store, list: () => Promise.reject(new Error('IndexedDB request failed')) })
      expect(await purgeExpiredOutreachQueue()).toBe(0)
      expect(await removeOutreachQueueEntriesFor('account-a')).toBe(0)
      expect(reports.codes()).toEqual(['OUTREACH_QUEUE_REMOVE_FAILED', 'OUTREACH_QUEUE_SWEEP_FAILED'])
      for (const secret of ['Kemi', 'account-a', 'tmp_old']) expect(reports.sent()).not.toContain(secret)
    } finally {
      setOutreachQueueStore(null)
      reports.stop()
    }
  })

  it('reports an IndexedDB that cannot be opened for the page\'s queue, never a sweep that finds no queue', async () => {
    const reports = listenForReports()
    const failing = { open: () => {
      const request = {} as IDBOpenDBRequest & { onerror: (() => void) | null }
      setTimeout(() => request.onerror?.(), 0)
      return request
    } } as unknown as IDBFactory
    expect(await indexedDbQueueStore(failing, { existingOnly: true })).toBeNull()
    expect(reports.codes()).toEqual([])
    expect(await indexedDbQueueStore(failing)).toBeNull()
    expect(reports.codes()).toEqual(['OUTREACH_QUEUE_STORE_UNAVAILABLE'])
    // Private browsing meets it on every open: once per page load, whatever page the outreach worker moves to.
    expect(await indexedDbQueueStore(failing)).toBeNull()
    expect(reports.codes()).toEqual(['OUTREACH_QUEUE_STORE_UNAVAILABLE'])
    reports.stop()
  })

  it('sweeps nothing and throws nothing where the browser has no IndexedDB', async () => {
    setOutreachQueueStore(null)
    expect(await purgeExpiredOutreachQueue()).toBe(0)
    expect(await removeOutreachQueueEntriesFor('account-a')).toBe(0)
    expect(await removeRefusedOutreachEntriesFor('account-a')).toBe(0)
    expect(await waitingOutreachEntriesFor('account-a')).toBe(0)
  })

  it('deletes only the registrations Health ID refused for a signing-out account, keeping any still waiting, and never throws', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    try {
      const entry = (id: string, accountId: string, facilityId: string, state: PendingRegistration['state']): PendingRegistration => ({
        localCommandId: id, temporaryPatientId: `tmp_${id}`, accountId, facilityId, savedAt: new Date().toISOString(), state,
        input: { fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } })
      await store.put(entry('a-1', 'account-a', 'f-1', 'waiting'))
      await store.put(entry('a-2', 'account-a', 'f-1', 'refused'))
      await store.put(entry('a-3', 'account-a', 'f-2', 'refused'))
      await store.put(entry('b-1', 'account-b', 'f-1', 'refused'))
      expect(await removeRefusedOutreachEntriesFor('account-a')).toBe(2)
      expect((await store.list()).map(item => item.localCommandId).sort()).toEqual(['a-1', 'b-1'])
      setOutreachQueueStore({ ...store, list: () => Promise.reject(new Error('IndexedDB request failed')) })
      expect(await removeRefusedOutreachEntriesFor('account-b')).toBe(0)
    } finally {
      setOutreachQueueStore(null)
    }
  })

  it('counts the account’s registrations still waiting, on any facility, and never throws', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    try {
      const entry = (id: string, accountId: string, facilityId: string, state: PendingRegistration['state']): PendingRegistration => ({
        localCommandId: id, temporaryPatientId: `tmp_${id}`, accountId, facilityId, savedAt: new Date().toISOString(), state,
        input: { fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } })
      await store.put(entry('a-1', 'account-a', 'f-1', 'waiting'))
      await store.put(entry('a-2', 'account-a', 'f-2', 'waiting'))
      await store.put(entry('a-3', 'account-a', 'f-1', 'refused'))
      await store.put(entry('b-1', 'account-b', 'f-1', 'waiting'))
      expect(await waitingOutreachEntriesFor('account-a')).toBe(2)
      expect(await waitingOutreachEntriesFor('account-c')).toBe(0)
      setOutreachQueueStore({ ...store, list: () => Promise.reject(new Error('IndexedDB request failed')) })
      expect(await waitingOutreachEntriesFor('account-a')).toBe(0)
    } finally {
      setOutreachQueueStore(null)
    }
  })

  it.each([
    [new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), true, false],
    [new HidApiError(408, 'x', { code: 'REQUEST_TIMEOUT' }), true, false],
    [new TypeError('Failed to fetch'), true, false],
    [new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }), false, true],
    [new HidApiError(500, 'x', { code: 'SERVER_ERROR' }), false, true],
    [new HidApiError(429, 'x', { code: 'RATE_LIMITED' }), false, true],
    [new HidApiError(408, 'x', { code: 'UNKNOWN' }), false, true],
    [new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }), false, false],
    [new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }), false, false],
  ])('%s is no connection: %s; Health ID unavailable: %s', (error, connection, unavailable) => {
    expect(noConnection(error)).toBe(connection)
    expect(healthIdUnavailable(error)).toBe(unavailable)
  })

  it('still reads, keeps and deletes registrations and health checks after the browser closed their storage', async () => {
    const entry = (id: string): PendingRegistration => ({ localCommandId: id, temporaryPatientId: `tmp_${id}`, accountId: 'a', facilityId: 'f', savedAt: new Date().toISOString(),
      state: 'waiting', input: { fullName: 'Patient One', sex: 'female', ageYears: 30 } as PendingRegistration['input'] })
    const phone = fakeIndexedDb('localCommandId')
    const store = (await indexedDbQueueStore(phone.factory))!
    await store.put(entry('c-1'))
    phone.close()
    // Two at once open it once.
    expect((await Promise.all([store.list(), store.list()])).map(all => all.map(one => one.localCommandId))).toEqual([['c-1'], ['c-1']])
    expect(phone.opened()).toBe(2)
    phone.close()
    await store.put(entry('c-2'))
    phone.close()
    await store.remove('c-1')
    expect([...phone.rows.keys()]).toEqual(['c-2'])
    const checksPhone = fakeIndexedDb('entryId')
    const checksStore = (await indexedDbChecksStore(checksPhone.factory))!
    await checksStore.change(() => ({ put: [{ entryId: 'e-1' } as PendingHealthChecks], result: undefined }))
    checksPhone.close()
    expect(await checksStore.list()).toHaveLength(1)
    checksPhone.close()
    await checksStore.change(() => ({ remove: ['e-1'], result: undefined }))
    expect(checksPhone.rows.size).toBe(0)
  })

  it('what today’s version took for refused while the group was paused, or its storage failed, waits again: health checks once', async () => {
    const PAUSED = 'This outreach group has been paused by Health ID. Contact Health ID support.'
    const NOT_ACCEPTED = 'Health ID did not accept this registration. Check the details, then register the person again.'
    const phone = fakeIndexedDb('localCommandId')
    const store = (await indexedDbQueueStore(phone.factory))!
    const registration = (id: string, refusal: string) => ({ localCommandId: id, state: 'refused', refusal }) as PendingRegistration
    await store.put(registration('c-1', PAUSED))
    // Said to register the person again: never sent as well.
    await store.put(registration('c-2', NOT_ACCEPTED))
    expect(await store.list()).toEqual([{ localCommandId: 'c-1', state: 'waiting' }, registration('c-2', NOT_ACCEPTED)])

    const checksPhone = fakeIndexedDb('entryId')
    const checksStore = (await indexedDbChecksStore(checksPhone.factory))!
    const checks = (n: number, refusal: string) => ({ entryId: `e-${n}`, accountId: 'a', facilityId: 'f', target: { caseId: `case-${n}` }, idempotencyKey: `k-${n}`, baseVersion: null, base: null, input: {},
      attempted: false, savedAt: new Date().toISOString(), state: 'refused', refusal }) as unknown as PendingHealthChecks
    await checksStore.change(() => ({ put: [checks(1, SCREENING_INVALID), checks(2, PAUSED), checks(3, SCREENING_REDACTED)], result: undefined }))
    expect((await checksStore.list()).map(({ state }) => state)).toEqual(['waiting', 'waiting', 'refused'])
    setOutreachQueueStore(memoryQueueStore())
    setOutreachChecksStore(checksStore)
    try {
      api.saveOutreachScreening.mockReset().mockRejectedValue(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
      await sendWaitingOutreachEntriesFor('a')
      await sendWaitingOutreachEntriesFor('a')
      expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2)
      expect((await checksStore.list()).map(({ state, refusal }) => [state, refusal])).toEqual([['refused', SCREENING_INVALID], ['refused', SCREENING_INVALID], ['refused', SCREENING_REDACTED]])
    } finally {
      setOutreachQueueStore(null)
      setOutreachChecksStore(null)
    }
  })

  it('never says a registration is kept when a full phone took it and then gave it up', async () => {
    // As Chromium does: the request succeeds, and the transaction fails as it is committed.
    const transaction = { error: new Error('QuotaExceededError') } as unknown as IDBTransaction & { onabort: () => void }
    const request = {} as IDBRequest & { onsuccess?: () => void }
    const put = () => { setTimeout(() => { request.onsuccess?.(); transaction.onabort() }, 0); return request }
    Object.assign(transaction, { objectStore: () => ({ put }) })
    const factory = { open: () => {
      const opening = { result: { transaction: () => transaction } } as unknown as IDBOpenDBRequest & { onsuccess: () => void }
      setTimeout(() => opening.onsuccess(), 0)
      return opening
    } } as unknown as IDBFactory
    const store = (await indexedDbQueueStore(factory))!
    await expect(store.put({ localCommandId: 'c-1' } as PendingRegistration)).rejects.toThrow('QuotaExceededError')
  })

  it('keeps entries by their command in memory where the browser has no IndexedDB', async () => {
    expect(await indexedDbQueueStore(undefined)).toBeNull()
    const store = memoryQueueStore()
    expect(store.durable).toBe(false)
    const entry = { localCommandId: 'c-1', temporaryPatientId: 'tmp_1', accountId: 'a', facilityId: 'f', savedAt: new Date().toISOString(),
      state: 'waiting' as const, input: { fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } }
    await store.put(entry)
    await store.put({ ...entry, state: 'refused', refusal: 'No' })
    expect(await store.list()).toEqual([{ ...entry, state: 'refused', refusal: 'No' }])
    await store.remove('c-1')
    expect(await store.list()).toEqual([])
  })
})

/*
 * Sending what waits (the cross-check of 13 November, findings 3, 6 and 7): a send stopped as the session ended is never
 * a refusal; one registration Health ID can't take just now never holds up the others, which go oldest first; and what
 * waits is tried again without an online event. Fictional data only.
 */
describe('sending what waits', () => {
  const ACCOUNT = 'acct-1'
  const FACILITY = 'fac-1'
  // Dated from now, not a fixed day: the queue sweeps entries older than QUEUE_MAX_AGE_MS against the real clock, so a
  // fixed savedAt made these tests fail once it was 14 days old (28 Nov 2026).
  const at = (minutes: number) => new Date(Date.now() - 60 * 60_000 + minutes * 60_000).toISOString()
  const entry = (n: number, fullName: string, savedAt: string): PendingRegistration => ({
    localCommandId: `c0000000-0000-4000-8000-00000000000${n}`, temporaryPatientId: `tmp_c${n}`, accountId: ACCOUNT, facilityId: FACILITY,
    savedAt, state: 'waiting', input: { campaignId: 'campaign-1', fullName, sex: 'female', ageYears: 30 } })
  const created = (id: string, fullName: string) => ({ id, status: 'identity_resolution_pending', fullName, rowVersion: 1 })
  const sentNames = () => api.createOutreachCase.mock.calls.map(call => (call[1] as { fullName: string }).fullName)
  /** What a round said, with what it left listed by name. */
  const said = (outcome: QueueSyncResult | null) => outcome && { sent: outcome.sent, waiting: outcome.waiting, refused: outcome.refused, reason: outcome.reason,
    left: outcome.left.map(item => `${item.input.fullName} (${item.state})`) }

  async function queueOf(...entries: PendingRegistration[]): Promise<OutreachQueueStore> {
    const store = memoryQueueStore()
    for (const item of entries) await store.put(item)
    setOutreachQueueStore(store)
    return store
  }
  function useQueue() {
    return renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
  }
  beforeEach(() => { api.createOutreachCase.mockReset(); forgetOutreachSendOrder() })
  afterEach(() => {
    setOutreachQueueStore(null)
    vi.useRealTimers()
    Reflect.deleteProperty(navigator, 'onLine')
    Reflect.deleteProperty(document, 'visibilityState')
  })

  it('keeps a registration waiting when its send is stopped because the session ended, and sends it on the next try', async () => {
    const store = await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)))
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'Stopped', { code: 'REQUEST_CANCELLED' }))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    // Never judged by Health ID: both still wait, and the round stopped at the first.
    expect((await store.list()).map(item => item.state)).toEqual(['waiting', 'waiting'])
    expect(result.current.entries.map(item => item.state)).toEqual(['waiting', 'waiting'])

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockResolvedValueOnce(created('case-1', 'Amaka Nwosu')).mockResolvedValueOnce(created('case-2', 'Bola Ade'))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(said(outcome)).toEqual({ sent: 2, waiting: 0, refused: 0, reason: undefined, left: [] })
    expect(await store.list()).toEqual([])
  })

  it('says a send stopped as the session ended needs the session, not that Health ID refused it', async () => {
    await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)))
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'Stopped', { code: 'REQUEST_CANCELLED' }))
    const { result } = useQueue()
    await waitFor(() => expect(result.current.entries).toHaveLength(2))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(said(outcome)).toEqual({ sent: 0, waiting: 2, refused: 0, reason: 'session', left: ['Amaka Nwosu (waiting)', 'Bola Ade (waiting)'] })
  })

  it('moves on past a registration Health ID can’t take just now (503, 429, 408), oldest first, and keeps it waiting', async () => {
    // Saved newest first by command id, so the store's own order is not the order they were saved in.
    const store = await queueOf(entry(1, 'Chika Obi', at(2)), entry(2, 'Bola Ade', at(1)), entry(3, 'Amaka Nwosu', at(0)))
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
      .mockResolvedValueOnce(created('case-2', 'Bola Ade'))
      .mockRejectedValueOnce(new HidApiError(429, 'x', { code: 'RATE_LIMITED' }))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(3))
    expect(sentNames()).toEqual(['Amaka Nwosu', 'Bola Ade', 'Chika Obi'])
    await waitFor(() => expect(result.current.entries.map(item => item.input.fullName)).toEqual(['Amaka Nwosu', 'Chika Obi']))
    expect((await store.list()).every(item => item.state === 'waiting')).toBe(true)

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(408, 'x', { code: 'UNKNOWN' })).mockResolvedValueOnce(created('case-3', 'Chika Obi'))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(said(outcome)).toEqual({ sent: 1, waiting: 1, refused: 0, reason: 'unavailable', left: ['Amaka Nwosu (waiting)'] })
    expect((await store.list()).map(item => item.input.fullName)).toEqual(['Amaka Nwosu'])
  })

  it('stops the round with no connection or a timeout, keeping the rest waiting untried', async () => {
    await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)), entry(3, 'Chika Obi', at(2)))
    api.createOutreachCase.mockResolvedValueOnce(created('case-1', 'Amaka Nwosu'))
      .mockRejectedValueOnce(new HidApiError(408, 'x', { code: 'REQUEST_TIMEOUT' }))
    const { result } = useQueue()
    await waitFor(() => expect(result.current.entries.map(item => item.input.fullName)).toEqual(['Bola Ade', 'Chika Obi']))
    expect(api.createOutreachCase).toHaveBeenCalledTimes(2)

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    expect(said(outcome)).toEqual({ sent: 0, waiting: 2, refused: 0, reason: 'connection', left: ['Bola Ade (waiting)', 'Chika Obi (waiting)'] })
  })

  /*
   * The review of 13 November: with a send every 30 seconds, a Health ID that is struggling is not sent every waiting
   * registration each time. Too many requests (429), or Health ID unavailable twice in a row, ends the round; one
   * registration it can't take is still passed over, and goes after the others next time, so none holds the rest up.
   */
  it('ends the round when Health ID asks for fewer requests (429), leaving the rest for the next round', async () => {
    const store = await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)), entry(3, 'Chika Obi', at(2)))
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(429, 'x', { code: 'RATE_LIMITED' }))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    expect(sentNames()).toEqual(['Amaka Nwosu'])
    expect((await store.list()).map(item => item.state)).toEqual(['waiting', 'waiting', 'waiting'])

    // Next round: the two not tried go first, the one answered 429 last.
    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockResolvedValueOnce(created('case-2', 'Bola Ade')).mockResolvedValueOnce(created('case-3', 'Chika Obi'))
      .mockRejectedValueOnce(new HidApiError(429, 'x', { code: 'RATE_LIMITED' }))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(sentNames()).toEqual(['Bola Ade', 'Chika Obi', 'Amaka Nwosu'])
    expect(said(outcome)).toEqual({ sent: 2, waiting: 1, refused: 0, reason: 'unavailable', left: ['Amaka Nwosu (waiting)'] })
  })

  it('ends the round when Health ID is unavailable twice in a row, and tries the ones it couldn’t take after the others next time', async () => {
    const store = await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)), entry(3, 'Chika Obi', at(2)), entry(4, 'Dayo Bello', at(3)))
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
      .mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    expect(sentNames()).toEqual(['Amaka Nwosu', 'Bola Ade'])
    expect(await store.list()).toHaveLength(4)

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockResolvedValueOnce(created('case-3', 'Chika Obi')).mockResolvedValueOnce(created('case-4', 'Dayo Bello'))
      .mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' })).mockResolvedValueOnce(created('case-2', 'Bola Ade'))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(sentNames()).toEqual(['Chika Obi', 'Dayo Bello', 'Amaka Nwosu', 'Bola Ade'])
    expect(said(outcome)).toEqual({ sent: 3, waiting: 1, refused: 0, reason: 'unavailable', left: ['Amaka Nwosu (waiting)'] })
  })

  it('the sign-out question’s “Send now” also tries the ones Health ID couldn’t take after the others next time', async () => {
    const store = await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)), entry(3, 'Chika Obi', at(2)))
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
      .mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    expect(await sendWaitingOutreachEntriesFor(ACCOUNT)).toBe(3)
    expect(sentNames()).toEqual(['Amaka Nwosu', 'Bola Ade'])

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockResolvedValueOnce(created('case-3', 'Chika Obi'))
      .mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
      .mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
    expect(await sendWaitingOutreachEntriesFor(ACCOUNT)).toBe(2)
    expect(sentNames()[0]).toBe('Chika Obi')
    expect((await store.list()).map(item => item.input.fullName).sort()).toEqual(['Amaka Nwosu', 'Bola Ade'])
  })

  it('goes on when Health ID answers between two it couldn’t take (here, a refusal)', async () => {
    await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)), entry(3, 'Chika Obi', at(2)), entry(4, 'Dayo Bello', at(3)))
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
      .mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
      .mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
      .mockResolvedValueOnce(created('case-4', 'Dayo Bello'))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(sentNames()).toEqual(['Amaka Nwosu', 'Bola Ade', 'Chika Obi', 'Dayo Bello'])
    expect(said(outcome)).toEqual({ sent: 1, waiting: 2, refused: 1, reason: 'unavailable',
      left: ['Amaka Nwosu (waiting)', 'Bola Ade (refused)', 'Chika Obi (waiting)'] })
  })

  it('passes over a single registration Health ID can’t take, as often as it happens, so it never holds up the others', async () => {
    await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)), entry(3, 'Chika Obi', at(2)))
    api.createOutreachCase.mockImplementation((_facility: string, input: { fullName: string }) => input.fullName === 'Amaka Nwosu'
      ? Promise.reject(new HidApiError(500, 'x', { code: 'SERVER_ERROR' })) : Promise.resolve(created(`case-${input.fullName}`, input.fullName)))
    const { result } = useQueue()
    await waitFor(() => expect(result.current.entries.map(item => item.input.fullName)).toEqual(['Amaka Nwosu']))
    expect(sentNames()).toEqual(['Amaka Nwosu', 'Bola Ade', 'Chika Obi'])
  })

  it('goes as easy on a struggling Health ID when the sign-out question’s “Send now” sends what waits', async () => {
    const store = await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)), entry(3, 'Chika Obi', at(2)))
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(429, 'x', { code: 'RATE_LIMITED' }))
    expect(await sendWaitingOutreachEntriesFor(ACCOUNT)).toBe(3)
    expect(sentNames()).toEqual(['Amaka Nwosu'])

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
      .mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    expect(await sendWaitingOutreachEntriesFor(ACCOUNT)).toBe(3)
    // The one Health ID couldn't take last time goes after the others.
    expect(sentNames()).toEqual(['Bola Ade', 'Chika Obi'])
    expect((await store.list()).every(item => item.state === 'waiting')).toBe(true)
  })

  it('names one reason for what still waits only when they share it, and signing in again before any other', async () => {
    await queueOf(entry(1, 'Amaka Nwosu', at(0)), entry(2, 'Bola Ade', at(1)), entry(3, 'Chika Obi', at(2)))
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
      .mockRejectedValueOnce(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { outcome = await result.current.sync() })
    expect(outcome).toMatchObject({ sent: 0, waiting: 3, reason: undefined })

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
      .mockRejectedValueOnce(new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' }))
    await act(async () => { outcome = await result.current.sync() })
    expect(outcome).toMatchObject({ sent: 0, waiting: 3, reason: 'session' })
  })

  it('tries again every 30 seconds while anything waits, never while the browser knows it is offline or the page is hidden, nor once the page is closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueOf(entry(1, 'Amaka Nwosu', at(0)))
    api.createOutreachCase.mockRejectedValue(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    const { result, unmount } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))

    await act(async () => { await vi.advanceTimersByTimeAsync(QUEUE_RETRY_MS) })
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.syncing).toBe(false))

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    await act(async () => { await vi.advanceTimersByTimeAsync(QUEUE_RETRY_MS) })
    Reflect.deleteProperty(navigator, 'onLine')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => { await vi.advanceTimersByTimeAsync(QUEUE_RETRY_MS) })
    Reflect.deleteProperty(document, 'visibilityState')
    expect(api.createOutreachCase).toHaveBeenCalledTimes(2)

    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * QUEUE_RETRY_MS) })
    expect(api.createOutreachCase).toHaveBeenCalledTimes(2)
  })

  it('stops trying again once nothing waits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueOf(entry(1, 'Amaka Nwosu', at(0)))
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
      .mockResolvedValue(created('case-1', 'Amaka Nwosu'))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))

    await act(async () => { await vi.advanceTimersByTimeAsync(QUEUE_RETRY_MS) })
    await waitFor(() => expect(result.current.entries).toEqual([]))
    expect(api.createOutreachCase).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * QUEUE_RETRY_MS) })
    expect(api.createOutreachCase).toHaveBeenCalledTimes(2)
  })

  it('tries again as the page is shown again, with no online event', async () => {
    await queueOf(entry(1, 'Amaka Nwosu', at(0)))
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
      .mockResolvedValueOnce(created('case-1', 'Amaka Nwosu'))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(result.current.entries).toEqual([]))
    expect(api.createOutreachCase).toHaveBeenCalledTimes(2)
  })

  it('never runs two rounds at once on a page', async () => {
    await queueOf(entry(1, 'Amaka Nwosu', at(0)))
    let answer: (value: unknown) => void = () => undefined
    api.createOutreachCase.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    const { result } = useQueue()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    let second: Awaited<ReturnType<typeof result.current.sync>> | undefined
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
      second = await result.current.sync()
    })
    expect(second).toBeNull()
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    await act(async () => { answer(created('case-1', 'Amaka Nwosu')) })
    await waitFor(() => expect(result.current.entries).toEqual([]))
  })

  it('leaves a registration another tab is sending to that tab, and sends it once that tab’s lock has lapsed', async () => {
    const waiting = entry(1, 'Amaka Nwosu', at(0))
    const store = await queueOf(waiting)
    const lock = `hid-outreach:lock:hid-outreach-send:${waiting.localCommandId}`
    localStorage.setItem(lock, JSON.stringify({ tab: 'another-tab', until: Date.now() + STORAGE_LOCK_MS }))
    try {
      api.createOutreachCase.mockResolvedValue(created('case-1', 'Amaka Nwosu'))
      const { result } = useQueue()
      await waitFor(() => expect(result.current.entries).toHaveLength(1))
      await waitFor(() => expect(result.current.syncing).toBe(false))
      expect(api.createOutreachCase).not.toHaveBeenCalled()

      // The other tab was closed while sending: its lock lapses, and this tab sends it.
      localStorage.setItem(lock, JSON.stringify({ tab: 'another-tab', until: Date.now() - 1 }))
      let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
      await act(async () => { outcome = await result.current.sync() })
      expect(said(outcome)).toEqual({ sent: 1, waiting: 0, refused: 0, reason: undefined, left: [] })
      expect(await store.list()).toEqual([])
      // Let go once sent: nothing is left in the browser's storage.
      expect(localStorage.getItem(lock)).toBeNull()
    } finally {
      localStorage.removeItem(lock)
    }
  })

  it('counts one another tab is sending as still waiting, so “Send now” never says nothing was waiting beside it', async () => {
    const waiting = entry(1, 'Amaka Nwosu', at(0))
    await queueOf(waiting)
    const lock = `hid-outreach:lock:hid-outreach-send:${waiting.localCommandId}`
    localStorage.setItem(lock, JSON.stringify({ tab: 'another-tab', until: Date.now() + STORAGE_LOCK_MS }))
    try {
      const { result } = useQueue()
      await waitFor(() => expect(result.current.entries).toHaveLength(1))
      await waitFor(() => expect(result.current.syncing).toBe(false))
      let outcome: Awaited<ReturnType<typeof result.current.sync>> = null
      await act(async () => { outcome = await result.current.sync() })
      expect(api.createOutreachCase).not.toHaveBeenCalled()
      expect(said(outcome)).toMatchObject({ sent: 0, waiting: 1, refused: 0, left: ['Amaka Nwosu (waiting)'] })
    } finally {
      localStorage.removeItem(lock)
    }
  })

  it('sends nothing the round listed that was sent and taken off this device meanwhile', async () => {
    const waiting = entry(1, 'Amaka Nwosu', at(0))
    const store = await queueOf(waiting)
    // The form in this tab sent it and took it off between the round's list and its send.
    const list = store.list
    // The page's first read shows it; the round's own read (the second) still lists it as it is taken off.
    let reads = 0
    setOutreachQueueStore({ ...store, list: async () => {
      const all = await list()
      reads += 1
      if (reads === 2) await store.remove(waiting.localCommandId)
      return all
    } })
    const { result } = useQueue()
    await waitFor(() => expect(result.current.syncing).toBe(false))
    await waitFor(() => expect(result.current.entries).toEqual([]))
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })
})

describe('claiming a registration to send', () => {
  afterEach(() => { Reflect.deleteProperty(navigator, 'locks') })

  it('is one sender at a time in a tab, and the same tab reloaded takes its own lock back', async () => {
    const release = await claimSend('c-1')
    expect(release).toBeTypeOf('function')
    expect(await claimSend('c-1')).toBeNull()
    const other = await claimSend('c-2')
    expect(other).toBeTypeOf('function')
    other!()
    release!()
    const again = await claimSend('c-1')
    expect(again).toBeTypeOf('function')
    again!()
    // A lock this same tab left (a reload while sending) is this tab's own: it is taken back at once.
    localStorage.setItem('hid-outreach:lock:hid-outreach-send:c-3', JSON.stringify({ tab: tabId(), until: Date.now() + STORAGE_LOCK_MS }))
    const mine = await claimSend('c-3')
    expect(mine).toBeTypeOf('function')
    mine!()
    expect(localStorage.getItem('hid-outreach:lock:hid-outreach-send:c-3')).toBeNull()
  })

  it('uses the browser’s Web Locks where it has them: another tab holding one means no send here', async () => {
    const held = new Set<string>()
    const request = vi.fn((name: string, _options: { ifAvailable: boolean }, callback: (lock: { name: string } | null) => unknown) => {
      if (held.has(name)) return Promise.resolve(callback(null))
      held.add(name)
      return Promise.resolve(callback({ name })).finally(() => held.delete(name))
    })
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
    held.add('hid-outreach-send:c-9')
    expect(await claimSend('c-9')).toBeNull()
    held.delete('hid-outreach-send:c-9')
    const release = await claimSend('c-9')
    expect(release).toBeTypeOf('function')
    expect(held.has('hid-outreach-send:c-9')).toBe(true)
    release!()
    await waitFor(() => expect(held.has('hid-outreach-send:c-9')).toBe(false))
    expect(request).toHaveBeenCalledWith('hid-outreach-send:c-9', { ifAvailable: true }, expect.any(Function))
    expect(localStorage.getItem('hid-outreach:lock:hid-outreach-send:c-9')).toBeNull()
  })
})

/*
 * Health checks kept on this device (owner, 14 Dec 2026: "outreach. suppose to work 100% offline"): kept as the
 * registrations are, sent in the same rounds by the same rules, after their registration, and never over someone else's.
 * Fictional data only.
 */
describe('health checks kept on this device', () => {
  const ACCOUNT = 'acct-1'
  const FACILITY = 'fac-1'
  const at = (minutes: number) => new Date(Date.now() - 60 * 60_000 + minutes * 60_000).toISOString()
  const NULLS = {
    bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
    glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
    seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
  }
  /** A reading no other value in these tests has, so it can be looked for wherever it must not be. */
  const READING = { ...NULLS, bpSystolic: 187, bpDiastolic: 99, mainComplaint: 'Headache-7731' }
  const saved = (version: number, values: object) => ({ ...NULLS, ...values, caseId: 'case-1', version,
    recordedAt: at(0), recordedByMembershipId: 'membership-1', updatedAt: at(0) })
  const checks = (n: number, overrides: Partial<PendingHealthChecks> = {}): PendingHealthChecks => ({
    entryId: `e000000${n}-0000-4000-8000-000000000000`, accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: `case-${n}` },
    personName: `Person ${n}`, input: { ...READING, pulseBpm: 60 + n }, idempotencyKey: `k-${n}`, baseVersion: null, base: null,
    form: keptForm(formOfInput({ ...READING, pulseBpm: 60 + n })), attempted: false, savedAt: at(n), state: 'waiting', ...overrides,
  })
  const registration = (n: number, fullName: string, savedAt = at(n)): PendingRegistration => ({
    localCommandId: `c0000000-0000-4000-8000-00000000000${n}`, temporaryPatientId: `tmp_c${n}`, accountId: ACCOUNT, facilityId: FACILITY,
    savedAt, state: 'waiting', input: { campaignId: 'campaign-1', fullName, sex: 'female', ageYears: 30 } })

  async function kept(registrations: PendingRegistration[], entries: PendingHealthChecks[]): Promise<{ queue: OutreachQueueStore; store: HealthChecksStore }> {
    const queue = memoryQueueStore()
    for (const item of registrations) await queue.put(item)
    setOutreachQueueStore(queue)
    const store = memoryChecksStore()
    await store.change(() => ({ put: entries, result: undefined }))
    setOutreachChecksStore(store)
    return { queue, store }
  }
  const putCases = () => api.saveOutreachScreening.mock.calls.map(call => call[1] as string)

  beforeEach(() => {
    api.createOutreachCase.mockReset()
    api.outreachScreening.mockReset()
    api.saveOutreachScreening.mockReset()
    forgetOutreachSendOrder()
  })
  afterEach(() => {
    setOutreachQueueStore(null)
    setOutreachChecksStore(null)
    vi.useRealTimers()
    Reflect.deleteProperty(navigator, 'onLine')
    localStorage.clear()
  })

  it('signing out: what couldn’t be deleted the first time is tried once more', async () => {
    const { store } = await kept([], [])
    const { entry } = await keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, personName: 'Amaka Nwosu', input: READING,
      idempotencyKey: 'k-1', baseVersion: 2, base: null, form: keptForm(formOfInput(READING)), attempted: false })
    let failed = 0
    setOutreachChecksStore({ ...store, change: async apply => { if (!failed) { failed += 1; throw new Error('stopped') } return store.change(apply) } })
    expect(await removeOutreachChecksEntries(ACCOUNT, [entry.entryId])).toBe(1)
    expect([failed, await store.list()]).toEqual([1, []])
  })

  it('keeps one entry per account, facility and registration: saving again replaces it, keeps its date, and keeps a sent one to look for', async () => {
    const store = (await kept([], [])).store
    const save = { accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, personName: 'Amaka Nwosu', input: READING,
      idempotencyKey: 'k-1', baseVersion: 2, base: null, form: keptForm(formOfInput(READING)), attempted: true }
    const first = await keepHealthChecks(save)
    expect(first.durable).toBe(false)
    const second = await keepHealthChecks({ ...save, input: { ...READING, pulseBpm: 70 }, idempotencyKey: 'k-2', attempted: false })
    // Another account, another facility and another registration each keep their own.
    await keepHealthChecks({ ...save, accountId: 'acct-2' })
    await keepHealthChecks({ ...save, facilityId: 'fac-2' })
    await keepHealthChecks({ ...save, target: { localCommandId: 'c-9', temporaryPatientId: 'tmp_9' } })
    const all = await store.list()
    expect(all).toHaveLength(4)
    const mine = all.filter(entry => entry.accountId === ACCOUNT && entry.facilityId === FACILITY && 'caseId' in entry.target)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ entryId: first.entry.entryId, idempotencyKey: 'k-2', input: { pulseBpm: 70 }, savedAt: first.entry.savedAt,
      attempted: false, previous: { input: READING, idempotencyKey: 'k-1', version: 2 }, state: 'waiting' })
    expect(second.entry.entryId).toBe(first.entry.entryId)
    expect(first.entry.entryId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('a save given up is taken off again: back to what was kept before it, for the case its registration made meanwhile, and never what was saved since', async () => {
    const { store } = await kept([], [])
    const target = { localCommandId: 'c-9', temporaryPatientId: 'tmp_9' }
    const save = { accountId: ACCOUNT, facilityId: FACILITY, target, personName: 'Demo Person', input: READING, idempotencyKey: 'k-1', baseVersion: null, base: null, form: keptForm(formOfInput(READING)), attempted: false }
    const { entry: before } = await keepHealthChecks(save)
    const { entry } = await keepHealthChecks({ ...save, input: { ...READING, pulseBpm: 70 }, idempotencyKey: 'k-2' })
    await store.change(() => ({ put: [{ ...entry, target: { caseId: 'case-9' } }], result: undefined }))
    // The phone's storage can fail for a moment.
    const { change } = store
    let fails = 1
    setOutreachChecksStore({ ...store, change: apply => (fails-- > 0 ? Promise.reject(new Error('storage')) : change(apply)) })
    await undoHealthChecks([entry], before)
    expect(await store.list()).toEqual([{ ...before, target: { caseId: 'case-9' } }])
    await undoHealthChecks([entry], null)
    expect(await store.list()).toHaveLength(1)
    // Joined with what another tab kept (a new key, kept at the same moment): left alone, unless it is what a campaign's end left.
    const [there] = await store.list()
    await store.change(() => ({ put: [{ ...there!, idempotencyKey: 'k-joined' }], result: undefined }))
    await undoHealthChecks([before], null)
    expect(await store.list()).toHaveLength(1)
    await store.change(() => ({ put: [there!], result: undefined }))
    await undoHealthChecks([before], null)
    expect(await store.list()).toEqual([])
    // Two saves given up together, and the storage fails once: neither comes back.
    const { entry: one, before: none } = await new Promise<{ entry: PendingHealthChecks; before: PendingHealthChecks | null }>(done => { void keepHealthChecks({ ...save, onWrite: (entry, before) => done({ entry, before }) }) })
    const { entry: two } = await keepHealthChecks({ ...save, input: { ...READING, pulseBpm: 70 }, idempotencyKey: 'k-2' })
    fails = 1
    await undoHealthChecks([one, two], none)
    expect([none, await store.list()]).toEqual([null, []])
    // Given up before it was written: it never is.
    const written = vi.fn()
    expect((await keepHealthChecks({ ...save, wanted: () => false, onWrite: written })).entry).toBeNull()
    expect(await store.list()).toEqual([])
    expect(written).not.toHaveBeenCalled()
  })

  it('deletes health checks past 14 days, and those whose registration was, with the sweep; sign-out deletes all, or only those named', async () => {
    const now = Date.now()
    const old = registration(1, 'Amaka Nwosu', new Date(now - QUEUE_MAX_AGE_MS - 1000).toISOString())
    const { store } = await kept([old, registration(2, 'Bola Ade')], [
      checks(1, { savedAt: new Date(now - QUEUE_MAX_AGE_MS - 1000).toISOString() }),
      checks(2, { target: { localCommandId: old.localCommandId, temporaryPatientId: old.temporaryPatientId } }),
      checks(3), checks(4, { accountId: 'acct-2' }), checks(5),
    ])
    noteHeard(new Date(now).toISOString())
    expect(await purgeExpiredOutreachQueue(now)).toBe(3)
    expect((await store.list()).map(entry => entry.entryId).sort()).toEqual([checks(3).entryId, checks(4).entryId, checks(5).entryId])
    // Named only: one asked about; one saved after the question was asked is kept.
    expect(await removeOutreachChecksEntries(ACCOUNT, [checks(3).entryId])).toBe(1)
    expect((await checksEntriesLeftFor(ACCOUNT)).map(entry => entry.entryId)).toEqual([checks(5).entryId])
    // All the account's, registrations and health checks alike, and nobody else's.
    expect(await removeOutreachQueueEntriesFor(ACCOUNT)).toBe(2)
    expect((await store.list()).map(entry => entry.accountId)).toEqual(['acct-2'])
  })

  it('reports health checks it cannot keep, read or clear by a fixed code, and nothing of them', async () => {
    const reports = listenForReports()
    try {
      const store = memoryChecksStore()
      await store.change(() => ({ put: [checks(1, { savedAt: new Date(Date.now() - QUEUE_MAX_AGE_MS - 1000).toISOString() })], result: undefined }))
      setOutreachQueueStore(memoryQueueStore())
      setOutreachChecksStore({ ...store, change: () => Promise.reject(new Error('IndexedDB request failed')) })
      expect(await purgeExpiredOutreachQueue()).toBe(0)
      expect(await removeOutreachQueueEntriesFor(ACCOUNT)).toBe(0)
      const failing = { open: () => {
        const request = {} as IDBOpenDBRequest & { onerror: (() => void) | null }
        setTimeout(() => request.onerror?.(), 0)
        return request
      } } as unknown as IDBFactory
      expect(await indexedDbChecksStore(failing)).toBeNull()
      // Each code once (reportHandled says a code once per page)
      expect(reports.codes()).toEqual(['OUTREACH_CHECKS_SWEEP_FAILED', 'OUTREACH_CHECKS_STORE_UNAVAILABLE'])
      for (const secret of ['187', 'Headache-7731', 'Person 1', ACCOUNT, 'case-1', 'k-1']) expect(reports.sentPlain()).not.toContain(secret)
    } finally {
      reports.stop()
    }
  })

  it('keeps them in memory where the browser has no IndexedDB, and a sweep never creates the database', async () => {
    expect(await indexedDbChecksStore(undefined)).toBeNull()
    expect(memoryChecksStore().durable).toBe(false)
    const createObjectStore = vi.fn()
    const abort = vi.fn()
    const never = { open: vi.fn(() => {
      const request = { result: { objectStoreNames: { contains: () => false }, createObjectStore }, transaction: { abort } } as unknown as
        IDBOpenDBRequest & { onupgradeneeded: ((event: { oldVersion: number }) => void) | null; onerror: (() => void) | null }
      abort.mockImplementation(() => setTimeout(() => request.onerror?.(), 0))
      setTimeout(() => request.onupgradeneeded?.({ oldVersion: 0 }), 0)
      return request
    }) } as unknown as IDBFactory
    expect(await indexedDbChecksStore(never, { existingOnly: true })).toBeNull()
    expect(abort).toHaveBeenCalledTimes(1)
    expect(createObjectStore).not.toHaveBeenCalled()
    expect((never.open as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual(['hid-outreach-offline-checks', 1])
  })

  it('sends a registration, then its health checks on the case Health ID made, rewritten before the registration is taken off', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const second = registration(2, 'Bola Ade')
    const { queue, store } = await kept([first, second], [
      checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId } }),
      checks(9, { savedAt: at(-30) }),
    ])
    const steps: string[] = []
    setOutreachQueueStore({ ...queue, remove: async id => { steps.push(`remove ${id}`); await queue.remove(id) } })
    setOutreachChecksStore({ ...store, change: async update => store.change(all => {
      const outcome = update(all)
      for (const entry of outcome.put ?? []) {
        const was = all.find(other => other.entryId === entry.entryId)
        if (was && 'localCommandId' in was.target && 'caseId' in entry.target) steps.push(`rewrite to ${entry.target.caseId}`)
      }
      return outcome
    }) })
    api.createOutreachCase.mockImplementation(async (_facility: string, input: { fullName: string }) => {
      steps.push(`create ${input.fullName}`)
      return { id: input.fullName === 'Amaka Nwosu' ? 'case-new-1' : 'case-new-2', status: 'identity_resolution_pending', rowVersion: 1 }
    })
    api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string) => { steps.push(`checks ${caseId}`); return { screening: saved(1, {}) } })
    expect(await sendWaitingOutreachEntriesFor(ACCOUNT)).toBe(0)
    expect(steps).toEqual(['create Amaka Nwosu', 'rewrite to case-new-1', `remove ${first.localCommandId}`, 'checks case-new-1',
      'create Bola Ade', `remove ${second.localCommandId}`, 'checks case-9'])
    // The first save on the new case: no If-Match, its own key.
    expect(api.saveOutreachScreening.mock.calls[0]!.slice(2)).toEqual([checks(1).input, { idempotencyKey: 'k-1', version: undefined }])
    expect(await store.list()).toEqual([])
  })

  it('after a stop between the rewrite and taking the registration off, sends the registration again (the same answer) and then its checks', async () => {
    const first = registration(1, 'Amaka Nwosu')
    // The rewrite happened; the registration was never taken off (the tab closed).
    const { queue, store } = await kept([first], [checks(1, { target: { caseId: 'case-new-1' } })])
    api.createOutreachCase.mockResolvedValue({ id: 'case-new-1', status: 'identity_resolution_pending', rowVersion: 1 })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    expect(api.createOutreachCase.mock.calls[0]![2]).toEqual({ localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId })
    expect(putCases()).toEqual(['case-new-1'])
    expect(await queue.list()).toEqual([])
    expect(await store.list()).toEqual([])
  })

  it('health checks saved for a registration just sent from this page go to the case Health ID made', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const { store } = await kept([first], [])
    api.createOutreachCase.mockResolvedValue({ id: 'case-new-1', status: 'identity_resolution_pending', rowVersion: 1 })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    const { entry } = await keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { localCommandId: first.localCommandId,
      temporaryPatientId: first.temporaryPatientId }, personName: 'Amaka Nwosu', input: READING, idempotencyKey: 'k-1', baseVersion: null, base: null,
    form: keptForm(formOfInput(READING)), attempted: false })
    expect(entry.target).toEqual({ caseId: 'case-new-1' })
    expect((await store.list())[0]!.target).toEqual({ caseId: 'case-new-1' })
  })

  it('keeps a refused registration’s health checks waiting on it, and removing the registration removes them too', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const { store } = await kept([first], [checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId } })])
    api.createOutreachCase.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_CLOSED' }))
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
    await waitFor(() => expect(result.current.entries.map(entry => entry.state)).toEqual(['refused']))
    await waitFor(() => expect(result.current.checks).toHaveLength(1))
    expect(result.current.checks[0]!.state).toBe('waiting')
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    await act(async () => { await result.current.discard(first.localCommandId) })
    expect(await store.list()).toEqual([])
    expect(result.current.checks).toEqual([])
  })

  it('says health checks whose registration is no longer on this device are not sent, rather than dropping them', async () => {
    const { store } = await kept([], [checks(1, { target: { localCommandId: 'c-gone', temporaryPatientId: 'tmp_gone' } })])
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
    await waitFor(() => expect(result.current.checks.map(entry => entry.state)).toEqual(['refused']))
    expect(result.current.checks[0]!.refusal).toBe(CHECKS_ORPHANED)
    expect(CHECKS_ORPHANED).toBe('The registration these health checks belong to is no longer on this device.')
    expect(await store.list()).toHaveLength(1)
  })

  it('never says health checks lost their registration from a list of registrations that failed to load once (reviewer probe 1)', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const { queue, store } = await kept([first], [checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId } })])
    const reports = listenForReports()
    // The sweep's read, then the page's own.
    let failures = 2
    setOutreachQueueStore({ ...queue, list: () => (failures-- > 0 ? Promise.reject(new Error('IndexedDB request failed')) : queue.list()) })
    setOutreachChecksStore(store)
    // No signal on the first round: the registration stays; the read that failed says nothing of its health checks.
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    try {
      const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
      await waitFor(() => expect(result.current.checks).toHaveLength(1))
      await waitFor(() => expect(result.current.syncing).toBe(false))
      expect((await store.list())[0]).toMatchObject({ state: 'waiting' })
      expect((await store.list())[0]!.refusal).toBeUndefined()
      // Signal back: the registration, then its health checks, on the case made.
      api.createOutreachCase.mockResolvedValue({ id: 'case-new-1', status: 'identity_resolution_pending', rowVersion: 1 })
      api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
      await act(async () => { await result.current.sync() })
      expect(putCases()).toEqual(['case-new-1'])
      expect(await store.list()).toEqual([])
      expect(reports.codes()).toContain('OUTREACH_QUEUE_READ_FAILED')
    } finally {
      reports.stop()
    }
  })

  it('leaves health checks as they were when the registrations can’t be read, with no signal and nothing sent', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const { queue, store } = await kept([first], [checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId } })])
    setOutreachQueueStore({ ...queue, list: () => Promise.reject(new Error('IndexedDB request failed')) })
    setOutreachChecksStore(store)
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined, { offline: true }))
    await waitFor(() => expect(result.current.checks).toHaveLength(1))
    expect(result.current.checks[0]!.state).toBe('waiting')
    expect((await store.list())[0]!.state).toBe('waiting')
  })

  it('never says so from registrations kept in memory for this page while the health checks are kept in IndexedDB', async () => {
    const { store } = await kept([], [checks(1, { target: { localCommandId: 'c-earlier-load', temporaryPatientId: 'tmp_earlier' } })])
    setOutreachChecksStore({ ...store, durable: true })
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
    await waitFor(() => expect(result.current.checks).toHaveLength(1))
    expect(result.current.checks[0]!.state).toBe('waiting')
  })

  it('health checks said to have lost their registration wait again once it is found, and go after it', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const { store } = await kept([first], [checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId },
      state: 'refused', refusal: CHECKS_ORPHANED })])
    api.createOutreachCase.mockResolvedValue({ id: 'case-new-1', status: 'identity_resolution_pending', rowVersion: 1 })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
    // Sent by a round that never read them again (the sign-out question's "Send now"): the rewrite finds them.
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(putCases()).toEqual(['case-new-1'])
    expect(await store.list()).toEqual([])
  })

  it('a page reading its registrations again finds health checks said to have lost theirs, and they wait again', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const { store } = await kept([first], [checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId },
      state: 'refused', refusal: CHECKS_ORPHANED })])
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined, { offline: true }))
    await waitFor(() => expect(result.current.checks.map(entry => entry.state)).toEqual(['waiting']))
    expect((await store.list())[0]!.refusal).toBeUndefined()
  })

  it('keeps one entry per case when health checks for it were kept both before and after its registration was sent: the newer save wins', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const older = checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId }, keptAt: at(1) })
    const newer = checks(2, { target: { caseId: 'case-new-1' }, input: { ...READING, pulseBpm: 99 }, idempotencyKey: 'k-newer', keptAt: at(5),
      attempted: true, savedAt: at(4) })
    const { store } = await kept([first], [older, newer])
    api.createOutreachCase.mockResolvedValue({ id: 'case-new-1', status: 'identity_resolution_pending', rowVersion: 1 })
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    const left = await store.list()
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ entryId: newer.entryId, target: { caseId: 'case-new-1' }, idempotencyKey: 'k-newer', input: { pulseBpm: 99 },
      savedAt: older.savedAt, attempted: true })
    // The other way round: the one kept under the registration is newer, and the case's earlier send is looked for first.
    const second = registration(2, 'Bola Ade')
    await kept([second], [checks(3, { target: { caseId: 'case-new-2' }, attempted: true, keptAt: at(1), baseVersion: 2 }),
      checks(4, { target: { localCommandId: second.localCommandId, temporaryPatientId: second.temporaryPatientId }, keptAt: at(6) })])
    api.createOutreachCase.mockResolvedValue({ id: 'case-new-2', status: 'identity_resolution_pending', rowVersion: 1 })
    // No signal as the earlier send is looked for: nothing more happens to them this round.
    api.outreachScreening.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    const [merged] = await checksEntriesLeftFor(ACCOUNT)
    expect(merged).toMatchObject({ entryId: checks(3).entryId, idempotencyKey: 'k-4', input: checks(4).input,
      previous: { input: checks(3).input, idempotencyKey: 'k-3', version: 2 } })
  })

  it.each([
    ['nothing the same: both go, as one', { ...NULLS, weightKg: 70 }, { weightKg: 70, pulseBpm: 99 }, 'waiting'],
    ['the same changed to something else: kept to check', { ...NULLS, weightKg: 70, pulseBpm: 61 }, { weightKg: 70, pulseBpm: 99 }, 'clash'],
  ])('two entries for one case, neither page knowing of the other (%s)', async (_how, before, input, state) => {
    const first = registration(1, 'Amaka Nwosu')
    const { store } = await kept([first], [
      checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId }, keptAt: at(1),
        input: before as unknown as PendingHealthChecks['input'], form: keptForm(formOfInput(before as unknown as PendingHealthChecks['input'])) }),
      checks(2, { target: { caseId: 'case-new-1' }, keptAt: at(5), baseVersion: 'unknown', input: { ...NULLS, pulseBpm: 99 } as unknown as PendingHealthChecks['input'],
        form: keptForm(formOfInput({ ...NULLS, pulseBpm: 99 } as unknown as PendingHealthChecks['input'])) }),
    ])
    api.createOutreachCase.mockResolvedValue({ id: 'case-new-1', status: 'identity_resolution_pending', rowVersion: 1 })
    api.outreachScreening.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    const [left, ...more] = await store.list()
    expect(more).toEqual([])
    expect(left).toMatchObject({ state, input })
    expect(left!.idempotencyKey).not.toBe('k-2')
  })

  it('the form’s send: taken, health checks kept for the registration go to the case made; refused, they stay on this device', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const second = registration(2, 'Bola Ade')
    const { queue, store } = await kept([first, second], [
      checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId } }),
      checks(2, { target: { localCommandId: second.localCommandId, temporaryPatientId: second.temporaryPatientId } }),
    ])
    // The form sends them itself: the page's rounds find nothing to do (another tab, say, is the one sending).
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
    await waitFor(() => expect(result.current.checks).toHaveLength(2))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    await act(async () => { await result.current.settle(first.localCommandId, 'case-new-1') })
    await act(async () => { await result.current.settle(second.localCommandId) })
    expect(await queue.list()).toEqual([])
    const left = await store.list()
    expect(left.find(entry => entry.entryId === checks(1).entryId)).toMatchObject({ target: { caseId: 'case-new-1' }, state: 'waiting' })
    // Refused: its registration is gone, its health checks stay, said so, to move or write down.
    expect(left.find(entry => entry.entryId === checks(2).entryId)).toMatchObject({ state: 'refused', refusal: CHECKS_ORPHANED })
    // And the next round sends those for the case made.
    api.saveOutreachScreening.mockReset()
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
    await act(async () => { await result.current.sync() })
    expect(putCases()).toEqual(['case-new-1'])
  })

  it('moves health checks that can’t be sent to the person’s new registration on this device, as a first save with a new key', async () => {
    const again = registration(2, 'Amaka Nwosu')
    const other = registration(3, 'Bola Ade')
    const { store } = await kept([again, other], [
      checks(1, { target: { localCommandId: 'c-refused', temporaryPatientId: 'tmp_refused' }, state: 'refused', refusal: CHECKS_ORPHANED }),
      checks(3, { target: { localCommandId: other.localCommandId, temporaryPatientId: other.temporaryPatientId } }),
      checks(5, { target: { caseId: 'case-5' }, state: 'refused', refusal: SCREENING_NOT_FOUND }),
    ])
    // checks(1) made again would read the clock again: its savedAt is taken from what was kept.
    const { savedAt } = (await store.list()).find(entry => entry.entryId === checks(1).entryId)!
    expect(await moveHealthChecks(ACCOUNT, FACILITY, checks(1).entryId, other)).toBe('taken')
    expect(await moveHealthChecks(ACCOUNT, FACILITY, checks(5).entryId, again)).toBe('gone')
    expect(await moveHealthChecks('acct-2', FACILITY, checks(1).entryId, again)).toBe('gone')
    expect(await moveHealthChecks(ACCOUNT, FACILITY, checks(1).entryId, again)).toBe('moved')
    const moved = (await store.list()).find(entry => entry.entryId === checks(1).entryId)!
    expect(moved).toMatchObject({ target: { localCommandId: again.localCommandId, temporaryPatientId: again.temporaryPatientId }, state: 'waiting',
      baseVersion: null, base: null, attempted: false, input: checks(1).input, personName: 'Amaka Nwosu', savedAt })
    expect(moved.refusal).toBeUndefined()
    expect(moved.idempotencyKey).not.toBe('k-1')
    api.createOutreachCase.mockResolvedValue({ id: 'case-again', status: 'identity_resolution_pending', rowVersion: 1 })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(putCases()).toContain('case-again')
  })

  it('says whether an entry was sent from this page, went otherwise, or can’t be read', async () => {
    const { store } = await kept([], [checks(1), checks(2)])
    api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string) => {
      if (caseId === 'case-2') throw new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
      return { screening: saved(1, {}) }
    })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(await healthChecksEntry(checks(1).entryId)).toEqual({ kind: 'gone', sent: true })
    expect(await healthChecksEntry(checks(2).entryId)).toMatchObject({ kind: 'kept', entry: { entryId: checks(2).entryId } })
    await removeOutreachChecksEntries(ACCOUNT, [checks(2).entryId])
    expect(await healthChecksEntry(checks(2).entryId)).toEqual({ kind: 'gone', sent: false })
    setOutreachChecksStore({ ...store, list: () => Promise.reject(new Error('IndexedDB request failed')) })
    expect(await healthChecksEntry(checks(2).entryId)).toEqual({ kind: 'unreadable' })
    setOutreachChecksStore(store)
    // Forgotten on sign-out, with everything else this tab keeps.
    forgetOutreachTab()
    expect(await healthChecksEntry(checks(1).entryId)).toEqual({ kind: 'gone', sent: false })
  })

  it('typed on no read after this volunteer’s own save: Health ID holding that save is their own base, not someone else’s (reviewer probe 2)', async () => {
    const own = { ...READING, pulseBpm: 61 }
    const { store } = await kept([], [checks(1, { baseVersion: 'unknown', base: own, input: { ...READING, pulseBpm: 70 } }),
      checks(2, { baseVersion: 'unknown', base: own })])
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, own) }).mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 90 }) })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(2, {}) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    expect(api.saveOutreachScreening.mock.calls[0]!.slice(1)).toEqual(['case-1', { ...READING, pulseBpm: 70 }, { idempotencyKey: 'k-1', version: 1 }])
    // Someone else's changes since: kept to check, as before.
    expect((await store.list()).map(entry => [entry.entryId, entry.state])).toEqual([[checks(2).entryId, 'clash']])
  })

  it.each([
    ['no connection', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })],
    ['a sign-in needed', new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' })],
    ['a session check refused', new HidApiError(403, 'x', { code: 'CSRF_VALIDATION_FAILED' })],
    ['a send stopped as the session ended', new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' })],
  ])('ends the round on %s, as for registrations, keeping both waiting', async (_name, error) => {
    const { store } = await kept([], [checks(1), checks(2)])
    api.saveOutreachScreening.mockRejectedValue(error)
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(putCases()).toEqual(['case-1'])
    expect((await store.list()).map(entry => entry.state)).toEqual(['waiting', 'waiting'])
  })

  it('moves on past health checks Health ID can’t take just now (503, 408), ends the round on 429 or twice in a row, and tries those after the others next time', async () => {
    await kept([], [checks(1), checks(2), checks(3), checks(4)])
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
      .mockResolvedValueOnce({ screening: saved(1, {}) })
      .mockRejectedValueOnce(new HidApiError(408, 'x', { code: 'UNKNOWN' }))
      .mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    // 503, moved on; taken; then two in a row: the round ends.
    expect(putCases()).toEqual(['case-1', 'case-2', 'case-3', 'case-4'])
    api.saveOutreachScreening.mockReset()
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(429, 'x', { code: 'RATE_LIMITED' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    // The ones not taken, those tried last round after; 429 ends the round at once.
    expect(putCases()).toEqual(['case-1'])
    api.saveOutreachScreening.mockReset()
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(putCases()).toEqual(['case-3', 'case-4', 'case-1'])
    expect(await checksEntriesLeftFor(ACCOUNT)).toEqual([])
  })

  it('after a lost answer, sends again with the same key: Health ID answers as before, and they are done', async () => {
    const { store } = await kept([], [checks(1, { baseVersion: 4 })])
    api.saveOutreachScreening.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ screening: saved(5, READING) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect((await store.list())[0]).toMatchObject({ attempted: true, state: 'waiting' })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    const [first, second] = api.saveOutreachScreening.mock.calls
    expect(second![3]).toEqual(first![3])
    expect(second![3]).toEqual({ idempotencyKey: 'k-1', version: 4 })
    expect(await store.list()).toEqual([])
  })

  it.each([[412, 'VERSION_CONFLICT'], [409, 'OUTREACH_SCREENING_EXISTS'], [428, 'IF_MATCH_REQUIRED'], [409, 'IDEMPOTENCY_CONFLICT']])(
    'on %s %s, done when Health ID holds them already; else kept as someone else’s first, and never sent again by itself', async (status, code) => {
      const { store } = await kept([], [checks(1, { baseVersion: 1 }), checks(2, { baseVersion: 1 })])
      api.saveOutreachScreening.mockRejectedValue(new HidApiError(status, 'x', { code }))
      api.outreachScreening.mockResolvedValueOnce({ screening: saved(2, checks(1).input) })
        .mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 90 }) })
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect((await store.list()).map(entry => [entry.entryId, entry.state])).toEqual([[checks(2).entryId, 'clash']])
      api.saveOutreachScreening.mockClear()
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(api.saveOutreachScreening).not.toHaveBeenCalled()
      expect((await store.list())[0]!.state).toBe('clash')
    })

  it('typed with no read: a first save where Health ID holds none, put on top where it holds other checks, someone else’s to check where both have one', async () => {
    const { store } = await kept([], [checks(1, { baseVersion: 'unknown' }), checks(2, { baseVersion: 'unknown' }), checks(3, { baseVersion: 'unknown' })])
    api.outreachScreening.mockResolvedValueOnce({ screening: null }).mockResolvedValueOnce({ screening: saved(3, { malariaRdt: 'positive' }) })
      .mockResolvedValueOnce({ screening: saved(5, { pulseBpm: 90 }) })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2)
    expect(api.saveOutreachScreening.mock.calls[0]!.slice(1)).toEqual(['case-1', checks(1).input, { idempotencyKey: 'k-1', version: undefined }])
    // Someone else's malaria result stays, with this device's readings on top, on their version, with a new key.
    const [, caseId, body, how] = api.saveOutreachScreening.mock.calls[1]!
    expect([caseId, body, how.version]).toEqual(['case-2', { ...checks(2).input, malariaRdt: 'positive' }, 3])
    expect(how.idempotencyKey).not.toBe('k-2')
    // Both recorded a pulse, differently: only that needs checking.
    expect((await store.list()).map(entry => [entry.entryId, entry.state])).toEqual([[checks(3).entryId, 'clash']])
  })

  it('on a clash, puts this device’s changes on top of someone else’s save field by field; only the same field changed by both needs checking (owner, 17 Dec 2026)', async () => {
    const base = { ...READING, pulseBpm: 50, medicinesGiven: [{ name: 'Paracetamol', dose: '1 g' }] }
    const mine = (n: number) => ({ ...base, pulseBpm: 60 + n, medicinesGiven: [{ name: 'Paracetamol', dose: '1 g' }, { name: 'ORS', dose: null }] })
    const { store } = await kept([], [checks(1, { baseVersion: 1, base, input: mine(1) }), checks(2, { baseVersion: 1, base, input: mine(2) })])
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      .mockResolvedValueOnce({ screening: saved(3, {}) })
      .mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    const theirMedicines = [{ name: 'Paracetamol', dose: '1 g' }, { name: 'Artemether-lumefantrine', dose: null }]
    // The first: someone else recorded malaria and a medicine. The second: someone else changed the pulse too.
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(2, { ...base, malariaRdt: 'positive', medicinesGiven: theirMedicines }) })
      .mockResolvedValueOnce({ screening: saved(2, { ...base, pulseBpm: 90 }) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(3)
    const [, , body, how] = api.saveOutreachScreening.mock.calls[1]!
    expect(body).toEqual({ ...mine(1), malariaRdt: 'positive', medicinesGiven: [...theirMedicines, { name: 'ORS', dose: null }] })
    expect(how.version).toBe(2)
    expect(how.idempotencyKey).not.toBe('k-1')
    expect((await store.list()).map(entry => [entry.entryId, entry.state])).toEqual([[checks(2).entryId, 'clash']])
  })

  it('sends checks kept before 0170 (none of its keys) byte for byte; Health ID holding them with a breathing rate is not a clash', async () => {
    // Kept by the older page, typed on no read; or sent once, with a lost answer, looked for first. Health ID now answers
    // with the fields added since 0118, a breathing rate saved from another phone among them: the same checks, not a clash.
    const withAdded = (values: object) => ({ respiratoryRate: 18, spo2Percent: null, haemoglobinGDl: null, pcvPercent: null, urineProtein: null,
      urineGlucose: null, cholesterolValue: null, cholesterolUnit: null, ...values })
    const { store } = await kept([], [checks(1, { baseVersion: 'unknown', base: checks(1).input }), checks(2, { baseVersion: 2, previous: { input: checks(2).input, idempotencyKey: 'k-old', version: 1 } })])
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(2, withAdded(checks(1).input)) })
      .mockResolvedValueOnce({ screening: saved(2, withAdded(checks(2).input)) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    // Both held already: done, nothing sent over the breathing rate, nothing marked "Needs checking".
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    expect(await store.list()).toEqual([])
  })

  it('sends checks kept before 0170 as they were kept, without the keys added since, and takes Health ID’s answer with them', async () => {
    const { store } = await kept([], [checks(1, { baseVersion: 3 })])
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(4, { ...checks(1).input, respiratoryRate: 18, spo2Percent: 97 }) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    const body = api.saveOutreachScreening.mock.calls[0]![2]
    expect(JSON.stringify(body)).toBe(JSON.stringify(checks(1).input))
    expect(body).not.toHaveProperty('respiratoryRate')
    expect(await store.list()).toEqual([])
  })

  it('says a sensitive test switched off in plain words, should any answer carry it', async () => {
    const { store } = await kept([], [checks(1, { baseVersion: 3 })])
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(409, 'hiv reactive', { code: 'OUTREACH_SENSITIVE_TEST_OFF' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect((await store.list())[0]).toMatchObject({ state: 'refused', refusal: SENSITIVE_TEST_OFF })
    expect(JSON.stringify(await store.list())).not.toContain('hiv reactive')
  })

  it('looks for an earlier send first: found at a newer version, the new save goes on that version; found as sent now, done', async () => {
    const previous = { input: { ...READING, pulseBpm: 50 }, idempotencyKey: 'k-old', version: 2 }
    const { store } = await kept([], [checks(1, { baseVersion: 2, previous }), checks(2, { baseVersion: 2, previous })])
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(3, previous.input) }).mockResolvedValueOnce({ screening: saved(3, checks(2).input) })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(4, {}) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    expect(api.saveOutreachScreening.mock.calls[0]![3]).toEqual({ idempotencyKey: 'k-1', version: 3 })
    expect(await store.list()).toEqual([])
  })

  it('keeps checks saved again while they were being sent: only what was sent is taken off, the newer are put on what Health ID holds then', async () => {
    const { store } = await kept([], [checks(1, { baseVersion: 1 })])
    let answer: (value: unknown) => void = () => undefined
    api.saveOutreachScreening.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const round = sendWaitingOutreachEntriesFor(ACCOUNT)
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    await keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, personName: 'Person 1',
      input: { ...READING, pulseBpm: 99 }, idempotencyKey: 'k-new', baseVersion: 1, base: null, form: keptForm(formOfInput(READING)), attempted: false })
    answer({ screening: saved(2, checks(1).input) })
    await round
    const [left] = await store.list()
    expect(left).toMatchObject({ idempotencyKey: 'k-new', input: { pulseBpm: 99 }, state: 'waiting' })
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(2, checks(1).input) })
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(3, left!.input) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachScreening.mock.calls.at(-1)!.slice(2)).toEqual([left!.input, { idempotencyKey: 'k-new', version: 2 }])
    expect(await store.list()).toEqual([])
  })

  describe('put on top of someone else’s checks, when the answer never comes', () => {
    /** What someone else saved, at version 1, and what this volunteer typed without knowing of it. */
    const THEIRS = { ...NULLS, bpSystolic: 200, bpDiastolic: 125, spo2Percent: 97, mainComplaint: 'Headache-7731', medicinesGiven: [{ name: 'Demo Tablet', dose: '5 mg' }] }
    const MINE = { ...NULLS, spo2Percent: null, pulseBpm: 72 }
    const typed = (input: object, overrides: Partial<PendingHealthChecks> = {}) => checks(1, { input: input as PendingHealthChecks['input'],
      form: keptForm(formOfInput(input as PendingHealthChecks['input'])), baseVersion: 'unknown', base: null, ...overrides })
    /** Health ID as it is: one version after the other, `lose` stopping the answer, or the send itself, once. */
    function healthId(lose: 'answer' | 'send') {
      let held: { version: number; input: object } = { version: 1, input: THEIRS }
      let first = true
      api.outreachScreening.mockImplementation(async () => ({ screening: saved(held.version, held.input) }))
      api.saveOutreachScreening.mockImplementation(async (_facility: string, _case: string, input: object, how: { version?: number }) => {
        const lost = first; first = false
        if (lost && lose === 'send') throw new TypeError('Failed to fetch')
        if (how.version !== held.version) throw new HidApiError(409, 'x', { code: 'VERSION_CONFLICT' })
        held = { version: held.version + 1, input: { ...held.input, ...input } }
        if (lost) throw new TypeError('Failed to fetch')
        return { screening: saved(held.version, held.input) }
      })
      return () => held.input
    }
    const again = (input: object, baseVersion: PendingHealthChecks['baseVersion'] = 'unknown') => keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' },
      personName: 'Person 1', input: input as PendingHealthChecks['input'], idempotencyKey: 'k-new', baseVersion, base: null,
      form: keptForm(formOfInput(input as PendingHealthChecks['input'])), attempted: false })

    it.each(['answer', 'send'] as const)('keeps here what was typed and what it was typed on, never theirs as if emptied (%s lost)', async lose => {
      const held = healthId(lose)
      const mine = typed(MINE, { form: { ...keptForm(formOfInput(MINE as unknown as PendingHealthChecks['input'])), glucoseValue: '5.' } })
      const { store } = await kept([], [mine])
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(await store.list()).toEqual([{ ...mine, attempted: true, last: { input: { ...THEIRS, pulseBpm: 72 }, idempotencyKey: expect.any(String), version: 1 } }])
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(held()).toMatchObject({ ...THEIRS, pulseBpm: 72 })
      expect(await store.list()).toEqual([])
    })

    it.each(['answer', 'send'] as const)('saved again from a page that didn’t know of theirs: theirs stay, and what was changed or emptied here goes (%s lost)', async lose => {
      const held = healthId(lose)
      const { store } = await kept([], [typed({ ...MINE, weightKg: 70 })])
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      await again({ ...MINE, pulseBpm: 75, temperatureC: 37.2 })
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(held()).toMatchObject({ ...THEIRS, pulseBpm: 75, temperatureC: 37.2, weightKg: null })
      expect(await store.list()).toEqual([])
    })

    it.each(['answer', 'send'] as const)('saved again with another value than theirs: kept to check, nothing written over (%s lost)', async lose => {
      const held = healthId(lose)
      const { store } = await kept([], [typed(MINE)])
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      await again({ ...MINE, spo2Percent: 91 })
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(held()).toMatchObject({ spo2Percent: 97, bpSystolic: 200 })
      expect((await store.list())[0]).toMatchObject({ state: 'clash', input: { spo2Percent: 91 } })
    })

    it('saved again while they were being sent: theirs stay', async () => {
      const held = healthId('answer')
      const send = api.saveOutreachScreening.getMockImplementation()!
      let answer: () => void = () => undefined
      let calls = 0
      api.saveOutreachScreening.mockImplementation(async (...sent: unknown[]) => {
        const reply = send(...sent).catch(() => ({ screening: saved(2, held()) }))
        if (!calls++) await new Promise<void>(done => { answer = done })
        return reply
      })
      const { store } = await kept([], [typed(MINE)])
      const round = sendWaitingOutreachEntriesFor(ACCOUNT)
      await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
      await again({ ...MINE, temperatureC: 37.2 })
      answer()
      await round
      const [left] = await store.list()
      expect(left).toMatchObject({ idempotencyKey: 'k-new', baseVersion: 'unknown', state: 'waiting', base: null, input: { ...MINE, temperatureC: 37.2 } })
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(held()).toMatchObject({ ...THEIRS, pulseBpm: 72, temperatureC: 37.2 })
      expect(await store.list()).toEqual([])
    })

    /** Nobody else, or someone else with other values, while each of this volunteer's saves goes without an answer. */
    const flaky = (start: object, lost: readonly ('answer' | 'send')[], between?: object) => {
      let held = { version: 1, input: { ...NULLS, spo2Percent: null, ...start } as object }
      const plan = [...lost]
      api.outreachScreening.mockImplementation(async () => ({ screening: saved(held.version, held.input) }))
      api.saveOutreachScreening.mockImplementation(async (_facility: string, _case: string, input: object, how: { version?: number }) => {
        const lose = plan.shift()
        if (lose === 'send') throw new TypeError('Failed to fetch')
        if (how.version !== held.version) throw new HidApiError(409, 'x', { code: 'VERSION_CONFLICT' })
        held = { version: held.version + 1, input: { ...held.input, ...input } }
        const answer = saved(held.version, held.input)
        if (lose && between) held = { version: held.version + 1, input: { ...held.input, ...between } }
        if (lose) throw new TypeError('Failed to fetch')
        return { screening: answer }
      })
      return () => held.input
    }
    const saves = async (...inputs: object[]) => {
      const { store } = await kept([], [])
      for (const [index, input] of inputs.entries()) {
        await keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, personName: 'Person 1', input: { ...NULLS, ...input } as PendingHealthChecks['input'],
          idempotencyKey: `k-${index}`, baseVersion: 'unknown', base: null, form: keptForm(formOfInput({ ...NULLS, ...input } as PendingHealthChecks['input'])), attempted: false })
        await sendWaitingOutreachEntriesFor(ACCOUNT)
      }
      return store
    }
    const SYRUP = { name: 'Demo Syrup', dose: '5 ml' }
    it.each([
      ['emptied', { temperatureC: 37.4 }, { pulseBpm: null }],
      ['corrected', { temperatureC: 37.4, pulseBpm: 75 }, { pulseBpm: 75 }],
    ])('an own value that arrived with no answer can be %s after more saves on poor signal, and isn’t taken for someone else’s', async (_how, last, after) => {
      const held = flaky({}, ['answer', 'send', 'answer'])
      const store = await saves({ pulseBpm: 72 }, { pulseBpm: 72, temperatureC: 37.2 }, { pulseBpm: 72, temperatureC: 37.4 }, last)
      expect(held()).toMatchObject({ temperatureC: 37.4, ...after })
      expect(await store.list()).toEqual([])
    })

    it('an own blood sugar that arrived with no answer, saved by a page without the newer fields, can be corrected', async () => {
      const held = flaky({}, ['answer'])
      const store = await saves({ glucoseValue: 6.1, glucoseUnit: 'mmol/L' }, { glucoseValue: 101, glucoseUnit: 'mg/dL', glucoseTiming: 'fasting' })
      expect(held()).toMatchObject({ glucoseValue: 101, glucoseUnit: 'mg/dL', glucoseTiming: 'fasting' })
      expect(await store.list()).toEqual([])
    })

    it('someone else’s oxygen level stays when the first save didn’t name that field and the next holds it empty', async () => {
      const held = flaky({ spo2Percent: 82 }, ['answer'])
      const store = await saves({ pulseBpm: 72 }, { pulseBpm: 75, spo2Percent: null })
      expect(held()).toMatchObject({ pulseBpm: 75, spo2Percent: 82 })
      expect(await store.list()).toEqual([])
    })

    it('an own value left at an unfinished number isn’t emptied: what arrived stays', async () => {
      const held = flaky({}, ['answer'], { weightKg: 70 })
      const { store } = await kept([], [])
      const put = async (key: string, input: object, form = keptForm(formOfInput(input as PendingHealthChecks['input']))) => {
        await keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, personName: 'Person 1', input: input as PendingHealthChecks['input'],
          idempotencyKey: key, baseVersion: 'unknown', base: null, form, attempted: false })
        await sendWaitingOutreachEntriesFor(ACCOUNT)
      }
      await put('k-1', { ...NULLS, pulseBpm: 72 })
      const next = { ...NULLS, temperatureC: 37.2 }
      await put('k-2', next, { ...keptForm(formOfInput(next as unknown as PendingHealthChecks['input'])), pulseBpm: '7' })
      expect(held()).toMatchObject({ pulseBpm: 72, temperatureC: 37.2, weightKg: 70 })
      expect(await store.list()).toEqual([])
    })

    it('kept by an earlier version of the site with someone else’s put in: opened again, theirs are in the form, never looking emptied', async () => {
      const joined = { ...MINE, bpSystolic: 200, bpDiastolic: 125, medicinesGiven: THEIRS.medicinesGiven } as unknown as PendingHealthChecks['input']
      await kept([], [typed(joined, { base: THEIRS as unknown as PendingHealthChecks['input'], baseVersion: 1, attempted: true,
        form: { ...keptForm(formOfInput(MINE as unknown as PendingHealthChecks['input'])), weightKg: '7' } })])
      const entry = await healthChecksKeptFor(ACCOUNT, FACILITY, { caseId: 'case-1' })
      expect(entry!.form).toMatchObject({ bpSystolic: '200', bpDiastolic: '125', pulseBpm: '72', weightKg: '7', medicines: [{ name: 'Demo Tablet', dose: '5 mg' }] })
    })

    it('the same beside what someone else added meanwhile, medicines too', async () => {
      const held = flaky({}, ['answer', 'send'], { bpSystolic: 200, bpDiastolic: 125, medicinesGiven: [SYRUP, { name: 'Demo Tablet', dose: '5 mg' }] })
      const store = await saves({ pulseBpm: 72, medicinesGiven: [SYRUP] }, { pulseBpm: 72, medicinesGiven: [SYRUP], weightKg: 70 }, { weightKg: 70 })
      expect(held()).toMatchObject({ pulseBpm: null, weightKg: 70, bpSystolic: 200, bpDiastolic: 125, medicinesGiven: [{ name: 'Demo Tablet', dose: '5 mg' }] })
      expect(await store.list()).toEqual([])
    })

    it('a value put back to what was recorded first goes, though the wrong one arrived, and a medicine taken off comes back', async () => {
      const start = { pulseBpm: 72, medicinesGiven: [SYRUP] }
      const held = flaky(start, ['answer'], { weightKg: 70 })
      const { store } = await kept([], [])
      const put = async (key: string, input: object) => {
        await keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, personName: 'Person 1', input: { ...NULLS, ...input } as PendingHealthChecks['input'],
          idempotencyKey: key, baseVersion: 1, base: { ...NULLS, ...start } as PendingHealthChecks['input'], form: keptForm(formOfInput({ ...NULLS, ...input } as PendingHealthChecks['input'])), attempted: false })
        await sendWaitingOutreachEntriesFor(ACCOUNT)
      }
      await put('k-1', { pulseBpm: 175 })
      expect(held()).toMatchObject({ pulseBpm: 175, medicinesGiven: null, weightKg: 70 })
      await put('k-2', start)
      expect(held()).toMatchObject({ ...start, weightKg: 70 })
      expect(await store.list()).toEqual([])
    })
  })

  describe('sent on top of someone else’s, arrived with no answer, then put right by them', () => {
    const SYRUP = { name: 'Demo Syrup', dose: '5 ml' }
    it.each([
      ['the value put back', { pulseBpm: 110 }, { pulseBpm: 72 }, { pulseBpm: 110 }],
      ['the value emptied', {}, { pulseBpm: 72 }, { pulseBpm: null }],
      ['the dose corrected', {}, { medicinesGiven: [SYRUP] }, { medicinesGiven: [{ ...SYRUP, dose: '10 ml' }] }],
      ['the medicine taken off', {}, { medicinesGiven: [SYRUP] }, { medicinesGiven: null }],
    ])('%s: stays as they put it', async (_what, base, mine, putRight) => {
      // Health ID: one version after the other, the same key answered as before. The first send arrives, its answer doesn't.
      let held: { version: number; input: object } = { version: 2, input: { ...NULLS, ...base, weightKg: 70 } }
      const answered = new Map<string, unknown>()
      let first = true
      api.outreachScreening.mockImplementation(async () => ({ screening: saved(held.version, held.input) }))
      api.saveOutreachScreening.mockImplementation(async (_facility: string, _case: string, input: object, how: { version?: number; idempotencyKey: string }) => {
        if (answered.has(how.idempotencyKey)) return answered.get(how.idempotencyKey)
        if (how.version !== held.version) throw new HidApiError(409, 'x', { code: 'VERSION_CONFLICT' })
        held = { version: held.version + 1, input: { ...held.input, ...input } }
        answered.set(how.idempotencyKey, { screening: saved(held.version, held.input) })
        if (first) { first = false; throw new TypeError('Failed to fetch') }
        return answered.get(how.idempotencyKey)
      })
      const input = { ...NULLS, ...base, ...mine } as unknown as PendingHealthChecks['input']
      const { store } = await kept([], [checks(1, { input, form: keptForm(formOfInput(input)), baseVersion: 1, base: { ...NULLS, ...base } as unknown as PendingHealthChecks['input'] })])
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(held.input).toMatchObject({ ...mine, weightKg: 70 })
      held = { version: held.version + 1, input: { ...held.input, ...putRight } }
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      expect(held.input).toMatchObject({ ...putRight, weightKg: 70 })
      expect(await store.list()).toEqual([])
    })
  })

  it('sent by the page itself with no answer, over an earlier send, then put right by someone else: stays as they put it', async () => {
    const input = { ...NULLS, pulseBpm: 72, weightKg: 70 } as unknown as PendingHealthChecks['input']
    const base = { ...NULLS, pulseBpm: 110 } as unknown as PendingHealthChecks['input']
    const earlier = { ...NULLS, pulseBpm: 110, weightKg: 70 } as unknown as PendingHealthChecks['input']
    const { store } = await kept([], [checks(1, { input, form: keptForm(formOfInput(input)), baseVersion: 1, base, attempted: true,
      previous: { input: earlier, idempotencyKey: 'k-0', version: 1 }, sent: [{ input: earlier, base }] })])
    // It arrived as version 2, and someone else put 110 back since: the same send is answered as it was then.
    api.outreachScreening.mockResolvedValue({ screening: saved(3, { ...input, pulseBpm: 110 }) })
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(2, input) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachScreening.mock.calls).toEqual([[FACILITY, 'case-1', input, { idempotencyKey: 'k-1', version: 1 }]])
    expect(await store.list()).toEqual([])
  })

  it('two entries for one case, the older from a page without the newer fields: those never look emptied', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const { spo2Percent: _later, ...without } = { ...NULLS, spo2Percent: null, pulseBpm: 72 }
    const older = without as unknown as PendingHealthChecks['input']
    const base = { ...NULLS, spo2Percent: 88 } as unknown as PendingHealthChecks['input']
    const newer = { ...NULLS, spo2Percent: 90 } as unknown as PendingHealthChecks['input']
    const { store } = await kept([first], [
      checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId }, keptAt: at(1), input: older, form: keptForm(formOfInput(older)), baseVersion: null, base: null }),
      checks(2, { target: { caseId: 'case-new-1' }, keptAt: at(5), input: newer, form: keptForm(formOfInput(newer)), baseVersion: 1, base }),
    ])
    api.createOutreachCase.mockResolvedValue({ id: 'case-new-1', status: 'identity_resolution_pending', rowVersion: 1 })
    api.outreachScreening.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(await store.list()).toMatchObject([{ state: 'waiting', input: { pulseBpm: 72, spo2Percent: 90 } }])
  })

  it('two entries for one case, the newer typed on someone else’s checks: theirs never look emptied', async () => {
    const first = registration(1, 'Amaka Nwosu')
    const THEIRS = { ...NULLS, bpSystolic: 200, bpDiastolic: 125, medicinesGiven: [{ name: 'Demo Tablet', dose: '5 mg' }] } as unknown as PendingHealthChecks['input']
    const older = { ...NULLS, pulseBpm: 72 } as unknown as PendingHealthChecks['input']
    const newer = { ...THEIRS, temperatureC: 37.2 }
    const { store } = await kept([first], [
      checks(1, { target: { localCommandId: first.localCommandId, temporaryPatientId: first.temporaryPatientId }, keptAt: at(1), input: older, form: keptForm(formOfInput(older)), baseVersion: null, base: null }),
      checks(2, { target: { caseId: 'case-new-1' }, keptAt: at(5), input: newer, form: keptForm(formOfInput(newer)), baseVersion: 1, base: THEIRS }),
    ])
    let held: object = THEIRS
    api.createOutreachCase.mockResolvedValue({ id: 'case-new-1', status: 'identity_resolution_pending', rowVersion: 1 })
    api.outreachScreening.mockImplementation(async () => ({ screening: saved(1, held) }))
    api.saveOutreachScreening.mockImplementation(async (_facility: string, _case: string, input: object) => { held = { ...held, ...input }; return { screening: saved(2, held) } })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(held).toMatchObject({ ...THEIRS, pulseBpm: 72, temperatureC: 37.2 })
    expect(await store.list()).toEqual([])
  })

  it('opened again with a medicine row left unfinished: the medicines are those of the save, no earlier dose beside them', async () => {
    const start = { ...NULLS, medicinesGiven: [{ name: 'Demo Tablet', dose: '5 mg' }] } as unknown as PendingHealthChecks['input']
    const left = keptForm(formOfInput(start))
    const typed = (rows: ReadonlyArray<{ name: string; dose: string }>) => ({ ...left, medicines: rows })
    await kept([], [checks(1, { input: start, base: start, baseVersion: 1, form: typed([{ name: 'Demo Tablet', dose: '10 mg' }, { name: '', dose: '5 ml' }]) })])
    expect((await healthChecksKeptFor(ACCOUNT, FACILITY, { caseId: 'case-1' }))!.form.medicines).toEqual([{ name: 'Demo Tablet', dose: '10 mg' }, { name: '', dose: '5 ml' }])
    const now = { ...NULLS, medicinesGiven: [{ name: 'Demo Tablet', dose: '10 mg' }] } as unknown as PendingHealthChecks['input']
    await kept([], [checks(1, { input: now, base: start, baseVersion: 1, form: typed([{ name: 'Demo Tablet', dose: '5 mg' }]) })])
    expect((await healthChecksKeptFor(ACCOUNT, FACILITY, { caseId: 'case-1' }))!.form.medicines).toMatchObject([{ name: 'Demo Tablet', dose: '10 mg' }])
  })

  it('opened again with a blood group typed by hand in the advice: it stays there as typed, and the list stays empty', async () => {
    const input = { ...NULLS, outcome: 'Blood group: O+. Rest' } as unknown as PendingHealthChecks['input']
    const typed = { ...keptForm(formOfInput(null)), outcome: 'Blood group: O+. Rest' }
    await keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, personName: 'Amaka Nwosu', input,
      idempotencyKey: 'k-1', baseVersion: null, base: null, form: typed, attempted: false })
    expect((await healthChecksKeptFor(ACCOUNT, FACILITY, { caseId: 'case-1' }))!.form).toMatchObject({ bloodGroup: '', outcome: 'Blood group: O+. Rest' })
  })

  it.each([
    [422, 'OUTREACH_SCREENING_INCOMPLETE', SCREENING_INCOMPLETE],
    [404, 'OUTREACH_REGISTRATION_NOT_FOUND', SCREENING_NOT_FOUND],
  ])('keeps %s %s as refused, with fixed page words only', async (status, code, words) => {
    const { store } = await kept([], [checks(1)])
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(status, 'x', { code, detail: 'pulseBpm 61 Headache-7731' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect((await store.list())[0]).toMatchObject({ state: 'refused', refusal: words })
  })

  it('keeps waiting while Outreach does not serve health checks (404 NOT_FOUND)', async () => {
    const { store } = await kept([], [checks(1)])
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect((await store.list())[0]!.state).toBe('waiting')
  })

  it('leaves health checks another tab is sending to that tab', async () => {
    await kept([], [checks(1)])
    const lock = `hid-outreach:lock:hid-outreach-send:hc:${checks(1).entryId}`
    localStorage.setItem(lock, JSON.stringify({ tab: 'another-tab', until: Date.now() + STORAGE_LOCK_MS }))
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    localStorage.setItem(lock, JSON.stringify({ tab: 'another-tab', until: Date.now() - 1 }))
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
    await sendWaitingOutreachEntriesFor(ACCOUNT)
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(lock)).toBeNull()
  })

  it('tries waiting health checks again every 30 seconds, and on the online event, with nothing else waiting', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await kept([], [checks(1)])
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    await act(async () => { await vi.advanceTimersByTimeAsync(QUEUE_RETRY_MS) })
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    api.saveOutreachScreening.mockResolvedValue({ screening: saved(1, {}) })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(result.current.checks).toEqual([]))
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(3)
  })

  it('“Send now” says what was sent of the health checks, and what still waits', async () => {
    await kept([], [checks(1), checks(2)])
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    const { result } = renderHook(() => useOutreachQueue(ACCOUNT, FACILITY, () => undefined))
    await waitFor(() => expect(result.current.checks).toHaveLength(2))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    api.saveOutreachScreening.mockReset()
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, {}) }).mockRejectedValueOnce(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    let outcome: QueueSyncResult | null = null
    await act(async () => { outcome = await result.current.sync() })
    expect(outcome).toMatchObject({ sent: 0, waiting: 0, checksSent: 1, checksWaiting: 1, checksNotSent: 0, reason: 'connection' })
  })

  it('never puts a reading in localStorage, a report or the console while keeping, sending and failing', async () => {
    const reports = listenForReports()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map(method => vi.spyOn(console, method).mockImplementation(() => undefined))
    try {
      const store = memoryChecksStore()
      setOutreachQueueStore(memoryQueueStore())
      setOutreachChecksStore({ ...store, list: async () => {
        if (api.saveOutreachScreening.mock.calls.length === 2) throw new Error('IndexedDB request failed')
        return store.list()
      } })
      await keepHealthChecks({ accountId: ACCOUNT, facilityId: FACILITY, target: { caseId: 'case-1' }, personName: 'Amaka Nwosu', input: READING,
        idempotencyKey: 'k-1', baseVersion: null, base: null, form: keptForm(formOfInput(READING)), attempted: false })
      api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
        .mockRejectedValueOnce(new HidApiError(422, 'x', { code: 'OUTREACH_SCREENING_OUT_OF_RANGE', detail: 'bpSystolic 187 is out of range' }))
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      await sendWaitingOutreachEntriesFor(ACCOUNT)
      // Random ids and times are taken out first (withoutRandom): a reading's digits can turn up in them by chance.
      // (Seen once: an event id "…ccb187d…". A reading itself is never taken out.)
      expect(withoutRandom('{"event_id":"1b26a02e478b9bd73e0e2ccb187d2531","timestamp":1797273503.573} bpSystolic 187'))
        .toBe('{"event_id":"<id>","timestamp":<epoch>} bpSystolic 187')
      const written = withoutRandom(setItem.mock.calls.map(call => call.join(' ')).join('\n'))
      const logged = withoutRandom(consoles.flatMap(spy => spy.mock.calls.map(call => JSON.stringify(call))).join('\n'))
      const sent = reports.sentPlain()
      for (const reading of ['187', 'Headache-7731', 'Amaka Nwosu']) {
        expect(written).not.toContain(reading)
        expect(logged).not.toContain(reading)
        expect(sent).not.toContain(reading)
        expect(window.location.href).not.toContain(reading)
      }
      // The only lock name: "hc:" and the entry's random id.
      for (const [key] of setItem.mock.calls) if (String(key).includes(':lock:')) expect(String(key)).toMatch(/^hid-outreach:lock:hid-outreach-send:hc:[0-9a-f-]{36}$/)
      expect(reports.codes()).toContain('OUTREACH_CHECKS_READ_FAILED')
    } finally {
      setItem.mockRestore()
      for (const spy of consoles) spy.mockRestore()
      reports.stop()
    }
  })
})

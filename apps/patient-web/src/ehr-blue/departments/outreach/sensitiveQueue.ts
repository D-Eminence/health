import { isHidApiError } from '@hid/http'
import { reportHandled } from '@hid/observability'
import {
  staffApi, type OutreachSensitiveTest, type OutreachSensitiveTestCode, type OutreachSensitiveTestInput, type OutreachSensitiveTests,
} from '../../../staff/api'
import { openDatabase, request } from './offlineDb'
import { SENSITIVE_TEST_OFF } from './screening'
import { caseMadeFor } from './sentRegistrations'

/*
 * Sensitive test results kept on this device until sent (owner, 17 Dec 2026: "the save on the device should be auto";
 * the DPO approved earlier: "On the phone, they are kept only until sent, like the other checks"). On Health ID
 * Outreach's own site only (outreach. hosts: the outreach group's phones), never on the hospital EHR's (shared desktops: the
 * clinical lead's safeguard keeps them online only there). A save that can't reach Health ID, or that Health ID can't
 * take just now, is kept here and sent when signal returns, as the health checks are (offlineQueue.ts): for the account
 * and facility that saved them, at most 14 days from when first kept, deleted once sent and on sign-out, sent with an
 * Idempotency-Key and If-Match on the version they were typed on, and checked against someone else's save.
 *
 * Kept in a database of its own (`hid-outreach-offline-sensitive`), never mixed into the health checks' or the
 * registrations' (a tab running an older build lists every entry of those and would send them as health checks), never
 * in sessionStorage, localStorage, telemetry or error reports (fixed codes only), exports, the slip, the readings, notes
 * or the totals. No name is kept with them: beside a person's name (their card, a registration waiting on this device)
 * the page says only "More results waiting to send", with no count (the clinical lead's final check of #399: a count
 * beside a name says they had an HIV or pregnancy test); the counted line is only in the list with no names and in the
 * sign-out question. What was typed is shown only to the account that typed it, on that registration.
 */

/** A registration Health ID holds, or one still waiting on this device (as offlineQueue.ts's HealthChecksTarget). */
export type SensitiveTarget = { readonly caseId: string } | { readonly localCommandId: string; readonly temporaryPatientId: string }

/** For each test kept, the result Health ID held when it was typed (null: none held; left out: typed on nothing read); null when nothing could be read. */
export type SensitiveBase = Partial<Record<OutreachSensitiveTestCode, OutreachSensitiveTestInput | null>> | null

export interface PendingSensitiveTests {
  /** A random id: the entry's key, and the only id a lock name holds. */
  readonly entryId: string
  readonly accountId: string
  readonly facilityId: string
  readonly target: SensitiveTarget
  /** The results to send, one a test, exactly. */
  readonly tests: readonly OutreachSensitiveTestInput[]
  readonly idempotencyKey: string
  /** The set's version these were typed on: null for a first save, 'unknown' when typed with no read (read before sending). */
  readonly baseVersion: number | null | 'unknown'
  readonly base: SensitiveBase
  /** An earlier send whose answer never came: it may have been stored. */
  readonly previous?: { readonly tests: readonly OutreachSensitiveTestInput[]; readonly idempotencyKey: string; readonly version: number | null }
  /** Whether this body was ever sent (it may have been stored). */
  readonly attempted: boolean
  /** When first kept on this device: saving again never starts its 14 days again. */
  readonly savedAt: string
  readonly keptAt: string
  /**
   * How it stands: 'waiting' while any of its tests is still to be sent. 'clash': someone else recorded another result
   * first, so it is never sent by itself; 'refused': with why.
   */
  readonly state: 'waiting' | 'clash' | 'refused'
  readonly refusal?: string
  /** The tests never sent by themselves, and why each. The others go without them: one result never holds back another. */
  readonly stopped?: Stopped
}
/** Why a test kept here isn't sent by itself: someone else recorded another result first, or Health ID refused it (in fixed words). */
export type Stop = 'clash' | { readonly refusal: string }
export type Stopped = Readonly<Partial<Record<OutreachSensitiveTestCode, Stop>>>

/** The tests of an entry still to be sent by themselves. */
function toSend(entry: Pick<PendingSensitiveTests, 'tests' | 'stopped'>): readonly OutreachSensitiveTestInput[] {
  return entry.tests.filter(test => !entry.stopped?.[test.test])
}
/** Why one test kept here isn't sent by itself; undefined while it waits (or isn't kept). */
export function stopOf(entry: Pick<PendingSensitiveTests, 'tests' | 'state' | 'refusal' | 'stopped'> | null, code: OutreachSensitiveTestCode): Stop | undefined {
  if (!entry?.tests.some(test => test.test === code)) return undefined
  return entry.stopped?.[code] ?? (entry.state === 'clash' ? 'clash' : entry.state === 'refused' ? { refusal: entry.refusal ?? SENSITIVE_INVALID } : undefined)
}
/** The entry with these tests stopped, and only these. */
function standing(entry: PendingSensitiveTests, stopped: Stopped): PendingSensitiveTests {
  const { stopped: _stopped, refusal: _refusal, ...rest } = entry
  const held = entry.tests.flatMap(test => (stopped[test.test] ? [[test.test, stopped[test.test]!] as const] : []))
  const next = { ...rest, ...(held.length ? { stopped: Object.fromEntries(held) as Stopped } : {}) }
  if (held.length < entry.tests.length) return { ...next, state: 'waiting' }
  const refused = held.map(([, why]) => why).find((why): why is Exclude<Stop, 'clash'> => why !== 'clash')
  return refused && !held.some(([, why]) => why === 'clash') ? { ...next, state: 'refused', refusal: refused.refusal } : { ...next, state: 'clash' }
}
/** The body last sent with no answer: it may have been stored. */
function sentBefore(entry: PendingSensitiveTests): PendingSensitiveTests['previous'] {
  return entry.attempted ? { tests: toSend(entry), idempotencyKey: entry.idempotencyKey, version: entry.baseVersion === 'unknown' ? null : entry.baseVersion } : entry.previous
}
/** The entry with another body to send: under a new key, the one sent already looked for first. */
function rebodied(entry: PendingSensitiveTests, tests: readonly OutreachSensitiveTestInput[], stopped: Stopped): PendingSensitiveTests {
  const previous = sentBefore(entry)
  const codes = new Set<string>(tests.map(test => test.test))
  return standing({
    ...entry, tests, idempotencyKey: crypto.randomUUID(), attempted: false, ...(previous ? { previous } : {}),
    base: entry.base && Object.fromEntries(Object.entries(entry.base).filter(([code]) => codes.has(code))),
  }, stopped)
}
const without = (stopped: Stopped | undefined, codes: ReadonlySet<string>): Stopped => Object.fromEntries(Object.entries(stopped ?? {}).filter(([code]) => !codes.has(code)))

/** Where they are kept. `change` reads every entry and writes what it answers, in one transaction. */
export interface SensitiveStore {
  readonly durable: boolean
  list(): Promise<PendingSensitiveTests[]>
  change<T>(update: (all: readonly PendingSensitiveTests[]) => { readonly put?: readonly PendingSensitiveTests[]; readonly remove?: readonly string[]; readonly result: T }): Promise<T>
}

const SENSITIVE_DATABASE = 'hid-outreach-offline-sensitive'
const SENSITIVE_STORE = 'pending-sensitive-tests'

/** Their failures, by a fixed code only (never an entry, a test, a result or an id). */
export function sensitiveFailed(code: 'OUTREACH_SENSITIVE_STORE_UNAVAILABLE' | 'OUTREACH_SENSITIVE_READ_FAILED' | 'OUTREACH_SENSITIVE_REMOVE_FAILED'
  | 'OUTREACH_SENSITIVE_SWEEP_FAILED'): void {
  reportHandled(code, undefined, code === 'OUTREACH_SENSITIVE_STORE_UNAVAILABLE' ? { oncePerPageLoad: true } : undefined)
}

/** What is kept, or none (reported) when it can't be read. */
export function listSensitiveOrNone(store: SensitiveStore): Promise<PendingSensitiveTests[]> {
  return store.list().catch(() => {
    sensitiveFailed('OUTREACH_SENSITIVE_READ_FAILED')
    return [] as PendingSensitiveTests[]
  })
}

/** Kept in memory, for a browser without IndexedDB, and for tests. */
export function memorySensitiveStore(): SensitiveStore {
  const entries = new Map<string, PendingSensitiveTests>()
  return {
    durable: false,
    list: async () => [...entries.values()],
    change: async update => {
      const outcome = update([...entries.values()])
      for (const entry of outcome.put ?? []) entries.set(entry.entryId, entry)
      for (const id of outcome.remove ?? []) entries.delete(id)
      return outcome.result
    },
  }
}

/** Kept in IndexedDB, or null where the browser has none or refuses it (with `existingOnly`, where it was never kept). */
export async function indexedDbSensitiveStore(factory: IDBFactory | undefined = globalThis.indexedDB,
  { existingOnly = false }: { existingOnly?: boolean } = {}): Promise<SensitiveStore | null> {
  if (!factory) return null
  let database: IDBDatabase
  try {
    database = await openDatabase(factory, SENSITIVE_DATABASE, SENSITIVE_STORE, 'entryId', existingOnly)
  } catch {
    if (!existingOnly) sensitiveFailed('OUTREACH_SENSITIVE_STORE_UNAVAILABLE')
    return null
  }
  return {
    durable: true,
    list: () => request(() => database.transaction(SENSITIVE_STORE, 'readonly').objectStore(SENSITIVE_STORE).getAll() as IDBRequest<PendingSensitiveTests[]>),
    change: update => new Promise((resolve, reject) => {
      const transaction = database.transaction(SENSITIVE_STORE, 'readwrite')
      const store = transaction.objectStore(SENSITIVE_STORE)
      let result: unknown
      const all = store.getAll() as IDBRequest<PendingSensitiveTests[]>
      all.onsuccess = () => {
        try {
          const outcome = update(all.result)
          for (const entry of outcome.put ?? []) store.put(entry)
          for (const id of outcome.remove ?? []) store.delete(id)
          result = outcome.result
        } catch (caught) {
          transaction.abort()
          reject(caught)
        }
      }
      transaction.oncomplete = () => resolve(result as never)
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB request failed'))
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
    }),
  }
}

let shared: Promise<SensitiveStore> | null = null
/** The page's: IndexedDB where the browser has it, else memory. Tests replace it with setOutreachSensitiveStore. */
export function outreachSensitiveStore(): Promise<SensitiveStore> {
  shared ??= indexedDbSensitiveStore().then(store => store ?? memorySensitiveStore(), () => memorySensitiveStore())
  return shared
}
export function setOutreachSensitiveStore(store: SensitiveStore | null) {
  shared = store ? Promise.resolve(store) : null
}
/** The store to sweep: the page's when open, else IndexedDB only where they were ever kept on this browser. */
export function sensitiveSweepStore(): Promise<SensitiveStore | null> {
  return shared ?? indexedDbSensitiveStore(globalThis.indexedDB, { existingOnly: true }).catch(() => null)
}

/** One key per registration: the case, or the registration still waiting here. */
export function sensitiveTargetKey(target: SensitiveTarget): string {
  return 'caseId' in target ? `case:${target.caseId}` : `pending:${target.localCommandId}`
}
function sameTarget(entry: PendingSensitiveTests, accountId: string, facilityId: string, target: SensitiveTarget): boolean {
  return entry.accountId === accountId && entry.facilityId === facilityId && sensitiveTargetKey(entry.target) === sensitiveTargetKey(target)
}
/** The case Health ID made for a registration this page sent, where it was one still waiting here; else undefined. */
function madeCase(target: SensitiveTarget): string | undefined {
  return 'localCommandId' in target ? caseMadeFor(target.localCommandId) : undefined
}
/**
 * The account's entry for one registration: kept for the case Health ID made for it when this page sent it (rewritten
 * by attachSensitive), or still under the registration as typed for.
 */
function findFor(all: readonly PendingSensitiveTests[], accountId: string, facilityId: string, target: SensitiveTarget): PendingSensitiveTests | undefined {
  const made = madeCase(target)
  return (made ? all.find(entry => sameTarget(entry, accountId, facilityId, { caseId: made })) : undefined)
    ?? all.find(entry => sameTarget(entry, accountId, facilityId, target))
}

/** Results whose registration was on this device and is no longer (sent from another page, deleted): never sent by themselves. */
export const SENSITIVE_ORPHANED = 'The registration these results belong to is no longer on this device.'

/** Pages showing what is kept, told when it changes (a save kept or sent, a sweep). */
const listeners = new Set<() => void>()
export function sensitiveChanged() { for (const listener of listeners) listener() }
export function onSensitiveChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** A save to keep on this device (SensitiveTests.tsx). */
export interface SensitiveSave {
  readonly accountId: string
  readonly facilityId: string
  readonly target: SensitiveTarget
  readonly tests: readonly OutreachSensitiveTestInput[]
  readonly idempotencyKey: string
  readonly baseVersion: number | null | 'unknown'
  readonly base: SensitiveBase
  /** Whether this body was sent already (no answer came). */
  readonly attempted: boolean
  /** Laid over the results just read (FollowUpTests.tsx): `base` is what these stand on now, also for a test kept already. */
  readonly laidOver?: boolean
}

/**
 * Keeps results on this device, one entry per account, facility and registration: a second save adds its tests to the
 * first's (a test saved again replaces what it sends), with its own key, keeping when they were first kept and, for a
 * test kept already, what Health ID held when it was first typed. One that was stopped is sent again once saved again: the
 * person who saved it has seen why, so it stands on what was read since. A body sent already becomes `previous`, looked for
 * before the new one goes. Answers the entry kept, and whether it outlives a reload.
 */
export async function keepSensitiveTests(save: SensitiveSave): Promise<{ entry: PendingSensitiveTests; durable: boolean }> {
  const store = await outreachSensitiveStore()
  // The registration was sent from this page while these were being typed (offlineQueue.ts's rounds): they go to the
  // case it made, typed on nothing read for it, so what Health ID holds is read before they are sent.
  const typedFor = save.target
  const madeAs = madeCase(typedFor)
  if (madeAs) save = { ...save, target: { caseId: madeAs }, baseVersion: 'unknown', base: null }
  const entry = await store.change(all => {
    // Kept already for the case, or still under the registration it was typed for (not rewritten yet): one entry either way.
    const existing = findFor(all, save.accountId, save.facilityId, typedFor)
    const sameKey = existing?.idempotencyKey === save.idempotencyKey
    const codes = new Set(save.tests.map(test => test.test))
    const tests = [...(existing?.tests ?? []).filter(test => !codes.has(test.test)), ...save.tests]
    let base: SensitiveBase = save.base
    if (existing && (save.base || existing.base)) {
      // Test by test: one with none here was typed on nothing read.
      const known: NonNullable<SensitiveBase> = { ...save.base }
      for (const { test } of existing.tests) {
        if (codes.has(test) && (save.laidOver || stopOf(existing, test) === 'clash')) continue
        if (existing.base === null) delete known[test]
        else if (Object.hasOwn(existing.base, test)) known[test] = existing.base[test] ?? null
      }
      base = known
    }
    // With a test kept already that this save doesn't say again, what Health ID holds is read before any is sent: it was
    // typed on an older version than this save's.
    const others = existing?.tests.some(test => !codes.has(test.test)) ?? false
    const previous = existing && !sameKey ? sentBefore(existing) : existing?.previous
    const now = new Date().toISOString()
    const next: PendingSensitiveTests = {
      entryId: existing?.entryId ?? crypto.randomUUID(),
      accountId: save.accountId, facilityId: save.facilityId, target: save.target, tests, idempotencyKey: save.idempotencyKey,
      baseVersion: others && 'caseId' in save.target ? 'unknown' : save.baseVersion, base,
      ...(previous ? { previous } : {}),
      attempted: sameKey ? existing.attempted || save.attempted : save.attempted,
      savedAt: existing?.savedAt ?? now, keptAt: now, state: 'waiting',
    }
    const kept = standing(next, without(existing?.stopped, codes))
    return { put: [kept], result: kept }
  })
  sensitiveChanged()
  return { entry, durable: store.durable }
}

/**
 * The account's results kept for one registration (for one this page sent meanwhile, those kept for its case), or null
 * (none, or none can be read). Never throws.
 */
export async function sensitiveKeptFor(accountId: string, facilityId: string, target: SensitiveTarget): Promise<PendingSensitiveTests | null> {
  try {
    return findFor(await listSensitiveOrNone(await outreachSensitiveStore()), accountId, facilityId, target) ?? null
  } catch {
    return null
  }
}

/**
 * Takes tests off this device for one registration (a save from the page settled them, or they were put back as they
 * were): the entry goes only when it holds no other. Any other test stays, and is judged against what Health ID holds
 * before it is sent. `unsentOnly`: one that may be at Health ID already (sent with no answer, or on its way now) stays too.
 * Answers what is still kept, and the tests this took. Never throws: what can't be written stays.
 */
export async function removeSensitiveTestsFor(accountId: string, facilityId: string, target: SensitiveTarget, codes: ReadonlySet<string>,
  { unsentOnly = false }: { readonly unsentOnly?: boolean } = {}): Promise<{ readonly left: PendingSensitiveTests | null; readonly taken: ReadonlySet<string> }> {
  let outcome: { left: PendingSensitiveTests | null; taken: ReadonlySet<string> } = { left: null, taken: new Set() }
  try {
    const store = await outreachSensitiveStore()
    outcome = await store.change(all => {
      const entry = findFor(all, accountId, facilityId, target)
      if (!entry) return { result: outcome }
      const sent = new Set<string>(unsentOnly ? [...(sentBefore(entry)?.tests ?? []), ...(entry.previous?.tests ?? [])].map(test => test.test) : [])
      const taken = new Set(entry.tests.map(test => test.test).filter(code => codes.has(code) && !sent.has(code)))
      const tests = entry.tests.filter(test => !taken.has(test.test))
      if (taken.size === 0) return { result: { left: entry, taken } }
      if (tests.length === 0) return { remove: [entry.entryId], result: { left: null, taken } }
      const next = rebodied(entry, tests, without(entry.stopped, taken))
      // One whose registration is gone from this device can't be sent, whatever it holds.
      const left = entry.refusal === SENSITIVE_ORPHANED ? { ...next, state: entry.state, refusal: entry.refusal } : next
      return { put: [left], result: { left, taken } }
    })
  } catch {
    sensitiveFailed('OUTREACH_SENSITIVE_REMOVE_FAILED')
    outcome = { left: await sensitiveKeptFor(accountId, facilityId, target), taken: new Set() }
  }
  sensitiveChanged()
  return outcome
}

/** Removes the account's entries `which` picks, on any facility (signing out, the sweep's helpers). Never throws. */
export async function removeSensitiveEntriesFor(accountId: string, which: (entry: PendingSensitiveTests) => boolean = () => true): Promise<number> {
  try {
    const store = await sensitiveSweepStore()
    if (!store) return 0
    const removed = await store.change(all => {
      const own = all.filter(entry => entry.accountId === accountId && which(entry))
      return { remove: own.map(entry => entry.entryId), result: own.length }
    })
    if (removed) sensitiveChanged()
    return removed
  } catch {
    sensitiveFailed('OUTREACH_SENSITIVE_SWEEP_FAILED')
    return 0
  }
}

/** The account's entries kept here, on any facility, oldest first (the sign-out question). Never throws. */
export async function sensitiveEntriesLeftFor(accountId: string): Promise<PendingSensitiveTests[]> {
  try {
    const store = await sensitiveSweepStore()
    if (!store) return []
    return (await store.list()).filter(entry => entry.accountId === accountId).sort((a, b) => a.savedAt.localeCompare(b.savedAt))
  } catch {
    return []
  }
}

/**
 * Deletes every entry past its 14 days (`expired`), whoever kept it, and those of a registration on this device that is
 * gone (`goneLocalCommandIds`: deleted, or past its 14 days): they could never be sent. Never throws.
 */
export async function purgeSensitive(expired: (entry: PendingSensitiveTests) => boolean, goneLocalCommandIds: ReadonlySet<string>): Promise<number> {
  try {
    const store = await sensitiveSweepStore()
    if (!store) return 0
    const removed = await store.change(all => {
      const stale = all.filter(entry => expired(entry) || ('localCommandId' in entry.target && goneLocalCommandIds.has(entry.target.localCommandId)))
      return { remove: stale.map(entry => entry.entryId), result: stale.length }
    })
    if (removed) sensitiveChanged()
    return removed
  } catch {
    sensitiveFailed('OUTREACH_SENSITIVE_SWEEP_FAILED')
    return 0
  }
}

/**
 * Rewrites a registration's results kept here to name the case Health ID made for it, merged into one kept for that
 * case already (the newer save's tests win; its key goes, so the merged body is sent with a new one). Throws when the
 * store can't be written.
 */
export async function attachSensitive(store: SensitiveStore, registration: { readonly accountId: string; readonly facilityId: string; readonly localCommandId: string },
  caseId: string): Promise<void> {
  await store.change(all => {
    const own = all.filter(entry => entry.accountId === registration.accountId && entry.facilityId === registration.facilityId)
    const moved = own.filter(entry => 'localCommandId' in entry.target && entry.target.localCommandId === registration.localCommandId)
    if (moved.length === 0) return { result: undefined }
    let onCase = own.find(entry => 'caseId' in entry.target && entry.target.caseId === caseId)
    const remove: string[] = []
    for (const entry of moved) {
      if (!onCase) { onCase = { ...entry, target: { caseId } }; continue }
      const [newer, older] = entry.keptAt > onCase.keptAt ? [entry, onCase] : [onCase, entry]
      const codes = new Set(newer.tests.map(test => test.test))
      // Never sent (a registration's results go only once it is on Health ID): one new first save, typed on nothing.
      onCase = standing({ ...onCase, tests: [...older.tests.filter(test => !codes.has(test.test)), ...newer.tests], idempotencyKey: crypto.randomUUID(),
        attempted: onCase.attempted, keptAt: newer.keptAt, savedAt: onCase.savedAt < entry.savedAt ? onCase.savedAt : entry.savedAt,
        state: 'waiting' }, newer === entry ? without(onCase.stopped, codes) : onCase.stopped ?? {})
      remove.push(entry.entryId)
    }
    return { put: onCase ? [onCase] : [], remove, result: undefined }
  })
  sensitiveChanged()
}

/**
 * Settles the results `mine` picks that were typed for a registration still waiting here, against the registrations
 * waiting now (`present`): those of one this page sent go to the case it made; those of one no longer here (sent from
 * another page, deleted) are said so, never "waiting to send", and never sent by themselves; said so, and listed again,
 * they wait again. Judged only from a list of registrations actually read (`judged`): one that failed to load says
 * nothing about what is gone. Throws when the store can't be read or written.
 */
export async function settleSensitiveRegistrations(store: SensitiveStore, mine: (entry: PendingSensitiveTests) => boolean,
  present: ReadonlySet<string>, judged: boolean): Promise<void> {
  const pendingOf = (entry: PendingSensitiveTests) => ('localCommandId' in entry.target ? entry.target.localCommandId : null)
  const sent = (await store.list()).filter(entry => mine(entry) && pendingOf(entry) !== null && caseMadeFor(pendingOf(entry)!) !== undefined)
  for (const entry of sent) {
    await attachSensitive(store, { accountId: entry.accountId, facilityId: entry.facilityId, localCommandId: pendingOf(entry)! }, caseMadeFor(pendingOf(entry)!)!)
  }
  if (!judged) return
  const orphaned = (entry: PendingSensitiveTests) => entry.state === 'refused' && entry.refusal === SENSITIVE_ORPHANED
  const changed = await store.change(all => {
    const put = all.flatMap((entry): PendingSensitiveTests[] => {
      const id = pendingOf(entry)
      if (!mine(entry) || id === null || caseMadeFor(id) !== undefined) return []
      if (!present.has(id) && entry.state === 'waiting') return [{ ...entry, state: 'refused', refusal: SENSITIVE_ORPHANED }]
      if (present.has(id) && orphaned(entry)) {
        const { refusal: _orphaned, ...rest } = entry
        return [{ ...rest, state: 'waiting' }]
      }
      return []
    })
    return { put, result: put.length }
  })
  if (changed) sensitiveChanged()
}

/**
 * Sensitive results kept on this device for one registration, as the list with no names says them: that they wait, and
 * how many tests, never which or their results.
 */
export function sensitiveWaitingText(entry: Pick<PendingSensitiveTests, 'tests' | 'state' | 'refusal' | 'stopped'>): string {
  // The clinical lead (sign-off, 17 Dec 2026): lists show at most "Sensitive results waiting to send: N", never values;
  // and (final check of #399) never beside a name: there moreResultsText says it.
  const count = entry.tests.length
  if (entry.state === 'waiting') {
    const waiting = toSend(entry).length
    return `Sensitive results waiting to send: ${waiting}${waiting < count ? `. Not sent: ${count - waiting} (open this person’s registration with signal to check them)` : ''}`
  }
  if (entry.state === 'refused' && entry.refusal === SENSITIVE_ORPHANED) {
    return `Sensitive results not sent: ${count} (the registration they belong to is no longer on this device)`
  }
  return `Sensitive results not sent: ${count} (open this person’s registration with signal to check them)`
}

/**
 * The same, said beside a person's name (their card, a registration waiting on this device): never a count or the word
 * "sensitive" (the clinical lead's final check of #399: a count beside a name says they had an HIV or pregnancy test).
 */
export function moreResultsText(entry: Pick<PendingSensitiveTests, 'state' | 'refusal' | 'stopped'>): string {
  if (entry.state === 'waiting' && !entry.stopped) return 'More results waiting to send'
  if (entry.state === 'refused' && entry.refusal === SENSITIVE_ORPHANED) return 'More results not sent (the registration they belong to is no longer on this device)'
  return 'More results not sent (open this person’s registration with signal to check them)'
}

// ---- Sending ----

const COMPARED = ['result', 'consented', 'consentMethod', 'guardianName', 'hivPretestCounselled', 'repeatedAfterInvalid', 'resultGivenInPerson',
  'posttestCounselled', 'referredTo', 'testerName', 'counsellorName', 'testerTrained', 'consentNoticeVersion'] as const
const plain = (row: Partial<OutreachSensitiveTestInput>, key: typeof COMPARED[number]) => {
  const value = row[key]
  // Kept before these were asked, or answered without them (the "trained" tick is no longer sent): as not given.
  if (key === 'repeatedAfterInvalid' || key === 'testerTrained' || key === 'consented') return value === true
  return value === undefined ? null : value
}
/** Whether two results of one test say the same (Outreach's answer may leave out what is null). */
export function sameTestResult(a: Partial<OutreachSensitiveTestInput> | null | undefined, b: Partial<OutreachSensitiveTestInput> | null | undefined): boolean {
  if (!a || !b) return !a && !b
  return COMPARED.every(key => plain(a, key) === plain(b, key))
}
/**
 * A result Health ID holds as only what a save carries: never who recorded it, its version, or whether its follow-up is
 * still needed (hid-system#447), none of which is kept on the device.
 */
export function sensitiveInputOf(row: OutreachSensitiveTest): OutreachSensitiveTestInput {
  const {
    test, result, consented, consentMethod, guardianName, hivPretestCounselled, repeatedAfterInvalid, resultGivenInPerson, posttestCounselled, referredTo,
    testerName, counsellorName, testerTrained, consentNoticeVersion,
  } = row
  return {
    test, result, consented, consentMethod, guardianName, hivPretestCounselled, repeatedAfterInvalid, resultGivenInPerson, posttestCounselled, referredTo,
    testerName, counsellorName, ...(testerTrained === undefined ? {} : { testerTrained }), consentNoticeVersion,
  }
}
/** What a result says for the person: the result and its follow-up, not who tested, counselled or agreed. */
const OUTCOME = ['result', 'hivPretestCounselled', 'repeatedAfterInvalid', 'resultGivenInPerson', 'posttestCounselled', 'referredTo'] as const
/**
 * Whether two results of one test say the same for the person (OUTCOME), whoever entered them: two stations that both
 * recorded the same result are not a clash (the owner's decision of 17 Dec 2026: only a true conflict needs checking).
 */
export function sameTestOutcome(a: Partial<OutreachSensitiveTestInput> | null | undefined, b: Partial<OutreachSensitiveTestInput> | null | undefined): boolean {
  if (!a || !b) return !a && !b
  return OUTCOME.every(key => plain(a, key) === plain(b, key))
}
/** The held result of one test, or undefined. */
function heldRow(held: OutreachSensitiveTests | null, code: OutreachSensitiveTestCode): OutreachSensitiveTest | undefined {
  return (Array.isArray(held?.tests) ? held.tests : []).find(row => row?.test === code)
}
/** Whether Health ID holds every one of these results already. */
export function heldHasAll(held: OutreachSensitiveTests | null, tests: readonly OutreachSensitiveTestInput[]): boolean {
  return tests.every(test => sameTestResult(heldRow(held, test.test), test))
}

/**
 * A result with who tested, counselled and agreed filled in from the same result as someone else recorded it (`theirs`),
 * only where this one says nothing: a field left empty never wipes a name or an agreement they recorded.
 */
function withTheirNames(test: OutreachSensitiveTestInput, theirs: OutreachSensitiveTestInput): OutreachSensitiveTestInput {
  const agreed = test.consented !== true && theirs.consented === true
  if (!agreed && (test.testerName || !theirs.testerName) && (test.counsellorName || !theirs.counsellorName)) return test
  return {
    ...test, testerName: test.testerName || theirs.testerName || null, counsellorName: test.counsellorName || theirs.counsellorName || null,
    ...(theirs.testerTrained && !test.testerName ? { testerTrained: true } : {}),
    ...(agreed ? { consented: true, consentMethod: theirs.consentMethod, guardianName: theirs.guardianName, consentNoticeVersion: theirs.consentNoticeVersion } : {}),
  }
}

/**
 * A save from the page that clashed with someone else's (SensitiveTests.tsx), put on top of what Health ID holds now
 * (`held`): of the results this volunteer sent (`mine`, the tests they changed since `read`), those Health ID holds
 * already go no more; the rest go again. `both`: the tests someone else changed too since `read`, to another result or
 * follow-up (sameTestOutcome; not merely another tester's or counsellor's name), where this volunteer's is kept (the owner's decision of 17 Dec 2026: nobody's save is lost or blocked).
 * `earlier`: what this volunteer's own saves may have put there before (no answer came, or kept on this device): never someone else's.
 */
export function rebaseSensitiveSave(held: OutreachSensitiveTests | null, mine: readonly OutreachSensitiveTestInput[], read: OutreachSensitiveTests | null,
  earlier: readonly OutreachSensitiveTestInput[] = []): { tests: OutreachSensitiveTestInput[]; both: OutreachSensitiveTestCode[] } {
  const tests: OutreachSensitiveTestInput[] = []
  const both: OutreachSensitiveTestCode[] = []
  for (const test of mine) {
    const now = heldRow(held, test.test)
    const theirs = now && !sameTestResult(now, heldRow(read, test.test)) && !earlier.some(own => own.test === test.test && sameTestResult(now, own)) ? now : undefined
    const sending = theirs?.result === test.result ? withTheirNames(test, theirs) : test
    if (sameTestResult(now, sending)) continue
    tests.push(sending)
    // Named only when the other station recorded something else for the person, not the same result with another name.
    if (theirs && !sameTestOutcome(theirs, test)) both.push(test.test)
  }
  return { tests, both }
}

/** Whether what Health ID holds for a test is what it was when typed, or this device's own earlier send. */
function heldAsTyped(now: OutreachSensitiveTest, entry: Pick<PendingSensitiveTests, 'base' | 'previous'>): boolean {
  const earlier = entry.previous?.tests.find(other => other.test === now.test)
  const base = entry.base?.[now.test]
  return (earlier !== undefined && sameTestResult(now, earlier)) || (Boolean(base) && sameTestResult(now, base))
}
/**
 * The tests, of those kept, that someone else recorded otherwise since they were typed: what Health ID holds is neither what
 * it was, nor this device's own earlier send, nor what is to be sent. Each test is its own row, so any other can go.
 */
export function clashingTests(held: OutreachSensitiveTests | null, entry: Pick<PendingSensitiveTests, 'tests' | 'base' | 'previous'>): OutreachSensitiveTestCode[] {
  return entry.tests.filter(test => {
    const now = heldRow(held, test.test)
    if (!now) return Boolean(entry.base?.[test.test])
    // The same result recorded by someone else (another tester's name, say): no clash, this device's goes on top.
    return !sameTestResult(now, test) && !heldAsTyped(now, entry) && !sameTestOutcome(now, test)
  }).map(test => test.test)
}

/** Someone else saved since these were typed: 409 a first save, 412 a newer version, 428 none read, the key used. */
export const SENSITIVE_CLASH_CODES: ReadonlySet<string> = new Set(['OUTREACH_SENSITIVE_TESTS_EXIST', 'VERSION_CONFLICT', 'IF_MATCH_REQUIRED', 'IDEMPOTENCY_CONFLICT'])
/** The 404 codes that mean Outreach does not serve the route yet. */
export const SENSITIVE_ROUTE_NOT_SERVED: ReadonlySet<string> = new Set(['NOT_FOUND', 'API_ROUTE_NOT_FOUND'])

export const SENSITIVE_INVALID = 'Health ID couldn’t accept these results. Check them and try again.'
export const SENSITIVE_NOT_ALLOWED = 'Health ID didn’t let you record these results. Ask your clinical lead.'
export const SENSITIVE_REDACTED = 'This person’s details were deleted, so results can’t be saved for them.'
/** An outreach group Health ID has paused reads its results and saves none (423): nobody waiting for a follow-up is lost. */
export const SENSITIVE_PAUSED = 'This outreach group is paused, so nothing can be saved right now. Keep it on paper. Anyone waiting for a follow-up stays on the “Follow-up needed” list.'
export const SENSITIVE_NOT_FOUND = 'This registration can’t be found. It may have been deleted. Go back to the list.'
/** outreach-api 0171 refuses a pregnancy result only for a registration recorded as male. */
export const SENSITIVE_PREGNANCY_NOT_APPLICABLE = 'A pregnancy test can’t be recorded for someone registered as male.'

/**
 * What a 422 OUTREACH_SENSITIVE_TEST_INCOMPLETE names as missing: its `details` (`field`, by the save's own names, and
 * `test` for a test's field), or the problem's `field`. Names only, never a value; null when it names none.
 */
export function incompleteNamed(caught: unknown): { readonly field: string; readonly test: string | null } | null {
  if (!isHidApiError(caught) || caught.code !== 'OUTREACH_SENSITIVE_TEST_INCOMPLETE') return null
  const details = caught.details && typeof caught.details === 'object' && !Array.isArray(caught.details) ? caught.details as Record<string, unknown> : {}
  const field = typeof details.field === 'string' ? details.field : caught.field
  if (!field) return null
  return { field, test: typeof details.test === 'string' ? details.test : null }
}

/** The test a refusal says is switched off at the facility (409 OUTREACH_SENSITIVE_TEST_OFF's `details.test`), or null. */
export function testSwitchedOff(caught: unknown): string | null {
  if (!isHidApiError(caught) || caught.code !== 'OUTREACH_SENSITIVE_TEST_OFF') return null
  const details = caught.details && typeof caught.details === 'object' && !Array.isArray(caught.details) ? caught.details as Record<string, unknown> : {}
  return typeof details.test === 'string' ? details.test : null
}

/** The one test a refusal is about, so the others can go without it: switched off here, or a pregnancy test for someone registered as male. */
function refusedTest(caught: unknown): string | null {
  return isHidApiError(caught) && caught.code === 'OUTREACH_PREGNANCY_TEST_NOT_APPLICABLE' ? 'pregnancy' : testSwitchedOff(caught)
}

/** Health ID's refusal of results, in fixed words (never its own text, which could carry a value); null for any other answer. */
export function sensitiveRefusal(caught: unknown): string | null {
  if (!isHidApiError(caught)) return null
  switch (caught.code) {
    case 'OUTREACH_SENSITIVE_TEST_OFF': return SENSITIVE_TEST_OFF
    case 'OUTREACH_ORGANISER_SUSPENDED': return SENSITIVE_PAUSED
    case 'OUTREACH_PREGNANCY_TEST_NOT_APPLICABLE': return SENSITIVE_PREGNANCY_NOT_APPLICABLE
    case 'OUTREACH_REGISTRATION_REDACTED': return SENSITIVE_REDACTED
    case 'OUTREACH_REGISTRATION_NOT_FOUND': return SENSITIVE_NOT_FOUND
    case 'PERMISSION_DENIED': return caught.status === 403 ? SENSITIVE_NOT_ALLOWED : null
    case 'VALIDATION_FAILED': return SENSITIVE_INVALID
    // Only an older Outreach names a field as missing (nothing is required since the owner's decision of 17 Dec 2026).
    case 'OUTREACH_SENSITIVE_TEST_INCOMPLETE': return SENSITIVE_INVALID
    default:
      if (caught.status === 422 || caught.status === 400) return SENSITIVE_INVALID
      return null
  }
}

/** What sending one registration's results came to. */
export type SensitiveOutcome =
  | { readonly kind: 'sent'; readonly saved: OutreachSensitiveTests | null }
  | { readonly kind: 'clash' }
  | { readonly kind: 'refused'; readonly refusal: string }
  | { readonly kind: 'waiting' }

async function readHeld(facilityId: string, caseId: string): Promise<OutreachSensitiveTests | null> {
  return (await staffApi.outreachSensitiveTests(facilityId, caseId))?.sensitiveTests ?? null
}

/**
 * Sent: taken off this device, but only while it still holds what was sent (saved again meanwhile, the newer stays). A
 * stopped test wasn't sent: it stays.
 */
function settle(store: SensitiveStore, entry: PendingSensitiveTests, saved: OutreachSensitiveTests | null): Promise<void> {
  return store.change(all => {
    const now = all.find(other => other.entryId === entry.entryId)
    if (!now) return { result: undefined }
    const { previous: _gone, ...rest } = now
    if (now.idempotencyKey !== entry.idempotencyKey) return { put: [{ ...rest, baseVersion: saved?.version ?? rest.baseVersion }], result: undefined }
    const left = now.tests.filter(test => now.stopped?.[test.test])
    return left.length ? { put: [rebodied({ ...rest, attempted: false }, left, now.stopped!)], result: undefined } : { remove: [now.entryId], result: undefined }
  })
}

/**
 * Sends one registration's results, held under its claim (offlineQueue.ts claims it). Read first when an earlier send
 * may have landed or when they were typed with no read: done when Health ID holds them already; else sent on the version
 * read. A test someone else recorded otherwise meanwhile, or one Health ID refuses by name (switched off here), is stopped
 * and kept to check, and the others go without it. Someone else's save first (409, 412, 428, the key used) is read and judged
 * so once more. A refusal of them all is kept, in fixed words. Throws what the round's rules judge (no connection, a
 * sign-in needed, Health ID unavailable) and anything else unexpected.
 */
export async function deliverSensitive(store: SensitiveStore, entry: PendingSensitiveTests): Promise<SensitiveOutcome> {
  if (!('caseId' in entry.target)) return { kind: 'waiting' }
  const caseId = entry.target.caseId
  const { facilityId } = entry
  // The entry as last written here. Saved again from a page meanwhile (another key), it is left for the next send.
  let now = entry
  const write = async (change: (current: PendingSensitiveTests) => PendingSensitiveTests): Promise<boolean> => {
    const written = await store.change<PendingSensitiveTests | null>(all => {
      const current = all.find(other => other.entryId === now.entryId)
      if (!current || current.idempotencyKey !== now.idempotencyKey) return { result: null }
      const next = change(current)
      return { put: [next], result: next }
    })
    if (written) now = written
    return written !== null
  }
  const stop = (codes: readonly string[], why: Stop) => write(current => rebodied(current, current.tests, { ...current.stopped, ...Object.fromEntries(codes.map(code => [code, why])) }))
    .then(written => { sensitiveChanged(); return written })
  const sendOn = async (on: number | null): Promise<SensitiveOutcome> => {
    for (;;) {
      // A send on another version than the one this key was sent on goes with a new key (the read showed it never landed).
      const written = await write(current => ({ ...current, idempotencyKey: current.attempted && on !== current.baseVersion ? crypto.randomUUID() : current.idempotencyKey,
        attempted: true, baseVersion: on }))
      if (!written) return { kind: 'waiting' }
      const sending = toSend(now)
      try {
        const answer = await staffApi.saveOutreachSensitiveTests(facilityId, caseId, sending, { idempotencyKey: now.idempotencyKey, version: on })
        await settle(store, now, answer?.sensitiveTests ?? null)
        return { kind: 'sent', saved: answer?.sensitiveTests ?? null }
      } catch (caught) {
        const named = refusedTest(caught)
        if (named === null || sending.length < 2 || !sending.some(test => test.test === named)) throw caught
        if (!await stop([named], { refusal: sensitiveRefusal(caught) ?? SENSITIVE_INVALID })) return { kind: 'waiting' }
      }
    }
  }
  const judge = async (held: OutreachSensitiveTests | null): Promise<number | null | SensitiveOutcome> => {
    const clashing = clashingTests(held, { ...now, tests: toSend(now) })
    if (clashing.length && !await stop(clashing, 'clash')) return { kind: 'waiting' }
    if (toSend(now).length === 0) return { kind: 'clash' }
    // The same result recorded by someone else: what this one leaves empty is theirs.
    const filled = now.tests.map(test => {
      const theirs = now.stopped?.[test.test] ? undefined : heldRow(held, test.test)
      return theirs && theirs.result === test.result && !heldAsTyped(theirs, now) ? withTheirNames(test, theirs) : test
    })
    if (filled.some((test, index) => test !== now.tests[index]) && !await write(current => rebodied(current, filled, current.stopped ?? {}))) return { kind: 'waiting' }
    if (held && heldHasAll(held, toSend(now))) { await settle(store, now, held); return { kind: 'sent', saved: held } }
    return held?.version ?? null
  }
  try {
    try {
      let on: number | null
      if (entry.previous || entry.baseVersion === 'unknown') {
        const judged = await judge(await readHeld(facilityId, caseId))
        if (typeof judged === 'object' && judged !== null) return judged
        on = judged
      } else on = entry.baseVersion
      return await sendOn(on)
    } catch (caught) {
      if (!(isHidApiError(caught) && SENSITIVE_CLASH_CODES.has(caught.code))) throw caught
      // Someone else's first: once more on what Health ID holds now, without the tests that were theirs.
      const judged = await judge(await readHeld(facilityId, caseId))
      if (typeof judged === 'object' && judged !== null) return judged
      try {
        return await sendOn(judged)
      } catch (again) {
        if (isHidApiError(again) && SENSITIVE_CLASH_CODES.has(again.code)) { await stop(toSend(now).map(test => test.test), 'clash'); return { kind: 'clash' } }
        throw again
      }
    }
  } catch (caught) {
    // Outreach does not serve sensitive tests (yet): they wait.
    if (isHidApiError(caught) && caught.status === 404 && SENSITIVE_ROUTE_NOT_SERVED.has(caught.code)) return { kind: 'waiting' }
    const refusal = sensitiveRefusal(caught)
    if (!refusal) throw caught
    const named = refusedTest(caught)
    if (named !== null && toSend(now).some(test => test.test === named)) await stop([named], { refusal })
    else await write(current => ({ ...current, state: 'refused', refusal }))
    return { kind: 'refused', refusal }
  }
}

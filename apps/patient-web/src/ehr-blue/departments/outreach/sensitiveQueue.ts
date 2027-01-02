import { isHidApiError } from '@hid/http'
import { reportHandled } from '@hid/observability'
import {
  staffApi, type OutreachSensitiveTest, type OutreachSensitiveTestCode, type OutreachSensitiveTestInput, type OutreachSensitiveTests,
} from '../../../staff/api'
import { refusedNotInTeam } from '../../../outreachProblems'
import { tellOfSave } from './followUpOwn'
import { holdDatabase, NeverKept, openDatabase, request, type WithinStore } from './offlineDb'
import { CAMPAIGN_ENDED_CODE, CAMPAIGN_ENDED_REFUSED, SENSITIVE_TEST_OFF } from './screening'
import { caseMadeFor } from './sentRegistrations'
import { dateKept } from './tabMemory'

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

/**
 * For each test kept, what was on screen for it when it was typed, as Health ID held it: a result, or null for none. Left
 * out: typed on nothing read. Null when nothing could be read.
 */
export type SensitiveBase = Partial<Record<OutreachSensitiveTestCode, OutreachSensitiveTestInput | null>> | null

export interface PendingSensitiveTests {
  /** A random id: the entry's key, and the only id a lock name holds. */
  readonly entryId: string
  readonly accountId: string
  /** Who saves them, as Health ID names who first recorded a result. */
  readonly membershipId?: string
  readonly facilityId: string
  readonly target: SensitiveTarget
  /** The results to send, one a test, as typed here. */
  readonly tests: readonly OutreachSensitiveTestInput[]
  readonly idempotencyKey: string
  /**
   * The set's version they can be sent on straight away: null for a first save. 'unknown': what Health ID holds is read and
   * judged first. A version only while every one of these was typed on it, so none can go over a result nobody here saw.
   */
  readonly baseVersion: number | null | 'unknown'
  /** The body (its key) this version of the site wrote `baseVersion` for. An earlier one wrote versions nobody had judged the results on. */
  readonly straight?: { readonly key: string; readonly version: number }
  readonly base: SensitiveBase
  /** The last body sent with no answer: it may have been stored. */
  readonly previous?: { readonly tests: readonly OutreachSensitiveTestInput[]; readonly idempotencyKey: string; readonly version: number | null }
  /** Every result this device may have put at Health ID with no answer: held there, it is this volunteer's own, never someone else's. */
  readonly own?: readonly OutreachSensitiveTestInput[]
  /** Each result sent with no answer yet, and what it was added to: only what this phone added is taken off again. */
  readonly sentAs?: readonly SentAs[]
  /** Whether this body was ever sent (it may have been stored), and the version it was last sent on. */
  readonly attempted: boolean
  readonly sentOn?: number | null
  /** Tests put back as Health ID had them, after another result may have been sent: they go only where it holds that one. */
  readonly undo?: readonly OutreachSensitiveTestCode[]
  /** Tests saved on the page over someone else's different result, with no answer yet: said once Health ID holds them. */
  readonly over?: readonly OutreachSensitiveTestCode[]
  /** Results on record already, kept again only for what was added to them (who tested, a tick, a referral): never put over another result someone recorded since. */
  readonly nameOnly?: readonly OutreachSensitiveTestCode[]
  /** When a result was last typed or changed here: none of them is past its 14 days before this one is. */
  readonly savedAt: string
  /** When each was typed as it is now: its own 14 days start then. Left out by an earlier version of the site (typedAt). */
  readonly since?: Readonly<Partial<Record<OutreachSensitiveTestCode, string>>>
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
/** One result as typed here (`row`), as it was sent: on the same result as someone else had it there (`on`), and what went with both in it (`as`). */
export interface SentAs {
  readonly row: OutreachSensitiveTestInput
  readonly on?: OutreachSensitiveTestInput
  readonly as?: OutreachSensitiveTestInput
}
/** Why a test kept here isn't sent by itself: someone else recorded another result first, or Health ID refused it (in fixed words). */
export type Stop = 'clash' | { readonly refusal: string }
export type Stopped = Readonly<Partial<Record<OutreachSensitiveTestCode, Stop>>>
type Codes = ReadonlySet<string>
const NONE: Codes = new Set()
type Dated = Pick<PendingSensitiveTests, 'entryId' | 'savedAt' | 'since'> & Partial<Pick<PendingSensitiveTests, 'keptAt'>>
/**
 * When this result was typed as it is now: saving it again unchanged never starts its 14 days again. An earlier version of the
 * site kept only when the first of them was saved (`savedAt`) and the last (`keptAt`), so its days count from the last: one
 * added later is never cleared early.
 */
export const typedAt = (entry: Omit<Dated, 'entryId'>, code: OutreachSensitiveTestCode): string => entry.since?.[code] ?? (entry.since ? entry.savedAt : entry.keptAt ?? entry.savedAt)
/** When the oldest of these results was typed. */
export function oldestTypedAt(entry: Omit<Dated, 'entryId'> & Pick<PendingSensitiveTests, 'tests'>): string {
  return entry.tests.map(({ test }) => typedAt(entry, test)).sort()[0] ?? entry.savedAt
}
const sinceOf = (entry: PendingSensitiveTests) => Object.fromEntries(entry.tests.map(({ test }) => [test, typedAt(entry, test)]))
/** Results this page took off the phone because Health ID holds them. Any other gone past its 14 days was cleared, never sent. */
const wentHere = new Set<string>()
/** One result as it was typed: the same test typed again later is another. */
const typedKey = (entry: Dated, code: OutreachSensitiveTestCode) => `${entry.entryId}:${code}:${typedAt(entry, code)}`
const noteWent = (entry: Dated, codes: readonly OutreachSensitiveTestCode[]) => { for (const code of codes) wentHere.add(typedKey(entry, code)) }
export const wasSentHere = (entry: Dated, code: OutreachSensitiveTestCode): boolean => wentHere.has(typedKey(entry, code))
/** Results this page cleared past their 14 days, or with their registration: never sent. */
const clearedHere = new Set<string>()
export const wasClearedHere = (entry: Dated, code: OutreachSensitiveTestCode): boolean => clearedHere.has(typedKey(entry, code))
const labelled = <T>(codes: readonly string[], value: T) => Object.fromEntries(codes.map(code => [code, value]))

/** Why one test kept here isn't sent by itself; undefined while it waits (or isn't kept). */
export function stopOf(entry: Pick<PendingSensitiveTests, 'tests' | 'state' | 'refusal' | 'stopped'> | null, code: OutreachSensitiveTestCode): Stop | undefined {
  if (!entry?.tests.some(test => test.test === code)) return undefined
  if (entry.stopped?.[code]) return entry.stopped[code]
  // Its registration is gone from this device: none of it goes, whatever each test says.
  if (entry.stopped && entry.refusal !== SENSITIVE_ORPHANED) return undefined
  // Kept before each test had its own: how the entry stands is how each of them does.
  return entry.state === 'clash' ? 'clash' : entry.state === 'refused' ? { refusal: entry.refusal ?? SENSITIVE_INVALID } : undefined
}
/** Why each stopped test is: never that its registration was gone, which is said of the whole entry, and only until it is found. */
const stopsOf = (entry: PendingSensitiveTests): Stopped => entry.refusal === SENSITIVE_ORPHANED ? entry.stopped ?? {} : Object.fromEntries(entry.tests.flatMap(({ test }) => { const why = stopOf(entry, test); return why ? [[test, why]] : [] }))
/** The tests of an entry still to be sent by themselves. */
export function toSend(entry: Pick<PendingSensitiveTests, 'tests' | 'state' | 'refusal' | 'stopped'>): readonly OutreachSensitiveTestInput[] {
  return entry.tests.filter(({ test }) => !stopOf(entry, test))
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
const sentVersion = ({ sentOn, baseVersion }: PendingSensitiveTests) => (sentOn !== undefined ? sentOn : baseVersion === 'unknown' ? null : baseVersion)
/** The body last sent with no answer: it may have been stored. */
function sentBefore(entry: PendingSensitiveTests): PendingSensitiveTests['previous'] {
  return entry.attempted ? { tests: toSend(entry), idempotencyKey: entry.idempotencyKey, version: sentVersion(entry) } : entry.previous
}
const distinct = (rows: readonly OutreachSensitiveTestInput[]) => rows.filter((row, index) => rows.findIndex(other => other.test === row.test && sameTestResult(other, row)) === index)
/** `sent`, with what goes now: each once. */
const sentAlso = (sent: readonly SentAs[], now: readonly SentAs[]): readonly SentAs[] =>
  [...sent.filter(one => !now.some(other => other.row.test === one.row.test && sameTestResult(other.row, one.row) && sameTestResult(other.on, one.on) && sameTestResult(other.as, one.as))), ...now]
/** Every result of this entry's that may be at Health ID with no answer. */
export function ownRows(entry: PendingSensitiveTests): readonly OutreachSensitiveTestInput[] {
  return distinct([...(entry.own ?? []), ...(entry.previous?.tests ?? []), ...(entry.attempted ? toSend(entry) : [])])
}
/**
 * The entry with another body to send: under a new key, once what Health ID holds is read (the body sent already may be
 * there). A registration still on this device has nothing there yet.
 */
function rebodied(entry: PendingSensitiveTests, tests: readonly OutreachSensitiveTestInput[], stopped: Stopped): PendingSensitiveTests {
  const { previous: _previous, own: _own, sentAs, undo, over, nameOnly, sentOn: _sentOn, straight: _straight, since, ...rest } = entry
  const previous = sentBefore(entry)
  const own = ownRows(entry)
  const has = new Set<string>(tests.map(test => test.test))
  const [undone, put, names] = [undo, over, nameOnly].map(codes => codes?.filter(code => has.has(code)) ?? [])
  const sent = sentAs?.filter(({ row }) => has.has(row.test)) ?? []
  return standing({
    ...rest, tests, idempotencyKey: crypto.randomUUID(), attempted: false, baseVersion: 'caseId' in entry.target ? 'unknown' : null,
    ...(previous ? { previous } : {}), ...(own.length ? { own } : {}), ...(sent.length ? { sentAs: sent } : {}), ...(undone!.length ? { undo: undone } : {}), ...(put!.length ? { over: put } : {}),
    ...(names!.length ? { nameOnly: names } : {}),
    base: entry.base && Object.fromEntries(Object.entries(entry.base).filter(([code]) => has.has(code))),
    ...(since ? { since: Object.fromEntries(Object.entries(since).filter(([code]) => has.has(code))) } : {}),
  }, stopped)
}
const without = (stopped: Stopped, codes: Codes): Stopped => Object.fromEntries(Object.entries(stopped).filter(([code]) => !codes.has(code)))

/** What a change writes. `tidy`: it is made only to put right what storage refused before. */
interface Written { readonly put?: readonly PendingSensitiveTests[]; readonly remove?: readonly string[]; readonly tidy?: true }
/** Where they are kept. `change` reads every entry and writes what it answers, in one transaction. */
export interface SensitiveStore {
  readonly durable: boolean
  list(): Promise<PendingSensitiveTests[]>
  change<T>(update: (all: readonly PendingSensitiveTests[]) => Written & { readonly result: T }): Promise<T>
}

export const SENSITIVE_DATABASE = 'hid-outreach-offline-sensitive'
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

/**
 * What an earlier version of the site said of a whole entry though it was so of one test only, or though Health ID never
 * judged it: it said that it couldn't accept these when the group was paused, or when this phone's own storage failed.
 */
const SAID_WRONGLY: ReadonlySet<string> = new Set([SENSITIVE_TEST_OFF, 'A pregnancy test can’t be recorded for someone registered as male.',
  'Health ID couldn’t accept these results. Check them and try again.'])
/**
 * An entry as an earlier version of the site left it (before this one, or in a tab still open on it), as this one reads it.
 * It stopped a whole entry for one of its tests, never saying which: each is judged against what Health ID holds before any
 * is sent or taken off the phone, and one Health ID refuses then is stopped by itself, for good. Where some tests are stopped
 * here already, any other still waits.
 */
function judgedApart(entry: PendingSensitiveTests): PendingSensitiveTests {
  if (entry.state === 'waiting' || entry.refusal === SENSITIVE_ORPHANED) return entry
  const apart = entry.stopped ? toSend(entry).length > 0 : entry.state === 'clash' || SAID_WRONGLY.has(entry.refusal ?? '')
  if (!apart) return entry
  const { refusal: _refusal, ...rest } = entry
  return { ...rest, state: 'waiting', baseVersion: 'unknown' }
}

/**
 * What is left (its stopped tests, or nothing) of an entry Health ID holds, where this phone's storage couldn't write that:
 * by the key it was sent with. This page never takes it for waiting, and the next write that works puts it right. Opened
 * again before then, the page sends it once more under the same key, which saves nothing twice.
 */
const landed = new Map<string, PendingSensitiveTests | null>()
const asLeft = (all: readonly PendingSensitiveTests[]): PendingSensitiveTests[] => all.flatMap(entry => {
  const left = landed.get(entry.idempotencyKey)
  return left === undefined ? [judgedApart(entry)] : left ? [left] : []
})
/**
 * Those to put right with this write. One that itself keeps nothing more stays so (a full phone still lets it): what is left
 * of another isn't written with it.
 */
const landedIn = (all: readonly PendingSensitiveTests[], { put, tidy }: Written) =>
  all.filter(({ idempotencyKey: key }) => landed.has(key) && (!landed.get(key) || Boolean(put?.length) || tidy))
/** Takes off this phone what its storage couldn't before. Never throws: it stays until a write works. */
export async function clearLanded(store: SensitiveStore): Promise<void> {
  if (landed.size) await store.change(() => ({ tidy: true, result: undefined })).catch(() => undefined)
}
/** The same for whatever store this browser has: signing out leaves none of it behind. */
export async function clearSentSensitive(): Promise<void> {
  const store = landed.size ? await sensitiveSweepStore() : null
  if (store) await clearLanded(store)
}
function land(key: string, left: PendingSensitiveTests | null): void {
  landed.set(key, left)
  sensitiveFailed('OUTREACH_SENSITIVE_REMOVE_FAILED')
}

/** Kept in memory: for a browser without IndexedDB, for a save on the hospital EHR's site while its page is open, and for tests. */
export function memorySensitiveStore(): SensitiveStore {
  const entries = new Map<string, PendingSensitiveTests>()
  return {
    durable: false,
    list: async () => asLeft([...entries.values()]),
    change: async update => {
      const all = [...entries.values()]
      const outcome = update(asLeft(all))
      for (const { entryId, idempotencyKey } of landedIn(all, outcome)) {
        const left = landed.get(idempotencyKey)
        if (left) entries.set(entryId, left)
        else entries.delete(entryId)
        landed.delete(idempotencyKey)
      }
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
  let within: WithinStore
  try {
    within = await holdDatabase(factory, SENSITIVE_DATABASE, SENSITIVE_STORE, 'entryId', existingOnly)
  } catch {
    if (!existingOnly) sensitiveFailed('OUTREACH_SENSITIVE_STORE_UNAVAILABLE')
    return null
  }
  return {
    durable: true,
    list: async () => asLeft(await within('readonly', (_, store) => request(() => store.getAll() as IDBRequest<PendingSensitiveTests[]>))),
    change: update => within('readwrite', (transaction, store) => new Promise((resolve, reject) => {
      let result: unknown
      let tidied: PendingSensitiveTests[] = []
      const all = store.getAll() as IDBRequest<PendingSensitiveTests[]>
      all.onsuccess = () => {
        try {
          const outcome = update(asLeft(all.result))
          tidied = landedIn(all.result, outcome)
          for (const { entryId, idempotencyKey } of tidied) {
            const left = landed.get(idempotencyKey)
            if (left) store.put(left)
            else store.delete(entryId)
          }
          for (const entry of outcome.put ?? []) store.put(entry)
          for (const id of outcome.remove ?? []) store.delete(id)
          result = outcome.result
        } catch (caught) {
          transaction.abort()
          reject(caught)
        }
      }
      transaction.oncomplete = () => {
        for (const { idempotencyKey } of tidied) landed.delete(idempotencyKey)
        resolve(result as never)
      }
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB request failed'))
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
    })),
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

/**
 * Whether this browser keeps any of them for this account and group, or null where that can't be read: a page that would
 * say that no one is waiting asks this first. Never throws, and creates nothing.
 */
export async function keepsSensitiveHere(accountId: string, facilityId: string): Promise<boolean | null> {
  const theirs = (entries: readonly PendingSensitiveTests[]) => entries.some(entry => entry.accountId === accountId && entry.facilityId === facilityId)
  try {
    const open = shared ? await shared : null
    if (open && theirs(await open.list())) return true
    // The page's own is its memory where the phone's storage couldn't be opened: what was kept there is looked for all the same.
    if (open?.durable || !globalThis.indexedDB) return false
    const database = await openDatabase(globalThis.indexedDB, SENSITIVE_DATABASE, SENSITIVE_STORE, 'entryId', true)
    try {
      return theirs(asLeft(await request(() => database.transaction(SENSITIVE_STORE, 'readonly').objectStore(SENSITIVE_STORE).getAll() as IDBRequest<PendingSensitiveTests[]>)))
    } finally { database.close() }
  } catch (caught) {
    return caught instanceof NeverKept ? false : null
  }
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

/** What a save changes in what is kept for one registration (sensitiveSave.ts). */
export interface SensitiveChange {
  readonly accountId: string
  readonly membershipId?: string | undefined
  readonly facilityId: string
  readonly target: SensitiveTarget
  /** The results saved. */
  readonly tests: readonly OutreachSensitiveTestInput[]
  /** What was on screen for each when it was typed. One left out: as kept already, else typed on nothing read. */
  readonly base: SensitiveBase
  /** The version every one of these was typed on; 'unknown' when they weren't all, or nothing was read. */
  readonly baseVersion: number | null | 'unknown'
  /**
   * This phone's own copy as it was on screen when each was typed or put back: what it was typed on, where the phone has
   * sent that copy since (kept still, what the copy itself was typed on stays the one that counts).
   */
  readonly copies?: SensitiveBase
  /** Results taken back: as Health ID had them (`to`), or to "Not recorded" (null). */
  readonly back?: readonly { readonly test: OutreachSensitiveTestCode; readonly to: OutreachSensitiveTestInput | null }[]
  /** Those of `tests` that only add to a result (who tested, a tick, a referral): never put on another result kept here since. */
  readonly nameOnly?: Codes
  /** Refused tests to send once more. */
  readonly again?: Codes
  /** What the page knows this device may have put at Health ID, kept here no longer. */
  readonly own?: readonly OutreachSensitiveTestInput[]
  /** The id a new entry takes: claimed before it is written, so no other sender has it first. */
  readonly entryId?: string
  /** Someone is sending what is kept just now, so any of it may be at Health ID. */
  readonly sending?: boolean
  /** Only what is said here is kept from now on: this page's memory, where everything not saved yet is still on screen. */
  readonly only?: boolean
  /** Whether it is still wanted as it is written: given up by then, nothing is changed. */
  readonly wanted?: () => boolean
  /** Hears what is written, and what was there `before`, as it is written: given up from then on, removeSensitiveTests takes it off again. */
  readonly onWrite?: (entry: PendingSensitiveTests, before: PendingSensitiveTests | null) => void
}
/** What it came to. */
export interface SensitiveChanged {
  /** What is kept now, and what was before. */
  readonly entry: PendingSensitiveTests | null
  readonly before: PendingSensitiveTests | null
  /** Taken back before they were ever sent: gone for good. */
  readonly taken: readonly OutreachSensitiveTestCode[]
  /** Taken back to "Not recorded" after they may have been sent: Health ID may hold them. */
  readonly recalled: readonly OutreachSensitiveTestCode[]
  /** What this device may have put at Health ID with no answer, those just taken back too. */
  readonly own: readonly OutreachSensitiveTestInput[]
  /** Those of `nameOnly` left out: another page of this phone has kept another result for them since. */
  readonly newer: readonly OutreachSensitiveTestCode[]
}

const sameBody = (a: readonly OutreachSensitiveTestInput[], b: readonly OutreachSensitiveTestInput[]) => a.length === b.length
  && a.every(row => b.some(other => other.test === row.test && sameTestResult(other, row)))

/**
 * Changes what is kept for one registration, one entry per account, facility and registration, in one step. A test saved
 * again replaces what it sends, and goes again if it was stopped; any other stays as it stands. Each keeps what was on
 * screen when it was first typed (`base`), so a result someone else recorded that nobody here has seen is always found
 * when it is judged. With anything kept already, what Health ID holds is read before any is sent. Each keeps its own 14
 * days. Throws when it can't be written.
 */
export async function changeSensitive(store: SensitiveStore, change: SensitiveChange): Promise<SensitiveChanged> {
  // The registration was sent from this page while these were being typed (offlineQueue.ts's rounds): they go to the
  // case it made, typed on nothing read for it.
  const made = madeCase(change.target)
  const target: SensitiveTarget = made ? { caseId: made } : change.target
  return store.change<SensitiveChanged>(all => {
    // Kept already for the case, or still under the registration it was typed for (not rewritten yet): one entry either way.
    const before = findFor(all, change.accountId, change.facilityId, change.target) ?? null
    if (change.wanted && !change.wanted()) return { result: { entry: null, before, taken: [], recalled: [], own: [], newer: [] } }
    const back = change.back ?? []
    const newer = change.tests.filter(row => change.nameOnly?.has(row.test) && before?.tests.some(({ test, result }) => test === row.test && result !== row.result)).map(({ test }) => test)
    const changed = change.tests.filter(({ test }) => !newer.includes(test))
    const said = new Set<string>([...changed.map(({ test }) => test), ...back.map(({ test }) => test)])
    const stays = (code: string) => !change.only || said.has(code)
    const kept = new Map((before?.tests ?? []).filter(({ test }) => stays(test)).map(test => [test.test, test]))
    const sent = before ? [...ownRows(before), ...(change.sending ? toSend(before) : [])] : []
    const own = distinct([...sent, ...(change.own ?? [])])
    if (newer.length && !changed.length && !back.length && !change.again?.size) return { result: { entry: before, before, taken: [], recalled: [], own, newer } }
    const undo = new Set((before?.undo ?? []).filter(stays))
    const taken: OutreachSensitiveTestCode[] = []
    const recalled: OutreachSensitiveTestCode[] = []
    for (const { test, to } of back) {
      const neverSent = kept.has(test) && !sent.some(row => row.test === test)
      kept.delete(test)
      undo.delete(test)
      if (neverSent) taken.push(test)
      else if (to) { kept.set(test, to); undo.add(test) }
      else recalled.push(test)
    }
    for (const test of changed) { kept.delete(test.test); kept.set(test.test, test); undo.delete(test.test) }
    const tests = [...kept.values()]
    if (tests.length === 0) return { put: [], remove: before ? [before.entryId] : [], result: { entry: null, before, taken, recalled, own, newer } }

    const sentCopy = (test: OutreachSensitiveTestCode) => (!made && change.copies?.[test] && !before?.tests.some(row => row.test === test) ? change.copies : null)
    const seen = changed.flatMap(({ test }) => {
      const known = !made && change.base && Object.hasOwn(change.base, test) ? change.base : before?.base && Object.hasOwn(before.base, test) ? before.base : sentCopy(test)
      return known ? [[test, known[test] ?? null] as const] : []
    })
    const rest = [
      ...Object.entries(before?.base ?? {}).filter(([code]) => kept.has(code as OutreachSensitiveTestCode) && !changed.some(({ test }) => test === code)),
      ...back.flatMap(({ test, to }) => { const copy = to && sentCopy(test)?.[test]; return copy ? [[test, copy] as const] : [] }),
    ]
    const base = (made || !change.base) && !before?.base && seen.length === 0 && rest.length === 0 ? null : Object.fromEntries([...rest, ...seen])
    const stopped = before ? without(stopsOf(before), new Set([...said, ...(change.again ?? [])])) : {}
    const now = dateKept(store.durable)
    const draft: PendingSensitiveTests = standing({
      entryId: before?.entryId ?? change.entryId ?? crypto.randomUUID(), accountId: change.accountId, facilityId: change.facilityId, target, tests, base,
      idempotencyKey: crypto.randomUUID(), attempted: false,
      // Typed on what this very version holds, with nothing else kept: it can go straight away.
      baseVersion: !('caseId' in target) ? null : before || made || own.length || undo.size ? 'unknown' : change.baseVersion,
      savedAt: now, keptAt: now, state: 'waiting',
    }, stopped)
    // Typed or changed just now: 14 days from now. Any other, or the same again, has what is left of its own.
    const since: Partial<Record<OutreachSensitiveTestCode, string>> = Object.fromEntries(tests.map(row => {
      const old = before?.tests.find(({ test }) => test === row.test)
      return [row.test, before && old && sameTestResult(old, row) ? typedAt(before, row.test) : now]
    }))
    // The same results again, after an answer that never came: the same key, so they are saved once.
    const again = before && !change.sending && !made && sameBody(toSend(before), toSend(draft)) && [...undo].sort().join() === [...(before.undo ?? [])].sort().join()
    const previous = before && !again ? sentBefore(before) : before?.previous
    const over = (before?.over ?? []).filter(code => kept.has(code) && (again || !said.has(code)))
    // One whose result is still to be sent from here is that result, whatever is corrected in it; so is one chosen now, though it says the same.
    const nameOnly = tests.map(({ test }) => test).filter(code => (said.has(code) && (!again || !change.nameOnly?.has(code)) ? change.nameOnly?.has(code) && !before?.tests.some(({ test }) => test === code && !before.nameOnly?.includes(test)) : before?.nameOnly?.includes(code)))
    const membershipId = change.membershipId ?? before?.membershipId
    const sentAs = before?.sentAs?.filter(({ row }) => kept.has(row.test)) ?? []
    const straight = again ? before.straight : typeof draft.baseVersion === 'number' ? { key: draft.idempotencyKey, version: draft.baseVersion } : undefined
    const entry: PendingSensitiveTests = {
      ...draft, savedAt: Object.values(since).sort().at(-1) ?? now, since, ...(membershipId ? { membershipId } : {}), ...(straight ? { straight } : {}),
      ...(again ? { tests: draft.tests.map(row => before.tests.find(({ test }) => test === row.test) ?? row), idempotencyKey: before.idempotencyKey, attempted: before.attempted,
        baseVersion: before.baseVersion, ...(before.sentOn === undefined ? {} : { sentOn: before.sentOn }) } : {}),
      ...(previous ? { previous } : {}), ...(own.length ? { own } : {}), ...(sentAs.length ? { sentAs } : {}), ...(undo.size ? { undo: [...undo] } : {}), ...(over.length ? { over } : {}),
      ...(nameOnly.length ? { nameOnly } : {}),
    }
    change.onWrite?.(entry, before)
    return { put: [entry], result: { entry, before, taken, recalled, own, newer } }
  })
}

/**
 * Takes results Health ID refused (`codes`, just typed) out of what is kept: they are still on the page. One that took the
 * place of another kept here (`corrected`) stays, stopped, in fixed words: what it corrected is wrong, and is never kept to
 * be sent again. Throws when it can't be written.
 */
export function takeRefused(store: SensitiveStore, entryId: string, codes: Codes, corrected: Codes, refusal: string): Promise<PendingSensitiveTests | null> {
  return store.change(all => {
    const now = all.find(entry => entry.entryId === entryId)
    if (!now) return { result: null }
    const tests = now.tests.filter(({ test }) => !codes.has(test) || corrected.has(test))
    if (tests.length === 0) return { remove: [entryId], result: null }
    const refused = tests.filter(({ test }) => codes.has(test) && !stopOf(now, test)).map(({ test }) => test)
    const entry = rebodied(now, tests, { ...stopsOf(now), ...labelled(refused, { refusal }) })
    return { put: [entry], result: entry }
  })
}

/**
 * The account's results kept for one registration in one store (for one this page sent meanwhile, those kept for its
 * case), or null; 'unreadable' when that can't be read just now, which never says that nothing is kept. Never throws.
 */
export async function sensitiveKeptIn(store: SensitiveStore, accountId: string, facilityId: string, target: SensitiveTarget): Promise<PendingSensitiveTests | null | 'unreadable'> {
  try {
    return findFor(await store.list(), accountId, facilityId, target) ?? null
  } catch {
    sensitiveFailed('OUTREACH_SENSITIVE_READ_FAILED')
    return 'unreadable'
  }
}
/** The same, on this device. */
export async function sensitiveKeptFor(accountId: string, facilityId: string, target: SensitiveTarget): Promise<PendingSensitiveTests | null | 'unreadable'> {
  return sensitiveKeptIn(await outreachSensitiveStore(), accountId, facilityId, target)
}
/** What was last seen kept (`before`), where it is this registration's. */
export function stillKept(before: PendingSensitiveTests | null, accountId: string, facilityId: string, target: SensitiveTarget): PendingSensitiveTests | null {
  return before ? findFor([before], accountId, facilityId, target) ?? null : null
}

/**
 * Takes tests out of what is kept for one registration (someone else's are shown in their place): the entry goes only when
 * it holds no other, and any other is judged against what Health ID holds before it is sent. Answers what is still kept.
 * `as`: only those still as that save wrote them, never one typed since (in another tab, say). Tried twice, as a phone's storage can fail for a
 * moment. Never throws: what can't be written stays.
 */
export async function removeSensitiveTests(store: SensitiveStore, accountId: string, facilityId: string, target: SensitiveTarget, codes: Codes, as?: PendingSensitiveTests): Promise<PendingSensitiveTests | null | 'unreadable'> {
  const remove = () => store.change<PendingSensitiveTests | null | 'unreadable'>(all => {
    const entry = findFor(all, accountId, facilityId, target)
    if (!entry) return { result: null }
    const tests = entry.tests.filter(({ test }) => !codes.has(test) || (as && typedAt(entry, test) !== typedAt(as, test)))
    if (tests.length === entry.tests.length) return { result: entry }
    if (tests.length === 0) return { remove: [entry.entryId], result: null }
    const next = rebodied(entry, tests, without(stopsOf(entry), codes))
    // One whose registration is gone from this device can't be sent, whatever it holds.
    const rest: PendingSensitiveTests = entry.refusal === SENSITIVE_ORPHANED ? { ...next, state: entry.state, refusal: entry.refusal } : next
    return { put: [rest], result: rest }
  })
  const left = await remove().catch(remove).catch(() => { sensitiveFailed('OUTREACH_SENSITIVE_REMOVE_FAILED'); return sensitiveKeptIn(store, accountId, facilityId, target) })
  sensitiveChanged()
  return left
}

/** Removes the account's entries `which` picks, on any facility (signing out, the sweep's helpers). Never throws. */
export async function removeSensitiveEntriesFor(accountId: string, which: (entry: PendingSensitiveTests) => boolean = () => true): Promise<number> {
  try {
    const store = await sensitiveSweepStore()
    if (!store) return 0
    const remove = () => store.change(all => {
      const own = all.filter(entry => entry.accountId === accountId && which(entry))
      return { remove: own.map(entry => entry.entryId), result: own.length }
    })
    // Not deleted the first time (the browser stopped it, say): tried once more.
    const removed = await remove().catch(remove)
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
 * Clears every result past its 14 days (`past`, asked of each with when it was typed), whoever kept it, and those of a
 * registration on this device that is gone (`goneLocalCommandIds`: they could never be sent). Any other result kept with
 * one stays. `onCleared` hears whose they were, once a registration, so it can be said. Never throws.
 */
export async function purgeSensitive(past: (entry: PendingSensitiveTests, typed: string) => boolean, goneLocalCommandIds: ReadonlySet<string>,
  onCleared: (accountId: string) => void = () => undefined): Promise<number> {
  try {
    const store = await sensitiveSweepStore()
    if (!store) return 0
    const cleared = await store.change(all => {
      const put: PendingSensitiveTests[] = []
      const remove: string[] = []
      const whose: string[] = []
      const keys: string[] = []
      for (const entry of all) {
        const gone = 'localCommandId' in entry.target && goneLocalCommandIds.has(entry.target.localCommandId)
        const left = gone ? [] : entry.tests.filter(({ test }) => !past(entry, typedAt(entry, test)))
        if (left.length === entry.tests.length && left.length > 0) continue
        whose.push(entry.accountId)
        keys.push(...entry.tests.filter(row => !left.includes(row)).map(({ test }) => typedKey(entry, test)))
        if (left.length === 0) { remove.push(entry.entryId); continue }
        // Every copy of one cleared goes with it.
        const { previous, own, ...rest } = rebodied(entry, left, stopsOf(entry))
        const stays = (rows: readonly OutreachSensitiveTestInput[] = []) => rows.filter(({ test }) => left.some(row => row.test === test))
        const [sent, ours] = [stays(previous?.tests), stays(own)]
        const next: PendingSensitiveTests = { ...rest, ...(previous && sent.length ? { previous: { ...previous, tests: sent } } : {}), ...(ours.length ? { own: ours } : {}) }
        put.push(entry.refusal === SENSITIVE_ORPHANED ? { ...next, state: entry.state, refusal: entry.refusal } : next)
      }
      return { put, remove, result: { whose, keys } }
    })
    for (const key of cleared.keys) clearedHere.add(key)
    for (const accountId of cleared.whose) onCleared(accountId)
    if (cleared.whose.length) sensitiveChanged()
    return cleared.whose.length
  } catch {
    sensitiveFailed('OUTREACH_SENSITIVE_SWEEP_FAILED')
    return 0
  }
}

/**
 * Rewrites a registration's results kept here to name the case Health ID made for it, merged into one kept for that
 * case already (the newer save's tests win; what Health ID holds is read before the merged body is sent, each test with
 * what was on screen when it was typed). Throws when the store can't be written.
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
      if (!onCase) {
        // Said to have lost its registration by a page that didn't know it was sent: it has its case now.
        onCase = entry.refusal === SENSITIVE_ORPHANED ? standing({ ...entry, target: { caseId }, baseVersion: 'unknown' }, entry.stopped ?? {}) : { ...entry, target: { caseId } }
        continue
      }
      const [newer, older] = entry.keptAt > onCase.keptAt ? [entry, onCase] : [onCase, entry]
      // The newer save's, but for what was only added to a result: a result typed is never lost to it, and has it too where it is the same one.
      const adds = (one: PendingSensitiveTests, code: string) => Boolean(one.nameOnly?.some(test => test === code))
      const codes = new Set<string>(newer.tests.map(({ test }) => test).filter(code => !adds(newer, code) || adds(older, code) || !older.tests.some(({ test }) => test === code)))
      const olds = new Set<string>(older.tests.map(({ test }) => test).filter(code => !codes.has(code)))
      const both = <T,>(of: (one: PendingSensitiveTests) => Readonly<Partial<Record<string, T>>> | null | undefined) => Object.fromEntries([[older, olds], [newer, codes]].flatMap(([one, its]) =>
        Object.entries(of(one as PendingSensitiveTests) ?? {}).filter(([code]) => (its as ReadonlySet<string>).has(code)))) as Record<string, T>
      const nameOnly = [...olds].filter(code => adds(older, code)).concat([...codes].filter(code => adds(newer, code))) as OutreachSensitiveTestCode[]
      const { nameOnly: _names, ...joined } = rebodied({ ...onCase, base: both(one => one.base) }, [...older.tests.filter(({ test }) => olds.has(test)).map(row => { const more = newer.tests.find(({ test }) => test === row.test); return (more && withTheirs(row, more, null)) ?? row }), ...newer.tests.filter(({ test }) => codes.has(test))], both(stopsOf))
      onCase = {
        ...joined, ...(nameOnly.length ? { nameOnly } : {}),
        keptAt: newer.keptAt, savedAt: onCase.savedAt > entry.savedAt ? onCase.savedAt : entry.savedAt, since: both(sinceOf),
      }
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
  return `Sensitive results not sent: ${count} (${whyNotSent(entry)})`
}
/** Why results kept here aren't sent, and what to do where something can be done: their registration may be gone, or its details deleted. */
function whyNotSent({ state, refusal }: Pick<PendingSensitiveTests, 'state' | 'refusal'>): string {
  if (state === 'refused' && refusal === SENSITIVE_ORPHANED) return 'the registration they belong to is no longer on this device'
  if (state === 'refused' && refusal === SENSITIVE_REDACTED) return 'this person’s details were deleted'
  return 'open this person’s registration with signal to check them'
}

/**
 * The same, said beside a person's name (their card, a registration waiting on this device): never a count or the word
 * "sensitive" (the clinical lead's final check of #399: a count beside a name says they had an HIV or pregnancy test).
 */
export function moreResultsText(entry: Pick<PendingSensitiveTests, 'state' | 'refusal' | 'stopped'>): string {
  if (entry.state === 'waiting' && !entry.stopped) return 'More results waiting to send'
  return `More results not sent (${whyNotSent(entry)})`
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
 * A result Health ID holds as only what a save carries: never who recorded it or its version, neither of which is kept on
 * the device.
 */
export function sensitiveInputOf(row: OutreachSensitiveTestInput): OutreachSensitiveTestInput {
  const {
    test, result, consented, consentMethod, guardianName, hivPretestCounselled, repeatedAfterInvalid, resultGivenInPerson, posttestCounselled, referredTo,
    testerName, counsellorName, testerTrained, consentNoticeVersion,
  } = row
  return {
    test, result, consented, consentMethod, guardianName, hivPretestCounselled, repeatedAfterInvalid, resultGivenInPerson, posttestCounselled, referredTo,
    testerName, counsellorName, ...(testerTrained === undefined ? {} : { testerTrained }), consentNoticeVersion,
  }
}
/** The results Health ID holds, as it answered (a set with none of them for anything else). */
export function heldRows(held: OutreachSensitiveTests | null | undefined): readonly OutreachSensitiveTest[] {
  return (Array.isArray(held?.tests) ? held.tests : []).filter(Boolean)
}
/** The held result of one test, or undefined. */
export function heldRow(held: OutreachSensitiveTests | null | undefined, code: OutreachSensitiveTestCode): OutreachSensitiveTest | undefined {
  return heldRows(held).find(row => row.test === code)
}
/** Whether Health ID holds every one of these results already. */
export function heldHasAll(held: OutreachSensitiveTests | null, tests: readonly OutreachSensitiveTestInput[]): boolean {
  return tests.every(test => sameTestResult(heldRow(held, test.test), test))
}

/** Whether two results of one test have the same agreement. */
export function sameAgreement(a: Partial<OutreachSensitiveTestInput>, b: Partial<OutreachSensitiveTestInput>): boolean {
  return (['consented', 'consentMethod', 'guardianName'] as const).every(key => plain(a, key) === plain(b, key))
}
/**
 * A result with who tested, counselled and agreed as the same result has them at Health ID (`theirs`), wherever this one
 * says nothing, or only carries what it was typed on (`seen`): a field left empty never wipes what was recorded before, and
 * a follow-up never puts an old name back over one corrected since. What was typed here stays, and what this phone itself put
 * there with no answer (`sent`) and was taken off since stays off.
 */
function withTheirNames(test: OutreachSensitiveTestInput, theirs: OutreachSensitiveTestInput, seen?: OutreachSensitiveTestInput | null, sent: readonly SentAs[] = []): OutreachSensitiveTestInput {
  const on = seen?.result === test.result ? seen : undefined
  const put = (same: (row: OutreachSensitiveTestInput) => boolean) => !(on && same(on)) && sent.some(one => same(one.row) && !(one.on && same(one.on)))
  const name = (key: 'testerName' | 'counsellorName') => (theirs[key] && (!test[key] || test[key] === on?.[key]) && !put(row => row[key] === theirs[key]) ? theirs[key] : test[key] || null)
  const [testerName, counsellorName] = [name('testerName'), name('counsellorName')]
  const agreed = theirs.consented === true && (test.consented !== true || Boolean(on && sameAgreement(test, on))) && !sameAgreement(test, theirs)
    && !put(row => row.consented === true && sameAgreement(row, theirs))
  const guardianName = !agreed && test.consentMethod === 'guardian' && theirs.consentMethod === 'guardian' && !test.guardianName
    && !put(row => row.guardianName === theirs.guardianName) ? theirs.guardianName : null
  const tester = testerName !== (test.testerName || null)
  if (!tester && counsellorName === (test.counsellorName || null) && !agreed && !guardianName) return test
  const { testerTrained, ...rest } = test
  return {
    ...rest, testerName, counsellorName,
    ...((tester ? theirs.testerTrained : testerTrained) ? { testerTrained: true } : {}),
    ...(guardianName ? { guardianName } : {}),
    ...(agreed ? { consented: true, consentMethod: theirs.consentMethod, guardianName: theirs.guardianName, consentNoticeVersion: theirs.consentNoticeVersion } : {}),
  }
}

const TICKS = ['hivPretestCounselled', 'repeatedAfterInvalid', 'resultGivenInPerson', 'posttestCounselled'] as const
/** The longest "Referred to" Outreach takes. */
const REFERRED_MAX = 200
/** The places a referral names, each once: two people's are joined with "; ". One is never taken for part of another's name. */
const places = (referredTo: string | null | undefined) => [...new Set((referredTo ?? '').split(';').map(place => place.trim()).filter(Boolean))]
const names = (all: readonly string[], some: readonly string[]) => some.every(place => all.includes(place))
/**
 * One result that two people recorded (`theirs`, as Health ID holds it), as both have it: who tested, counselled and agreed
 * (withTheirNames), and the follow-up. What either ticked or typed since it was read (`seen`) stays; two different referrals
 * are both kept, and a place either took off stays off. `sent`: this one as this phone sent it with no answer: what it added then and doesn't say now was taken off
 * here, and is never read as theirs. Null where they are two different results, or both referrals together are too long to
 * keep.
 */
export function withTheirs(test: OutreachSensitiveTestInput, theirs: OutreachSensitiveTestInput, seen?: OutreachSensitiveTestInput | null,
  sent: readonly SentAs[] = []): OutreachSensitiveTestInput | null {
  if (theirs.result !== test.result) return null
  const on = seen?.result === test.result ? seen : undefined
  const ticks = Object.fromEntries(TICKS.flatMap(key => {
    const [mine, held] = [test[key] === true, theirs[key] === true]
    const both = held && !mine && sent.some(one => one.row[key] === true && one.on?.[key] !== true) ? false : on ? (mine !== (on[key] === true) ? mine : held) : mine || held
    return both === mine ? [] : [[key, both] as const]
  }))
  const [mine, was] = [test.referredTo || '', on?.referredTo || '']
  // As sent before, alone or joined to theirs: only theirs is left of it. The longest first, which can have a shorter one in it.
  const held = [...sent].sort((a, b) => places(b.row.referredTo).length - places(a.row.referredTo).length).reduce((there, { row, on: added, as: went }) => {
    const [put, before, now] = [row.referredTo || '', places(added ? added.referredTo : was), places(there)]
    // One someone else had taken off by then never went.
    const its = places(put).filter(place => !went || places(went.referredTo).includes(place))
    if (!put || put === mine || put === was || names(before, its) || !names(now, its)) return there
    return now.filter(place => !its.includes(place) || before.includes(place)).join('; ')
  }, theirs.referredTo || '')
  const [typed, theirsNow, before] = [places(mine), places(held), places(was)]
  // One this phone's own save had left out isn't one they took off.
  const leftOut = (place: string) => sent.some(({ row }) => !places(row.referredTo).includes(place))
  const [here, there] = [typed.filter(place => !before.includes(place) || theirsNow.includes(place) || leftOut(place)), theirsNow.filter(place => !before.includes(place) || typed.includes(place))]
  const both = [...there, ...here.filter(place => !there.includes(place))]
  const as = (one: readonly string[]) => one.length === both.length && names(one, both)
  const referredTo = mine === held || (on && held === was) ? mine : as(theirsNow) ? held : as(typed) ? mine : both.join('; ')
  if (referredTo.length > REFERRED_MAX) return null
  const named = withTheirNames(test, theirs, seen, sent)
  return Object.keys(ticks).length || referredTo !== mine ? { ...named, ...ticks, ...(referredTo === mine ? {} : { referredTo: referredTo || null }) } : named
}

const DETAILS = ['hivPretestCounselled', 'repeatedAfterInvalid', 'testerName', 'testerTrained'] as const
/**
 * The same result as Health ID holds it (`theirs`), with only what may still be added once the campaign has ended (contract
 * 48.9): who tested and who agreed stay as they are saved, while the counselling, the referral and whatever was left empty
 * go with it. Null where it is another result, or nothing of it is left to add.
 */
function addedTo(test: OutreachSensitiveTestInput, theirs: OutreachSensitiveTestInput): OutreachSensitiveTestInput | null {
  if (test.result !== theirs.result) return null
  const agreed = theirs.consented === true ? theirs : test
  const next: OutreachSensitiveTestInput = {
    ...sensitiveInputOf(test), ...Object.fromEntries(DETAILS.map(key => [key, theirs[key] || test[key] || theirs[key]])),
    consented: agreed.consented, consentMethod: agreed.consentMethod, guardianName: agreed.guardianName, consentNoticeVersion: agreed.consentNoticeVersion,
    resultGivenInPerson: test.resultGivenInPerson || theirs.resultGivenInPerson, posttestCounselled: test.posttestCounselled || theirs.posttestCounselled,
    referredTo: test.referredTo || theirs.referredTo, counsellorName: test.counsellorName || theirs.counsellorName,
  }
  return sameTestResult(next, theirs) ? null : next
}
/** What of a result typed here Health ID doesn't hold, where it holds the same one (`held`): only what was refused in it. */
export function refusedIn(test: OutreachSensitiveTestInput, held: OutreachSensitiveTestInput | null | undefined): OutreachSensitiveTestInput {
  if (held?.result !== test.result) return test
  const next: Record<string, unknown> = { ...test }
  for (const key of ['hivPretestCounselled', 'repeatedAfterInvalid', 'resultGivenInPerson', 'posttestCounselled'] as const) if (test[key] && held[key]) next[key] = false
  for (const key of ['referredTo', 'testerName', 'counsellorName'] as const) if (test[key] === held[key]) next[key] = null
  if (sameAgreement(test, held)) Object.assign(next, { consented: false, consentMethod: null, guardianName: null })
  return next as unknown as OutreachSensitiveTestInput
}

/**
 * How a result to send stands against what Health ID holds for its test now (`now`): 'there' already; 'free' to go; or
 * 'theirs': someone else recorded another result that nobody here has seen. Free where Health ID holds what was on screen
 * when this one was typed (`seen`; null: nothing), a result of this device's own (`own`), or the same result, whoever
 * recorded it: it then goes with their follow-up and names in it (withTheirs; the owner's decision of 17 Dec 2026: only a
 * true conflict needs checking). The one rule for the page and the phone: the page then sends its own over theirs and says
 * so; the phone stops the test.
 */
export function judgeResult(now: OutreachSensitiveTestInput | undefined, mine: OutreachSensitiveTestInput, seen: OutreachSensitiveTestInput | null | undefined,
  own: readonly OutreachSensitiveTestInput[] = [], sent: readonly SentAs[] = []): 'there' | 'free' | 'theirs' {
  if (!now) return seen ? 'theirs' : 'free'
  if (sameTestResult(now, mine)) return 'there'
  if ((seen && sameTestResult(now, seen)) || own.some(row => row.test === mine.test && sameTestResult(now, row))) return 'free'
  const both = withTheirs(mine, now, seen, sent)
  return !both ? 'theirs' : sameTestResult(now, both) ? 'there' : 'free'
}
/**
 * Those of this device's results that what Health ID holds can be: none, where nothing was held when they were typed and
 * someone else first recorded what is held now. It can say the very same as a slip made here, and is theirs all the same.
 */
function ownAmong(own: readonly OutreachSensitiveTestInput[], now: OutreachSensitiveTest | undefined, seen: OutreachSensitiveTestInput | null | undefined,
  membershipId: string | undefined): readonly OutreachSensitiveTestInput[] {
  // Its first version still: nothing of this device's was ever saved over it.
  return (!seen || now?.version === 1) && membershipId && now?.recordedByMembershipId && now.recordedByMembershipId !== membershipId ? [] : own
}
/**
 * This result (`test`) as this device sent it with no answer, where that can be part of what Health ID holds (`now`): sent on
 * top of what someone else had there, or, as ownAmong, on nothing.
 */
function sentOf(entry: Pick<PendingSensitiveTests, 'sentAs' | 'previous' | 'membershipId'>, test: OutreachSensitiveTestInput, now: OutreachSensitiveTest | undefined,
  seen: OutreachSensitiveTestInput | null | undefined): readonly SentAs[] {
  const all = entry.sentAs ?? []
  const alone = [...all.filter(one => !one.on).map(({ row }) => row), ...(entry.previous?.tests ?? []).filter(row => !all.some(one => one.on && sameTestResult(one.row, row)))]
  return [...all.filter(one => one.on), ...ownAmong(alone, now, seen, entry.membershipId).map((row): SentAs => ({ row }))]
    .filter(({ row }) => row.test === test.test && row.result === test.result)
}
/** Whether this same person recorded what Health ID holds, and nobody has changed it since (its first version still). */
export function ownRecorded(now: OutreachSensitiveTest | undefined, membershipId: string | undefined): boolean {
  return Boolean(now && membershipId) && now?.version === 1 && now.recordedByMembershipId === membershipId
}
const NO_RESULT: ReadonlySet<string> = new Set(['invalid', 'not_done'])
/**
 * What Health ID holds, where this one is that test done again: this same person recorded it as Invalid or Not done before
 * this one was typed (`typed`: when), with nothing on screen, and nobody has changed it since. Any other result of theirs
 * nobody has seen beside this one: it is checked first.
 */
function doneAgain(now: OutreachSensitiveTest | undefined, seen: OutreachSensitiveTestInput | null | undefined, membershipId: string | undefined, typed: string): readonly OutreachSensitiveTestInput[] {
  return now && seen === undefined && NO_RESULT.has(now.result) && ownRecorded(now, membershipId) && Date.parse(now.recordedAt ?? '') < Date.parse(typed) ? [now] : []
}
/** The tests, of those kept, that someone else recorded otherwise (judgeResult's 'theirs'). Each test is its own row, so any other can go. */
export function clashingTests(held: OutreachSensitiveTests | null, entry: Omit<Dated, 'entryId'> & Pick<PendingSensitiveTests, 'tests' | 'base' | 'previous' | 'own' | 'sentAs' | 'membershipId' | 'nameOnly'>): OutreachSensitiveTestCode[] {
  const own = [...(entry.own ?? []), ...(entry.previous?.tests ?? [])]
  return entry.tests.filter(test => {
    if (entry.nameOnly?.includes(test.test)) return false
    const [now, seen] = [heldRow(held, test.test), entry.base?.[test.test]]
    return judgeResult(now, test, seen, [...ownAmong(own, now, seen, entry.membershipId), ...doneAgain(now, seen, entry.membershipId, typedAt(entry, test.test))], sentOf(entry, test, now, seen)) === 'theirs'
  }).map(({ test }) => test)
}

/** Someone else saved since these were typed: 409 a first save, 412 a newer version, 428 none read, the key used. */
export const SENSITIVE_CLASH_CODES: ReadonlySet<string> = new Set(['OUTREACH_SENSITIVE_TESTS_EXIST', 'VERSION_CONFLICT', 'IF_MATCH_REQUIRED', 'IDEMPOTENCY_CONFLICT'])
/** The 404 codes that mean Outreach does not serve the route yet. */
export const SENSITIVE_ROUTE_NOT_SERVED: ReadonlySet<string> = new Set(['NOT_FOUND', 'API_ROUTE_NOT_FOUND'])

export const SENSITIVE_INVALID = 'Health ID couldn’t accept these results. Check them and try again.'
export const SENSITIVE_NOT_ALLOWED = 'Health ID didn’t let you record these results. Ask your clinical lead.'
export const SENSITIVE_REDACTED = 'This person’s details were deleted, so results can’t be saved for them.'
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

/** The first test whose saved result the campaign's end keeps as it is (409 OUTREACH_CAMPAIGN_ENDED's `details.test`), or null. */
export function endedTest(caught: unknown): string | null {
  if (!isHidApiError(caught) || caught.code !== CAMPAIGN_ENDED_CODE) return null
  const details = caught.details && typeof caught.details === 'object' && !Array.isArray(caught.details) ? caught.details as Record<string, unknown> : {}
  return typeof details.test === 'string' ? details.test : null
}

/**
 * The one test a refusal is about, so the others can go without it: switched off here, a pregnancy test for someone
 * registered as male, or a saved result the campaign's end keeps.
 */
export function refusedTest(caught: unknown): string | null {
  if (endedTest(caught) !== null) return endedTest(caught)
  return isHidApiError(caught) && caught.code === 'OUTREACH_PREGNANCY_TEST_NOT_APPLICABLE' ? 'pregnancy' : testSwitchedOff(caught)
}

/** Health ID's refusal of results, in fixed words (never its own text, which could carry a value); null for any other answer. */
export function sensitiveRefusal(caught: unknown): string | null {
  if (!isHidApiError(caught)) return null
  switch (caught.code) {
    case 'OUTREACH_SENSITIVE_TEST_OFF': return SENSITIVE_TEST_OFF
    case 'OUTREACH_PREGNANCY_TEST_NOT_APPLICABLE': return SENSITIVE_PREGNANCY_NOT_APPLICABLE
    // Never a clash: sending it again, or reading and sending again, can't help.
    case CAMPAIGN_ENDED_CODE: return CAMPAIGN_ENDED_REFUSED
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

/** The same for results kept on this device, which always say why: the helper was not in the team then, or the general words. */
export function sensitiveRefusalKept(caught: unknown): string {
  return sensitiveRefusal(caught) ?? refusedNotInTeam(caught, 'results') ?? SENSITIVE_INVALID
}

/** What sending one registration's results came to. */
export type SensitiveOutcome =
  /** `over`: the page's own, now in place of someone else's different result; `left`: put back here, but someone else's newer result stays. */
  | { readonly kind: 'sent'; readonly saved: OutreachSensitiveTests | null; readonly over?: readonly OutreachSensitiveTestCode[]; readonly left?: readonly OutreachSensitiveTestCode[]
    /** Nothing went: all of it only added to results someone else has recorded otherwise since. */
    readonly none?: true }
  | { readonly kind: 'clash' }
  | { readonly kind: 'refused'; readonly refusal: string }
  /**
   * `crowded`: other people's saves came first each time, none of them of these tests. `paused`: the outreach group is paused.
   */
  | { readonly kind: 'waiting'; readonly crowded?: true; readonly paused?: true }

/** How the page sends its own save (sensitiveSave.ts); the phone's queue passes none of it. */
export interface SensitiveDelivery {
  /** The tests just typed on the page: they go over someone else's different result, which is said (the owner's decision of 17 Dec 2026). */
  readonly insist?: Codes
  /** Whether the page gave them up since: from then on they are judged as the phone's own sending judges them, and go over nobody's. */
  readonly givenUp?: () => boolean
  /**
   * Saved on the page: what was sent before with no answer is looked for first. Someone else may have changed it since,
   * and its key would only be answered as it was then.
   */
  readonly look?: boolean
  /** Hears what Health ID holds, each time it is read. */
  readonly onRead?: (held: OutreachSensitiveTests | null) => void
  /** Hears Health ID's refusal, which names a test or a field. */
  readonly onRefused?: (caught: unknown) => void
  /** Hears the tests that were only to be added to (`nameOnly`), and weren't: someone else has recorded another result since. */
  readonly onPassed?: (tests: readonly OutreachSensitiveTestCode[]) => void
}
/** How many times results are put on top of someone else's save and sent again, before they are left for the next send. */
const ROUNDS = 2

async function readHeld(facilityId: string, caseId: string): Promise<OutreachSensitiveTests | null> {
  return (await staffApi.outreachSensitiveTests(facilityId, caseId))?.sensitiveTests ?? null
}

/** What is left of an entry once it was sent: its stopped tests, which weren't. */
function leftOf(entry: PendingSensitiveTests): PendingSensitiveTests | null {
  const left = entry.tests.filter(({ test }) => stopOf(entry, test))
  if (left.length === 0) return null
  const { previous: _previous, own = [], ...rest } = entry
  return rebodied({ ...rest, own: own.filter(row => left.some(({ test }) => test === row.test)), attempted: false }, left, stopsOf(entry))
}

/**
 * Sent: taken off this device, but only while it still holds what was sent (saved again meanwhile, the newer stays, and is
 * judged before it is sent). A stopped test wasn't sent: it stays. Never throws: it was sent, whatever this phone's storage
 * does, so where that fails twice it is taken off with the next write that works (`landed`).
 */
async function settle(store: SensitiveStore, entry: PendingSensitiveTests): Promise<void> {
  const work = () => store.change(all => {
    const now = all.find(other => other.entryId === entry.entryId)
    if (!now || now.idempotencyKey !== entry.idempotencyKey) return { result: undefined }
    noteWent(now, toSend(now).map(({ test }) => test))
    const left = leftOf(now)
    return left ? { put: [left], result: undefined } : { remove: [now.entryId], result: undefined }
  })
  await work().catch(work).catch(() => {
    noteWent(entry, toSend(entry).map(({ test }) => test))
    land(entry.idempotencyKey, leftOf(entry))
  })
}

/**
 * Sends one registration's results, held under its claim (offlineQueue.ts and sensitiveSave.ts claim it). Each is judged
 * against what Health ID holds (judgeResult) before it can go over anything: at once where these were typed on the very
 * version it holds, else once that is read. One it holds already goes no more; one someone else recorded otherwise is
 * stopped, or goes on top where the page insists; one put back goes only over this device's own; and one Health ID
 * refuses by name (switched off here) is stopped: each time the others go without it. Someone else's save first (409,
 * 412, 428, the key used) is read and judged again, ROUNDS times. A refusal of them all is kept, in fixed words. Throws
 * what the round's rules judge (no connection, a sign-in needed, Health ID unavailable) and anything else unexpected.
 */
export async function deliverSensitive(store: SensitiveStore, entry: PendingSensitiveTests, { insist = NONE, givenUp, look = false, onRead, onRefused, onPassed }: SensitiveDelivery = {}): Promise<SensitiveOutcome> {
  if (!('caseId' in entry.target)) return { kind: 'waiting' }
  const caseId = entry.target.caseId
  const { facilityId } = entry
  // The entry as last written here. Saved again from a page meanwhile (another key), it is left for the next send.
  let now = entry
  const write = async (change: (current: PendingSensitiveTests) => PendingSensitiveTests | null): Promise<boolean> => {
    const written = await store.change<PendingSensitiveTests | 'gone' | null>(all => {
      const current = all.find(other => other.entryId === now.entryId)
      if (!current || current.idempotencyKey !== now.idempotencyKey) return { result: null }
      const next = change(current)
      return next ? { put: [next], result: next } : { remove: [current.entryId], result: 'gone' }
    })
    if (written && written !== 'gone') now = written
    return written !== null
  }
  const stop = (codes: readonly string[], why: Stop) => write(current => rebodied(current, current.tests, { ...stopsOf(current), ...labelled(codes, why) }))
    .then(written => { sensitiveChanged(); return written })
  const left: OutreachSensitiveTestCode[] = []
  const passed: OutreachSensitiveTestCode[] = []
  // What goes for a result where Health ID's names are part of it: never kept, so never taken for typed here.
  const named = new Map<string, OutreachSensitiveTestInput>()
  // The same result as someone else has it at Health ID, which this one goes on top of.
  const onto = new Map<string, OutreachSensitiveTestInput>()
  // Sent over someone else's before this, with no answer: it may have landed. One added here goes only once this lands.
  const maybeOver = new Set<string>(entry.over ?? [])
  const sent = (saved: OutreachSensitiveTests | null, over: readonly OutreachSensitiveTestCode[]): SensitiveOutcome => ({
    kind: 'sent', saved, ...(over.length ? { over } : {}), ...(left.length ? { left } : {}), ...(passed.length === toSend(entry).length && passed.length ? { none: true as const } : {}),
  })

  /** Judges each result against what Health ID holds now: true when any is still to be sent, else what it all came to. */
  const judge = async (held: OutreachSensitiveTests | null): Promise<true | SensitiveOutcome> => {
    const own = ownRows(now)
    const undo = new Set(now.undo ?? [])
    const over = new Set(now.over ?? [])
    const stopped: Record<string, Stop> = { ...stopsOf(now) }
    let clashed = false
    named.clear()
    onto.clear()
    const tests = now.tests.flatMap(test => {
      const theirs = heldRow(held, test.test)
      if (stopped[test.test]) {
        // Stopped as someone else's, though they recorded this very result: it goes, with both follow-ups in it.
        if (stopped[test.test] !== 'clash' || !theirs || !withTheirs(test, theirs, now.base?.[test.test])) return [test]
        delete stopped[test.test]
      }
      const seen = now.base?.[test.test]
      const mineToo = ownAmong(own, theirs, seen, now.membershipId)
      const sentBefore = sentOf(now, test, theirs, seen)
      // This device's own, with nothing of anyone else's in it: a name or an agreement taken off since was a slip, and stays off.
      const slip = mineToo.some(row => row.test === test.test && sameTestResult(theirs, row)) && !sentBefore.some(one => one.on && sameTestResult(theirs, one.as ?? one.row))
      const both = theirs && !slip ? withTheirs(test, theirs, seen, sentBefore) : null
      const mine = both ?? test
      const stands = judgeResult(theirs, mine, seen, [...mineToo, ...doneAgain(theirs, seen, now.membershipId, typedAt(now, test.test))], sentBefore)
      // Theirs has become this same result, or what was seen, since it was last read: this one took nobody's place.
      if (stands !== 'theirs' && !maybeOver.has(test.test)) over.delete(test.test)
      if (stands === 'there') return []
      // Put back as it was: only what this device changed is, never someone else's newer result.
      if (undo.has(test.test) && !slip && !both) { left.push(test.test); return [] }
      // Only something added to a result was to go (who tested, a tick, a referral), and that result is no longer there: nothing goes, and nothing is kept.
      if (stands === 'theirs' && now.nameOnly?.includes(test.test)) { over.delete(test.test); passed.push(test.test); return [] }
      if (stands === 'theirs' && insist.has(test.test) && !givenUp?.()) over.add(test.test)
      else if (stands === 'theirs') { stopped[test.test] = 'clash'; over.delete(test.test); clashed = true }
      if (mine !== test && !stopped[test.test]) named.set(test.test, mine)
      if (both && theirs) onto.set(test.test, sensitiveInputOf(theirs))
      return [test]
    })
    const next = tests.length ? rebodied({ ...now, over: [...over] }, tests, stopped) : null
    const freed = Object.keys(stopped).length < Object.keys(stopsOf(now)).length
    noteWent(now, now.tests.filter(({ test }) => !tests.some(row => row.test === test) && !passed.includes(test)).map(({ test }) => test))
    if (passed.length) onPassed?.(passed)
    const same = !clashed && !freed && tests.length === now.tests.length && tests.every((test, index) => test === now.tests[index])
    const going = next !== null && toSend(next).length > 0
    const done = [...over]
    // Health ID holds them all.
    if (next === null) {
      const off = () => write(() => null)
      const there = await off().catch(off).catch(() => {
        land(now.idempotencyKey, null)
        return true
      })
      return there ? sent(held, done) : { kind: 'waiting' }
    }
    // The same results as before keep their key: sent already with no answer, they are saved once.
    const rest = () => write(({ over: _over, ...current }) => (same ? { ...current, baseVersion: 'unknown', ...(over.size ? { over: [...over] } : {}) } : next))
    // Nothing left to send: what Health ID holds never waits, though this phone's storage can't be written.
    const kept = going ? await rest() : await rest().catch(rest).catch(() => { land(now.idempotencyKey, next); return true })
    if (!kept) return { kind: 'waiting' }
    if (clashed) sensitiveChanged()
    if (going) return true
    return clashed || toSend(entry).length === 0 ? { kind: 'clash' } : sent(held, done)
  }
  /** Sends what is still to be sent on this version, without any test Health ID refuses by name. */
  const sendOn = async (on: number | null, fresh: boolean): Promise<SensitiveOutcome> => {
    // The very result saved, by another tester or agreement, once the campaign has ended: only what it adds goes.
    const adding = new Map<string, OutreachSensitiveTestInput>()
    /** Those, as Health ID holds them (`held`), stay here with only what was refused in them, and why. */
    const keepRefused = (held: ReadonlyMap<string, OutreachSensitiveTestInput>) => write(current => rebodied(current, current.tests.map(row => refusedIn(row, held.get(row.test))),
      { ...stopsOf(current), ...labelled([...held.keys()], { refusal: CAMPAIGN_ENDED_REFUSED }) })).then(written => { sensitiveChanged(); return written })
    let again = fresh
    for (;;) {
      // On another version than this key was sent on, it goes with a new one (the read showed that it never landed).
      const written = await write(current => ({
        ...current, idempotencyKey: again || (current.attempted && on !== sentVersion(current)) ? crypto.randomUUID() : current.idempotencyKey, attempted: true, sentOn: on,
        // Not the body kept here: what Health ID holds is read before it is sent again.
        ...(adding.size ? { baseVersion: 'unknown' as const } : {}),
        ...(named.size ? { own: distinct([...(current.own ?? []), ...named.values()]) } : {}),
        sentAs: sentAlso(current.sentAs ?? [], toSend(current).map(row => ({ row, ...(onto.has(row.test) ? { on: onto.get(row.test)! } : {}), ...(named.has(row.test) ? { as: named.get(row.test)! } : {}) }))),
      }))
      if (!written) return { kind: 'waiting' }
      again = false
      const sending = toSend(now).map(row => adding.get(row.test) ?? named.get(row.test) ?? row)
      try {
        tellOfSave(caseId)
        const answer = await staffApi.saveOutreachSensitiveTests(facilityId, caseId, sending, { idempotencyKey: now.idempotencyKey, version: on })
        const over = now.over ?? []
        if (adding.size && !await keepRefused(adding)) return { kind: 'waiting' }
        await settle(store, now)
        return sent(answer?.sensitiveTests ?? null, over)
      } catch (caught) {
        const off = refusedTest(caught)
        if (off !== null && endedTest(caught) === off && !adding.has(off)) {
          const mine = sending.find(({ test }) => test === off)
          const held = await readHeld(facilityId, caseId)
          onRead?.(held)
          const theirs = heldRow(held, off as OutreachSensitiveTestCode)
          if (mine && theirs?.result === mine.result) {
            onRefused?.(caught)
            const more = addedTo(mine, theirs)
            if (more) { adding.set(off, more); again = true; continue }
            if (!await keepRefused(new Map([[off, theirs]]))) return { kind: 'waiting' }
            if (toSend(now).length) continue
            return { kind: 'refused', refusal: CAMPAIGN_ENDED_REFUSED }
          }
        }
        if (off === null || sending.length < 2 || !sending.some(({ test }) => test === off)) throw caught
        onRefused?.(caught)
        if (!await stop([off], { refusal: sensitiveRefusal(caught) ?? SENSITIVE_INVALID })) return { kind: 'waiting' }
      }
    }
  }
  try {
    // A follow-up kept by an earlier version of the site, without the names of the very result it was typed on: they are never wiped.
    const whole = now.tests.map(test => { const seen = now.base?.[test.test]; return seen && !stopOf(now, test.test) && seen.result === test.result ? withTheirNames(test, seen) : test })
    if (whole.some((test, index) => test !== now.tests[index]) && !await write(current => rebodied(current, whole, stopsOf(current)))) return { kind: 'waiting' }
    // On a version at once only where this version of the site wrote it for this very body; for a first save Health ID itself
    // checks that nothing is held. With every one of them stopped, only whether it holds them by now is looked at.
    const straight = now.baseVersion === null || (now.straight?.key === now.idempotencyKey && now.straight.version === now.baseVersion)
    let read = now.previous !== undefined || !straight || (look && now.attempted) || toSend(now).length === 0
    for (let round = 0; ; round += 1) {
      let on = now.baseVersion === 'unknown' ? null : now.baseVersion
      if (read) {
        const held = await readHeld(facilityId, caseId)
        onRead?.(held)
        const judged = await judge(held)
        if (judged !== true) return judged
        on = held?.version ?? null
      }
      try {
        return await sendOn(on, round > 0)
      } catch (caught) {
        if (!(isHidApiError(caught) && SENSITIVE_CLASH_CODES.has(caught.code))) throw caught
        // Someone else's save first, each time: still waiting, never said to be someone else's result.
        if (round >= ROUNDS) return { kind: 'waiting', crowded: true }
        read = true
      }
    }
  } catch (caught) {
    // Outreach does not serve sensitive tests (yet): they wait.
    if (isHidApiError(caught) && caught.status === 404 && SENSITIVE_ROUTE_NOT_SERVED.has(caught.code)) return { kind: 'waiting' }
    // Health ID has paused the outreach group: nothing is wrong with the results, so they wait until it is open again.
    if (isHidApiError(caught) && caught.status === 423) return { kind: 'waiting', paused: true }
    const refusal = sensitiveRefusal(caught)
    if (!refusal) throw caught
    onRefused?.(caught)
    const off = refusedTest(caught)
    const all = toSend(now).map(({ test }) => test)
    await stop(all.some(test => test === off) ? [off!] : all, { refusal })
    return { kind: 'refused', refusal }
  }
}

/** Health ID's answer that is none of those expected: what was to be sent is kept as refused, in fixed words (sensitiveRefusalKept). */
export function refuseSensitive(store: SensitiveStore, entry: PendingSensitiveTests, refusal: string): Promise<void> {
  return store.change(all => {
    const now = all.find(other => other.entryId === entry.entryId)
    // Saved again from a page meanwhile: the newer was never refused.
    if (!now || now.keptAt !== entry.keptAt || toSend(now).length === 0) return { result: undefined }
    return { put: [standing(now, { ...stopsOf(now), ...labelled(toSend(now).map(({ test }) => test), { refusal }) })], result: undefined }
  }).catch(() => sensitiveFailed('OUTREACH_SENSITIVE_READ_FAILED'))
}

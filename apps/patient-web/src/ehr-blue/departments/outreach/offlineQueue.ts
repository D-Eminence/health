import { useCallback, useEffect, useRef, useState } from 'react'
import { isHidApiError, isStoppedRequest } from '@hid/http'
import { reportHandled } from '@hid/observability'
import { staffApi, type OutreachCase, type OutreachCaseInput, type OutreachScreening, type OutreachScreeningInput } from '../../../staff/api'
import { outreachProblemText, refusedNotInTeam } from '../../../outreachProblems'
import { outreachAccessEnded } from '../../../staff/outreachAccess'
import {
  allowedOnceEnded, CAMPAIGN_ENDED_CODE, CAMPAIGN_ENDED_REFUSED, CHECKS_ORPHANED, fieldNamedIn, followUpAmong, formFromKept, formOfInput, keptForm, knownBefore, medicinesBothChanged, mergeOnto, notHeldOf, outOfRangeText, readingsNotSaved, rebaseInput, sameInput, screeningInputOf, SCREENING_INCOMPLETE, SCREENING_INVALID, SCREENING_NOT_ALLOWED, SENSITIVE_TEST_OFF, toldTogether,
  SCREENING_NOT_FOUND, SCREENING_OUT_OF_RANGE, SCREENING_REDACTED, wholeForm, type KeptScreeningForm, type NotTaken, type SentChecks, type TypedChecks,
} from './screening'
import { accessEndedFor, accessEndedLongAgo, accessSurelyEnded, claimStorageLock, clearedFor, CLOCK_SLACK_MS, clockKnownWrong, clockRight, clockWasBehind, dateKept, firstLookAt, forgetAccessEnded, forgetCleared, healthIdTime, keepAccessEndedOnly, KEPT_FOR_MS, noteAccessEnded, noteCleared, noteClock, onForgetOutreachTab, type ClearedCounts, waitedAtHealthId } from './tabMemory'
import { holdDatabase, kept, request, type WithinStore } from './offlineDb'
import { campaignHasEnded, knownEndedCampaign, noteServerTimes } from './outreachServed'
import { caseMadeFor, forgetSentRegistrations, noteRegistrationSent } from './sentRegistrations'
import {
  attachSensitive, clearLanded, deliverSensitive, listSensitiveOrNone, onSensitiveChange, outreachSensitiveStore, purgeSensitive, refuseSensitive, removeSensitiveEntriesFor,
  sensitiveChanged, sensitiveFailed, sensitiveRefusalKept, SENSITIVE_DATABASE, sensitiveSweepStore, settleSensitiveRegistrations, stopOf, typedAt, type PendingSensitiveTests, type SensitiveOutcome, type SensitiveStore,
} from './sensitiveQueue'

/**
 * A failure of this device's queue, reported by a fixed code and nothing else (never an entry, a name or an id): the
 * queue keeps going as before (a registration stays in memory, a sweep tries again later), but nobody hears of it
 * otherwise. `OUTREACH_QUEUE_STORE_UNAVAILABLE` (IndexedDB could not be opened: registrations are kept in memory only, and
 * a reload loses them; at most once per page load, as private browsing meets it on every open),
 * `OUTREACH_QUEUE_READ_FAILED`, `OUTREACH_QUEUE_REMOVE_FAILED` (an entry, maybe one past its 14 days, stays on the device)
 * and `OUTREACH_QUEUE_SWEEP_FAILED`.
 */
function queueFailed(code: 'OUTREACH_QUEUE_STORE_UNAVAILABLE' | 'OUTREACH_QUEUE_READ_FAILED' | 'OUTREACH_QUEUE_REMOVE_FAILED'
  | 'OUTREACH_QUEUE_SWEEP_FAILED'): void {
  reportHandled(code, undefined, code === 'OUTREACH_QUEUE_STORE_UNAVAILABLE' ? { oncePerPageLoad: true } : undefined)
}

/** An entry's removal, reported when it fails; never throws. */
function removeQuietly(store: OutreachQueueStore, id: string): Promise<boolean> {
  return store.remove(id).then(() => true, () => { queueFailed('OUTREACH_QUEUE_REMOVE_FAILED'); return false })
}

/**
 * The queue's entries, or null (reported) when they cannot be read: never an empty list in its place, since health
 * checks are judged against it (a registration missing from a list that failed to load is not gone).
 */
function listOrNone(store: OutreachQueueStore): Promise<PendingRegistration[] | null> {
  return store.list().catch(() => {
    queueFailed('OUTREACH_QUEUE_READ_FAILED')
    return null
  })
}

/*
 * The offline queue for registrations at an outreach group (plan PR-5, the field critique), and at a hospital's outreach
 * team for a membership that may register people (owner, 14 Dec 2026: "outreach ... suppose to work 100% offline"; the
 * same rules, the hospital's own registration form): every new registration is
 * kept on this device, with its command, before it is first sent (OutreachNew.tsx), and goes as soon as Health ID takes
 * it; one that could not be sent (no network, a timeout, or Health ID briefly unavailable) stays, and is sent again when
 * the network comes back, or when the person asks. It survives a reload, even one made while it was being sent. Outreach is idempotent on the
 * command's localCommandId (also its Idempotency-Key), so sending the same entry twice makes one registration.
 *
 * What waits is sent again, oldest first: when the page opens, when the browser says it is back online, when the page is
 * shown again, after a registration Health ID took, and every 30 seconds while anything waits (a phone on weak signal
 * rarely says it went offline). No connection, a timeout, a send stopped as the session ended, or a sign-in needed stops
 * the round. A registration Health ID can't take just now (a server fault) waits and the next is tried, and it is tried
 * after the others next time, so it never holds them up; too many requests, or Health ID unavailable twice in a row,
 * stops the round, so a struggling Health ID is not sent every registration on the device every 30 seconds.
 *
 * Kept in IndexedDB, keyed by localCommandId, and only for the account and facility that saved it: another person signed
 * in on the same browser sees none of it. Nothing waits longer than 14 days: each time someone's session starts, whatever
 * page is open, the staff app first sends what of theirs is past its 14 days, then clears what Health ID still didn't take,
 * and anyone else's past theirs (sweepOutreachQueue). What is cleared is counted, and said to its owner the next time they
 * open Outreach here. Signing out asks first while
 * any of the account's entries wait or were refused (outreachEntriesLeftFor): "Send now" sends what waits
 * (sendWaitingOutreachEntriesFor), and "Sign out and delete them" deletes exactly the ones the question listed
 * (removeOutreachQueueEntries), never one saved after it was asked. A session that ends without a sign-out keeps them, so the person
 * can sign in again and send them, until the 14 days are up. A browser without IndexedDB (or one that refuses it) keeps
 * the queue in memory for this page only, and says so. Nothing about a person goes in localStorage, cookies or the
 * address: localStorage holds at most a short send lock with a random command id (claimSend), where the browser has
 * no Web Locks. IndexedDB is allowed in this one module only (eslint.config.js, docs/ARCHITECTURE.md).
 */

export interface PendingRegistration {
  /** The command's id, also its Idempotency-Key: the queue's key. */
  readonly localCommandId: string
  readonly temporaryPatientId: string
  readonly accountId: string
  readonly facilityId: string
  readonly input: OutreachCaseInput
  readonly savedAt: string
  /** 'waiting' to be sent; 'refused' when Health ID answered no, with what it said, for the person to correct or discard. */
  readonly state: 'waiting' | 'refused'
  readonly refusal?: string
}

/** Where the queue is kept. */
export interface OutreachQueueStore {
  /** Whether entries outlive a reload (IndexedDB), or only this page (memory). */
  readonly durable: boolean
  list(): Promise<PendingRegistration[]>
  put(entry: PendingRegistration): Promise<void>
  remove(localCommandId: string): Promise<void>
}

/** How long a registration may wait on a device before it is deleted unsent (docs/ARCHITECTURE.md). */
export const QUEUE_MAX_AGE_MS = KEPT_FOR_MS

/** How often what waits is sent again while the page is open and shown. */
export const QUEUE_RETRY_MS = 30_000

const DATABASE = 'hid-outreach-offline'
const STORE = 'pending-registrations'

/** A queue in memory, for a browser without IndexedDB, and for tests. */
export function memoryQueueStore(): OutreachQueueStore {
  const entries = new Map<string, PendingRegistration>()
  return {
    durable: false,
    list: async () => [...entries.values()],
    put: async entry => { entries.set(entry.localCommandId, entry) },
    remove: async id => { entries.delete(id) },
  }
}

/** What Outreach says of a group that is paused, as an earlier version of the site kept it for a registration it took for refused. */
const GROUP_PAUSED = 'This outreach group has been paused by Health ID. Contact Health ID support.'
/** Said to be refused by an earlier version of the site, only because the group was paused: it waits until that is over. */
function heldNotRefused<T extends { readonly state: string; readonly refusal?: string }>(entry: T, wrongly: boolean): T {
  if (entry.state !== 'refused' || !wrongly) return entry
  const { refusal: _refusal, ...rest } = entry
  return { ...rest, state: 'waiting' } as unknown as T
}
const registrationKept = (entry: PendingRegistration) => heldNotRefused(entry, entry.refusal === GROUP_PAUSED)

/**
 * The queue in IndexedDB, or null where the browser has none or refuses to open it. With `existingOnly`, null too where
 * this browser has never kept a queue: opening it then creates nothing (the sweep outside an outreach group).
 */
export async function indexedDbQueueStore(factory: IDBFactory | undefined = globalThis.indexedDB,
  { existingOnly = false }: { existingOnly?: boolean } = {}): Promise<OutreachQueueStore | null> {
  if (!factory) return null
  let within: WithinStore
  try {
    within = await holdDatabase(factory, DATABASE, STORE, 'localCommandId', existingOnly)
  } catch {
    // A sweep's open fails on purpose where no queue was ever kept; the page's own open failing leaves it in memory.
    if (!existingOnly) queueFailed('OUTREACH_QUEUE_STORE_UNAVAILABLE')
    return null
  }
  return {
    durable: true,
    list: async () => (await within('readonly', (_, store) => request(() => store.getAll() as IDBRequest<PendingRegistration[]>))).map(registrationKept),
    put: entry => within('readwrite', (transaction, store) => kept(transaction, () => store.put(entry))),
    remove: id => within('readwrite', (transaction, store) => kept(transaction, () => store.delete(id))),
  }
}

let shared: Promise<OutreachQueueStore> | null = null
/**
 * The page's queue: IndexedDB where the browser has it, else memory. Tests replace it with setOutreachQueueStore, which
 * also starts the health checks kept on this device afresh (setOutreachChecksStore sets those).
 */
export function outreachQueueStore(): Promise<OutreachQueueStore> {
  shared ??= indexedDbQueueStore().then(store => store ?? memoryQueueStore(), () => memoryQueueStore())
  return shared
}
export function setOutreachQueueStore(store: OutreachQueueStore | null) {
  shared = store ? Promise.resolve(store) : null
  sharedChecks = null
}

/*
 * Health checks kept on this device (owner, 14 Dec 2026: "outreach. suppose to work 100% offline"): at an outreach group
 * and at a hospital's outreach team, health checks saved with no signal, for a registration Health ID holds or one still waiting here, are kept until Health
 * ID takes them, under the same rules as the registrations: on this device only, for the account and facility that saved
 * them, at most 14 days from when they were first kept, deleted once sent and on sign-out, never in localStorage, and
 * nothing logged but fixed codes. One entry per registration: saving again replaces what it sends, with a new key.
 *
 * Kept in a database of their own (`hid-outreach-offline-checks`), not beside the registrations: a tab still running an
 * older build lists every entry of the registrations' store and would send health checks as a registration, and adding a
 * store there needs a new version, which an older tab holding the database open would block.
 */

/** A registration Health ID holds, or one still waiting on this device (sent first, then its health checks). */
export type HealthChecksTarget = { readonly caseId: string } | { readonly localCommandId: string; readonly temporaryPatientId: string }

export interface PendingHealthChecks {
  /** A random id: the entry's key, and the only id a lock name holds. */
  readonly entryId: string
  readonly accountId: string
  readonly facilityId: string
  readonly target: HealthChecksTarget
  /** The person's name, for the list on this device and the sign-out question. */
  readonly personName: string
  /** What this volunteer saved. Sent as it is, or put on top of what someone else saved meanwhile (deliverChecks): never kept so. */
  readonly input: OutreachScreeningInput
  readonly idempotencyKey: string
  /** The version these checks were typed on: null for a first save, 'unknown' when typed with no read (read before sending). */
  readonly baseVersion: number | null | 'unknown'
  /** What was read when they were typed (null when nothing was, or it couldn't be), for checking them against someone else's. */
  readonly base: OutreachScreeningInput | null
  /** What was typed, unfinished parts kept by a save anyway among it. */
  readonly form: KeptScreeningForm
  /** An earlier send of these checks whose answer never came: it may have been stored. */
  readonly previous?: { readonly input: OutreachScreeningInput; readonly idempotencyKey: string; readonly version: number | null }
  /** Every earlier save of theirs sent without an answer, as typed: Health ID may hold any of its values (knownBefore). */
  readonly sent?: readonly SentChecks[]
  /** Whether these were ever sent (they may have been stored). */
  readonly attempted: boolean
  /** Exactly what last went out, with its key: sent again first, as Health ID answers it as it did if it arrived. */
  readonly last?: { readonly input: OutreachScreeningInput; readonly idempotencyKey: string; readonly version: number | null }
  /** When first kept on this device: saving again never starts its 14 days again. */
  readonly savedAt: string
  /** When last saved on this device (absent on entries kept before it was added): which of two saves is newer. */
  readonly keptAt?: string
  /** 'clash': someone else saved first, so it is never sent by itself; 'refused': Health ID said no, with why (page text). */
  readonly state: 'waiting' | 'clash' | 'refused'
  readonly refusal?: string
  /** Health ID itself refused them. Left out by an earlier version of the site, which also said so when it hadn't (checksKept). */
  readonly judged?: true
  /** The campaign the person was registered in, and whether who kept these may correct saved results once it has ended (absent: not known). */
  readonly campaignId?: string
  readonly corrects?: boolean
  /** Refused before these were typed, as the campaign has ended: only to be told beside them, never sent. */
  readonly notTaken?: NotTaken
}
/** Refused, as the campaign has ended: only what was not taken is in it. */
export const refusedAsEnded = (entry: { readonly state?: string; readonly refusal?: string }): boolean => entry.state === 'refused' && entry.refusal === CAMPAIGN_ENDED_REFUSED
/** What of an entry is only to be told, as the campaign has ended. */
const toldIn = (entry: PendingHealthChecks | undefined): NotTaken | undefined => entry?.notTaken ?? (entry && refusedAsEnded(entry) ? { form: entry.form, base: entry.base } : undefined)
/**
 * Said to be refused by an earlier version of the site in its general words, or as the group's pause: it also said so when
 * this phone's storage failed, or Outreach was switched off for a time. They are sent once more; refused then, they stay so.
 */
const checksKept = (entry: PendingHealthChecks) => heldNotRefused(entry, !entry.judged && (entry.refusal === SCREENING_INVALID || entry.refusal === GROUP_PAUSED))

/** Where the health checks are kept. `change` reads every entry and writes what it answers, in one transaction. */
export interface HealthChecksStore {
  readonly durable: boolean
  list(): Promise<PendingHealthChecks[]>
  change<T>(update: (all: readonly PendingHealthChecks[]) => ChecksChange<T>): Promise<T>
}
export interface ChecksChange<T> {
  readonly put?: readonly PendingHealthChecks[]
  readonly remove?: readonly string[]
  readonly result: T
}

const CHECKS_DATABASE = 'hid-outreach-offline-checks'
const CHECKS_STORE = 'pending-health-checks'

/** The health checks' failures, by a fixed code only (as queueFailed). */
function checksFailed(code: 'OUTREACH_CHECKS_STORE_UNAVAILABLE' | 'OUTREACH_CHECKS_READ_FAILED' | 'OUTREACH_CHECKS_REMOVE_FAILED'
  | 'OUTREACH_CHECKS_SWEEP_FAILED'): void {
  reportHandled(code, undefined, code === 'OUTREACH_CHECKS_STORE_UNAVAILABLE' ? { oncePerPageLoad: true } : undefined)
}

/** The health checks kept, or none (reported) when they cannot be read. */
function listChecksOrNone(store: HealthChecksStore): Promise<PendingHealthChecks[]> {
  return store.list().catch(() => {
    checksFailed('OUTREACH_CHECKS_READ_FAILED')
    return [] as PendingHealthChecks[]
  })
}

/** Health checks kept in memory, for a browser without IndexedDB, and for tests. */
export function memoryChecksStore(): HealthChecksStore {
  const entries = new Map<string, PendingHealthChecks>()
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

/** The health checks in IndexedDB, or null (as indexedDbQueueStore). */
export async function indexedDbChecksStore(factory: IDBFactory | undefined = globalThis.indexedDB,
  { existingOnly = false }: { existingOnly?: boolean } = {}): Promise<HealthChecksStore | null> {
  if (!factory) return null
  let within: WithinStore
  try {
    within = await holdDatabase(factory, CHECKS_DATABASE, CHECKS_STORE, 'entryId', existingOnly)
  } catch {
    if (!existingOnly) checksFailed('OUTREACH_CHECKS_STORE_UNAVAILABLE')
    return null
  }
  return {
    durable: true,
    list: async () => (await within('readonly', (_, store) => request(() => store.getAll() as IDBRequest<PendingHealthChecks[]>))).map(checksKept),
    change: update => within('readwrite', (transaction, store) => new Promise((resolve, reject) => {
      let result: unknown
      const all = store.getAll() as IDBRequest<PendingHealthChecks[]>
      all.onsuccess = () => {
        try {
          const outcome = update(all.result.map(checksKept))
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
    })),
  }
}

let sharedChecks: Promise<HealthChecksStore> | null = null
/** The page's health checks: IndexedDB where the browser has it, else memory. Tests replace it with setOutreachChecksStore. */
export function outreachChecksStore(): Promise<HealthChecksStore> {
  sharedChecks ??= indexedDbChecksStore().then(store => store ?? memoryChecksStore(), () => memoryChecksStore())
  return sharedChecks
}
export function setOutreachChecksStore(store: HealthChecksStore | null) {
  sharedChecks = store ? Promise.resolve(store) : null
}
/** The health checks to sweep: the page's when open, else IndexedDB only where they were ever kept on this browser. */
function checksSweepStore(): Promise<HealthChecksStore | null> {
  return sharedChecks ?? indexedDbChecksStore(globalThis.indexedDB, { existingOnly: true }).catch(() => null)
}

/** One key per registration: the case, or the registration still waiting here. */
export function checksTargetKey(target: HealthChecksTarget): string {
  return 'caseId' in target ? `case:${target.caseId}` : `pending:${target.localCommandId}`
}

/** Whether an entry is for this account, facility and registration. */
function sameChecks(entry: PendingHealthChecks, accountId: string, facilityId: string, target: HealthChecksTarget): boolean {
  return entry.accountId === accountId && entry.facilityId === facilityId && checksTargetKey(entry.target) === checksTargetKey(target)
}

/** A save of health checks to keep on this device (HealthChecks.tsx). */
export interface HealthChecksSave extends Pick<PendingHealthChecks, 'campaignId' | 'corrects' | 'notTaken'> {
  readonly accountId: string
  readonly facilityId: string
  readonly target: HealthChecksTarget
  readonly personName: string
  readonly input: OutreachScreeningInput
  readonly idempotencyKey: string
  readonly baseVersion: number | null | 'unknown'
  readonly base: OutreachScreeningInput | null
  readonly form: KeptScreeningForm
  readonly previous?: PendingHealthChecks['previous']
  /** Whether it is still wanted as it is written: given up by then, nothing is. */
  readonly wanted?: () => boolean
  /** Hears what is written, and what was there `before`, as it is written: given up from then on, undoHealthChecks takes it off again. */
  readonly onWrite?: (entry: PendingHealthChecks, before: PendingHealthChecks | null) => void
  /** Whether this body was sent already (no answer came). */
  readonly attempted: boolean
  /** Sent, and refused as the campaign has ended: goes at once without what is refused, so never marked as someone else's first. */
  readonly ended?: boolean
}

const madeIn = ({ campaignId, corrects }: Pick<PendingHealthChecks, 'campaignId' | 'corrects'>) => ({ ...(campaignId ? { campaignId } : {}), ...(corrects === undefined ? {} : { corrects }) })

/**
 * Health checks that never go by themselves again, with all of a visit still in them, as a page of the site from before this
 * rule kept them too: marked as someone else's first, or refused for one part. Opened once their campaign has ended, by someone
 * who may not correct saved results, they are sent by that rule alone (sendHealthChecksNow's `ended`).
 */
export const goesOnceEnded = (entry: PendingHealthChecks): boolean => entry.state === 'clash' || (entry.state === 'refused' && !refusedAsEnded(entry))

/**
 * Keeps health checks on this device, one entry per account, facility and registration: a second save replaces what the
 * first would send, with its own key, keeping when they were first kept. A body that was sent already becomes `previous`,
 * so it is looked for before the new one is sent. Health checks someone else saved first stay marked so: never sent by
 * themselves, unless a campaign's end has set apart what clashed (`notTaken`, which stays to be told). Answers the entry kept
 * (null: given up before it was), and whether it outlives a reload.
 */
export async function keepHealthChecks(save: HealthChecksSave & { readonly wanted?: undefined }): Promise<{ entry: PendingHealthChecks; durable: boolean }>
export async function keepHealthChecks(save: HealthChecksSave): Promise<{ entry: PendingHealthChecks | null; durable: boolean }>
export async function keepHealthChecks(save: HealthChecksSave): Promise<{ entry: PendingHealthChecks | null; durable: boolean }> {
  const store = await outreachChecksStore()
  // The registration was sent from this page while its health checks were being typed: they go to the case it made.
  const typedFor = save.target
  const madeAs = 'localCommandId' in typedFor ? caseMadeFor(typedFor.localCommandId) : undefined
  if (madeAs) save = { ...save, target: { caseId: madeAs } }
  const entry = await store.change<PendingHealthChecks | null>(all => {
    if (save.wanted && !save.wanted()) return { result: null }
    // Kept already for the case, or still under the registration it was typed for (not rewritten yet): one entry either way.
    const existing = all.find(other => sameChecks(other, save.accountId, save.facilityId, save.target))
      ?? (madeAs ? all.find(other => sameChecks(other, save.accountId, save.facilityId, typedFor)) : undefined)
    const sameKey = existing?.idempotencyKey === save.idempotencyKey
    const previous = existing && !sameKey && existing.attempted
      ? { input: existing.input, idempotencyKey: existing.idempotencyKey, version: existing.baseVersion === 'unknown' ? null : existing.baseVersion }
      : save.previous ?? existing?.previous
    const notTaken = toldTogether(save.notTaken, toldIn(existing))
    const sent = sentUnheard(existing && !sameKey ? existing : null, [...(existing && sameKey ? existing.sent ?? [] : []), ...(save.previous ? [{ input: save.previous.input, base: save.base }] : [])])
    const next: PendingHealthChecks = {
      entryId: existing?.entryId ?? crypto.randomUUID(),
      accountId: save.accountId, facilityId: save.facilityId, target: save.target, personName: save.personName,
      input: save.input, idempotencyKey: save.idempotencyKey, baseVersion: save.baseVersion, base: save.base, form: save.form,
      ...(previous ? { previous } : {}),
      ...(sent.length ? { sent } : {}),
      ...(sameKey && existing.last ? { last: existing.last } : {}),
      attempted: sameKey ? existing.attempted || save.attempted : save.attempted,
      savedAt: existing?.savedAt ?? dateKept(store.durable),
      keptAt: new Date().toISOString(),
      state: existing?.state === 'clash' && !save.ended && !save.notTaken ? 'clash' : 'waiting',
      ...madeIn({ campaignId: save.campaignId ?? existing?.campaignId, corrects: save.corrects ?? existing?.corrects }),
      ...(notTaken ? { notTaken } : {}),
    }
    save.onWrite?.(next, existing ?? null)
    return { put: [next], result: next }
  })
  queueChanged()
  return { entry, durable: store.durable }
}

/**
 * Takes those saves of one person off this device again, given up: what was kept `before` the first of them is back, for the
 * case its registration made where that was sent meanwhile. What the end of a campaign left of one of them has another key, and
 * was kept at the same moment; joined with what another tab kept, it is left alone. In one step, so none of them comes back where
 * it is tried again, as a phone's storage can fail for a moment. Never throws.
 */
export async function undoHealthChecks(saves: readonly PendingHealthChecks[], before: PendingHealthChecks | null): Promise<void> {
  const undo = async () => (await outreachChecksStore()).change(all => {
    const now = all.find(entry => saves.some(save => save.entryId === entry.entryId && (save.idempotencyKey === entry.idempotencyKey || (save.keptAt === entry.keptAt && refusedAsEnded(entry)))))
    return !now ? { result: undefined } : before ? { put: [{ ...before, target: now.target }], ...(before.entryId === now.entryId ? {} : { remove: [now.entryId] }), result: undefined } : { remove: [now.entryId], result: undefined }
  })
  await undo().catch(undo).catch(() => checksFailed('OUTREACH_CHECKS_REMOVE_FAILED'))
  queueChanged()
}

/** The account's health checks kept for one registration, or null (none, or none can be read). Never throws. */
export async function healthChecksKeptFor(accountId: string, facilityId: string, target: HealthChecksTarget): Promise<PendingHealthChecks | null> {
  try {
    const store = await outreachChecksStore()
    const entry = (await listChecksOrNone(store)).find(other => sameChecks(other, accountId, facilityId, target))
    return entry && !refusedAsEnded(entry) ? { ...entry, form: wholeForm(entry.form, entry.input) } : entry ?? null
  } catch {
    return null
  }
}

/** Whether health checks kept on this device outlive a reload (IndexedDB), or only this page (memory). Never throws. */
export async function checksKeptDurably(): Promise<boolean> {
  try {
    return (await outreachChecksStore()).durable
  } catch {
    return false
  }
}

/**
 * One entry as kept now: 'kept' with it; 'gone', and whether this page saw Health ID take it (`sent`; another tab's
 * send, a removal or the sweep say false); or 'unreadable' when the store can't be read just now. Never throws.
 */
export async function healthChecksEntry(entryId: string): Promise<
  { readonly kind: 'kept'; readonly entry: PendingHealthChecks } | { readonly kind: 'gone'; readonly sent: boolean } | { readonly kind: 'unreadable' }> {
  try {
    const store = await outreachChecksStore()
    const entry = (await store.list()).find(other => other.entryId === entryId)
    return entry ? { kind: 'kept', entry } : { kind: 'gone', sent: sentChecks.has(entryId) }
  } catch {
    checksFailed('OUTREACH_CHECKS_READ_FAILED')
    return { kind: 'unreadable' }
  }
}

/** The health checks Health ID took from this page, by entry id (random ids only, in this page's memory): said as sent. */
const sentChecks = new Set<string>()
onForgetOutreachTab(() => sentChecks.clear())
/** Whether this page saw Health ID take that entry. */
export const checksSentHere = (entryId: string): boolean => sentChecks.has(entryId)

/**
 * Takes one registration's health checks off this device (saved with signal, or removed by the person). `since`: when that
 * save set off, and any kept later stays: typed after it, by this person opened again or in another tab. `had`: the key of
 * those kept here as it set off, which go whatever the device's clock said when they were kept. Never throws.
 */
export async function removeHealthChecksFor(accountId: string, facilityId: string, target: HealthChecksTarget, since?: string, had?: string): Promise<void> {
  try {
    const store = await outreachChecksStore()
    await store.change(all => ({ remove: all.filter(entry => sameChecks(entry, accountId, facilityId, target) && !(since && keptStamp(entry) > since && entry.idempotencyKey !== had)).map(entry => entry.entryId), result: undefined }))
  } catch {
    checksFailed('OUTREACH_CHECKS_REMOVE_FAILED')
  }
  queueChanged()
}

/**
 * One registration's health checks once the rest is saved with signal: taken off this device, but for what was not taken as
 * the campaign has ended (`told`, and what the phone tells already: another page may be open on them). That stays, on what
 * Health ID holds now, so nothing of theirs is sent again later. `since`, `had`: when that save set off, and any kept
 * later stays (removeHealthChecksFor). Answers what stays, or null. Never throws.
 */
export async function leaveOnlyTold(accountId: string, facilityId: string, target: HealthChecksTarget, told: NotTaken | null, screening: OutreachScreening, since?: string, had?: string): Promise<NotTaken | null> {
  let stays = told
  try {
    const store = await outreachChecksStore()
    stays = await store.change(all => {
      const own = all.filter(entry => sameChecks(entry, accountId, facilityId, target) && !(since && keptStamp(entry) > since && entry.idempotencyKey !== had))
      const together = own.reduce<NotTaken | undefined>((sum, entry) => toldTogether(sum, toldIn(entry)), told ?? undefined)
      const left = together && notHeldOf(screening, null, together)
      if (!left || !readingsNotSaved(left.form, formOfInput(left.base)).length) return { remove: own.map(entry => entry.entryId), result: null }
      return { put: own.map(entry => ({ ...entry, ...onlyTold(left, screening) })), result: { form: left.form, base: left.base } }
    })
  } catch {
    checksFailed('OUTREACH_CHECKS_READ_FAILED')
  }
  queueChanged()
  return stays
}

/**
 * Moves health checks that can't be sent where they are (their registration was not accepted, or is no longer on this
 * device) to another registration still waiting on this device: the person registered again. They are sent after it, as
 * a first save with a new key (never sent before: health checks for a registration on this device go only once it is on
 * Health ID). Answers 'moved', 'taken' when that registration has health checks kept already (nothing is merged into
 * someone's own), or 'gone'. Throws when the store can't be written.
 */
export async function moveHealthChecks(accountId: string, facilityId: string, entryId: string,
  to: Pick<PendingRegistration, 'localCommandId' | 'temporaryPatientId' | 'input'>): Promise<'moved' | 'taken' | 'gone'> {
  const store = await outreachChecksStore()
  const target: HealthChecksTarget = { localCommandId: to.localCommandId, temporaryPatientId: to.temporaryPatientId }
  const outcome = await store.change<'moved' | 'taken' | 'gone'>(all => {
    const entry = all.find(other => other.entryId === entryId && other.accountId === accountId && other.facilityId === facilityId)
    if (!entry || !('localCommandId' in entry.target)) return { result: 'gone' }
    if (all.some(other => other.entryId !== entryId && sameChecks(other, accountId, facilityId, target))) return { result: 'taken' }
    const { refusal: _refusal, previous: _previous, sent: _sent, last: _last, campaignId: _campaign, notTaken: _told, ...rest } = entry
    return { put: [{ ...rest, ...madeIn({ campaignId: to.input.campaignId }), target, personName: to.input.fullName, idempotencyKey: crypto.randomUUID(), baseVersion: null, base: null,
      attempted: false, keptAt: new Date().toISOString(), state: 'waiting' }], result: 'moved' }
  })
  queueChanged()
  return outcome
}

/** Removes entries by id from `store`, reported when it fails; never throws. */
function removeChecksQuietly(store: HealthChecksStore, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return Promise.resolve()
  const named = new Set(ids)
  return store.change(all => ({ remove: all.filter(entry => named.has(entry.entryId)).map(entry => entry.entryId), result: undefined }))
    .catch(() => checksFailed('OUTREACH_CHECKS_REMOVE_FAILED'))
}

/** The store to sweep: the page's when it has one open, else IndexedDB only where a queue was ever kept on this browser. */
function sweepStore(): Promise<OutreachQueueStore | null> {
  return shared ?? indexedDbQueueStore(globalThis.indexedDB, { existingOnly: true }).catch(() => null)
}

/** Whether an entry has waited its 14 days (or its date can't be read). */
export function queueEntryExpired(entry: Pick<PendingRegistration, 'savedAt'>, now = Date.now()): boolean {
  return !(now - Date.parse(entry.savedAt) < QUEUE_MAX_AGE_MS)
}

/** Nothing was ever kept on a device before this day (No signal registration, 13 November 2026). */
const KEPT_SINCE = Date.parse('2026-11-13T00:00:00.000Z')
/**
 * Whether something kept here has waited its 14 days, by a clock that may have been wrong when it was saved (a phone whose
 * battery ran out starts days or years back, and is put right once it has signal). What is dated from such a time, from
 * before anything could be kept, or ahead of now, has 14 days from when this device first looked at it with its clock
 * right. While an answer shows the clock to be more than a day off, the time at Health ID counts instead (`theirs`,
 * waitedAtHealthId): a phone whose date is never put right clears too. While the clock is behind, or a day from that time only
 * because nothing was heard since, nothing is judged: a phone with no signal for longer clears nothing until it hears from
 * Health ID again. `name`: the entry's lock.
 */
export function waitedLimit(savedAt: string, name: string, now = Date.now(), theirs = healthIdTime()): boolean {
  if (theirs !== null) return waitedAtHealthId(`${name}:${savedAt}`, theirs) >= QUEUE_MAX_AGE_MS
  if (!clockRight(now) || now < KEPT_SINCE) return false
  const at = Date.parse(savedAt)
  if (at >= KEPT_SINCE && at <= now + CLOCK_SLACK_MS && !clockWasBehind(at)) return queueEntryExpired({ savedAt }, now)
  return now - firstLookAt(`${name}:${savedAt}`, now) >= QUEUE_MAX_AGE_MS
}

/** What Health ID has answered about since this page last reached it, by lock name, though it still waits here, and when: by this device's clock, and by Health ID's where that is wrong. */
const answered = new Map<string, readonly [now: number, theirs: number | null]>()

/**
 * What goes now of what is past its 14 days. Anyone else's does. This account's own that can still be sent stays until
 * Health ID has answered about it past them: a phone opened after a long time tries to send before it clears anything.
 * What it saved for a group it no longer works at doesn't: that can't be sent (accessSurelyEnded), and goes 14 days after
 * the answer that said so even while this device's clock is known to be wrong (accessEndedLongAgo).
 * `registrations`: those kept here; null when they couldn't be read, which says nothing about what waits for one.
 * `endedOnly`: only what was saved for a group whose access has ended, whoever's (nobody is signed in).
 */
function overdue(accountId: string | null, registrations: readonly PendingRegistration[] | null, now = Date.now(), endedOnly = false) {
  const canGo = <T extends PendingHealthChecks | PendingSensitiveTests>(entry: T, sendable: (entry: T, among: readonly PendingRegistration[]) => boolean) =>
    (registrations ? sendable(entry, registrations) : entry.state === 'waiting')
  const tried = (savedAt: string, lock: string) => {
    const at = answered.get(lock)
    return mayBeOnline() && at !== undefined && waitedLimit(savedAt, lock, ...at)
  }
  // On its way this very moment, or its registration is, which it goes after: that answer decides.
  const going = (lock: string, target?: HealthChecksTarget) => sendingHere.has(lock) || (target !== undefined && 'localCommandId' in target && sendingHere.has(target.localCommandId))
  const past = (savedAt: string, { accountId: owner, facilityId, target }: Pick<PendingRegistration, 'accountId' | 'facilityId'> & { readonly target?: HealthChecksTarget }, sendable: () => boolean, lock: string) =>
    (waitedLimit(savedAt, lock, now) || clockKnownWrong() && accessEndedLongAgo(owner, facilityId)) && (accessSurelyEnded(owner, facilityId) && !going(lock, target) || !endedOnly && !(owner === accountId && sendable() && !tried(savedAt, lock)))
  return {
    registration: (entry: PendingRegistration) => past(entry.savedAt, entry, () => entry.state === 'waiting', entry.localCommandId),
    checks: (entry: PendingHealthChecks) => past(entry.savedAt, entry, () => canGo(entry, checksSendable), checksLock(entry.entryId)),
    sensitive: (entry: PendingSensitiveTests, typed: string) => past(typed, entry, () => canGo(entry, sensitiveSendable), sensitiveLock(entry.entryId)),
  }
}

let sweeps = 0
/**
 * Run each time a session starts, whatever page is open: sends what of the account's is past its 14 days, then clears
 * what is left past it. Nothing is sent on the sign-in page, where what waits still can go once its owner signs in
 * (clearEndedOutreach there). `facilityIds`: where the account works, as its session says (null: not known). Nothing kept
 * for a group no longer among them can be sent, so it isn't tried. Never throws.
 */
export async function sweepOutreachQueue(accountId: string | null, facilityIds: readonly string[] | null = null): Promise<void> {
  if (!accountId) return
  const mine = ++sweeps
  // First of all, whatever else fails: they work there (again), so what waits can be sent.
  if (facilityIds) forgetAccessEnded(accountId, facilityIds)
  try {
    const [store, checks, sensitive] = await Promise.all([sweepStore(), checksSweepStore(), sensitiveSweepStore()])
    if (!store && !checks && !sensitive) return
    if ([store, checks, sensitive].some(one => one?.durable)) noteClock()
    if (facilityIds) {
      const kept = await Promise.all([store, checks, sensitive].map(async one => (one ? await one.list().catch(() => []) : [])))
      // An older start of a session, still reading as a newer one shows the group again, says nothing any more.
      if (mine === sweeps) for (const entry of kept.flat()) if (entry.accountId === accountId && !facilityIds.includes(entry.facilityId)) noteAccessEnded(accountId, entry.facilityId)
    }
    if (mayBeOnline()) {
      const past = (savedAt: string, lock: string) => queueEntryExpired({ savedAt }) || waitedLimit(savedAt, lock)
      await sendRound(store, checks, sensitive, entry => entry.accountId === accountId && !accessEndedFor(accountId, entry.facilityId)
        && ('tests' in entry ? entry.tests.some(({ test }) => past(typedAt(entry, test), sensitiveLock(entry.entryId)))
          : past(entry.savedAt, 'entryId' in entry ? checksLock(entry.entryId) : entry.localCommandId)), () => undefined, () => undefined)
    }
  } catch {
    // What was not sent stays, and is tried again.
  }
  await purgeExpiredOutreachQueue(Date.now(), accountId)
  await tidyEnded()
  queueChanged()
}

/**
 * On the sign-in page: clears what is past its 14 days of those whose access to the group has ended, as their last session
 * here showed. They may have no way to sign in again, so nothing else would. Never throws.
 */
export async function clearEndedOutreach(): Promise<void> {
  if (await purgeExpiredOutreachQueue(Date.now(), null, true) > 0) queueChanged()
  await tidyEnded()
}

/** Whose access has ended is kept here no longer than something of theirs for that group is. Never throws. */
async function tidyEnded(): Promise<void> {
  try {
    const stores = await Promise.all([sweepStore(), checksSweepStore(), sensitiveSweepStore()])
    if (await unopened(stores)) return
    keepAccessEndedOnly((await Promise.all(stores.map(one => one?.list() ?? []))).flat())
  } catch { /* looked at again next time */ }
}

/**
 * Clears every entry older than 14 days, whoever saved it, registrations, health checks and sensitive results alike, and
 * the results of each registration cleared so (they could never be sent). `accountId`: whose own is tried first
 * (`overdue`, `endedOnly` too). Each owner is told how many (tabMemory.ts noteCleared). Never throws.
 */
export async function purgeExpiredOutreachQueue(now = Date.now(), accountId: string | null = null, endedOnly = false): Promise<number> {
  let removed = 0
  const gone = new Set<string>()
  let registrations: readonly PendingRegistration[] | null = null
  try {
    const [store, ...others] = await Promise.all([sweepStore(), checksSweepStore().catch(() => null), sensitiveSweepStore().catch(() => null)])
    if (store?.durable) noteClock(now)
    if (store) {
      const list = await store.list()
      // Those kept on this device couldn't be opened, and this page's own list stands in for them: it says nothing about them.
      registrations = store.durable || !others.some(other => other?.durable) ? list : null
      const past = list.filter(overdue(accountId, list, now, endedOnly).registration)
      // One this phone wouldn't delete is still here: counted once it has gone.
      const went = await Promise.all(past.map(entry => removeQuietly(store, entry.localCommandId)))
      const expired = past.filter((_, index) => went[index])
      for (const entry of expired) { gone.add(entry.localCommandId); noteCleared(entry.accountId, 'registrations') }
      removed += expired.length
    }
  } catch {
    queueFailed('OUTREACH_QUEUE_SWEEP_FAILED')
  }
  try {
    const checks = await checksSweepStore()
    if (checks) {
      const past = overdue(accountId, registrations, now, endedOnly).checks
      const expired = await checks.change(all => {
        const expired = all.filter(entry => past(entry) || ('localCommandId' in entry.target && gone.has(entry.target.localCommandId)))
        return { remove: expired.map(entry => entry.entryId), result: expired }
      })
      for (const entry of expired) noteCleared(entry.accountId, 'checks')
      removed += expired.length
    }
  } catch {
    checksFailed('OUTREACH_CHECKS_SWEEP_FAILED')
  }
  // Sensitive results kept on this device (sensitiveQueue.ts), alike: each by its own 14 days.
  removed += await purgeSensitive(overdue(accountId, registrations, now, endedOnly).sensitive, gone, owner => noteCleared(owner, 'sensitive'))
  return removed
}

/**
 * Deletes every entry the account saved, on any facility, registrations and health checks alike: signing out leaves none
 * of its work here. Never throws.
 */
export async function removeOutreachQueueEntriesFor(accountId: string): Promise<number> {
  return await removeEntriesFor(accountId, () => true) + await removeChecksEntriesFor(accountId, () => true) + await removeSensitiveEntriesFor(accountId)
}

/**
 * Deletes the entries Health ID refused that the account saved, on any facility, and nothing still waiting to be sent:
 * for signing out, where a registration that started waiting meanwhile (a save in another tab timing out, say) is kept.
 * Never throws.
 */
export async function removeRefusedOutreachEntriesFor(accountId: string): Promise<number> {
  return removeEntriesFor(accountId, entry => entry.state === 'refused')
}

async function removeEntriesFor(accountId: string, which: (entry: PendingRegistration) => boolean): Promise<number> {
  try {
    const store = await sweepStore()
    if (!store) return 0
    const own = (await store.list()).filter(entry => entry.accountId === accountId && which(entry))
    await Promise.all(own.map(entry => removeQuietly(store, entry.localCommandId)))
    return own.length
  } catch {
    queueFailed('OUTREACH_QUEUE_SWEEP_FAILED')
    return 0
  }
}

async function removeChecksEntriesFor(accountId: string, which: (entry: PendingHealthChecks) => boolean): Promise<number> {
  try {
    const store = await checksSweepStore()
    if (!store) return 0
    const remove = () => store.change(all => {
      const own = all.filter(entry => entry.accountId === accountId && which(entry))
      return { remove: own.map(entry => entry.entryId), result: own.length }
    })
    // Not deleted the first time (the browser stopped it, say): tried once more.
    return await remove().catch(remove)
  } catch {
    checksFailed('OUTREACH_CHECKS_SWEEP_FAILED')
    return 0
  }
}

/**
 * Deletes the account's entries named in `localCommandIds`, and nothing else: on signing out, the ones the sign-out
 * question listed and the person agreed to delete. A registration saved or refused after the question was asked is kept,
 * since nobody was asked about it. Never throws.
 */
export async function removeOutreachQueueEntries(accountId: string, localCommandIds: readonly string[]): Promise<number> {
  if (localCommandIds.length === 0) return 0
  const named = new Set(localCommandIds)
  return removeEntriesFor(accountId, entry => named.has(entry.localCommandId))
}

/** As removeOutreachQueueEntries, for the health checks the sign-out question listed, by entry id. Never throws. */
export async function removeOutreachChecksEntries(accountId: string, entryIds: readonly string[]): Promise<number> {
  if (entryIds.length === 0) return 0
  const named = new Set(entryIds)
  return removeChecksEntriesFor(accountId, entry => named.has(entry.entryId))
}

/**
 * What the sign-out question asks about (staff/App.tsx): every registration the account saved on this device, on any
 * facility, that is still here, both those waiting to be sent and those Health ID refused, oldest first. A refused one is
 * asked about too: signing out would delete it, and the person may not have seen that Health ID said no. Never throws:
 * none when none can be read.
 */
export async function outreachEntriesLeftFor(accountId: string): Promise<PendingRegistration[]> {
  try {
    const store = await sweepStore()
    if (!store) return []
    return (await store.list()).filter(entry => entry.accountId === accountId).sort((a, b) => a.savedAt.localeCompare(b.savedAt))
  } catch {
    return []
  }
}

/** As outreachEntriesLeftFor, for the health checks the account kept on this device, on any facility, oldest first. Never throws. */
export async function checksEntriesLeftFor(accountId: string): Promise<PendingHealthChecks[]> {
  try {
    const store = await checksSweepStore()
    if (!store) return []
    return (await store.list()).filter(entry => entry.accountId === accountId).sort((a, b) => a.savedAt.localeCompare(b.savedAt))
  } catch {
    return []
  }
}

/**
 * Whether health checks kept here can still go by themselves: waiting, for a registration Health ID holds or one still
 * waiting here (`registrations`, as listed). Checks for a registration Health ID refused, or one no longer here, can't.
 */
export function checksSendable(entry: PendingHealthChecks, registrations: readonly PendingRegistration[]): boolean {
  if (entry.state !== 'waiting') return false
  if ('caseId' in entry.target) return true
  const id = entry.target.localCommandId
  return registrations.some(registration => registration.localCommandId === id && registration.state === 'waiting')
}

/** As checksSendable, for sensitive results kept here (sensitiveQueue.ts). */
export function sensitiveSendable(entry: PendingSensitiveTests, registrations: readonly PendingRegistration[]): boolean {
  if (entry.state !== 'waiting') return false
  if ('caseId' in entry.target) return true
  const id = entry.target.localCommandId
  return registrations.some(registration => registration.localCommandId === id && registration.state === 'waiting')
}

/** Whether one of the three that didn't open is here all the same, and the browser refuses it; else it was never made here. */
async function unopened(stores: readonly unknown[]): Promise<boolean> {
  if (!globalThis.indexedDB || !stores.includes(null)) return false
  const here = (await globalThis.indexedDB.databases()).map(database => database.name)
  return [DATABASE, CHECKS_DATABASE, SENSITIVE_DATABASE].some((name, at) => stores[at] === null && here.includes(name))
}

/**
 * Whether outreach work is kept unsent on this device: the account's own that waits to be sent, or with null anyone's,
 * whatever became of it. Null when that can't be read. Opens nothing where none was ever kept.
 */
export async function outreachWorkKept(accountId: string | null): Promise<boolean | null> {
  try {
    const stores = await Promise.all([sweepStore(), checksSweepStore(), sensitiveSweepStore()])
    const lists: ReadonlyArray<ReadonlyArray<{ readonly accountId: string; readonly state: string }>> = await Promise.all(stores.map(store => store?.list() ?? []))
    if (lists.flat().some(entry => accountId === null || (entry.accountId === accountId && entry.state === 'waiting'))) return true
    return await unopened(stores) ? null : false
  } catch {
    return null
  }
}

/** How many registrations the account saved that still wait to be sent, on any facility. Never throws: 0 when none can be read. */
export async function waitingOutreachEntriesFor(accountId: string): Promise<number> {
  try {
    const store = await sweepStore()
    if (!store) return 0
    return (await store.list()).filter(entry => entry.accountId === accountId && entry.state === 'waiting').length
  } catch {
    return 0
  }
}

/** Whether a failure means the registration never reached Health ID, or its answer never came: no network, or a timeout. */
export function noConnection(error: unknown): boolean {
  if (!isHidApiError(error)) return error instanceof TypeError
  return error.code !== 'REQUEST_CANCELLED' && (error.code === 'NETWORK_ERROR' || error.code === 'REQUEST_TIMEOUT' || error.status === 0)
}

/**
 * Whether a failure means there was no connection at all: no network (a fetch that failed, status 0). Never a read
 * that timed out, which may be a connection that is slow but works. The hospital EHR's site opens "No signal" mode only
 * for this (staff/App.tsx refresh, OfflineOutreach.tsx).
 */
export function noConnectionAtAll(error: unknown): boolean {
  return noConnection(error) && !(isHidApiError(error) && error.code === 'REQUEST_TIMEOUT')
}

/** Whether Health ID answered that it can't take anything just now: a server fault, too many requests, or a 408 from the server. */
export function healthIdUnavailable(error: unknown): boolean {
  if (!isHidApiError(error) || noConnection(error)) return false
  return error.status === 408 || error.status === 429 || error.status >= 500
}

/** What the client calls an answer that gives no code of its own, and Health ID's for an address it doesn't serve (yet). */
const NO_REASON: ReadonlySet<string> = new Set(['FORBIDDEN', 'NOT_FOUND', 'API_ROUTE_NOT_FOUND', 'CONFLICT', 'UNKNOWN'])
/**
 * Whether an answer gives no reason (while a release is under way, say, or from something between this phone and Health
 * ID): it says nothing about what is kept, which waits. Only a reason Health ID names is a refusal.
 */
export function givesNoReason(error: unknown): boolean {
  return isHidApiError(error) && !noConnection(error) && error.status >= 400 && error.status < 500 && NO_REASON.has(error.code)
}

/**
 * Whether a failure means the registration never reached Health ID, or Health ID could not take it just now, so it
 * waits in the queue: no network, a timeout, too many requests, or a server fault. Anything else is Health ID's answer.
 */
export function waitsForNetwork(error: unknown): boolean {
  return noConnection(error) || healthIdUnavailable(error)
}

/** Why a registration still waits: no connection (or one too weak to answer in time), or Health ID unavailable just now. */
export type WaitReason = 'connection' | 'unavailable'

export function waitReason(error: unknown): WaitReason {
  return healthIdUnavailable(error) ? 'unavailable' : 'connection'
}

/** The session answers that say nothing about the registration itself: refused before it was looked at. */
const SESSION_REFUSALS: ReadonlySet<string> = new Set(['CSRF_VALIDATION_FAILED', 'SESSION_CLIENT_MISMATCH', 'STAFF_MFA_REQUIRED',
  // The browser holds a patient's sign-in by now (a shared phone).
  'PATIENT_SCOPE_DENIED'])

/**
 * Whether a failure means the person must sign in again before anything can be sent: the session ended or idled out
 * (401), or the session or its security check was refused (403). The registration keeps waiting: it was never judged.
 */
export function waitsForSignIn(error: unknown): boolean {
  if (!isHidApiError(error)) return false
  return error.status === 401 || error.status === 403 && SESSION_REFUSALS.has(error.code)
}

/**
 * Why something waits for the person rather than for signal: to sign in again, or to be let back into the outreach group
 * (`membership`: their access to it has ended, 401 OUTREACH_MEMBERSHIP_ENDED; signing in again changes nothing). What is
 * kept waits here either way, and goes by itself.
 */
export type SessionWait = 'session' | 'membership'
export const sessionWait = (error: unknown, facilityId: string): SessionWait => (outreachAccessEnded(error, facilityId) ? 'membership' : 'session')
/** The same, or null for any other failure. */
export const sessionWaitOf = (error: unknown, facilityId: string): SessionWait | null =>
  (waitsForSignIn(error) || isStoppedRequest(error) ? sessionWait(error, facilityId) : null)

/** The registrations being sent from this tab just now, by command id. */
const sendingHere = new Set<string>()

/** A lock held by one tab of this browser at a time, through Web Locks; null where the browser has none. */
function claimWebLock(name: string): Promise<(() => void) | null> | null {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManager }).locks
  if (!locks || typeof locks.request !== 'function') return null
  return new Promise(resolve => {
    let answered = false
    const answer = (release: (() => void) | null) => { if (!answered) { answered = true; resolve(release) } }
    locks.request(name, { ifAvailable: true }, lock => {
      if (!lock) { answer(null); return undefined }
      // Held until released, or until the tab goes (a reload or a closed tab lets it go at once).
      return new Promise<void>(done => answer(done))
    }).catch(() => answer(claimStorageLock(name)))
  })
}

/**
 * Claims a registration for sending: the release, or null when this tab or another tab of this browser is sending it
 * already. So the form, "Send now", the 30-second retry, the online and the page-shown senders never send the same
 * registration twice at once, here or in two tabs (Health ID's idempotency already keeps it from being made twice; this
 * keeps two "Saving" rows from showing). Web Locks where the browser has them, else a short lock in localStorage.
 */
export async function claimSend(localCommandId: string): Promise<(() => void) | null> {
  if (sendingHere.has(localCommandId)) return null
  sendingHere.add(localCommandId)
  sendingChanged()
  const name = `hid-outreach-send:${localCommandId}`
  const release = await (claimWebLock(name) ?? Promise.resolve(claimStorageLock(name)))
  if (!release) { sendingHere.delete(localCommandId); sendingChanged(); return null }
  let released = false
  return () => {
    if (released) return
    released = true
    sendingHere.delete(localCommandId)
    release()
    sendingChanged()
  }
}

/** Pages told when this tab starts or stops sending something (HealthChecks.tsx shows "Sending…" meanwhile). */
const sendingListeners = new Set<() => void>()
function sendingChanged() { for (const listener of sendingListeners) listener() }

/** Hears each time this tab starts or stops sending something; answers how to stop hearing. */
export function onSendingChange(listener: () => void): () => void {
  sendingListeners.add(listener)
  return () => { sendingListeners.delete(listener) }
}

/** Whether this tab is sending these health checks just now. */
export function sendingChecksHere(entryId: string): boolean {
  return sendingHere.has(checksLock(entryId))
}

/** The lock name of one entry of health checks: `hc:` and its random id, nothing else. */
const checksLock = (entryId: string) => `hc:${entryId}`

/** Claims health checks for sending, as claimSend claims a registration. */
export function claimChecks(entryId: string): Promise<(() => void) | null> {
  return claimSend(checksLock(entryId))
}

/** Whether the browser may have a connection: it says so only when it knows it is offline. */
function mayBeOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

const REFUSED_FALLBACK = 'Health ID did not accept this registration. Check the details, then register the person again.'

/** What one round of sending did, for "Send now" to say: how many Health ID took, how many still wait and why, how many it refused. */
export interface QueueSyncResult {
  readonly sent: number
  readonly waiting: number
  readonly refused: number
  /**
   * Why those still waiting were not sent: 'membership' when the person's access to the group has ended, 'session' when they
   * must sign in again (the session ended meanwhile, say), whatever else happened; otherwise the one reason they share, and none when they differ.
   */
  readonly reason?: WaitReason | SessionWait | 'paused'
  /** What the page lists once the round ended (waiting and refused, oldest first): what it said holds while that is unchanged. */
  readonly left: readonly PendingRegistration[]
  /** Health checks Health ID took this round. */
  readonly checksSent: number
  /** Health checks that still wait to go by themselves once the round ended. */
  readonly checksWaiting: number
  /** Health checks this round could not send: someone else saved first, or Health ID refused them. */
  readonly checksNotSent: number
  /** The health checks the page lists once the round ended. */
  readonly checksLeft: readonly PendingHealthChecks[]
  /** People whose sensitive results Health ID took this round, whose still wait once it ended, and whose it could not send. */
  readonly sensitiveSent: number
  readonly sensitiveWaiting: number
  readonly sensitiveNotSent: number
  /** People for whom only something was added to a result (a tester's name, say), and someone else has recorded another since: nothing went. */
  readonly sensitivePassed?: number
  /** The sensitive results the page lists once the round ended. */
  readonly sensitiveLeft: readonly PendingSensitiveTests[]
}

/** Why a round left registrations waiting, as one reason for the person: signing in again comes first. */
function oneReason(reasons: ReadonlySet<WaitReason | SessionWait | 'paused'>): QueueSyncResult['reason'] {
  if (reasons.has('membership')) return 'membership'
  if (reasons.has('session')) return 'session'
  return reasons.size === 1 ? [...reasons][0] : undefined
}

/** What one round of sending did, before the page reads its list again. */
type RoundCounts = Omit<QueueSyncResult, 'left' | 'checksLeft' | 'sensitiveLeft'>

// When each registration (by command id) or health checks (by lock name) Health ID couldn't take was last tried on this
// page, by round: tried after the others next time, by every sender on the page (Outreach's rounds and the sign-out
// question's "Send now", which runs on any page).
const triedUnavailable = new Map<string, number>()
let sendRounds = 0


/** Forgets which registrations Health ID couldn't take, and which were sent (the tests start each case afresh with it). */
export function forgetOutreachSendOrder(): void {
  triedUnavailable.clear()
  forgetSentRegistrations()
  sendRounds = 0
}

/** One round of sending, registrations and health checks alike: what it did, and whether it stopped. */
interface Round {
  readonly tried: Map<string, number>
  readonly number: number
  sent: number
  waiting: number
  refused: number
  checksSent: number
  checksWaiting: number
  checksNotSent: number
  sensitiveSent: number
  sensitiveWaiting: number
  sensitiveNotSent: number
  sensitivePassed: number
  unavailableInARow: number
  readonly reasons: Set<WaitReason | SessionWait | 'paused'>
  /** How many said that their group is paused, by group; and how many got an answer with no reason, by group and what they are. */
  readonly held: Map<string, number>
  stopped: boolean
}

/**
 * A failure judged by the round's rules, shared by registrations and health checks: 'stop' (no connection, a sign-in
 * needed, a send stopped as the session ended; or Health ID asked for fewer requests, or was unavailable twice in a
 * row), 'next' (Health ID couldn't take this one just now, or gave no reason: tried after the others next time), or null for
 * Health ID's own answer about it. The outreach group paused, or Outreach switched off for a time (423), says nothing about what is
 * kept: it waits until that is over, as it does where the person's access to the group has ended. `kind`: what it is of its `group`.
 */
function roundRule(round: Round, key: string, kind: Kind, group: string, caught: unknown): 'stop' | 'next' | null {
  if (isHidApiError(caught) && caught.status === 423) return holdHere(round, key, group, 'paused')
  const why = noConnection(caught) ? 'connection' : waitsForSignIn(caught) || isStoppedRequest(caught) ? sessionWait(caught, group) : null
  // Their access to this group has ended, and the session goes on: what they saved for another group still goes.
  if (why === 'membership') {
    if (!isStoppedRequest(caught)) return holdHere(round, key, group, why)
    // Stopped here, never answered: it is not taken as tried (`overdue`).
    answered.delete(key)
    return hold(round, key, group, why)
  }
  answered.clear()
  if (why) {
    round.reasons.add(why)
    round.stopped = true
    return 'stop'
  }
  if (givesNoReason(caught)) return hold(round, key, `${kind} ${group}`, 'unavailable')
  if (healthIdUnavailable(caught)) {
    round.reasons.add('unavailable')
    round.tried.set(key, round.number)
    round.unavailableInARow += 1
    if ((isHidApiError(caught) && caught.status === 429) || round.unavailableInARow >= 2) round.stopped = true
    return round.stopped ? 'stop' : 'next'
  }
  return null
}

type Kind = 'registration' | 'checks' | 'sensitive'
/** It waits, tried after the others next time, and never stops the round: `held` counts it with those like it. */
function hold(round: Round, key: string, like: string, why: 'paused' | 'unavailable' | 'membership'): 'next' {
  round.reasons.add(why)
  round.tried.set(key, round.number)
  round.unavailableInARow = 0
  round.held.set(like, (round.held.get(like) ?? 0) + 1)
  return 'next'
}
/** Waits until the group is open again, or this person is back in it. Someone may work in two groups: the other's still go. */
function holdHere(round: Round, key: string, group: string, why: 'paused' | 'membership'): 'next' {
  answered.set(key, [Date.now(), healthIdTime()])
  return hold(round, key, group, why)
}
/** Whether no more like it are tried this round: two of the group's said that it is paused or closed to them, or two of the same kind got no reason. */
const heldHere = (round: Round, kind: Kind, group: string) => [group, `${kind} ${group}`].some(like => (round.held.get(like) ?? 0) >= 2)

/** Whose entries a round sends. */
type Mine = (entry: PendingRegistration | PendingHealthChecks | PendingSensitiveTests) => boolean

/**
 * Sends the registrations that wait in `store` for the entries `mine` picks, oldest first, one at a time; one Health ID
 * couldn't take in an earlier round goes after the others. No connection, a sign-in needed or a send stopped as the
 * session ended stops the round; Health ID unavailable for one moves on to the next, unless Health ID asked for fewer
 * requests (429) or answered so twice in a row: the rest then wait for the next round. Anything else is Health ID's
 * answer, kept as refused.
 *
 * Health ID took one: its health checks kept here are first rewritten to name the case it made, and only then is the
 * registration taken off this device, so a stop between the two sends the registration again (registered once, the same
 * answer) and rewrites again. Its health checks are then sent straight away, before the next registration.
 */
async function sendQueued(store: OutreachQueueStore, checks: HealthChecksStore | null, sensitive: SensitiveStore | null, mine: Mine,
  onCreated: (created: OutreachCase) => void, onChecksSent: (caseId: string) => void, round: Round): Promise<void> {
  const { tried } = round
  const queued = ((await listOrNone(store)) ?? []).filter(entry => mine(entry) && entry.state === 'waiting')
    .sort((a, b) => (tried.get(a.localCommandId) ?? 0) - (tried.get(b.localCommandId) ?? 0) || a.savedAt.localeCompare(b.savedAt))
  for (const [index, entry] of queued.entries()) {
    if (heldHere(round, 'registration', entry.facilityId)) { round.waiting += 1; continue }
    // Being sent already, from the form or another tab: left to that send.
    const release = await claimSend(entry.localCommandId)
    if (!release) continue
    let attached: PendingHealthChecks[] = []
    try {
      // Sent and taken off this device since the round began (by the form, or another tab): nothing to send.
      const still = await store.list().then(all => all.some(other => other.localCommandId === entry.localCommandId && other.state === 'waiting'),
        () => true)
      if (!still) { tried.delete(entry.localCommandId); continue }
      const created = await staffApi.createOutreachCase(entry.facilityId, entry.input,
        { localCommandId: entry.localCommandId, temporaryPatientId: entry.temporaryPatientId })
      tried.delete(entry.localCommandId)
      round.unavailableInARow = 0
      noteRegistrationSent(entry.localCommandId, created.id)
      if (checks) {
        try {
          attached = await attachChecks(checks, entry, created.id)
        } catch {
          // Its health checks could not be rewritten: the registration stays, and is sent again (registered once).
          checksFailed('OUTREACH_CHECKS_READ_FAILED')
          round.waiting += 1
          continue
        }
      }
      if (sensitive) {
        try {
          // Its sensitive results too (sent at the end of the round, with the rest kept for cases).
          await attachSensitive(sensitive, entry, created.id)
        } catch {
          sensitiveFailed('OUTREACH_SENSITIVE_READ_FAILED')
          round.waiting += 1
          continue
        }
      }
      await store.remove(entry.localCommandId)
      round.sent += 1
      onCreated(created)
    } catch (caught) {
      // Still offline, signed out, or stopped as the session ended (never judged by Health ID): stop, and try the
      // rest when the network is back or after signing in again. Each stays waiting. Health ID couldn't take this one
      // just now: it waits, tried after the others next time, and the next is tried, unless the round ends there.
      const rule = roundRule(round, entry.localCommandId, 'registration', entry.facilityId, caught)
      if (rule === 'stop') { round.waiting += queued.length - index; break }
      if (rule === 'next') { round.waiting += 1; continue }
      tried.delete(entry.localCommandId)
      round.unavailableInARow = 0
      // This device's own storage failed, not Health ID: it waits, and is sent again (registered once).
      if (!isHidApiError(caught)) { round.waiting += 1; continue }
      try {
        await store.put({ ...entry, state: 'refused', refusal: refusedNotInTeam(caught, 'registration') ?? outreachProblemText(caught, REFUSED_FALLBACK) })
      } catch {
        // A full phone can't note it: it waits, and the others still go (which is what makes room).
        tried.set(entry.localCommandId, round.number)
        round.waiting += 1
        continue
      }
      round.refused += 1
    } finally {
      release()
    }
    for (const checksEntry of attached) {
      if (checks) await sendOneChecks(checks, checksEntry, round, onChecksSent)
      if (round.stopped) break
    }
    if (round.stopped) { round.waiting += queued.length - index - 1; break }
  }
}

/** When an entry was last saved here: which of two is newer. */
const keptStamp = (entry: PendingHealthChecks) => entry.keptAt ?? entry.savedAt

/** A body sent (or perhaps sent) earlier, to look for before a newer one goes. */
function sentBefore(entry: PendingHealthChecks): PendingHealthChecks['previous'] {
  return entry.attempted
    ? { input: entry.input, idempotencyKey: entry.idempotencyKey, version: entry.baseVersion === 'unknown' ? null : entry.baseVersion }
    : entry.previous
}

/** The saves of an entry (itself, once sent) that may be on Health ID with no answer heard, with `more`; each once. */
function sentUnheard(entry: PendingHealthChecks | null, more: readonly SentChecks[] = []): readonly SentChecks[] {
  // An entry kept before `sent` was notes only its last send: whose values that held isn't known when it was put on others.
  const last = entry?.previous && (entry.previous.version === null || entry.previous.version === entry.baseVersion) ? [{ input: entry.previous.input, base: entry.base }] : []
  const own = entry ? [...entry.sent ?? last, ...(entry.attempted ? [{ input: entry.input, base: entry.base }] : [])] : []
  return [...own, ...more].filter((save, at, all) => all.findIndex(other => JSON.stringify(other) === JSON.stringify(save)) === at)
}

/**
 * Two entries for one case (one rewritten from its registration, one saved for the case meanwhile): one, under the
 * case's entry id, holding the newer save with its key, and an earlier send of the other to look for first. Neither page
 * knew of the other: what the older one changed goes on what the newer one was typed on, then what the newer one changed
 * (another body, so a new key; what others saved in between is in neither, so it never looks emptied), and both changing the same
 * is kept to check. Its 14 days run from the earlier of the two.
 */
function mergeChecks(onCase: PendingHealthChecks, moved: PendingHealthChecks): PendingHealthChecks {
  const [newer, older] = keptStamp(moved) > keptStamp(onCase) ? [moved, onCase] : [onCase, moved]
  const { previous: _previous, refusal: _refusal, last, ...rest } = newer
  const previous = newer.previous ?? (older.idempotencyKey === newer.idempotencyKey ? undefined : sentBefore(older))
  const notTaken = toldTogether(newer.notTaken, toldIn(older))
  const same = older.idempotencyKey === newer.idempotencyKey
  // What was not taken, as the campaign has ended, is only told: never put in again.
  const under = same || refusedAsEnded(older) || refusedAsEnded(newer) ? null : rebaseInput(newer.base, older.input, older.base)
  const over = under && rebaseInput({ ...newer.base, ...under.input }, newer.input, newer.base)
  const joined = under && over && { input: over.input, conflicts: [...under.conflicts, ...over.conflicts] }
  const added = joined && !sameInput(joined.input, newer.input)
  const sent = sentUnheard(added ? newer : { ...newer, attempted: false }, sentUnheard(same ? { ...older, attempted: false } : older))
  return { ...rest, ...(added ? { input: joined.input, idempotencyKey: crypto.randomUUID(), attempted: false,
    form: keptForm(mergeOnto(mergeOnto(formOfInput(newer.base), formFromKept(older.form), formOfInput(older.base)).form, formFromKept(newer.form), formOfInput(newer.base)).form) } : last ? { last } : {}),
    ...(joined?.conflicts.length ? { state: 'clash' as const } : {}), ...(previous ? { previous } : {}), ...(sent.length ? { sent } : {}), ...(notTaken ? { notTaken } : {}), ...(newer.refusal ? { refusal: newer.refusal } : {}), entryId: onCase.entryId,
    target: onCase.target, savedAt: onCase.savedAt < moved.savedAt ? onCase.savedAt : moved.savedAt }
}

/**
 * Rewrites a registration's health checks to name the case Health ID made (and answers them, with any already rewritten):
 * one entry per case, merged into one already kept for it. Ones said to have lost their registration (it could not be
 * read once) wait again: it was there after all.
 */
function attachChecks(checks: HealthChecksStore, registration: Pick<PendingRegistration, 'accountId' | 'facilityId' | 'localCommandId'>,
  caseId: string): Promise<PendingHealthChecks[]> {
  return checks.change(all => {
    const own = all.filter(entry => entry.accountId === registration.accountId && entry.facilityId === registration.facilityId)
    const moved = own.filter(entry => 'localCommandId' in entry.target && entry.target.localCommandId === registration.localCommandId)
      .map(entry => found(entry))
    let onCase = own.find(entry => 'caseId' in entry.target && entry.target.caseId === caseId)
    const put: PendingHealthChecks[] = []
    const remove: string[] = []
    for (const entry of moved) {
      if (onCase) {
        onCase = mergeChecks(onCase, entry)
        remove.push(entry.entryId)
      } else {
        onCase = { ...entry, target: { caseId } }
      }
    }
    if (moved.length && onCase) put.push(onCase)
    return { put, remove, result: onCase ? [onCase] : [] }
  })
}

/** Health checks said to have lost their registration, found again: waiting as before. */
function found(entry: PendingHealthChecks): PendingHealthChecks {
  if (!(entry.state === 'refused' && entry.refusal === CHECKS_ORPHANED)) return entry
  const { refusal: _orphaned, ...rest } = entry
  return { ...rest, state: 'waiting' }
}

/** Sends the health checks that wait for registrations Health ID holds, oldest first (one it couldn't take after the others). */
async function sendQueuedChecks(checks: HealthChecksStore, mine: Mine, onChecksSent: (caseId: string) => void, round: Round): Promise<void> {
  const { tried } = round
  const waiting = (await listChecksOrNone(checks)).filter(entry => mine(entry) && entry.state === 'waiting' && 'caseId' in entry.target)
    .sort((a, b) => (tried.get(checksLock(a.entryId)) ?? 0) - (tried.get(checksLock(b.entryId)) ?? 0) || a.savedAt.localeCompare(b.savedAt))
  for (const [index, entry] of waiting.entries()) {
    if (round.stopped) { round.checksWaiting += waiting.length - index; break }
    await sendOneChecks(checks, entry, round, onChecksSent)
  }
}

/** Sends one registration's health checks, claimed first and read again under the claim, by the round's rules. */
async function sendOneChecks(checks: HealthChecksStore, entry: PendingHealthChecks, round: Round, onChecksSent: (caseId: string) => void): Promise<void> {
  if (heldHere(round, 'checks', entry.facilityId)) { round.checksWaiting += 1; return }
  const lock = checksLock(entry.entryId)
  const release = await claimChecks(entry.entryId)
  // Being sent already (the Health checks section, or another tab): left to that send.
  if (!release) { round.checksWaiting += 1; return }
  try {
    const current = (await listChecksOrNone(checks)).find(other => other.entryId === entry.entryId)
    if (!current || current.state !== 'waiting' || !('caseId' in current.target)) { round.tried.delete(lock); return }
    try {
      const outcome = await deliverChecks(checks, current)
      round.tried.delete(lock)
      round.unavailableInARow = 0
      if (outcome.kind === 'sent') { round.checksSent += 1; onChecksSent(current.target.caseId) }
      else if (outcome.kind === 'waiting') round.checksWaiting += 1
      else {
        round.checksNotSent += 1
        // Refused, but for what could still be saved with them: the registration is read again.
        if (outcome.kind === 'refused' && outcome.screening) onChecksSent(current.target.caseId)
      }
    } catch (caught) {
      if (roundRule(round, lock, 'checks', entry.facilityId, caught)) { round.checksWaiting += 1; return }
      round.tried.delete(lock)
      round.unavailableInARow = 0
      // This device's own storage failed, not Health ID: they wait, and go again (saved once).
      if (!isHidApiError(caught)) { round.checksWaiting += 1; return }
      await markChecks(checks, current, { state: 'refused', refusal: refusedNotInTeam(caught, 'checks') ?? SCREENING_INVALID }).catch(() => checksFailed('OUTREACH_CHECKS_READ_FAILED'))
      round.checksNotSent += 1
    }
  } finally {
    release()
  }
}

/** The answers that mean someone else saved health checks for this registration since these were typed. */
const CHECKS_CLASH: ReadonlySet<string> = new Set(['OUTREACH_SCREENING_EXISTS', 'VERSION_CONFLICT', 'IF_MATCH_REQUIRED', 'IDEMPOTENCY_CONFLICT'])
/** The 404 codes that mean Outreach does not serve health checks yet (not that the registration is missing). */
const CHECKS_ROUTE_NOT_SERVED: ReadonlySet<string> = new Set(['NOT_FOUND', 'API_ROUTE_NOT_FOUND'])

/** What Health ID's refusal of health checks says, as fixed page text; null for an answer that is not one of these. */
function checksRefusal(caught: unknown): string | null {
  if (!isHidApiError(caught)) return null
  switch (caught.code) {
    case 'OUTREACH_SCREENING_OUT_OF_RANGE': {
      const field = fieldNamedIn(caught.detail ?? null)
      return field ? outOfRangeText(field) : SCREENING_OUT_OF_RANGE
    }
    case 'OUTREACH_SCREENING_INCOMPLETE': return SCREENING_INCOMPLETE
    case 'VALIDATION_FAILED': return SCREENING_INVALID
    case 'OUTREACH_REGISTRATION_REDACTED': return SCREENING_REDACTED
    case 'OUTREACH_REGISTRATION_NOT_FOUND': return SCREENING_NOT_FOUND
    case 'PERMISSION_DENIED': return caught.status === 403 ? SCREENING_NOT_ALLOWED : null
    // Sensitive results are kept apart (sensitiveQueue.ts); said plainly should any answer to health checks carry it.
    case 'OUTREACH_SENSITIVE_TEST_OFF': return SENSITIVE_TEST_OFF
    case CAMPAIGN_ENDED_CODE: return CAMPAIGN_ENDED_REFUSED
    default: return null
  }
}

/** What sending one registration's health checks came to. */
export type ChecksOutcome =
  | { readonly kind: 'sent'; readonly screening: OutreachScreening }
  | { readonly kind: 'clash'; readonly screening: OutreachScreening | null }
  /** `screening`: what Health ID holds now, read after the campaign's end refused some of them; `left`: what of them it doesn't hold, kept here. */
  | { readonly kind: 'refused'; readonly refusal: string; readonly screening?: OutreachScreening | null; readonly left?: TypedChecks }
  | { readonly kind: 'waiting' }

/** How many times what is left of health checks is sent once the campaign has ended, each time without what was refused. */
const ENDED_ROUNDS = 6
/** Both changed a medicine that was saved when these were typed: put together, a correction would be one more medicine. */
const medicinesClash = (read: OutreachScreening | null, mine: OutreachScreeningInput, base: OutreachScreeningInput | null): boolean =>
  medicinesBothChanged(read?.medicinesGiven ?? [], mine.medicinesGiven ?? [], base?.medicinesGiven ?? [])
const campaignEnded = (caught: unknown): boolean => isHidApiError(caught) && caught.code === CAMPAIGN_ENDED_CODE
/** The field this refusal names (`details.field`), or null. */
function endedField(caught: unknown): string | null {
  const details = isHidApiError(caught) && caught.details && typeof caught.details === 'object' && !Array.isArray(caught.details) ? caught.details as Record<string, unknown> : {}
  return typeof details.field === 'string' ? details.field : null
}
/** Whether a failure says nothing about the checks sent: they weren't judged, or it isn't known what became of them. */
const notJudged = (caught: unknown): boolean => !isHidApiError(caught) || noConnection(caught) || waitsForSignIn(caught) || isStoppedRequest(caught)
  || healthIdUnavailable(caught) || givesNoReason(caught) || caught.status === 423 || caught.status === 404 && CHECKS_ROUTE_NOT_SERVED.has(caught.code)

/**
 * The campaign has ended and Health ID refused these health checks as one of them changes a saved result (`caught`, 409
 * OUTREACH_CAMPAIGN_ENDED: nothing of them was saved; null when they were not sent yet). What may still be saved (first
 * values, follow-up; allowedOnceEnded) is sent once without the rest, under a new key, on what Health ID holds now; where a
 * field is refused again, without that one too, ENDED_ROUNDS times at most. Answers what Health ID holds then, or null where
 * other people's saves came first each time. Throws when it isn't known what became of it (no signal, a sign-in needed): the
 * caller keeps them all as they were, and the next send finds what went already there, so nothing is saved twice.
 * `wanted`: asked before each save goes; given up by then, nothing more does (null).
 */
export async function saveWhatIsAllowed(facilityId: string, caseId: string, mine: OutreachScreeningInput, base: OutreachScreeningInput | null,
  caught: unknown = null, wanted: () => boolean = () => true): Promise<{ readonly screening: OutreachScreening | null } | null> {
  const refused = new Set<string>()
  let crowded = false
  let read: OutreachScreening | null = null
  for (let round = 0; round < ENDED_ROUNDS; round += 1) {
    read = await readChecks(facilityId, caseId)
    crowded = false
    if (!read && caught !== null) break
    // What they changed, on what is held now; follow-up someone else recorded otherwise meanwhile stays theirs, and so do the
    // medicines where they changed the same one.
    const merged = read ? rebaseInput(screeningInputOf(read), mine, base) : { input: mine, conflicts: [] }
    let { input, back } = allowedOnceEnded(read, merged.input, [...followUpAmong(merged.conflicts), ...(medicinesClash(read, mine, base) ? ['medicinesGiven'] : []), ...refused])
    if (caught !== null && round === 0 && back.length === 0) {
      // By the rule here all of it could go, and Health ID says otherwise: without the field it named.
      const field = endedField(caught)
      if (!field) break
      ({ input, back } = allowedOnceEnded(read, input, [field]))
      refused.add(field)
    }
    if (read ? sameInput(read, input) || sameInput(screeningInputOf(read), input) : Object.values(input).every(value => value === null || value === undefined)) break
    if (!wanted()) return null
    try {
      return await staffApi.saveOutreachScreening(facilityId, caseId, input, { idempotencyKey: crypto.randomUUID(), version: read?.version })
    } catch (again) {
      if (notJudged(again)) throw again
      crowded = isHidApiError(again) && CHECKS_CLASH.has(again.code)
      if (crowded) continue
      const field = campaignEnded(again) ? endedField(again)
        : isHidApiError(again) && again.code === 'OUTREACH_SCREENING_OUT_OF_RANGE' ? fieldNamedIn(again.detail ?? null) : null
      // Refused for another reason, or with nothing new named: nothing more is tried.
      if (!field || refused.has(field)) break
      refused.add(field)
    }
  }
  return crowded ? null : { screening: read }
}

/**
 * Whether these health checks, which hold something else than Health ID does, follow the rule for an ended campaign: asked of
 * Health ID's own list of campaigns, by its own times. False for someone who may correct saved results, and where it can't be
 * told (kept by an older page, no such campaign in the list, no answer for it): they are then kept to check, as in a running
 * campaign. Throws only with no connection or no session, so that they wait.
 */
async function campaignOver({ campaignId, corrects, facilityId }: Pick<PendingHealthChecks, 'campaignId' | 'corrects' | 'facilityId'>, read: OutreachScreening | null): Promise<boolean> {
  if (!campaignId || corrects === true) return false
  noteServerTimes([read?.updatedAt, read?.recordedAt])
  if (knownEndedCampaign(campaignId)) return true
  try {
    return campaignHasEnded((await staffApi.outreachCampaigns(facilityId)).find(({ id }) => id === campaignId))
  } catch (caught) {
    if (isHidApiError(caught) && (noConnection(caught) || waitsForSignIn(caught) || isStoppedRequest(caught))) throw caught
    return false
  }
}

/** For the page: these can't be put on `read`, as both changed the same medicine and the campaign has ended (saveWhatIsAllowed). Throws as campaignOver. */
export const medicinesClashOnceEnded = async (made: Parameters<typeof campaignOver>[0], read: OutreachScreening | null, mine: OutreachScreeningInput, base: OutreachScreeningInput | null): Promise<boolean> =>
  medicinesClash(read, mine, base) && campaignOver(made, read)

async function readChecks(facilityId: string, caseId: string): Promise<OutreachScreening | null> {
  return (await staffApi.outreachScreening(facilityId, caseId))?.screening ?? null
}

/**
 * Sends one registration's health checks, held under its claim. A send whose answer never came goes again exactly as it
 * went, with its key: if it arrived they are done, whatever others changed since. If not, read first when an earlier send may have landed, or
 * when they were typed with no read, or last went on top of someone else's. Then sent, If-Match only on a version read.
 * Someone else's first (409, 412, 428, or the key already used): read. Nothing saved since the version they were typed
 * on: sent as they are. Otherwise (owner, 17 Dec 2026: several people save the same registration, at once or in turn, and
 * none may lose a save) only the fields this device changed, from what this volunteer knew was recorded (knownBefore), are
 * put on top of what Health ID holds now (rebaseInput); done when it holds them all already. The entry on this device
 * stays as typed, so what it holds and what it was typed on always go together: put on top again, from a new read, each
 * time. They are kept to check, never sent again by themselves, only when someone else changed one of the same fields to
 * something else, or saves first twice in a row. Once the campaign has ended (`over`: the page knows it; else campaignOver),
 * only those fields are kept, and the rest is saved without them (saveWhatIsAllowed). Health ID's refusal is kept, with its
 * fixed words. Throws what the round's rules judge (no connection, a sign-in needed, Health ID unavailable) and anything
 * else unexpected.
 */
async function deliverChecks(store: HealthChecksStore, entry: PendingHealthChecks, over = false, wanted: () => boolean = () => true): Promise<ChecksOutcome> {
  const caseId = (entry.target as { caseId: string }).caseId
  const sent = sentUnheard(entry)
  /** Health ID holds them: taken off this device, but for what was refused before them, which stays to be told. */
  const done = async (screening: OutreachScreening): Promise<ChecksOutcome> => {
    const left = entry.notTaken ? notHeldOf(screening, null, entry.notTaken) : null
    const told = left && readingsNotSaved(left.form, formOfInput(left.base)).length ? left : null
    await settleChecks(store, entry, screening, told)
    return told ? { kind: 'refused', refusal: CAMPAIGN_ENDED_REFUSED, screening, left: told } : { kind: 'sent', screening }
  }
  const send = async (input: OutreachScreeningInput, version: number | null): Promise<ChecksOutcome> => {
    // With the key they were kept with only as they are, and only on the version that key was first sent on, if it was.
    const asTyped = input === entry.input && (!entry.attempted || version === entry.baseVersion)
    const key = asTyped ? entry.idempotencyKey : crypto.randomUUID()
    // Marked as sent before it is: an answer lost from here on means it may be stored.
    const marked = await store.change(all => {
      const now = all.find(other => other.entryId === entry.entryId)
      if (!now || now.idempotencyKey !== entry.idempotencyKey) return { result: false }
      return { put: [{ ...now, ...(sent.length ? { sent } : {}), attempted: true, last: { input, idempotencyKey: key, version }, baseVersion: asTyped ? version : 'unknown' }], result: true }
    })
    if (!marked || !wanted()) return { kind: 'waiting' }
    const answer = await staffApi.saveOutreachScreening(entry.facilityId, caseId, input,
      { idempotencyKey: key, version: typeof version === 'number' ? version : undefined })
    return done(answer.screening)
  }
  /** The campaign has ended: what may still be saved goes, then only what was not taken stays here, with why. */
  const ended = async (caught: unknown = null, base = entry.base): Promise<ChecksOutcome> => {
    const now = await saveWhatIsAllowed(entry.facilityId, caseId, entry.input, base, caught, wanted)
    if (!now || !wanted()) return { kind: 'waiting' }
    const typed = { input: entry.input, base, form: entry.form }
    // Health ID holds all of these by now.
    if (now.screening && sameInput(screeningInputOf(now.screening), notHeldOf(now.screening, typed).input)) return done(now.screening)
    const left = notHeldOf(now.screening, typed, entry.notTaken)
    await markChecks(store, entry, onlyTold(left, now.screening))
    return { kind: 'refused', refusal: CAMPAIGN_ENDED_REFUSED, screening: now.screening, left }
  }
  /** Someone else changed one of the same fields, or saved first again: kept to check; once the campaign has ended, only what differs is. */
  const clash = async (read: OutreachScreening | null, base = entry.base): Promise<ChecksOutcome> => {
    if (over || await campaignOver(entry, read)) return ended(null, base)
    await markChecks(store, entry, { state: 'clash' })
    return { kind: 'clash', screening: read }
  }
  /** On top of what Health ID holds. */
  const sendOnto = async (read: OutreachScreening): Promise<ChecksOutcome> => {
    const held = screeningInputOf(read)
    const base = knownBefore(held, entry, sent)
    const { input, conflicts } = rebaseInput(held, entry.input, base)
    if (conflicts.length) return clash(read, base)
    // In a running campaign both medicines are saved, and a volunteer can still put it right.
    if (medicinesClash(read, entry.input, base) && (over || await campaignOver(entry, read))) return ended(null, base)
    if (sameInput(held, input)) return done(read)
    // The same as typed, but for the order of the medicines: theirs, and the key they were kept with.
    const ordered = (of: OutreachScreeningInput): OutreachScreeningInput => ({ ...of, medicinesGiven: of.medicinesGiven && [...of.medicinesGiven].sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1) })
    return await send(sameInput(ordered(input), ordered(entry.input)) ? entry.input : input, read.version)
  }
  try {
    // They never went by themselves again: only what changes nothing that is saved, whatever they were typed on.
    if (over && goesOnceEnded(entry)) return await ended()
    try {
      // Kept by the page after its own send, or by an earlier version of the site: sent as it is kept.
      const last = entry.last ?? (entry.baseVersion === 'unknown' ? undefined : { input: entry.input, idempotencyKey: entry.idempotencyKey, version: entry.baseVersion })
      if (entry.attempted && last) {
        const { input, idempotencyKey, version } = last
        const arrived = await staffApi.saveOutreachScreening(entry.facilityId, caseId, input, { idempotencyKey, version: version ?? undefined }).catch((caught: unknown) => {
          if (!isHidApiError(caught) || !CHECKS_CLASH.has(caught.code)) throw caught
          return null
        })
        if (arrived) return await done(arrived.screening)
      }
      const readFirst = entry.baseVersion === 'unknown' || entry.previous || entry.sent?.length
      const read = readFirst ? await readChecks(entry.facilityId, caseId) : null
      if (read && (read.version !== entry.baseVersion || sameInput(screeningInputOf(read), entry.input))) return await sendOnto(read)
      return await send(entry.input, entry.baseVersion === 'unknown' ? null : entry.baseVersion)
    } catch (caught) {
      if (!isHidApiError(caught) || !CHECKS_CLASH.has(caught.code)) throw caught
      const read = await readChecks(entry.facilityId, caseId)
      if (!read) return await clash(read)
      try {
        return await sendOnto(read)
      } catch (again) {
        if (!isHidApiError(again) || !CHECKS_CLASH.has(again.code)) throw again
        return await clash(read)
      }
    }
  } catch (caught) {
    // Outreach does not serve health checks (yet): they wait.
    if (isHidApiError(caught) && caught.status === 404 && CHECKS_ROUTE_NOT_SERVED.has(caught.code)) return { kind: 'waiting' }
    if (campaignEnded(caught)) return ended(caught)
    const refusal = checksRefusal(caught)
    if (refusal) { await markChecks(store, entry, { state: 'refused', refusal }); return { kind: 'refused', refusal } }
    throw caught
  }
}

/**
 * Sent: taken off this device, but only while it still holds what was sent. Saved again meanwhile (another key), the
 * newer checks stay as they are, and are put on top of what Health ID holds by their own send. `told`: what stays all the
 * same, only to be told.
 */
function settleChecks(store: HealthChecksStore, entry: PendingHealthChecks, screening: OutreachScreening, told: TypedChecks | null): Promise<void> {
  return store.change(all => {
    const now = all.find(other => other.entryId === entry.entryId)
    if (now?.idempotencyKey !== entry.idempotencyKey) return { result: undefined }
    if (told) return { put: [{ ...now, ...onlyTold(told, screening) }], result: undefined }
    sentChecks.add(now.entryId)
    return { remove: [now.entryId], result: undefined }
  })
}

/** An entry once only what was not taken is left in it, as the campaign has ended: nothing of it was sent, and it never is. */
const onlyTold = (left: TypedChecks, screening: OutreachScreening | null) => ({ state: 'refused' as const, refusal: CAMPAIGN_ENDED_REFUSED, judged: true as const, ...left, notTaken: undefined,
  baseVersion: screening?.version ?? null, idempotencyKey: crypto.randomUUID(), attempted: false, previous: undefined, sent: undefined, last: undefined })

/** Marks an entry (someone else's first, or refused), only while it still holds what was sent. */
function markChecks(store: HealthChecksStore, entry: PendingHealthChecks, patch: Pick<PendingHealthChecks, 'state'> & Partial<PendingHealthChecks>): Promise<void> {
  return store.change(all => {
    const now = all.find(other => other.entryId === entry.entryId)
    if (!now || now.idempotencyKey !== entry.idempotencyKey) return { result: undefined }
    return { put: [{ ...now, ...patch, ...(patch.state === 'refused' ? { judged: true } : {}) }], result: undefined }
  })
}

/** What sending one entry now came to, for the Health checks section. */
export type ChecksSendNow = ChecksOutcome | { readonly kind: 'busy' } | { readonly kind: 'gone' }
  | { readonly kind: 'unsent'; readonly reason: WaitReason | SessionWait }

/**
 * Sends one registration's health checks now (the Health checks section opened with signal on checks kept here): claimed
 * first, as every sender does; 'busy' while another sender has them. `ended`: their campaign has ended, for someone who may
 * not correct saved results: those that never go by themselves again (goesOnceEnded) go too, and of all of them what nobody has
 * saved yet is saved, and only what isn't taken stays here, with why. `wanted`: asked before each save goes; given up by
 * then, nothing more does. Never throws.
 */
export async function sendHealthChecksNow(entryId: string, { ended = false, wanted }: { readonly ended?: boolean; readonly wanted?: () => boolean } = {}): Promise<ChecksSendNow> {
  const release = await claimChecks(entryId)
  if (!release) return { kind: 'busy' }
  try {
    const store = await outreachChecksStore()
    const entry = (await listChecksOrNone(store)).find(other => other.entryId === entryId)
    if (!entry) return { kind: 'gone' }
    if ((entry.state !== 'waiting' && !(ended && goesOnceEnded(entry))) || !('caseId' in entry.target)) return { kind: 'waiting' }
    try {
      return await deliverChecks(store, entry, ended, wanted)
    } catch (caught) {
      if (noConnection(caught)) return { kind: 'unsent', reason: 'connection' }
      if (waitsForSignIn(caught) || isStoppedRequest(caught)) return { kind: 'unsent', reason: sessionWait(caught, entry.facilityId) }
      // The outreach group paused, or Outreach switched off for a time (423): nothing is wrong with them, and they go once it is open.
      if (healthIdUnavailable(caught) || givesNoReason(caught) || (isHidApiError(caught) && caught.status === 423)) return { kind: 'unsent', reason: 'unavailable' }
      if (!isHidApiError(caught)) return { kind: 'waiting' }
      const refusal = refusedNotInTeam(caught, 'checks') ?? SCREENING_INVALID
      await markChecks(store, entry, { state: 'refused', refusal }).catch(() => checksFailed('OUTREACH_CHECKS_READ_FAILED'))
      return { kind: 'refused', refusal }
    }
  } catch {
    return { kind: 'unsent', reason: 'connection' }
  } finally {
    release()
    queueChanged()
  }
}

/**
 * One round: the registrations that wait, oldest first, each followed by its health checks, then the health checks for
 * registrations Health ID holds, under one set of rules.
 */
async function sendRound(store: OutreachQueueStore | null, checks: HealthChecksStore | null, sensitive: SensitiveStore | null, mine: Mine,
  onCreated: (created: OutreachCase) => void, onChecksSent: (caseId: string) => void, tried: Map<string, number> = triedUnavailable,
  number = ++sendRounds): Promise<RoundCounts> {
  const round: Round = { tried, number, sent: 0, waiting: 0, refused: 0, checksSent: 0, checksWaiting: 0, checksNotSent: 0, sensitiveSent: 0,
    sensitiveWaiting: 0, sensitiveNotSent: 0, sensitivePassed: 0, unavailableInARow: 0, reasons: new Set(), held: new Map(), stopped: false }
  if (store) await sendQueued(store, checks, sensitive, mine, onCreated, onChecksSent, round)
  if (checks && !round.stopped) await sendQueuedChecks(checks, mine, onChecksSent, round)
  if (sensitive && !round.stopped) await sendQueuedSensitive(sensitive, mine, round)
  return { sent: round.sent, waiting: round.waiting, refused: round.refused, reason: oneReason(round.reasons),
    checksSent: round.checksSent, checksWaiting: round.checksWaiting, checksNotSent: round.checksNotSent,
    sensitiveSent: round.sensitiveSent, sensitiveWaiting: round.sensitiveWaiting, sensitiveNotSent: round.sensitiveNotSent,
    ...(round.sensitivePassed ? { sensitivePassed: round.sensitivePassed } : {}) }
}

/** The lock name of one entry of sensitive results: `st:` and its random id, nothing else. */
export const sensitiveLock = (entryId: string) => `st:${entryId}`

/** Claims one registration's sensitive results for sending, as claimSend claims a registration. */
export function claimSensitive(entryId: string): Promise<(() => void) | null> {
  return claimSend(sensitiveLock(entryId))
}

/** Whether this tab is sending these sensitive results just now. */
export function sendingSensitiveHere(entryId: string): boolean {
  return sendingHere.has(sensitiveLock(entryId))
}

/** Whether any of these results was stopped since `before` was read: it isn't sent by itself any more, and needs checking. */
async function stoppedSince(sensitive: SensitiveStore, before: PendingSensitiveTests): Promise<boolean> {
  const now = (await listSensitiveOrNone(sensitive)).find(other => other.entryId === before.entryId)
  return now?.tests.some(({ test }) => stopOf(now, test) && !stopOf(before, test)) ?? false
}

/** Sends the sensitive results that wait for registrations Health ID holds, oldest first, by the round's rules. */
async function sendQueuedSensitive(sensitive: SensitiveStore, mine: Mine, round: Round): Promise<void> {
  const { tried } = round
  await clearLanded(sensitive)
  const waiting = (await listSensitiveOrNone(sensitive)).filter(entry => mine(entry) && entry.state === 'waiting' && 'caseId' in entry.target)
    .sort((a, b) => (tried.get(sensitiveLock(a.entryId)) ?? 0) - (tried.get(sensitiveLock(b.entryId)) ?? 0) || a.savedAt.localeCompare(b.savedAt))
  for (const [index, entry] of waiting.entries()) {
    if (round.stopped) { round.sensitiveWaiting += waiting.length - index; break }
    if (heldHere(round, 'sensitive', entry.facilityId)) { round.sensitiveWaiting += 1; continue }
    const lock = sensitiveLock(entry.entryId)
    const release = await claimSensitive(entry.entryId)
    if (!release) { round.sensitiveWaiting += 1; continue }
    try {
      const current = (await listSensitiveOrNone(sensitive)).find(other => other.entryId === entry.entryId)
      if (!current || current.state !== 'waiting' || !('caseId' in current.target)) { tried.delete(lock); continue }
      try {
        let passed = false
        const outcome = await deliverSensitive(sensitive, current, { onPassed: () => { if (!passed) round.sensitivePassed += 1; passed = true } })
        tried.delete(lock)
        if (outcome.kind === 'waiting' && outcome.paused) { round.sensitiveWaiting += 1; holdHere(round, lock, entry.facilityId, 'paused'); continue }
        round.unavailableInARow = 0
        // Sent, but for one of them someone else recorded otherwise, or Health ID refused: that is said too.
        if (outcome.kind === 'sent') { if (!outcome.none) round.sensitiveSent += 1; if (await stoppedSince(sensitive, current)) round.sensitiveNotSent += 1 }
        else if (outcome.kind === 'waiting') round.sensitiveWaiting += 1
        else round.sensitiveNotSent += 1
      } catch (caught) {
        if (roundRule(round, lock, 'sensitive', entry.facilityId, caught)) { round.sensitiveWaiting += 1; continue }
        tried.delete(lock)
        round.unavailableInARow = 0
        // This device's own store failed, not Health ID: nothing was judged, so they wait for the next round.
        if (!isHidApiError(caught)) { round.sensitiveWaiting += 1; continue }
        await refuseSensitive(sensitive, current, sensitiveRefusalKept(caught))
        round.sensitiveNotSent += 1
      }
    } finally {
      release()
    }
  }
  if (round.sensitiveSent || round.sensitiveNotSent || round.sensitivePassed) sensitiveChanged()
}

/** What sending one registration's sensitive results now came to, for the Sensitive tests section. */
export type SensitiveSendNow = SensitiveOutcome | { readonly kind: 'busy' } | { readonly kind: 'gone' }
  | { readonly kind: 'unsent'; readonly reason: WaitReason | SessionWait }

/** Sends one registration's sensitive results now (the section opened with signal on results kept here). Never throws. */
export async function sendSensitiveNow(entryId: string): Promise<SensitiveSendNow> {
  const release = await claimSensitive(entryId)
  if (!release) return { kind: 'busy' }
  try {
    const store = await outreachSensitiveStore()
    const entry = (await listSensitiveOrNone(store)).find(other => other.entryId === entryId)
    if (!entry) return { kind: 'gone' }
    if (entry.state !== 'waiting' || !('caseId' in entry.target)) return { kind: 'waiting' }
    try {
      return await deliverSensitive(store, entry)
    } catch (caught) {
      if (noConnection(caught)) return { kind: 'unsent', reason: 'connection' }
      if (waitsForSignIn(caught) || isStoppedRequest(caught)) return { kind: 'unsent', reason: sessionWait(caught, entry.facilityId) }
      if (healthIdUnavailable(caught) || givesNoReason(caught)) return { kind: 'unsent', reason: 'unavailable' }
      if (!isHidApiError(caught)) return { kind: 'waiting' }
      const refusal = sensitiveRefusalKept(caught)
      await refuseSensitive(store, entry, refusal)
      return { kind: 'refused', refusal }
    }
  } catch {
    return { kind: 'unsent', reason: 'connection' }
  } finally {
    release()
    sensitiveChanged()
  }
}

/** Pages showing the queue, told when something outside them (the sign-out question's "Send now", Health checks) changed it. */
const queueListeners = new Set<() => void>()
function queueChanged() { for (const listener of queueListeners) listener() }

/**
 * Sends every registration the account saved that still waits, on any facility, then its health checks: the sign-out
 * question's "Send now" (staff/App.tsx), whatever page is open. Only this account's: another person's on the same phone
 * are never sent. Answers how many registrations still wait afterwards. Never throws: what could not be read still waits.
 */
export async function sendWaitingOutreachEntriesFor(accountId: string): Promise<number> {
  try {
    const [store, checks, sensitive] = await Promise.all([sweepStore(), checksSweepStore(), sensitiveSweepStore()])
    if (store || checks || sensitive) await sendRound(store, checks, sensitive, entry => entry.accountId === accountId, () => undefined, () => undefined)
  } catch {
    // What was not sent still waits; the count below says so.
  } finally {
    queueChanged()
  }
  return waitingOutreachEntriesFor(accountId)
}

/**
 * The queue for one account at one facility: what waits (registrations, and health checks), sending it again, and
 * adding to it. `onSynced` hears each registration Health ID took from the queue, with its answer; `onChecksSent` each
 * registration whose health checks Health ID took. `offline` ("No signal" mode, OfflineOutreach.tsx, where the session
 * could not be read): what waits is listed and added to, and never sent from there.
 */
export function useOutreachQueue(accountId: string | undefined, facilityId: string, onSynced: (created: OutreachCase) => void,
  { offline = false, onChecksSent, onPassed }: { readonly offline?: boolean; readonly onChecksSent?: (caseId: string) => void
    /** Told what any round came to, one that ran by itself too, where something only added to a result wasn't saved. */
    readonly onPassed?: (result: QueueSyncResult, facilityId: string) => void } = {}) {
  const [entries, setEntries] = useState<PendingRegistration[]>([])
  const [checks, setChecks] = useState<PendingHealthChecks[]>([])
  // Sensitive results kept here (sensitiveQueue.ts): beside a name only "More results waiting to send", with no count, never their values.
  const [sensitive, setSensitive] = useState<PendingSensitiveTests[]>([])
  const [durable, setDurable] = useState(true)
  const [checksDurable, setChecksDurable] = useState(true)
  // What was cleared past its 14 days, until this account has read it.
  const [cleared, setCleared] = useState<ClearedCounts | null>(null)
  const [syncing, setSyncing] = useState(false)
  // One round at a time on this page (a second page of Outreach, opened while a round runs, may run its own: each
  // registration is claimed before it is sent, so the two never send the same one at once).
  const busy = useRef(false)
  const synced = useRef(onSynced)
  synced.current = onSynced
  const checksSent = useRef(onChecksSent)
  checksSent.current = onChecksSent
  const passed = useRef(onPassed)
  passed.current = onPassed
  const mine = useCallback((entry: { readonly accountId: string; readonly facilityId: string }) => entry.accountId === accountId && entry.facilityId === facilityId,
    [accountId, facilityId])

  // The account and group this page is open at: none once it has gone, though a round of its own may still end.
  const openAt = useRef<string | null>(null)
  useEffect(() => {
    openAt.current = `${accountId}:${facilityId}`
    return () => { openAt.current = null }
  }, [accountId, facilityId])

  /**
   * Reads this account's entries here again, oldest first, and answers them. The registrations are read before the
   * health checks: a registration sent rewrites its health checks before it goes, so health checks still naming a
   * registration that is gone are left over (deleted, or past its 14 days), and say so. That is judged only from a list
   * of registrations actually read, from where the health checks are kept too (not one kept in memory for this page
   * while the health checks are in IndexedDB): a list that failed to load says nothing about what is gone. Health checks
   * said so whose registration is listed again wait again.
   */
  const reload = useCallback(async () => {
    // This page is open at the group, as the session says: another tab still ending an older one can have noted otherwise.
    if (!offline && accountId && facilityId && openAt.current === `${accountId}:${facilityId}`) forgetAccessEnded(accountId, [facilityId])
    // Nothing waits longer than 14 days on a device, whoever saved it: this account's is sent first (`sync`).
    await purgeExpiredOutreachQueue(Date.now(), accountId ?? null)
    setCleared(accountId ? clearedFor(accountId) : null)
    const store = await outreachQueueStore()
    // What the clock reads, before anything is kept here with it.
    if (store.durable) noteClock()
    setDurable(store.durable)
    const read = await listOrNone(store)
    const all = read ?? []
    const listed = all.filter(mine).sort((a, b) => a.savedAt.localeCompare(b.savedAt))
    setEntries(listed)

    const checksStore = await outreachChecksStore()
    setChecksDurable(checksStore.durable)
    const present = new Set(all.map(entry => entry.localCommandId))
    const judged = read !== null && (store.durable || !checksStore.durable)
    const allChecks = await listChecksOrNone(checksStore)
    const isOrphaned = (entry: PendingHealthChecks) => entry.state === 'refused' && entry.refusal === CHECKS_ORPHANED
    const changed = new Set(judged ? allChecks.filter(entry => mine(entry) && 'localCommandId' in entry.target
      && present.has(entry.target.localCommandId) === isOrphaned(entry)).map(entry => entry.entryId) : [])
    if (changed.size) {
      await checksStore.change(now => ({ put: now.filter(entry => changed.has(entry.entryId) && 'localCommandId' in entry.target)
        .map(entry => (isOrphaned(entry) ? found(entry) : { ...entry, state: 'refused' as const, refusal: CHECKS_ORPHANED })), result: undefined }))
        .catch(() => checksFailed('OUTREACH_CHECKS_READ_FAILED'))
    }
    const listedChecks = (changed.size ? await listChecksOrNone(checksStore) : allChecks)
      .filter(mine).sort((a, b) => a.savedAt.localeCompare(b.savedAt))
    setChecks(listedChecks)

    // Opened only where sensitive results were ever kept on this browser (Health ID Outreach's own site): never created here.
    const sensitiveStore = await sensitiveSweepStore()
    // Typed for a registration this page sent: moved to its case; for one no longer here: said so, never "waiting to send".
    if (sensitiveStore) {
      await settleSensitiveRegistrations(sensitiveStore, mine, present,
        read !== null && (store.durable || !sensitiveStore.durable)).catch(() => sensitiveFailed('OUTREACH_SENSITIVE_READ_FAILED'))
    }
    const listedSensitive = (sensitiveStore ? await listSensitiveOrNone(sensitiveStore) : []).filter(mine)
      .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
    setSensitive(listedSensitive)
    return { registrations: listed, checks: listedChecks, sensitive: listedSensitive }
  }, [mine, accountId])

  /**
   * Sends what waits, oldest first (one Health ID couldn't take last time after the others), one at a time; null when a
   * round is already running on this page (or nothing is queued here).
   */
  const sync = useCallback(async (): Promise<QueueSyncResult | null> => {
    if (busy.current || !accountId || offline) return null
    busy.current = true
    setSyncing(true)
    let counts: RoundCounts = { sent: 0, waiting: 0, refused: 0, checksSent: 0, checksWaiting: 0, checksNotSent: 0, sensitiveSent: 0, sensitiveWaiting: 0, sensitiveNotSent: 0 }
    let left: { registrations: readonly PendingRegistration[]; checks: readonly PendingHealthChecks[]; sensitive: readonly PendingSensitiveTests[] } = { registrations: [], checks: [], sensitive: [] }
    try {
      const [store, checksStore, sensitiveStore] = await Promise.all([outreachQueueStore(), outreachChecksStore(), sensitiveSweepStore()])
      counts = await sendRound(store, checksStore, sensitiveStore, mine, created => synced.current(created), caseId => checksSent.current?.(caseId))
    } finally {
      busy.current = false
      setSyncing(false)
      left = await reload()
    }
    // What still waits is what the page lists now: one another tab or the form was sending is counted, and one sent
    // meanwhile is not, so what "Send now" says matches the list.
    const waiting = left.registrations.filter(entry => entry.state === 'waiting').length
    const checksWaiting = left.checks.filter(entry => checksSendable(entry, left.registrations)).length
    const sensitiveWaiting = left.sensitive.filter(entry => sensitiveSendable(entry, left.registrations)).length
    const result: QueueSyncResult = { ...counts, waiting, checksWaiting, sensitiveWaiting, reason: waiting || checksWaiting || sensitiveWaiting ? counts.reason : undefined, left: left.registrations, checksLeft: left.checks, sensitiveLeft: left.sensitive }
    // Said where it was sent from: another group may be shown by the time this round is over.
    if (result.sensitivePassed) passed.current?.(result, facilityId)
    return result
  }, [accountId, facilityId, mine, reload, offline])

  const add = useCallback(async (entry: Omit<PendingRegistration, 'accountId' | 'facilityId' | 'savedAt' | 'state'>) => {
    if (!accountId) return
    const store = await outreachQueueStore()
    await store.put({ ...entry, accountId, facilityId, savedAt: dateKept(store.durable), state: 'waiting' })
    await reload()
  }, [accountId, facilityId, reload])

  /**
   * The form's send: Health ID took the registration (`caseId`, the case it made), so its health checks kept here are
   * rewritten to name that case, and only then is it taken off this device (as a round does), and they are sent with
   * the next round; or Health ID refused it (no `caseId`), and it goes, its health checks kept here, for the volunteer
   * to move to the person's new registration or write down. A rewrite that fails leaves the registration here, to be
   * sent again (registered once) and rewritten then.
   */
  const settle = useCallback(async (localCommandId: string, caseId?: string) => {
    if (!accountId) return
    const store = await outreachQueueStore()
    if (caseId) {
      noteRegistrationSent(localCommandId, caseId)
      const checksStore = await outreachChecksStore()
      try {
        await attachChecks(checksStore, { accountId, facilityId, localCommandId }, caseId)
        const sensitiveStore = await sensitiveSweepStore()
        if (sensitiveStore) await attachSensitive(sensitiveStore, { accountId, facilityId, localCommandId }, caseId)
      } catch {
        checksFailed('OUTREACH_CHECKS_READ_FAILED')
        await reload()
        return
      }
    }
    await store.remove(localCommandId)
    await reload()
  }, [accountId, facilityId, reload])

  /** Takes a registration off this device, with any health checks kept for it. */
  const discard = useCallback(async (localCommandId: string) => {
    const store = await outreachQueueStore()
    await store.remove(localCommandId)
    const checksStore = await outreachChecksStore()
    await checksStore.change(all => ({ remove: all.filter(entry => mine(entry) && 'localCommandId' in entry.target
      && entry.target.localCommandId === localCommandId).map(entry => entry.entryId), result: undefined }))
      .catch(() => checksFailed('OUTREACH_CHECKS_REMOVE_FAILED'))
    const sensitiveStore = await sensitiveSweepStore()
    await sensitiveStore?.change(all => ({ remove: all.filter(entry => mine(entry) && 'localCommandId' in entry.target
      && entry.target.localCommandId === localCommandId).map(entry => entry.entryId), result: undefined }))
      .catch(() => sensitiveFailed('OUTREACH_SENSITIVE_REMOVE_FAILED'))
    await reload()
  }, [mine, reload])

  /** Read: what was cleared is said no more. */
  const dismissCleared = useCallback(() => { if (accountId) forgetCleared(accountId); setCleared(null) }, [accountId])

  /** Takes one registration's health checks off this device. */
  const discardChecks = useCallback(async (entryId: string) => {
    const checksStore = await outreachChecksStore()
    await removeChecksQuietly(checksStore, [entryId])
    await reload()
  }, [reload])

  useEffect(() => {
    // Only where the queue is used (an outreach group, or a hospital outreach team that registers people): elsewhere
    // nothing is opened.
    if (!accountId) return
    void reload().then(() => { if (mayBeOnline()) void sync() })
    const online = () => { void sync() }
    // Back on the page: a phone on weak signal rarely says it went offline, so what waits is tried as the person returns.
    const shown = () => { if (document.visibilityState === 'visible' && mayBeOnline()) void sync() }
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', shown)
    // Sent or kept from outside this page (the sign-out question, Health checks): what is shown is read again.
    const outside = () => { void reload() }
    queueListeners.add(outside)
    const stopSensitive = onSensitiveChange(outside)
    return () => {
      stopSensitive()
      queueListeners.delete(outside)
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [accountId, reload, sync])

  // While anything waits here, it is tried again every 30 seconds the page is shown, unless the browser knows it is offline.
  const anyWaiting = entries.some(entry => entry.state === 'waiting') || checks.some(entry => checksSendable(entry, entries))
    || sensitive.some(entry => sensitiveSendable(entry, entries))
  useEffect(() => {
    if (!accountId || !anyWaiting) return
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden' && mayBeOnline()) void sync()
    }, QUEUE_RETRY_MS)
    return () => window.clearInterval(timer)
  }, [accountId, anyWaiting, sync])

  return { entries, checks, sensitive, durable, checksDurable, cleared, dismissCleared, syncing, sync, add, settle, discard, discardChecks }
}

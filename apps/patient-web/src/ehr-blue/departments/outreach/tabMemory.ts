/*
 * What an outreach page keeps for this browser tab only, so a reload loses nothing a volunteer typed (the owner's "no
 * hassle" rule for the outreach of 14 November 2026). Kept in sessionStorage, which survives a reload of the tab and is
 * cleared when the tab closes; each value is keyed by the account (and the registration it is about), and signing out
 * removes them all (forgetOutreachTab). What is kept here:
 *
 *  - unsaved health checks on one registration (HealthChecks.tsx), until they are saved;
 *  - a New registration half typed at an outreach group (OutreachNew.tsx), by account and facility: what was typed, the
 *    language and how the person agreed, until it is saved (kept on this device or sent), discarded, or left untouched
 *    for NEW_REGISTRATION_KEEP_MS (at a hospital, one kept for later stays in the page's memory only, never in storage);
 *  - a Health ID being made with an email code (CreateHealthId.tsx): that a code was sent, when, the email typed and the
 *    Idempotency-Key in use, never the code itself; and a claim code just made, for up to 15 minutes, so the slip can
 *    still print it after an accidental reload;
 *  - the outreach group this tab last chose, so a reload lands back on it (staff/App.tsx);
 *  - the ids of the outreach groups this person's access has ended at, as Health ID said (staff/outreachAccess.ts);
 *  - this tab's own random id, for the lock below.
 *
 * Nothing about a person ever goes in localStorage. It holds only the cross-tab send lock (claimStorageLock: a
 * registration's random command id, a random tab id and a time, only where the browser has no Web Locks), and how many
 * things were cleared from this device past their 14 days, by account id, until that account has read it (noteCleared:
 * counts only), what this device's clock read, to know a date it got wrong (noteClock: times and random ids), the time at
 * Health ID as last heard (noteHeard), and which accounts no longer work at a group they kept something for
 * (noteAccessEnded: account and facility ids). Every read and
 * write is wrapped: a browser that refuses storage keeps nothing and loses nothing more than before. Browser storage is allowed in this one module only (eslint.config.js, docs/ARCHITECTURE.md).
 */

import type { Facility, StaffSession } from '../../../staff/api'

const PREFIX = 'hid-outreach:'

function tabStore(): Storage | null {
  try { return globalThis.sessionStorage ?? null } catch { return null }
}

function sharedStore(): Storage | null {
  try { return globalThis.localStorage ?? null } catch { return null }
}

/** Whether this tab can keep anything across a reload (a browser that refuses storage cannot). */
export function tabKeeps(): boolean {
  return tabStore() !== null
}

/** The value kept under `key` in this tab, or null (none, unreadable, or not JSON). */
export function readTab<T>(key: string): T | null {
  try {
    const raw = tabStore()?.getItem(PREFIX + key)
    return raw ? JSON.parse(raw) as T : null
  } catch {
    return null
  }
}

/** Keeps `value` under `key` in this tab; null removes it. Never throws. */
export function writeTab(key: string, value: unknown): void {
  try {
    const store = tabStore()
    if (!store) return
    if (value === null || value === undefined) store.removeItem(PREFIX + key)
    else store.setItem(PREFIX + key, JSON.stringify(value))
  } catch { /* storage full or refused: nothing is kept */ }
}

/** What outreach pages keep in their own memory for this tab (never storage), forgotten with what the tab keeps. */
const memories = new Set<() => void>()

/** Forgets `forget`'s memory whenever this tab's outreach work is forgotten (signing out, another account signing in). */
export function onForgetOutreachTab(forget: () => void): void {
  memories.add(forget)
}

/** What a person's page on screen does as its unsaved work is given up. */
type GiveUp = (deletedSince?: number) => void | Promise<unknown>
const givingUp = new Set<GiveUp>()
/*
 * The same of the pages that went last. A save of theirs may still be on its way, or have been put on this device after the
 * question was asked (their access to the group ended meanwhile, and the page went by itself): "Sign out and delete" is
 * told to them too. "Leave anyway?" on another person's page is not.
 */
const wentLast = new Set<GiveUp>()
const WENT_LAST = 20
memories.add(() => wentLast.clear())

/** Tells `giveUp` as what isn't saved on screen is given up (giveUpWork); answers what to do as its page goes. */
export function onGiveUpWork(giveUp: GiveUp): () => void {
  givingUp.add(giveUp)
  return () => {
    if (!givingUp.delete(giveUp)) return
    wentLast.add(giveUp)
    for (const oldest of wentLast) { if (wentLast.size <= WENT_LAST) break; wentLast.delete(oldest) }
  }
}

/**
 * The volunteer gave up what isn't saved on the page on screen: "Leave anyway?" answered yes, or "Sign out and delete". A save
 * of it still on its way sends and keeps nothing more. Only that page's: another person's save goes on. Signed out so
 * (`deletedSince`: when the question was asked), what such a save put on this device since then is taken off again too, also
 * by a page that went meanwhile.
 */
export async function giveUpWork(deletedSince?: number): Promise<void> {
  await Promise.all([...givingUp, ...(deletedSince === undefined ? [] : wentLast)].map(giveUp => giveUp(deletedSince)))
}

/** Removes everything outreach kept in this tab (signing out), and what its pages keep in memory. Never throws. */
export function forgetOutreachTab(): void {
  for (const forget of memories) {
    try { forget() } catch { /* nothing to forget */ }
  }
  try {
    const store = tabStore()
    if (!store) return
    const keys: string[] = []
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index)
      if (key?.startsWith(PREFIX)) keys.push(key)
    }
    for (const key of keys) store.removeItem(key)
  } catch { /* nothing to remove */ }
}

/**
 * Whether a Health checks section on screen has typing not saved yet (HealthChecks.tsx sets it; the case view's Back
 * and the sign-out question read it). Kept here, not in HealthChecks.tsx, so the staff app can read it without loading
 * the outreach pages. It is only this page's memory: nothing about a person is in it.
 */
export const unsavedHealthChecks = { current: false }
/** The same, for its Sensitive tests section (SensitiveTests.tsx), whose typing is never kept for a reload. */
export const unsavedSensitiveTests = { current: false }

/** Whether test results are typed and not saved on screen now: signing out loses them, so its question asks first. */
export const unsavedTestResults = (): boolean => unsavedSensitiveTests.current

/**
 * Whether the account has health checks typed and not saved in this tab: on screen now, or kept for a reload on any
 * registration (HealthChecks.tsx keeps them as `health-checks:{account}:{facility}:{registration}`). Signing out deletes
 * what this tab keeps (forgetOutreachTab), so the sign-out question asks first while this is true. `null`: anyone's.
 * Never throws.
 */
export function unsavedHealthChecksFor(accountId: string | null): boolean {
  if (unsavedHealthChecks.current) return true
  try {
    const store = tabStore()
    if (!store) return false
    const own = `${PREFIX}health-checks:${accountId === null ? '' : `${accountId}:`}`
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index)
      if (!key?.startsWith(own)) continue
      // A draft with typed changes; one kept only because a save's answer was lost (no changes) is not counted.
      let draft: { changes?: Record<string, unknown> } | null = null
      try { draft = JSON.parse(store.getItem(key) ?? 'null') as { changes?: Record<string, unknown> } | null } catch { return true }
      if (draft && (!draft.changes || Object.keys(draft.changes).length > 0)) return true
    }
  } catch { /* nothing readable is kept */ }
  return false
}

/** This tab's own random id: the same after a reload of the tab, another in another tab. */
export function tabId(): string {
  const kept = readTab<string>('tab')
  if (kept) return kept
  const made = crypto.randomUUID()
  writeTab('tab', made)
  return made
}

/** What was cleared from this device past its 14 days: how many registrations, and people's health checks and sensitive results. */
export interface ClearedCounts {
  readonly registrations: number
  readonly checks: number
  readonly sensitive: number
}
const CLEARED = `${PREFIX}cleared:`
const count = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0)
// What the browser couldn't store: this page's memory of it, newer than what is stored. Never a copy of what is: read in another tab, it's gone there.
const clearedHere = new Map<string, ClearedCounts>()

/** What was cleared of this account's and not read yet, or null. */
export function clearedFor(accountId: string): ClearedCounts | null {
  let kept = clearedHere.get(accountId) ?? null
  try {
    const raw = kept ? null : JSON.parse(sharedStore()?.getItem(CLEARED + accountId) ?? 'null') as Partial<Record<keyof ClearedCounts, unknown>> | null
    if (raw && typeof raw === 'object') kept = { registrations: count(raw.registrations), checks: count(raw.checks), sensitive: count(raw.sensitive) }
  } catch { /* unreadable: nothing to say */ }
  return kept && kept.registrations + kept.checks + kept.sensitive > 0 ? kept : null
}

/** One more of these was cleared: kept until its owner has read it, on this device only. Never throws. */
export function noteCleared(accountId: string, what: keyof ClearedCounts): void {
  const before = clearedFor(accountId) ?? { registrations: 0, checks: 0, sensitive: 0 }
  const now = { ...before, [what]: before[what] + 1 }
  clearedHere.set(accountId, now)
  try {
    const store = sharedStore()
    if (!store) return
    store.setItem(CLEARED + accountId, JSON.stringify(now))
    clearedHere.delete(accountId)
  } catch { /* said on this page only */ }
}

/** The account has read it. Never throws. */
export function forgetCleared(accountId: string): void {
  clearedHere.delete(accountId)
  try { sharedStore()?.removeItem(CLEARED + accountId) } catch { /* nothing is kept */ }
}

/** Whose access to which group has ended, as their session showed, and since when: one key for each account and group. */
const ENDED = `${PREFIX}ended:`
const endedKey = (accountId: string, facilityId: string) => `${ENDED}${accountId}:${facilityId}`
/** That a second answer said so: which first one it goes with. Apart, as an older version of the site reads the first as a number. */
const ENDED_AGAIN = `${PREFIX}ended-again:`
const againKey = (accountId: string, facilityId: string) => `${ENDED_AGAIN}${accountId}:${facilityId}`
function endedSince(accountId: string, facilityId: string): number | null {
  try {
    const at = Number(sharedStore()?.getItem(endedKey(accountId, facilityId)) ?? Number.NaN)
    return Number.isFinite(at) ? at : null
  } catch { return null }
}
const endedKeys = (): string[] => {
  try {
    const store = sharedStore()
    return Array.from({ length: store?.length ?? 0 }, (_, index) => store?.key(index) ?? '').filter(key => key.startsWith(ENDED) || key.startsWith(ENDED_AGAIN))
  } catch { return [] }
}
/** `goes`: by the key of the first answer; the second goes with it. */
function dropEnded(goes: (key: string) => boolean): void {
  try {
    for (const key of endedKeys()) if (goes(key.replace(ENDED_AGAIN, ENDED))) sharedStore()?.removeItem(key)
  } catch { /* nothing is kept */ }
}

/**
 * This account's session no longer shows the group: remembered on this device, after signing out too, so what it saved for
 * that group goes past its 14 days, once that is sure (accessSurelyEnded, offlineQueue.ts). `now`: the time at Health ID,
 * as it wrote on that answer, not this device's own, which can be put right between two answers. Only on this device's
 * storage, which every tab reads: a page's own memory of it could outlive the group letting them in again. Never throws.
 */
export function noteAccessEnded(accountId: string, facilityId: string, now = heardAt() || Date.now()): void {
  const since = endedSince(accountId, facilityId)
  const first = since === null || since > now
  if (!first && now - since < ENDED_SURE_MS) return
  try { sharedStore()?.setItem(first ? endedKey(accountId, facilityId) : againKey(accountId, facilityId), String(first ? now : since)) } catch { /* not known: nothing goes early */ }
}
/** A later answer about the same session (`facilityIds`: where it works): a group shown again, or, of those already noted, still not. Never throws. */
export function noteAccessAnswer(accountId: string, facilityIds: readonly string[]): void {
  forgetAccessEnded(accountId, facilityIds)
  const own = endedKey(accountId, '')
  for (const key of endedKeys()) if (key.startsWith(own)) noteAccessEnded(accountId, key.slice(own.length))
}
/** The group let them in (again), as the session says, or an invitation accepted here (`accountId` null: anyone's). Never throws. */
export function forgetAccessEnded(accountId: string | null, facilityIds: readonly string[]): void {
  dropEnded(key => facilityIds.some(id => (accountId === null ? key.endsWith(`:${id}`) : key === endedKey(accountId, id))))
}
/** Only what these keep here still needs it: `kept` are the account and group of each thing left on this device. Never throws. */
export function keepAccessEndedOnly(kept: readonly { readonly accountId: string; readonly facilityId: string }[]): void {
  const needed = new Set(kept.map(entry => endedKey(entry.accountId, entry.facilityId)))
  dropEnded(key => !needed.has(key))
}
/** Someone here is in their group after all, and which one isn't known. Never throws. */
export const forgetEveryAccessEnded = (): void => dropEnded(() => true)
/** Whether the account's last session here no longer showed the group. */
export const accessEndedFor = (accountId: string, facilityId: string): boolean => endedSince(accountId, facilityId) !== null
/** How long after the first answer without the group a second one counts. */
export const ENDED_SURE_MS = 60 * 60 * 1000
/**
 * Whether the account's access to the group has ended for sure, with no answer since the first that shows it: a second
 * answer said so too, or 14 days have passed at Health ID since the first, as someone removed may never sign in here again.
 */
export function accessSurelyEnded(accountId: string, facilityId: string): boolean {
  const since = endedSince(accountId, facilityId)
  if (since === null) return false
  if (heardAt() - since >= KEPT_FOR_MS) return true
  try { return sharedStore()?.getItem(againKey(accountId, facilityId)) === String(since) } catch { return false }
}

/** No access was noted as ended before this day: a mark dated earlier is a wrong clock's, from the version before this one, and counts from now. */
const ENDED_SINCE = Date.parse('2026-12-30T00:00:00.000Z')
/**
 * Whether 14 days have passed at Health ID since the first answer without the group, and none since has shown it. What was
 * saved for it before is older still, so it goes though this device's own clock is wrong, which may never be put right.
 */
export function accessEndedLongAgo(accountId: string, facilityId: string): boolean {
  const since = endedSince(accountId, facilityId)
  if (since === null || !heardAt()) return false
  if (since >= ENDED_SINCE) return heardAt() - since >= KEPT_FOR_MS
  try { sharedStore()?.setItem(endedKey(accountId, facilityId), String(heardAt())) } catch { /* it stays */ }
  return false
}

const CLOCK = `${PREFIX}clock`
/** How long anything is kept on this device to be sent (offlineQueue.ts). */
export const KEPT_FOR_MS = 14 * 24 * 60 * 60 * 1000
/** How far this device's clock can be put back or forward and still be taken as right. */
export const CLOCK_SLACK_MS = 60 * 60 * 1000

const HEARD = `${PREFIX}heard`
/** How far this device's clock can be from the time at Health ID, as last heard, for anything to be cleared by it. */
const HEARD_SLACK_MS = 24 * 60 * 60 * 1000
// What couldn't be stored: this page's memory of it.
let heardHere = 0
// How far this device's clock was from the time on the last answer this page heard.
let clockOff = 0
function heardAt(): number {
  try { return Math.max(Number(sharedStore()?.getItem(HEARD)) || 0, heardHere) } catch { return heardHere }
}
/** Learns the time at Health ID from what it wrote on an answer: the latest is kept, also over a reload. Never throws. */
export function noteHeard(time: string | null | undefined): void {
  const at = Date.parse(time ?? '')
  if (Number.isFinite(at)) clockOff = Date.now() - at
  if (!(at > heardAt())) return
  try { sharedStore()!.setItem(HEARD, String(at)) } catch { heardHere = at }
}

/**
 * This device's clock, as outreach has seen it: the latest it ever read, the times it read while it was behind that (it
 * was wrong then), and when each thing kept with a date from such a time was first looked at with the clock right.
 */
interface SeenClock {
  readonly latest: number
  readonly behind: readonly (readonly [number, number])[]
  /** Behind when last read: the last of `behind` still goes on. */
  readonly wrong?: boolean
  readonly looks: Readonly<Record<string, number>>
}
let clockHere: SeenClock = { latest: 0, behind: [], looks: {} }
// What was last noted couldn't be written: this page's memory is newer.
let clockUnwritten = false

function seenClock(): SeenClock {
  try {
    const store = sharedStore()
    if (!store || clockUnwritten) return clockHere
    const raw = JSON.parse(store.getItem(CLOCK) ?? 'null') as Partial<SeenClock> | null
    return { latest: typeof raw?.latest === 'number' ? raw.latest : 0, behind: Array.isArray(raw?.behind) ? raw.behind : [], wrong: raw?.wrong === true, looks: raw?.looks && typeof raw.looks === 'object' ? raw.looks : {} }
  } catch { return clockHere }
}

function keepClock(clock: SeenClock): void {
  clockHere = clock
  try {
    sharedStore()?.setItem(CLOCK, JSON.stringify(clock))
    clockUnwritten = false
  } catch { clockUnwritten = true }
}

/**
 * Notes what the clock reads, each time something is kept on this device and each time what is kept is looked at. It can be
 * behind what it read before: a phone whose battery ran out, say, until it has signal. One that goes on so for 14 days is
 * right after all, and what it read before was not; never one days behind the time at Health ID. Never throws.
 */
export function noteClock(now = Date.now()): void {
  const seen = seenClock()
  const behindHealthId = now < heardAt() - HEARD_SLACK_MS
  if (now >= seen.latest - CLOCK_SLACK_MS && !behindHealthId) {
    if (now > seen.latest || seen.wrong) keepClock({ ...seen, latest: Math.max(now, seen.latest), wrong: false })
    return
  }
  // Behind since it was last read, however long ago that is: a phone is not used every day.
  const last = seen.wrong ? seen.behind.at(-1) : undefined
  const near = last && now >= last[0] - CLOCK_SLACK_MS ? last : undefined
  const others = seen.behind.filter(period => period !== near)
  const period = [Math.min(near?.[0] ?? now, now), Math.max(near?.[1] ?? now, now)] as const
  keepClock(period[1] - period[0] >= KEPT_FOR_MS && !behindHealthId ? { ...seen, latest: now, behind: others, wrong: false } : { ...seen, behind: [...others, period].slice(-5), wrong: true })
}

/** Whether the clock is not behind now, as far as is known, and within a day of the time at Health ID as last heard (never heard: not known). */
export const clockRight = (now: number): boolean => now >= seenClock().latest - CLOCK_SLACK_MS && Math.abs(now - heardAt()) <= HEARD_SLACK_MS

/** Whether an answer heard on this page showed the clock to be more than a day off: known, not only unheard of for a while. */
export const clockKnownWrong = (): boolean => Math.abs(clockOff) > HEARD_SLACK_MS
/** The time at Health ID as last heard, where the clock is known to be wrong (clockKnownWrong); else null. */
export const healthIdTime = (): number | null => (clockKnownWrong() ? heardAt() : null)

/** The date of what is kept now, with the clock noted where it outlasts the page (`durable`). */
export function dateKept(durable: boolean): string {
  const now = Date.now()
  if (durable) noteClock(now)
  return new Date(now).toISOString()
}

/** Whether the clock was behind when it read `at`, so what is dated so was saved some other day. */
export function clockWasBehind(at: number): boolean {
  return seenClock().behind.some(([from, to]) => at >= from && at <= to)
}

/** How long a first look is remembered: far longer than anything waits on a device that is seldom opened. */
const LOOKS_KEPT_MS = 365 * 24 * 60 * 60 * 1000
/** When something whose date can't be right (`name`) was first looked at: now, if never. */
export function firstLookAt(name: string, now: number): number {
  const seen = seenClock()
  const before = seen.looks[name]
  if (before !== undefined && before <= now + CLOCK_SLACK_MS) return before
  keepClock({ ...seen, looks: { ...Object.fromEntries(Object.entries(seen.looks).filter(([, at]) => now - at < LOOKS_KEPT_MS)), [name]: now } })
  return now
}

/**
 * How long something kept on a device whose own clock is wrong (`name`) has waited, by the time at Health ID (`heard`,
 * healthIdTime): from the first answer heard after it was looked at here. The answer before that may be older than the
 * thing itself, on a page left open without signal. Apart from the looks by the device's own clock (firstLookAt).
 */
export function waitedAtHealthId(name: string, heard: number): number {
  const [seen, from] = [`seen:${name}`, `from:${name}`]
  const at = firstLookAt(seen, heard)
  return heard > at ? heard - firstLookAt(from, heard) : 0
}

/** How long a cross-tab send lock holds when its tab never lets it go (closed while sending). */
export const STORAGE_LOCK_MS = 60_000

/**
 * A lock shared by the tabs of this browser, for a browser without Web Locks: the release, or null while another tab
 * holds it (for at most STORAGE_LOCK_MS). The same tab, reloaded, takes its own lock back at once. Where localStorage
 * can't be used, the lock is granted: Health ID's idempotency still keeps a registration from being made twice.
 */
export function claimStorageLock(name: string, now = Date.now()): (() => void) | null {
  const store = sharedStore()
  const key = `${PREFIX}lock:${name}`
  const me = tabId()
  try {
    if (!store) return () => undefined
    const held = parseLock(store.getItem(key))
    if (held && held.tab !== me && held.until > now) return null
    store.setItem(key, JSON.stringify({ tab: me, until: now + STORAGE_LOCK_MS }))
  } catch {
    return () => undefined
  }
  return () => {
    try { if (parseLock(store.getItem(key))?.tab === me) store.removeItem(key) } catch { /* gone already */ }
  }
}

function parseLock(raw: string | null): { tab: string; until: number } | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as { tab?: unknown; until?: unknown }
    return typeof value.tab === 'string' && typeof value.until === 'number' ? { tab: value.tab, until: value.until } : null
  } catch {
    return null
  }
}

/** The roles that exist only at an outreach group's own facility (as outreachGroup.tsx OUTREACH_GROUP_ROLES). */
const GROUP_ROLES: ReadonlySet<string> = new Set(['outreach_organiser', 'outreach_volunteer'])
const isGroup = (facility: Pick<Facility, 'roles'> | undefined | null) => facility?.roles.some(role => GROUP_ROLES.has(role)) ?? false

/**
 * Remembers, for this tab and account, the facility it now works at when that is an outreach group, so a reload lands
 * back there; any other facility forgets it (a reload then opens where Identity says, as before).
 */
export function rememberTabFacility(session: StaffSession): void {
  const facility = session.actor.facility
  writeTab(`facility:${session.actor.id}`, facility && isGroup(facility) ? facility.id : null)
}

/**
 * The outreach group this tab last chose, when the session read on a reload opened elsewhere and the group is still one
 * of the account's: the facility to choose again. Null otherwise, and never for anyone who never chose one in this tab.
 */
export function tabFacilityToRestore(session: StaffSession): string | null {
  const id = readTab<string>(`facility:${session.actor.id}`)
  if (!id || session.actor.facility?.id === id) return null
  return session.actor.facilities.some(facility => facility.id === id && isGroup(facility)) ? id : null
}

/** How long a claim code just made is kept for the slip, after which it is deleted. */
export const CLAIM_CODE_KEEP_MS = 15 * 60 * 1000

interface KeptClaimCode { readonly healthId: string; readonly claimCode: string; readonly until: number }
const claimKey = (accountId: string, facilityId: string, caseId: string) => `claim:${accountId}:${facilityId}:${caseId}`

/**
 * Keeps a claim code just made with no email or phone for this tab, for CLAIM_CODE_KEEP_MS, so the slip can still print
 * it after an accidental reload before it was written down. The screen never shows it again; it is deleted after that.
 */
export function keepClaimCode(accountId: string, facilityId: string, caseId: string, made: { healthId: string; claimCode: string }, now = Date.now()): void {
  dropExpiredClaimCodes(now)
  writeTab(claimKey(accountId, facilityId, caseId), { healthId: made.healthId, claimCode: made.claimCode, until: now + CLAIM_CODE_KEEP_MS } satisfies KeptClaimCode)
}

/** The claim code kept for this registration's Health ID, while its 15 minutes last; an expired one is deleted. */
export function keptClaimCode(accountId: string | undefined, facilityId: string, caseId: string, healthId: string | null | undefined,
  now = Date.now()): string | undefined {
  if (!accountId) return undefined
  dropExpiredClaimCodes(now)
  const kept = readTab<KeptClaimCode>(claimKey(accountId, facilityId, caseId))
  return kept && healthId && kept.healthId === healthId && typeof kept.claimCode === 'string' ? kept.claimCode : undefined
}

/** Deletes every claim code kept in this tab whose 15 minutes are up. Never throws. */
export function dropExpiredClaimCodes(now = Date.now()): void {
  try {
    const store = tabStore()
    if (!store) return
    const expired: string[] = []
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index)
      if (!key?.startsWith(`${PREFIX}claim:`)) continue
      const kept = readTab<KeptClaimCode>(key.slice(PREFIX.length))
      if (!kept || !(typeof kept.until === 'number' && kept.until > now)) expired.push(key)
    }
    for (const key of expired) store.removeItem(key)
  } catch { /* nothing to delete */ }
}

/**
 * How long a New registration half typed is kept after it was last changed. Long enough for a phone call or another app
 * mid-form (Chrome may discard the tab meanwhile, or the volunteer pulls the page down and reloads it); after that the
 * person met has most likely gone, and their details are not left in the tab for the next person registered.
 */
export const NEW_REGISTRATION_KEEP_MS = 60 * 60 * 1000

/** What a New registration half typed keeps: the fields typed, by their form names, the language and how they agreed. */
export interface NewRegistrationDraft {
  readonly fields: Readonly<Record<string, string>>
  readonly language: string
  /** How the volunteer chose that the person agreed (a guardian is chosen for an age under 18 by the age itself). */
  readonly chosenMethod: string
}
const newRegistrationKey = (accountId: string, facilityId: string) => `new-registration:${accountId}:${facilityId}`

/**
 * Where a New registration half typed is kept: this tab's storage (`tab`, at an outreach group: a reload loses nothing),
 * or the page's own memory only (`memory`, at a hospital, where nothing about the person is written to the browser's
 * storage: it lasts until the page is closed or reloaded). Either way for NEW_REGISTRATION_KEEP_MS at most, and signing
 * out forgets it.
 */
export type NewRegistrationPlace = 'tab' | 'memory'
const newRegistrationsInMemory = new Map<string, NewRegistrationDraft & { readonly until: number }>()
onForgetOutreachTab(() => newRegistrationsInMemory.clear())

/**
 * Keeps the New registration being typed for this tab (or this page's memory), account and facility, for
 * NEW_REGISTRATION_KEEP_MS from now; null forgets it (saved, discarded, or nothing typed). Never throws.
 */
export function keepNewRegistration(accountId: string, facilityId: string, draft: NewRegistrationDraft | null, now = Date.now(),
  where: NewRegistrationPlace = 'tab'): void {
  const key = newRegistrationKey(accountId, facilityId)
  if (where === 'memory') {
    if (draft) newRegistrationsInMemory.set(key, { fields: { ...draft.fields }, language: draft.language, chosenMethod: draft.chosenMethod, until: now + NEW_REGISTRATION_KEEP_MS })
    else newRegistrationsInMemory.delete(key)
    return
  }
  writeTab(key, draft ? { ...draft, until: now + NEW_REGISTRATION_KEEP_MS } : null)
}

/**
 * The New registration kept for this account and facility, in this tab (or this page's memory), while its time lasts;
 * one past its time, or not as it was kept, is deleted and null is returned.
 */
export function keptNewRegistration(accountId: string, facilityId: string, now = Date.now(), where: NewRegistrationPlace = 'tab'): NewRegistrationDraft | null {
  const key = newRegistrationKey(accountId, facilityId)
  if (where === 'memory') {
    const held = newRegistrationsInMemory.get(key)
    if (!held) return null
    if (!(held.until > now)) {
      newRegistrationsInMemory.delete(key)
      return null
    }
    return { fields: held.fields, language: held.language, chosenMethod: held.chosenMethod }
  }
  const kept = readTab<{ fields?: unknown; language?: unknown; chosenMethod?: unknown; until?: unknown }>(key)
  if (!kept) return null
  const fields = kept.fields && typeof kept.fields === 'object' && !Array.isArray(kept.fields) ? kept.fields as Record<string, unknown> : null
  const usable = fields && Object.values(fields).every(value => typeof value === 'string')
    && typeof kept.language === 'string' && typeof kept.chosenMethod === 'string' && typeof kept.until === 'number' && kept.until > now
  if (!usable) {
    writeTab(key, null)
    return null
  }
  return { fields: fields as Record<string, string>, language: kept.language as string, chosenMethod: kept.chosenMethod as string }
}

/**
 * The New registration kept for later that a form keeping its own in `where` may continue, and where it was found. At a
 * hospital (`memory`) that is the page's memory, or else one its No-signal page kept in this tab (that page keeps the
 * form for the tab, as at an outreach group: OfflineOutreach.tsx), so a registration begun with no signal is offered
 * once the signal is back. At an outreach group (`tab`), this tab's.
 */
export function newRegistrationToContinue(accountId: string, facilityId: string, where: NewRegistrationPlace, now = Date.now()):
  { readonly draft: NewRegistrationDraft; readonly from: NewRegistrationPlace } | null {
  const own = keptNewRegistration(accountId, facilityId, now, where)
  if (own) return { draft: own, from: where }
  const noSignal = where === 'memory' ? keptNewRegistration(accountId, facilityId, now, 'tab') : null
  return noSignal ? { draft: noSignal, from: 'tab' } : null
}

/**
 * Whether this tab (or this page's memory) keeps a New registration half typed for the account, at any facility, still
 * within its time: the sign-out question names it before signing out deletes it. `null`: for anyone. Never throws.
 */
export function halfTypedRegistrationFor(accountId: string | null, now = Date.now()): boolean {
  const inMemory = `new-registration:${accountId === null ? '' : `${accountId}:`}`
  for (const [key, held] of newRegistrationsInMemory) if (key.startsWith(inMemory) && held.until > now) return true
  try {
    const store = tabStore()
    if (!store) return false
    const own = `${PREFIX}${inMemory}`
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index)
      if (!key?.startsWith(own)) continue
      let kept: { until?: unknown } | null = null
      try { kept = JSON.parse(store.getItem(key) ?? 'null') as { until?: unknown } | null } catch { continue }
      if (kept && typeof kept.until === 'number' && kept.until > now) return true
    }
  } catch { /* nothing readable is kept */ }
  return false
}

import { isHidApiError } from '@hid/http'
import type { OutreachSensitiveTest, OutreachSensitiveTestCode, OutreachSensitiveTestInput, OutreachSensitiveTests } from '../../../staff/api'
import { healthIdUnavailable, noConnection, noConnectionAtAll, waitsForSignIn } from './offlineQueue'
import { CAMPAIGN_ENDED_CODE } from './screening'
import { endedTest, heldRow, heldRows, SENSITIVE_CLASH_CODES, SENSITIVE_NOT_ALLOWED, sensitiveInputOf, sensitiveRefusal, testSwitchedOff } from './sensitiveQueue'

/*
 * What is sent for the follow-ups typed on one person's page of "Follow-up needed" (FollowUpTests.tsx), and what is not.
 *
 * Online only: the page holds what is typed, and nothing of it is written to the phone. Several people work from one
 * list, and Outreach replaces a whole result with what is sent (hid-system docs/INTERFACE_CONTRACT.md 48.8), so:
 * - Only what this person typed is laid over what Health ID holds by then. Everything else goes back as it is held: a
 *   referral, a name or a tick that a colleague has cleared or corrected since stays as they left it.
 * - Where the very thing typed here is no longer what this person was last shown, it stays, the rest is saved, and the page
 *   asks once: it shows what is there now, and the next save puts this one in its place.
 * - A result a colleague has changed or withdrawn is never put back: its follow-up isn't sent.
 * - A save with no answer may have been stored. What Health ID holds is read before anything is said or sent again: what
 *   is there already is recorded, never sent twice and never said to have failed.
 * - Where what is there is what such a save sent, a colleague may have recorded the same: nothing Health ID answers tells
 *   one from the other. So the page asks then too, and never says that it was someone else. Nor does it where this person
 *   may have saved from elsewhere (`own`, followUpOwn.ts).
 * - While a save with no answer may still get there, and would change what is recorded now, this isn't settled: it stays
 *   among what is typed, and the page says so (`late`).
 */

/** The follow-up of one result. */
export interface Parts {
  readonly resultGivenInPerson: boolean
  readonly posttestCounselled: boolean
  readonly referredTo: string
}
export const PARTS = ['resultGivenInPerson', 'posttestCounselled', 'referredTo'] as const
type Changes = Partial<Parts>

/** What was typed for one result and isn't known to be saved. */
export interface Typed {
  /** The result it is about: once a colleague has recorded another, it is about nothing. */
  readonly result: string
  /** As typed. */
  readonly now: Changes
  /** What Health ID held for each of these when it was typed, or was last asked about. */
  readonly seen: Changes
  /**
   * What was sent with no answer, each time: it may be at Health ID. `on`: the version it was sent on, and as long as Health
   * ID holds that one it may still get there. `row`: this result's own version then, which rises only when it is changed.
   */
  readonly sent?: { readonly on: number; readonly row: number | undefined; readonly said: readonly Changes[] }
  /** The referral that was shown in place of this person's, and was not sent from here. Emptied after that, the box gives way to it. */
  readonly theirs?: string
  /** The box gave way: the referral in it is theirs, not typed here. Kept only while one sent before may still take its place. */
  readonly stays?: boolean
}
export type ByTest = Readonly<Partial<Record<OutreachSensitiveTestCode, Typed>>>

/** What Health ID holds in place of something typed here. */
export interface Ask {
  readonly there: string | boolean
  /** Whether someone else certainly recorded it. If not, it may be this person's own, from a save that got no answer. */
  readonly other: boolean
  /** A referral that is not known to be someone else's, and was not sent from here: the box, left empty, leaves it there. */
  readonly stays?: boolean
}
type Asks = Partial<Record<keyof Parts, Ask>>

/** As a save stores a text: no spaces at its ends, and one where there are several. */
export const squeeze = (value: string) => value.trim().replace(/\s+/g, ' ')
export const partsOf = (row: Partial<OutreachSensitiveTestInput> | undefined): Parts => ({
  resultGivenInPerson: row?.resultGivenInPerson === true, posttestCounselled: row?.posttestCounselled === true, referredTo: squeeze(row?.referredTo ?? ''),
})
const plain = (value: string | boolean | undefined) => (typeof value === 'string' ? squeeze(value) : value)

/** One more thing typed for a result (`row`, as Health ID holds it). */
export function typedInto<K extends keyof Parts>(typed: Typed | undefined, row: OutreachSensitiveTest, part: K, value: Parts[K]): Typed {
  const { stays, ...before }: Typed = typed ?? { result: row.result, now: {}, seen: {} }
  return { ...(stays && part !== 'referredTo' ? { stays } : {}), ...before, now: { ...before.now, [part]: value }, seen: part in before.now ? before.seen : { ...before.seen, [part]: partsOf(row)[part] } }
}
/** Every value of this part that was sent with no answer. */
const sentOf = ({ sent }: Typed, part: keyof Parts) => (sent?.said ?? []).flatMap(said => (part in said ? [said[part]] : []))
/** Whether this part of it is still to be saved: typed otherwise than it is held, or sent otherwise with no answer. */
export const stillOpen = (one: Typed, part: keyof Parts) => part in one.now
  && (plain(one.now[part]) !== one.seen[part] || sentOf(one, part).some(said => said !== plain(one.now[part])))
/** Only these parts of it, those it has. */
const only = <Of extends Partial<Record<keyof Parts, unknown>>>(of: Of, parts: readonly (keyof Parts)[]) => Object.fromEntries(parts.filter(part => of[part] !== undefined).map(part => [part, of[part]])) as Of
const codesOf = (typed: ByTest) => Object.keys(typed) as OutreachSensitiveTestCode[]
/** The tests something is typed for that isn't saved. */
export const unsavedIn = (typed: ByTest): OutreachSensitiveTestCode[] => codesOf(typed).filter(code => PARTS.some(part => stillOpen(typed[code]!, part)))

/** Whether anything sent has had no answer: what became of it isn't known, so it is never said not to be saved. */
export const unheard = (typed: ByTest): boolean => codesOf(typed).some(code => typed[code]!.sent !== undefined)

/** The version that one of them waits on, if any has had no answer: as long as Health ID holds it, it may still get there. */
export const waitsOn = (typed: ByTest): number | undefined => codesOf(typed).map(code => typed[code]!.sent?.on).find(on => on !== undefined)

/** Why nothing (more) was saved. */
export type FollowUpStop =
  /** No answer: it may have been saved. */
  | { readonly kind: 'unsure'; readonly why: 'signal' | 'slow' | 'unavailable' }
  /** Other people's saves came first each time. */
  | { readonly kind: 'crowded' }
  | { readonly kind: 'paused' }
  /** Their registration is gone, or its details were deleted. */
  | { readonly kind: 'gone'; readonly code: string }
  /** Their results aren't this membership's to see any more. */
  | { readonly kind: 'not-allowed' }
  /** `words`: main's own for this refusal, where it has any. */
  | { readonly kind: 'refused'; readonly words: string | null }

/** What a save came to. */
export interface FollowUpSave {
  /** What Health ID holds, as last read or answered. */
  readonly saved: OutreachSensitiveTests
  /** The tests switched on here, where Health ID has said. */
  readonly offered: readonly string[] | undefined
  /** What stays typed. */
  readonly typed: ByTest
  /** The tests with something typed here that Health ID holds, by its last answer. */
  readonly recorded: readonly OutreachSensitiveTestCode[]
  /** Not sent, as something else is there than this person was shown: what it is, by the last answer. The next save sends it. */
  readonly asks: Readonly<Partial<Record<OutreachSensitiveTestCode, Asks>>>
  /** Results a colleague changed or withdrew: their follow-up went nowhere. */
  readonly changed: readonly OutreachSensitiveTestCode[]
  /** A referral only emptied here, where a colleague has just written another: theirs stays. */
  readonly uncleared: readonly OutreachSensitiveTestCode[]
  /** A referral emptied once the page had shown a newer one in its place, or where a newer one may be someone else's: it stays. */
  readonly gave: readonly OutreachSensitiveTestCode[]
  /** What is there is as typed here, but a save sent before, with no answer, may still get there and change it. */
  readonly late: boolean
  /** Typed for a test that is switched off here. */
  readonly off: readonly OutreachSensitiveTestCode[]
  /** The campaign has ended, so what was recorded stays as it was. */
  readonly kept: readonly OutreachSensitiveTestCode[]
  /** Health ID has just said that the campaign has ended. */
  readonly endedNow: boolean
  /** Whether someone else has certainly saved for this person meanwhile. */
  readonly together: boolean
  readonly stop: FollowUpStop | null
}

/** How often one press sends when others keep saving first. */
const TRIES = 3
const GONE: ReadonlySet<string> = new Set(['OUTREACH_REGISTRATION_NOT_FOUND', 'OUTREACH_REGISTRATION_REDACTED'])

/** Health ID holds no results for them any more: everyone on the list had one, so their details were deleted. */
class NoResults extends Error {}
/** An answer in a shape this page doesn't read: what it did isn't known. */
class NotRead extends Error {}

/** Why a failure says nothing about whether a save was stored; null for Health ID's own answer. */
export function unsureWhy(caught: unknown): 'signal' | 'slow' | 'unavailable' | null {
  if (noConnectionAtAll(caught)) return 'signal'
  if (noConnection(caught)) return 'slow'
  return healthIdUnavailable(caught) || caught instanceof NotRead ? 'unavailable' : null
}
/** Whether a refusal means that their results can't be opened: never one about the session. */
export const mayNotRead = (caught: unknown) => isHidApiError(caught) && caught.status === 403 && !waitsForSignIn(caught)
/** Their registration is gone, or its details were deleted. */
export const goneCode = (caught: unknown): string | null => (caught instanceof NoResults ? 'OUTREACH_REGISTRATION_REDACTED' : isHidApiError(caught) && GONE.has(caught.code) ? caught.code : null)

function stopFor(caught: unknown): FollowUpStop {
  const gone = goneCode(caught)
  if (gone) return { kind: 'gone', code: gone }
  const why = unsureWhy(caught)
  if (why) return { kind: 'unsure', why }
  if (isHidApiError(caught) && caught.status === 423) return { kind: 'paused' }
  if (mayNotRead(caught)) return { kind: 'not-allowed' }
  return { kind: 'refused', words: sensitiveRefusal(caught) }
}

/** The result to send: as Health ID holds it, with only what was typed changed. Never what Outreach only answers (48.8.1). */
const entryOf = (row: OutreachSensitiveTest, { referredTo, ...ticks }: Changes): OutreachSensitiveTestInput =>
  ({ ...sensitiveInputOf(row), ...ticks, ...(referredTo === undefined ? {} : { referredTo: referredTo || null }) })

/** An Idempotency-Key: random, also in a browser with no randomUUID (an iPhone before iOS 15.4). */
function newKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** What is typed for one result while a save is going on. */
interface Going extends Typed {
  /** The parts that Health ID was found to hold as typed here. */
  readonly held: readonly (keyof Parts)[]
  readonly asks: Asks
}
type AllGoing = Readonly<Partial<Record<OutreachSensitiveTestCode, Going>>>
/** Whether this part is there as typed, while another sent before it, with no answer, may still get there and change it. */
const overtaken = (one: Going, part: keyof Parts) => one.held.includes(part) && stillOpen(one, part)

/**
 * Lays what is typed over what Health ID holds now. `closed`: the campaign has ended, so no referral is emptied. `own`:
 * what is there may be this person's own, saved from elsewhere.
 */
function lay(typed: AllGoing, now: OutreachSensitiveTests, closed: boolean, own: boolean) {
  const next: Partial<Record<OutreachSensitiveTestCode, Going>> = {}
  const changed: OutreachSensitiveTestCode[] = []
  const uncleared: OutreachSensitiveTestCode[] = []
  const gave: OutreachSensitiveTestCode[] = []
  let ours = false
  for (const code of codesOf(typed)) {
    const one = typed[code]!
    const row = heldRow(now, code)
    if (!row || row.result !== one.result) {
      if (one.held.length || PARTS.some(part => stillOpen(one, part))) changed.push(code)
      continue
    }
    const there = partsOf(row)
    const left: Record<string, unknown> = {}
    const seen: Record<string, unknown> = {}
    const held: (keyof Parts)[] = []
    const asks: Asks = {}
    // While Health ID still holds the version it was sent on, it may be on its way yet.
    const waits = one.sent?.on === now.version
    let marks: Pick<Typed, 'theirs' | 'stays'> = one.theirs === undefined ? {} : { theirs: one.theirs }
    // This result was changed more than once since something of it was sent with no answer: that may have been stored, and
    // taken off by a colleague.
    const undone = one.sent !== undefined && (row.version !== undefined && one.sent.row !== undefined ? row.version - one.sent.row : now.version - one.sent.on) > 1
    for (const part of PARTS) {
      const sent = sentOf(one, part)
      // What is there is what was sent from here with no answer. Or a colleague has recorded the same.
      const perhapsOurs = sent.some(said => said === there[part])
      if (perhapsOurs) ours = true
      if (!(part in one.now)) continue
      const [mine, before, theirs] = [plain(one.now[part]), one.seen[part], there[part]]
      // Put back as it was, and never sent: nothing was typed, and what is there stands.
      if (mine === before && !sent.length && !one.held.includes(part)) continue
      if (part === 'referredTo') {
        // Emptied after theirs was shown, and nothing of this person's has got there since: theirs stays.
        const gives = mine === '' && theirs !== '' && theirs === one.theirs && !perhapsOurs && !closed
        if (gives) gave.push(code)
        if (gives || one.stays) marks = {}
        if (gives || (one.stays && !perhapsOurs)) {
          // Once one sent before can't get there any more, nothing is open here. Until then, it is asked about if it does.
          if (!waits || !sent.length) continue
          left[part] = seen[part] = theirs
          held.push(part)
          marks = { stays: true }
          continue
        }
      }
      if (mine === theirs) held.push(part)
      else if (theirs !== before || (undone && sent.length)) {
        const other = theirs !== before && !perhapsOurs && !own
        // Written since, and not by a save known here. Whose it is may not be known (`own`): that changes the words, and not
        // what an emptied box does.
        const since = part === 'referredTo' && theirs !== before && !perhapsOurs
        // Only the old one was emptied here: a newer one is never cleared.
        if (mine === '' && other) { uncleared.push(code); continue }
        if (mine === '' && since && theirs !== '' && !closed) { gave.push(code); continue }
        asks[part] = { there: theirs, other, ...(since && !other ? { stays: true } : {}) }
        if (part === 'referredTo') marks = since ? { theirs: String(theirs) } : {}
      } else if (one.asks[part]) asks[part] = one.asks[part]
      left[part] = one.now[part]
      seen[part] = theirs
    }
    if (Object.keys(left).length || waits) {
      next[code] = { result: one.result, now: left as Changes, seen: seen as Changes, held, asks, ...(waits ? { sent: one.sent } : {}),
        ...('referredTo' in left ? marks : {}) }
    }
  }
  return { typed: next as AllGoing, changed, uncleared, gave, ours }
}

/** Saves what is typed for one person. Never throws: `stop` says why anything was not saved. */
export async function saveFollowUps({ typed, saved, offered: known, ended, own = () => false, read, put }: {
  readonly typed: ByTest
  /** What the page shows, as Health ID last answered it. */
  readonly saved: OutreachSensitiveTests
  readonly offered: readonly string[] | undefined
  /** The campaign has ended, for a membership that may not correct results after it (48.9). */
  readonly ended: boolean
  /** Whether what Health ID holds may be this person's own, saved from somewhere this page doesn't know of. */
  readonly own?: () => boolean
  readonly read: () => Promise<{ readonly sensitiveTests: OutreachSensitiveTests | null; readonly offers?: { readonly sensitiveTests?: unknown } }>
  readonly put: (tests: readonly OutreachSensitiveTestInput[], write: { readonly idempotencyKey: string; readonly version: number }) => Promise<{ readonly sensitiveTests: OutreachSensitiveTests }>
}): Promise<FollowUpSave> {
  let now = saved
  let work: AllGoing = Object.fromEntries(codesOf(typed).map(code => [code, { ...typed[code]!, held: [], asks: {} }]))
  let offered = known
  let closed = ended
  let endedNow = false
  let together = false
  const changed = new Set<OutreachSensitiveTestCode>()
  const uncleared = new Set<OutreachSensitiveTestCode>()
  const gave = new Set<OutreachSensitiveTestCode>()
  const kept = new Set<OutreachSensitiveTestCode>()
  // Refused at the campaign's end for something not typed here: left out of this save.
  const out = new Set<OutreachSensitiveTestCode>()
  const isOn = (code: string) => !offered || offered.includes(code)

  /** What Health ID holds now, with what is typed laid over it. `answered`: it is the answer to a save from here. */
  const hold = (held: OutreachSensitiveTests, answered = false) => {
    const laid = lay(work, held, closed, own())
    if (!answered && !own() && held.version !== now.version && !(laid.ours && held.version === now.version + 1)) together = true
    now = held
    work = laid.typed
    for (const code of laid.changed) changed.add(code)
    for (const code of laid.uncleared) uncleared.add(code)
    for (const code of laid.gave) gave.add(code)
    // One sent before has taken its place since: that is asked about, and it isn't said to stay.
    for (const code of codesOf(work)) if (work[code]!.asks.referredTo) gave.delete(code)
  }
  const look = async () => {
    const answer = await read()
    if (!answer) throw new NotRead()
    if (!answer.sensitiveTests) throw new NoResults()
    const offers = answer.offers?.sensitiveTests
    if (Array.isArray(offers)) offered = offers.filter((code): code is string => typeof code === 'string')
    hold(answer.sensitiveTests)
  }
  /** Once the campaign has ended, a tick isn't taken back and a referral isn't emptied: what is recorded shows again. */
  const keepRecorded = () => {
    for (const code of codesOf(work)) {
      const one = work[code]!
      const there = partsOf(heldRow(now, code))
      const taken = PARTS.filter(part => part in one.now && Boolean(there[part]) && !plain(one.now[part]))
      if (!taken.length) continue
      kept.add(code)
      work = { ...work, [code]: { ...one, now: only(one.now, PARTS.filter(part => !taken.includes(part))) } }
    }
  }
  /** What goes, by test: never what a question is out about, nor a test that is off or left out. */
  const toSend = () => new Map(codesOf(work).flatMap(code => {
    const one = work[code]!
    const parts = PARTS.filter(part => stillOpen(one, part) && !one.held.includes(part) && !one.asks[part])
    return parts.length && isOn(code) && !out.has(code) ? [[code, Object.fromEntries(parts.map(part => [part, plain(one.now[part])])) as Changes] as const] : []
  }))
  /** What was just sent got no answer. */
  const lost = (sending: ReadonlyMap<OutreachSensitiveTestCode, Changes>) => {
    work = { ...work, ...Object.fromEntries([...sending].map(([code, said]) => [code, { ...work[code]!, sent: { on: now.version, row: heldRow(now, code)?.version, said: [...(work[code]!.sent?.said ?? []), said] } }])) }
  }

  let stop: FollowUpStop | null = null
  try {
    // One with no answer may be there already, and a test switched off here may be on again.
    if (codesOf(work).some(code => work[code]!.sent) || unsavedIn(work).some(code => !isOn(code))) await look()
    else hold(saved)
    for (let clashes = 0; ;) {
      if (closed) keepRecorded()
      const sending = toSend()
      if (sending.size === 0) break
      try {
        const answer = await put([...sending].map(([code, said]) => entryOf(heldRow(now, code)!, said)), { idempotencyKey: newKey(), version: now.version })
        if (!answer?.sensitiveTests) throw new NotRead()
        hold(answer.sensitiveTests, true)
        break
      } catch (caught) {
        const off = testSwitchedOff(caught) as OutreachSensitiveTestCode | null
        if (off && sending.has(off)) {
          // Nothing of this save was written: the others go without it.
          offered = (offered ?? heldRows(now).map(({ test }) => test)).filter(code => code !== off)
        } else if (isHidApiError(caught) && caught.code === CAMPAIGN_ENDED_CODE) {
          endedNow = closed = true
          const test = endedTest(caught) as OutreachSensitiveTestCode | null
          const before = work
          keepRecorded()
          for (const code of test && sending.has(test) ? [test] : sending.keys()) {
            if (work[code] !== before[code]) continue
            out.add(code)
            kept.add(code)
          }
        } else if (isHidApiError(caught) && (caught.status === 412 || SENSITIVE_CLASH_CODES.has(caught.code))) {
          await look()
          clashes += 1
          if (clashes >= TRIES && toSend().size > 0) { stop = { kind: 'crowded' }; break }
        } else if (unsureWhy(caught)) {
          lost(sending)
          // Looked for at once: said to be saved where it is.
          try { await look() } catch (again) { if (!unsureWhy(again)) throw again }
          if (toSend().size > 0) stop = { kind: 'unsure', why: unsureWhy(caught)! }
          break
        } else if (mayNotRead(caught)) {
          // Only saving may be refused: whether their results may still be seen is asked.
          try { await look() } catch (again) { if (!unsureWhy(again)) throw again }
          stop = { kind: 'refused', words: SENSITIVE_NOT_ALLOWED }
          break
        } else throw caught
      }
    }
  } catch (caught) {
    stop = stopFor(caught)
  }
  // By the last answer: a colleague may have changed again what was found, or asked about, earlier in this press.
  const left: Partial<Record<OutreachSensitiveTestCode, Typed>> = {}
  const asks: Partial<Record<OutreachSensitiveTestCode, Asks>> = {}
  for (const code of codesOf(work)) {
    const { held, asks: asked, ...one } = work[code]!
    // One that is there as typed stays too while another, sent before with no answer, may still take its place.
    const rest = PARTS.filter(part => part in one.now && (!held.includes(part) || overtaken(work[code]!, part)))
    if (rest.length || one.sent) left[code] = { ...one, now: only(one.now, rest) }
    if (rest.some(part => asked[part])) asks[code] = only(asked, rest)
  }
  const going = codesOf(work).map(code => ({ code, one: work[code]! }))
  const there = (codes: ReadonlySet<OutreachSensitiveTestCode>) => [...codes].filter(code => partsOf(heldRow(now, code)).referredTo)
  return { saved: now, offered, typed: left, asks, changed: [...changed], uncleared: there(uncleared), gave: there(gave), kept: [...kept], endedNow, together, stop,
    recorded: going.filter(({ one }) => one.held.some(part => part !== 'referredTo' || !one.stays)).map(({ code }) => code),
    off: going.filter(({ code, one }) => !isOn(code) && PARTS.some(part => stillOpen(one, part) && !one.held.includes(part))).map(({ code }) => code),
    late: going.some(({ one }) => PARTS.some(part => overtaken(one, part))) }
}

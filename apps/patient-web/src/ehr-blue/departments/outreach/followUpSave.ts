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
 * - Where a colleague has changed the very thing typed here, theirs stays, the rest is saved, and the page asks once: it
 *   shows what is there now, and the next save puts this one in its place.
 * - A result a colleague has changed or withdrawn is never put back: its follow-up isn't sent.
 * - A save with no answer may have been stored. What Health ID holds is read before anything is said or sent again: what
 *   is there already is recorded, never sent twice and never said to have failed.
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
  /** What was sent with no answer, on which version: it may be at Health ID. */
  readonly sent?: { readonly on: number; readonly said: Changes }
}
export type ByTest = Readonly<Partial<Record<OutreachSensitiveTestCode, Typed>>>

/** As a save stores a text: no spaces at its ends, and one where there are several. */
export const squeeze = (value: string) => value.trim().replace(/\s+/g, ' ')
export const partsOf = (row: Partial<OutreachSensitiveTestInput> | undefined): Parts => ({
  resultGivenInPerson: row?.resultGivenInPerson === true, posttestCounselled: row?.posttestCounselled === true, referredTo: squeeze(row?.referredTo ?? ''),
})
const plain = (value: string | boolean | undefined) => (typeof value === 'string' ? squeeze(value) : value)

/** One more thing typed for a result (`row`, as Health ID holds it). */
export function typedInto<K extends keyof Parts>(typed: Typed | undefined, row: OutreachSensitiveTest, part: K, value: Parts[K]): Typed {
  const before = typed ?? { result: row.result, now: {}, seen: {} }
  return { ...before, now: { ...before.now, [part]: value }, seen: part in before.now ? before.seen : { ...before.seen, [part]: partsOf(row)[part] } }
}
/** Whether this part of it is still to be saved: typed otherwise than it is held, or sent otherwise with no answer. */
export const stillOpen = ({ now, seen, sent }: Typed, part: keyof Parts) => part in now
  && (plain(now[part]) !== seen[part] || (sent !== undefined && part in sent.said && sent.said[part] !== plain(now[part])))
const codesOf = (typed: ByTest) => Object.keys(typed) as OutreachSensitiveTestCode[]
/** The tests something is typed for that isn't saved. */
export const unsavedIn = (typed: ByTest): OutreachSensitiveTestCode[] => codesOf(typed).filter(code => PARTS.some(part => stillOpen(typed[code]!, part)))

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
  /** The tests with something typed here that Health ID holds now. */
  readonly recorded: readonly OutreachSensitiveTestCode[]
  /** Not sent, as a colleague has changed it: what is there now. The next save sends it. */
  readonly asks: Readonly<Partial<Record<OutreachSensitiveTestCode, Changes>>>
  /** Results a colleague changed or withdrew: their follow-up went nowhere. */
  readonly changed: readonly OutreachSensitiveTestCode[]
  /** A referral only emptied here, where a colleague has just written another: theirs stays. */
  readonly uncleared: readonly OutreachSensitiveTestCode[]
  /** Typed for a test that is switched off here. */
  readonly off: readonly OutreachSensitiveTestCode[]
  /** The campaign has ended, so what was recorded stays as it was. */
  readonly kept: readonly OutreachSensitiveTestCode[]
  /** Health ID has just said that the campaign has ended. */
  readonly endedNow: boolean
  /** Whether someone else saved for this person meanwhile. */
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

/** Lays what is typed over what Health ID holds now. */
function lay(typed: ByTest, held: OutreachSensitiveTests) {
  const next: Partial<Record<OutreachSensitiveTestCode, Typed>> = {}
  const asks: Partial<Record<OutreachSensitiveTestCode, Changes>> = {}
  const recorded: OutreachSensitiveTestCode[] = []
  const changed: OutreachSensitiveTestCode[] = []
  const uncleared: OutreachSensitiveTestCode[] = []
  let ours = false
  for (const code of codesOf(typed)) {
    const one = typed[code]!
    const row = heldRow(held, code)
    if (!row || row.result !== one.result) {
      if (PARTS.some(part => stillOpen(one, part))) changed.push(code)
      continue
    }
    const there = partsOf(row)
    const now: Record<string, unknown> = {}
    const seen: Record<string, unknown> = {}
    let done = false
    for (const part of PARTS) {
      if (!(part in one.now)) continue
      const [mine, before, theirs] = [plain(one.now[part]), one.seen[part], there[part]]
      const was = one.sent && part in one.sent.said ? one.sent : undefined
      // What is there is what this page sent, though its answer never came.
      const landed = was !== undefined && was.said[part] === theirs && theirs !== before
      if (landed) ours = true
      if (mine === theirs) { done ||= mine !== before || was !== undefined; continue }
      // Put back as it was: theirs stands, unless what is there is what this page sent before.
      if (mine === before && !landed) continue
      // Sent before with no answer, and more than one save since: it may have been stored, and taken off by a colleague.
      const undone = was !== undefined && !landed && held.version > was.on + 1
      if (!landed && (theirs !== before || undone)) {
        if (mine === '') { uncleared.push(code); continue }
        asks[code] = { ...asks[code], [part]: theirs }
      }
      now[part] = one.now[part]
      seen[part] = theirs
    }
    if (done) recorded.push(code)
    if (Object.keys(now).length) next[code] = { result: one.result, now: now as Changes, seen: seen as Changes }
  }
  return { typed: next as ByTest, asks, recorded, changed, uncleared, ours }
}

/** Saves what is typed for one person. Never throws: `stop` says why anything was not saved. */
export async function saveFollowUps({ typed, saved, offered: known, ended, read, put }: {
  readonly typed: ByTest
  /** What the page shows, as Health ID last answered it. */
  readonly saved: OutreachSensitiveTests
  readonly offered: readonly string[] | undefined
  /** The campaign has ended, for a membership that may not correct results after it (48.9). */
  readonly ended: boolean
  readonly read: () => Promise<{ readonly sensitiveTests: OutreachSensitiveTests | null; readonly offers?: { readonly sensitiveTests?: unknown } }>
  readonly put: (tests: readonly OutreachSensitiveTestInput[], write: { readonly idempotencyKey: string; readonly version: number }) => Promise<{ readonly sensitiveTests: OutreachSensitiveTests }>
}): Promise<FollowUpSave> {
  let now = saved
  let work = typed
  let offered = known
  let closed = ended
  let endedNow = false
  let together = false
  let asks: Partial<Record<OutreachSensitiveTestCode, Changes>> = {}
  const recorded = new Set<OutreachSensitiveTestCode>()
  const changed = new Set<OutreachSensitiveTestCode>()
  const uncleared = new Set<OutreachSensitiveTestCode>()
  const kept = new Set<OutreachSensitiveTestCode>()
  // Refused at the campaign's end for something not typed here: left out of this save.
  const out = new Set<OutreachSensitiveTestCode>()
  const isOn = (code: string) => !offered || offered.includes(code)

  /** What Health ID holds now, with what is typed laid over it. */
  const hold = (held: OutreachSensitiveTests) => {
    const laid = lay(work, held)
    if (held.version !== now.version && !(laid.ours && held.version === now.version + 1)) together = true
    now = held
    work = laid.typed
    for (const code of codesOf(laid.asks as ByTest)) asks = { ...asks, [code]: { ...asks[code], ...laid.asks[code] } }
    for (const code of laid.recorded) recorded.add(code)
    for (const code of laid.changed) changed.add(code)
    for (const code of laid.uncleared) uncleared.add(code)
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
      const rest = Object.fromEntries(Object.entries(one.now).filter(([part]) => !taken.includes(part as keyof Parts))) as Changes
      work = { ...work, [code]: { ...one, now: rest } }
    }
  }
  /** What goes, by test: never what a question is out about, nor a test that is off or left out. */
  const toSend = () => new Map(codesOf(work).flatMap(code => {
    const one = work[code]!
    const parts = PARTS.filter(part => stillOpen(one, part) && !(asks[code] && part in asks[code]!))
    return parts.length && isOn(code) && !out.has(code) ? [[code, Object.fromEntries(parts.map(part => [part, plain(one.now[part])])) as Changes] as const] : []
  }))
  const marked = (sending: ReadonlyMap<OutreachSensitiveTestCode, Changes>): ByTest => ({ ...work, ...Object.fromEntries([...sending].map(([code, said]) => [code, { ...work[code]!, sent: { on: now.version, said } }])) })

  let stop: FollowUpStop | null = null
  try {
    // One with no answer may be there already, and a test switched off here may be on again.
    if (codesOf(work).some(code => work[code]!.sent) || unsavedIn(work).some(code => !isOn(code))) await look()
    for (let clashes = 0; ;) {
      if (closed) keepRecorded()
      const sending = toSend()
      if (sending.size === 0) break
      try {
        const answer = await put([...sending].map(([code, said]) => entryOf(heldRow(now, code)!, said)), { idempotencyKey: newKey(), version: now.version })
        if (!answer?.sensitiveTests) throw new NotRead()
        work = marked(sending)
        hold(answer.sensitiveTests)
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
          work = marked(sending)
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
  const open = unsavedIn(work)
  return { saved: now, offered, typed: work, recorded: [...recorded], asks: Object.fromEntries(Object.entries(asks).filter(([code]) => open.includes(code as OutreachSensitiveTestCode))),
    changed: [...changed], uncleared: [...uncleared], off: open.filter(code => !isOn(code)), kept: [...kept], endedNow, together, stop }
}

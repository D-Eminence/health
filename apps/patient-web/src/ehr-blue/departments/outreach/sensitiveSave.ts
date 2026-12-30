import { staffApi, type OutreachSensitiveTestCode, type OutreachSensitiveTestInput, type OutreachSensitiveTests } from '../../../staff/api'
import { isHidApiError, isStoppedRequest } from '@hid/http'
import { claimSensitive, givesNoReason, healthIdUnavailable, noConnection, waitsForSignIn, sessionWait, type SessionWait, type WaitReason } from './offlineQueue'
import {
  changeSensitive, deliverSensitive, heldRow, heldRows, ownRecorded, refusedTest, sameTestResult, sensitiveChanged, sensitiveKeptIn, sensitiveRefusal, sensitiveRefusalKept, stopOf, takeRefused, toSend,
  type PendingSensitiveTests, type SensitiveChange, type SensitiveStore,
} from './sensitiveQueue'
import { CAMPAIGN_ENDED_REFUSED, CAMPAIGN_ENDED_REFUSED_PAGE } from './screening'

/*
 * One save of sensitive results from a page (SensitiveTests.tsx). The page and the phone's own sending never send, or take
 * back, the same results at the same time:
 *
 * 1. What is kept for the registration is claimed, as every sender claims it (offlineQueue.ts).
 * 2. The save is written there first, with what is taken back in the same step, so nothing typed is lost whatever comes
 *    next. On Health ID Outreach's own site that is this phone's store; on the hospital EHR's site it is this page's
 *    memory only, and goes when the page is left.
 * 3. What is there is sent and judged by the queue's own rules (deliverSensitive). The one difference: a result just chosen
 *    here goes over someone else's different result, and the page says so (the owner's decision of 17 Dec 2026). Who tested,
 *    counselled or agreed, entered alone for a result sent before, never puts that result back over another recorded since.
 * 4. A result typed here that Health ID refused comes back out, and is still on the page; the others go without it. One
 *    that corrected a result kept on this phone stays there, stopped: the one it corrected is never sent again. So does one
 *    refused because the campaign has ended.
 */

export interface SensitiveSave extends Omit<SensitiveChange, 'entryId' | 'sending' | 'only' | 'wanted'> {
  /** Whether to send it now: not with no signal when the page was opened, nor for a registration still on this device. */
  readonly send: boolean
  /** Whether it was given up since: not written yet, it never is; written, it isn't sent, and its page takes it off again (`onWrite`). */
  readonly givenUp?: () => boolean
  /**
   * Those of `tests` that are a follow-up of the result on screen (a tick, a referral), no result typed: never sent over
   * someone else's different one.
   */
  readonly followUp?: ReadonlySet<string>
  /**
   * Those of `tests` added to (a tick, a referral) whose result was chosen in an earlier save and is still to reach Health ID:
   * this volunteer's own, so never dropped, but not chosen now. Where someone else has recorded another it is stopped, to be
   * checked, as when the phone sends it.
   */
  readonly earlier?: ReadonlySet<string>
  /**
   * Those of `followUp` on a result Health ID was shown to hold, with nothing of this page's own unanswered there: like a
   * name alone, nothing of them is kept once someone else has recorded another. Any other is stopped, to be checked.
   */
  readonly adds?: ReadonlySet<string>
  /** What the page shows as held at Health ID (undefined: nothing was read): anything else there is someone else's save. */
  readonly known: OutreachSensitiveTests | null | undefined
  /** Everything this device put, or may have put, at Health ID while the page was open: never someone else's save. */
  readonly ours?: readonly OutreachSensitiveTestInput[]
  /** Held by this page's memory alone: no other sender can have it, so nothing is claimed (a claim can write to the browser's storage). */
  readonly here?: boolean
}

/** Whether a result taken back to "Not recorded" is at Health ID: the same result, someone else's other one, none, or not known. */
export type Recalled = 'own' | 'theirs' | 'none' | 'unknown'

export interface SensitiveSaved {
  readonly outcome:
    /** `left`: put back as it was, but someone else's newer result stays. */
    | { readonly kind: 'sent'; readonly left: readonly OutreachSensitiveTestCode[] }
    /** Nothing was left to send. */
    | { readonly kind: 'none' }
    /**
     * Still to be sent. `why`: no signal, Health ID unavailable, the session ended, the outreach group is paused, other
     * people's saves came first each time ('crowded'), it wasn't to be sent now ('later'), or the phone or another page is
     * sending it just now ('sending').
     */
    | { readonly kind: 'waiting'; readonly why: WaitReason | SessionWait | 'paused' | 'crowded' | 'later' | 'sending' }
    /** All of it refused, with Health ID's answer. */
    | { readonly kind: 'refused'; readonly caught: unknown }
  /** Each result typed here that Health ID refused: why, in fixed words (null: an answer none of them covers), and its answer. */
  readonly refused: readonly { readonly test: OutreachSensitiveTestCode; readonly refusal: string | null; readonly caught: unknown }[]
  /** Results typed here that took, or are to take, the place of someone else's different ones. */
  readonly over: readonly OutreachSensitiveTestCode[]
  /** Results that were only added to, and weren't: someone else has recorded another result since. */
  readonly passed: readonly OutreachSensitiveTestCode[]
  /** The same, where it is another page of this phone that has kept another result since. */
  readonly newer: readonly OutreachSensitiveTestCode[]
  /** Someone else saved for this person since the page last read. */
  readonly together: boolean
  /** What is still kept for this registration. */
  readonly kept: PendingSensitiveTests | null
  /** What Health ID holds, as it last said (undefined: it didn't). */
  readonly held: OutreachSensitiveTests | null | undefined
  /** Taken back before they were ever sent. */
  readonly taken: readonly OutreachSensitiveTestCode[]
  /** Taken back after they may have been sent. */
  readonly recalled: readonly { readonly test: OutreachSensitiveTestCode; readonly at: Recalled }[]
  /** Everything this device may have put at Health ID with no answer. */
  readonly own: readonly OutreachSensitiveTestInput[]
}

/** How long a save waits for a send of the same results already on its way, before it leaves them to the phone's own sending. */
const CLAIM_TRIES = 24
const CLAIM_WAIT_MS = 125

/** Saves, sends and answers what it came to. Throws only when it can't be written at all: nothing was then changed or sent. */
export async function saveSensitive(store: SensitiveStore, { send, givenUp, known, ours = [], here = false, followUp: added, earlier, adds, ...change }: SensitiveSave): Promise<SensitiveSaved> {
  // What is kept now; as last known (`last`) where it can't be read just now, never said to be gone.
  const kept = async (last: PendingSensitiveTests | null) => {
    const now = await sensitiveKeptIn(store, change.accountId, change.facilityId, change.target)
    return now === 'unreadable' ? last : now
  }
  const was = await kept(null)
  // Changed back to what is on record, after another result this page sent had no answer: a result of its own, whatever else was ticked.
  const followUp = added && new Set([...added].filter(code => !here || !was?.tests.some(({ test, result }) => test === code && result !== change.tests.find(row => row.test === code)?.result)))
  const entryId = was?.entryId ?? crypto.randomUUID()
  const claim = here ? async () => () => undefined : claimSensitive
  let release = await claim(entryId)
  // On their way already: whatever comes of it, they may be at Health ID.
  const sending = release ? [] : toSend(was!)
  for (let tries = 0; !release && tries < CLAIM_TRIES && !givenUp?.(); tries += 1) {
    await new Promise(resolve => { setTimeout(resolve, CLAIM_WAIT_MS) })
    release = await claim(entryId)
  }
  try {
    const only = followUp && [...followUp].filter(code => here || adds?.has(code))
    const nameOnly = only?.length ? new Set([...(change.nameOnly ?? []), ...only]) : change.nameOnly
    const { entry, before, taken, recalled, own, newer } = await changeSensitive(store, {
      ...change, ...(nameOnly ? { nameOnly } : {}), ...(givenUp ? { wanted: () => !givenUp() } : {}), entryId, sending: release === null, only: here, own: [...(change.own ?? []), ...sending],
    })
    // Kept from another page since it was looked for: that one is claimed, not this.
    if (entry && entry.entryId !== entryId) { release?.(); release = await claim(entry.entryId) }
    const typed = new Set<string>(change.tests.map(({ test }) => test).filter(test => !nameOnly?.has(test) && !followUp?.has(test) && !earlier?.has(test)))
    const passed = new Set<OutreachSensitiveTestCode>()
    let held: OutreachSensitiveTests | null | undefined
    let together = false
    // Recorded before by this same person: never said to be someone else's.
    let mineBefore: ReadonlySet<string> = new Set()
    const onRead = (now: OutreachSensitiveTests | null) => {
      held = now
      mineBefore = new Set(heldRows(now).filter(row => ownRecorded(row, change.membershipId)).map(({ test }) => test))
      together ||= known !== undefined && heldRows(now).some(row => !mineBefore.has(row.test) && !sameTestResult(row, heldRow(known, row.test)) && ![...own, ...ours].some(mine => mine.test === row.test && sameTestResult(row, mine)))
    }
    let outcome: SensitiveSaved['outcome'] = { kind: 'none' }
    let refused: SensitiveSaved['refused'] = []
    let over: readonly OutreachSensitiveTestCode[] = []
    if (entry && (!send || givenUp?.() || !('caseId' in entry.target))) outcome = { kind: 'waiting', why: 'later' }
    else if (entry && !release) outcome = { kind: 'waiting', why: 'sending' }
    else if (entry) {
      // Health ID's answers: to one test it named, or to all of them.
      const answers = new Map<string | null, unknown>()
      try {
        const sent = await deliverSensitive(store, entry, { insist: typed, ...(givenUp ? { givenUp } : {}), look: true, onRead, onRefused: caught => { answers.set(refusedTest(caught), caught) },
          onPassed: tests => { for (const test of tests) passed.add(test) } })
        if (sent.kind === 'sent') { held = sent.saved; over = sent.over ?? [] }
        outcome = sent.kind === 'sent' ? { kind: 'sent', left: sent.left ?? [] } : sent.kind === 'waiting' ? { kind: 'waiting', why: sent.crowded ? 'crowded' : sent.paused ? 'paused' : 'sending' }
          : sent.kind === 'refused' ? { kind: 'refused', caught: [...answers.values()].at(-1) } : { kind: 'none' }
      } catch (caught) {
        if (noConnection(caught)) outcome = { kind: 'waiting', why: 'connection' }
        else if (healthIdUnavailable(caught) || givesNoReason(caught)) outcome = { kind: 'waiting', why: 'unavailable' }
        // The session ended before these were looked at: they were never judged, and go once someone signs in again.
        else if (waitsForSignIn(caught) || isStoppedRequest(caught)) outcome = { kind: 'waiting', why: sessionWait(caught, change.facilityId) }
        // This phone's store failed on the way, not Health ID: they are still kept there, and go later.
        else if (!here && !isHidApiError(caught)) outcome = { kind: 'waiting', why: 'sending' }
        else outcome = { kind: 'refused', caught }
      }
      const now = await kept(entry)
      if (outcome.kind === 'waiting') over = now?.over ?? []
      // One put back as it was, held by this page alone and still to be sent when Health ID refused: it stays typed there too.
      const putBack = here ? (change.back ?? []).flatMap(({ to }) => (to && now?.tests.some(({ test }) => test === to.test) ? [to] : [])) : []
      refused = [...change.tests, ...putBack].flatMap(({ test }) => {
        const why = stopOf(now, test)
        if (outcome.kind !== 'refused' && (why === undefined || why === 'clash')) return []
        const caught = answers.get(test) ?? (outcome.kind === 'refused' ? outcome.caught : answers.get(null))
        const refusal = why && why !== 'clash' ? why.refusal : sensitiveRefusal(caught)
        // Held by this page alone: never said to be on the phone.
        return [{ test, refusal: here && refusal === CAMPAIGN_ENDED_REFUSED ? CAMPAIGN_ENDED_REFUSED_PAGE : refusal, caught }]
      })
      if (refused.length) {
        // Refused as the campaign has ended: it stays on the phone as typed, stopped, to be read until the organiser is told.
        const ended = refused.filter(({ refusal }) => refusal === CAMPAIGN_ENDED_REFUSED).map(({ test }) => test)
        const corrected = new Set<string>(here ? [] : [...(before?.tests ?? []).map(({ test }) => test), ...ended])
        await takeRefused(store, entry.entryId, new Set(refused.map(({ test }) => test)), corrected, sensitiveRefusalKept(refused.at(-1)!.caught))
      }
    }
    // Taken back after it may have been sent: only Health ID can say whether it holds it.
    if (recalled.length && held === undefined && release && 'caseId' in change.target && (outcome.kind !== 'waiting' || outcome.why === 'later')) {
      held = await staffApi.outreachSensitiveTests(change.facilityId, change.target.caseId).then(answer => answer?.sensitiveTests ?? null, () => undefined)
    }
    const where = (test: OutreachSensitiveTestCode): Recalled => {
      if (held === undefined || !release) return 'unknown'
      const row = heldRow(held, test)
      return !row ? 'none' : own.some(mine => mine.test === test && mine.result === row.result) ? 'own' : 'theirs'
    }
    return { outcome, refused: refused.filter(({ test }) => !passed.has(test)), over: over.filter(test => !mineBefore.has(test)), passed: [...passed], newer, together, kept: await kept(outcome.kind === 'waiting' ? entry : null), held, taken, own, recalled: recalled.map(test => ({ test, at: where(test) })) }
  } finally {
    release?.()
    sensitiveChanged()
  }
}

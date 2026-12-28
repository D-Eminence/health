import { staffApi, type OutreachSensitiveTestCode, type OutreachSensitiveTestInput, type OutreachSensitiveTests } from '../../../staff/api'
import { claimSensitive, healthIdUnavailable, noConnection, type WaitReason } from './offlineQueue'
import {
  changeSensitive, deliverSensitive, heldRow, heldRows, revertSensitive, sameTestResult, sensitiveChanged, sensitiveKeptIn, sensitiveRefusal, stopOf, toSend,
  type LayOver, type PendingSensitiveTests, type SensitiveChange, type SensitiveStore,
} from './sensitiveQueue'

/*
 * One save of sensitive results from a page (SensitiveTests.tsx, and FollowUpTests.tsx for a follow-up). The page and the phone's own sending never send, or take
 * back, the same results at the same time:
 *
 * 1. What is kept for the registration is claimed, as every sender claims it (offlineQueue.ts).
 * 2. The save is written there first, with what is taken back in the same step, so nothing typed is lost whatever comes
 *    next. On Health ID Outreach's own site that is this phone's store; on the hospital EHR's site it is this page's
 *    memory only, and goes when the page is left.
 * 3. What is there is sent and judged by the queue's own rules (deliverSensitive). The one difference: a result just typed
 *    here goes over someone else's different result, and the page says so (the owner's decision of 17 Dec 2026).
 * 4. A result typed here that Health ID refused comes back out, and is still on the page; the others go without it.
 */

export interface SensitiveSave extends Omit<SensitiveChange, 'entryId' | 'sending'> {
  /** Whether to send it now: not with no signal when the page was opened, nor for a registration still on this device. */
  readonly send: boolean
  /** What the page shows as held at Health ID (undefined: nothing was read): anything else there is someone else's save. */
  readonly known: OutreachSensitiveTests | null | undefined
  /** Only part of a result is changed here: how it is put on top of what Health ID holds, in place of going over it. */
  readonly lay?: LayOver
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
     * Still to be sent. `why`: no signal, Health ID unavailable, other people's saves came first each time ('crowded'), it
     * wasn't to be sent now ('later'), or the phone or another page is sending it just now ('sending').
     */
    | { readonly kind: 'waiting'; readonly why: WaitReason | 'crowded' | 'later' | 'sending' }
    /** All of it refused. */
    | { readonly kind: 'refused' }
  /** What Health ID refused of the results typed here: which, in fixed words (null: an answer none of them covers), and its answer. */
  readonly refused?: { readonly tests: readonly OutreachSensitiveTestCode[]; readonly refusal: string | null; readonly caught: unknown }
  /** Changes that couldn't go on top of what Health ID holds now (`lay`): nothing of them is kept or sent. */
  readonly dropped: readonly OutreachSensitiveTestCode[]
  /** Results typed here that took, or are to take, the place of someone else's different ones. */
  readonly over: readonly OutreachSensitiveTestCode[]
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
export async function saveSensitive(store: SensitiveStore, { send, known, lay, ...change }: SensitiveSave): Promise<SensitiveSaved> {
  const kept = () => sensitiveKeptIn(store, change.accountId, change.facilityId, change.target)
  const was = await kept()
  const entryId = was?.entryId ?? crypto.randomUUID()
  let release = await claimSensitive(entryId)
  // On their way already: whatever comes of it, they may be at Health ID.
  const sending = release ? [] : toSend(was!)
  for (let tries = 0; !release && tries < CLAIM_TRIES; tries += 1) {
    await new Promise(resolve => { setTimeout(resolve, CLAIM_WAIT_MS) })
    release = await claimSensitive(entryId)
  }
  try {
    const { entry, before, taken, recalled, own } = await changeSensitive(store, {
      ...change, entryId, sending: release === null, own: [...(change.own ?? []), ...sending],
    })
    // Kept from another page since it was looked for: that one is claimed, not this.
    if (entry && entry.entryId !== entryId) { release?.(); release = await claimSensitive(entry.entryId) }
    const typed = new Set<string>(change.tests.map(({ test }) => test))
    let held: OutreachSensitiveTests | null | undefined
    let together = false
    const onRead = (now: OutreachSensitiveTests | null) => {
      held = now
      together ||= known !== undefined && heldRows(now).some(row => !sameTestResult(row, heldRow(known, row.test)) && !own.some(mine => mine.test === row.test && sameTestResult(row, mine)))
    }
    let outcome: SensitiveSaved['outcome'] = { kind: 'none' }
    let refused: SensitiveSaved['refused']
    let over: readonly OutreachSensitiveTestCode[] = []
    const dropped = new Set<OutreachSensitiveTestCode>()
    const laying: LayOver | undefined = lay && ((code, theirs) => { const laid = lay(code, theirs); if (laid === null) dropped.add(code); return laid })
    if (entry && (!send || !('caseId' in entry.target))) outcome = { kind: 'waiting', why: 'later' }
    else if (entry && !release) outcome = { kind: 'waiting', why: 'sending' }
    else if (entry) {
      let answer: unknown
      try {
        const sent = await deliverSensitive(store, entry, { insist: typed, lay: laying, onRead, onRefused: caught => { answer = caught } })
        if (sent.kind === 'sent') { held = sent.saved; over = sent.over ?? [] }
        outcome = sent.kind === 'sent' ? { kind: 'sent', left: sent.left ?? [] } : sent.kind === 'waiting' ? { kind: 'waiting', why: sent.crowded ? 'crowded' : 'sending' }
          : { kind: sent.kind === 'refused' ? 'refused' : 'none' }
      } catch (caught) {
        if (noConnection(caught) || healthIdUnavailable(caught)) outcome = { kind: 'waiting', why: healthIdUnavailable(caught) ? 'unavailable' : 'connection' }
        else { outcome = { kind: 'refused' }; answer = caught }
      }
      const now = await kept()
      if (outcome.kind === 'waiting') over = now?.over ?? []
      const back = change.tests.map(({ test }) => test).filter(test => { const why = stopOf(now, test); return outcome.kind === 'refused' || (why !== undefined && why !== 'clash') })
      if (back.length) refused = { tests: back, refusal: sensitiveRefusal(answer), caught: answer }
      if (back.length || dropped.size) await revertSensitive(store, entry.entryId, new Set([...back, ...dropped]), before)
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
    return { outcome, ...(refused ? { refused } : {}), dropped: [...dropped], over, together, kept: await kept(), held, taken, own, recalled: recalled.map(test => ({ test, at: where(test) })) }
  } finally {
    release?.()
    sensitiveChanged()
  }
}

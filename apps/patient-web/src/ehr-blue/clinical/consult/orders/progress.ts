import { formatTimeOrDateTime } from '@hid/ui/display'
import type { ClinicalRecord } from '../../../../staff/api'
import { ONE_WITHDRAWN, OPEN_REQUEST } from '../../../../staff/labWithdrawal'
import { routedElsewhere } from '../../../../staff/orderRoutes'
import type { OrderKind } from './orders'
import {
  ASKS_TO_SEND, CANCEL_NOT_CHECKED, CANCEL_NOT_THROUGH, CANCEL_UNCONFIRMED, CHECK_REQUEST, CONTACT_TO_STOP, LAB_MAY_HOLD_LATER, LAB_MAY_LACK_IT, named,
  readOrderRoute, rowVersion, STILL_STANDS,
} from './words'

/**
 * Where a prescription or lab request is in this facility's own pharmacy or laboratory: the `ownProgress` the EHR's
 * prescription and lab request reads carry (live contract, "ORD-3. Own pharmacy and laboratory progress on
 * prescriptions and lab requests"), in that section's screen words: "Received 10:40", "Dispensed 11:05", "Sample taken
 * 09:30", "Results ready 11:05", and "Progress not available right now" for `unknown`.
 *
 * Read defensively, so the list never fails because of it. A backend before ORD-3 sends no `ownProgress`: nothing is
 * shown, as today. A value this page does not understand (not an object, a status it does not know, or one of the
 * other kind's) is said as `unknown` is, since ehr-api itself answers `unknown` for anything unexpected. A time that is
 * missing or not a date leaves the words without a time. `ownProgress` names no pharmacist or laboratory member, so
 * these words never do.
 */

/** ORD-3's `unknown`: the pharmacy or laboratory could not be asked, or answered something unexpected. */
export const PROGRESS_UNAVAILABLE = 'Progress not available right now'

/**
 * ORD-3 `withdrawn` (0133): sent by itself, then held, cancelled, entered in error, edited or resumed before it was
 * dispensed. Said in the pharmacy's own reason words for it (health#308's `changed`, under its "Not dispensable"
 * status; the coordinator's 23 Nov design call), so the prescriber and the pharmacy read the same words.
 * `withdrawn` and `sent_elsewhere` are in the backend's contract at the live commit (hid-system 4c843270) but not yet
 * in this repo's copy (docs/backend-contract, copied at 092cd248, before 0133); the coordinator's next refresh of the
 * copy brings them.
 */
export const PHARMACY_WITHDRAWN = 'Changed or stopped by the prescribing team'

/**
 * ORD-3 `sent_elsewhere` (0133, Q121 A; in the live contract at 4c843270, see above) when the prescription carries no
 * route naming where it went: the pharmacy's reason words for it (health#308's `sent_elsewhere`). With a route, the
 * same words name the facility ("Sent to Demo Pharmacy by the prescribing team").
 */
export const SENT_ELSEWHERE = 'Sent to another pharmacy by the prescribing team'

/**
 * The pharmacy statuses ORD-3 names, with `accepted` from ORD-4 (planned contract, Release B): a backend that sends
 * it is not an error here, though ehr-api at Release A answers no such status.
 */
const PHARMACY_STATUSES: ReadonlySet<string> = new Set([
  'not_received', 'received', 'accepted', 'dispensed', 'dispensing_reversed', 'withdrawn', 'sent_elsewhere', 'unknown',
])
const LAB_STATUSES: ReadonlySet<string> = new Set([
  'not_received', 'received', 'sample_collected', 'some_results_ready', 'results_ready', 'result_withdrawn', 'unknown',
])

/** "11:05" today in Lagos, else "21 Nov 2026, 11:05", so an order read days later is not taken for today's; '' for no time. */
export function progressTime(value: unknown, now: Date = new Date()): string {
  return typeof value === 'string' ? formatTimeOrDateTime(value, now) : ''
}

/** "Dispensed 11:05", or "Dispensed" when the time is missing or not a date. */
function at(words: string, value: unknown, now: Date): string {
  const time = progressTime(value, now)
  return time ? `${words} ${time}` : words
}

/**
 * Whether this hospital's own laboratory has no copy of an active lab request: its progress is `not_received`, and the
 * EHR says the request is not with another facility either (staff/orderRoutes.ts routedElsewhere, the EHR's own rule for
 * a route in force). One that another laboratory declined, that was withdrawn before it was accepted or that was not
 * accepted in time is with nobody. Without this the request reads "Ordered" and nothing more, as if the test were on its
 * way.
 *
 * A route the answer leaves out is not "no route": the EHR leaves it out when it could not be read, and the chart
 * summary's rows may carry none, so a request sent to another laboratory would be said to have reached no one. A draft
 * was never sent, and a laboratory that could not be asked answers `unknown`: neither is said here.
 */
export function labHasNoCopy(record: ClinicalRecord | { readonly status?: unknown; readonly ownProgress?: unknown; readonly orderRoute?: unknown }): boolean {
  const progress = record.ownProgress
  const route = readOrderRoute(record.orderRoute)
  return record.status === 'active' && route !== undefined && !routedElsewhere(route) && typeof progress === 'object' && progress !== null
    && (progress as Record<string, unknown>).status === 'not_received'
}

/**
 * Whether this hospital's own laboratory rejected the lab request's sample and waits for no other: no result will come
 * from the request, though its status stays `received` (live contract, ORD-3's marks). Lab has no step to take another
 * sample on a request, so a test still needed takes a new one. A mark the answer leaves out isn't "no": nothing is said
 * then, as before the mark.
 */
export function labSampleRejected(record: Parameters<typeof labHasNoCopy>[0]): boolean {
  const progress = record.ownProgress
  if (typeof progress !== 'object' || progress === null) return false
  const { status, sampleRejected } = progress as Record<string, unknown>
  return status === 'received' && sampleRejected === true
}

/**
 * Whether an active lab request waits for the prescriber, as this hospital's own laboratory rejected its sample. The EHR
 * sends no request elsewhere once that laboratory has it; were one routed all the same, its route says where it stands.
 */
export const labNeedsNewRequest = (record: Parameters<typeof labHasNoCopy>[0]) =>
  record.status === 'active' && labSampleRejected(record) && !routedElsewhere(readOrderRoute(record.orderRoute))

/** What this hospital's own laboratory has done with its copy of the lab request, or null where the read shows none. */
function labCopyStatus(record: ClinicalRecord | { readonly ownProgress?: unknown }): string | null {
  const progress = record.ownProgress
  const status = typeof progress === 'object' && progress !== null ? (progress as Record<string, unknown>).status : undefined
  return typeof status === 'string' && LAB_STATUSES.has(status) && status !== 'not_received' && status !== 'unknown' ? status : null
}

/** Whether this hospital's own laboratory has a copy of the lab request, whatever it has done with it since. */
export const labHasCopy = (record: ClinicalRecord) => labCopyStatus(record) !== null

/**
 * Whether this hospital's own laboratory holds the lab request as it is now. Its progress doesn't say which version it
 * holds, but it takes only the version of the moment, one for each request: so this one, where nothing in the request
 * changed after it was received. False where a time is missing, as that isn't known then.
 */
export function labHoldsThisVersion(record: ClinicalRecord): boolean {
  if (!labHasCopy(record)) return false
  const time = (value: unknown) => typeof value === 'string' ? Date.parse(value) : NaN
  return time(record.updatedAt) < time((record.ownProgress as Record<string, unknown>).receivedAt)
}

/**
 * Whether this hospital's own laboratory withdrew the result and has nothing left to do on the request: the test has to be
 * asked for again, and this request can be cancelled, as there is no test left to stop.
 */
export const labResultWithdrawn = (record: ClinicalRecord | { readonly ownProgress?: unknown }) => labCopyStatus(record) === 'result_withdrawn'

/**
 * Whether it withdrew any result of the request, whatever became of the others: "Some results ready" and "Results ready" alone would hide it.
 * hid-system sends `withdrawn: true` beside the progress; a backend from before that says so only where nothing else is left.
 */
export const labWithdrewAny = (record: ClinicalRecord | { readonly ownProgress?: unknown }) => labResultWithdrawn(record)
  || (labCopyStatus(record) !== null && (record.ownProgress as Record<string, unknown>).withdrawn === true)

/** Whether a lab request, wherever one is listed, waits for someone to act on it: no laboratory has it, its sample was rejected, or a result of it was withdrawn. */
export const labNeedsAttention = (record: Parameters<typeof labHasNoCopy>[0]) => labHasNoCopy(record) || labNeedsNewRequest(record) || labWithdrewAny(record)

/** Whether every result of this hospital's own laboratory is ready, as the lab request was read; and whether at least one is. */
export const labResultsReady = (record: ClinicalRecord) => labCopyStatus(record) === 'results_ready'
export const labSomeReady = (record: ClinicalRecord) => labResultsReady(record) || labCopyStatus(record) === 'some_results_ready'

/** What the laboratory has done, as read: another read with the same says nothing new. */
export const labProgressRead = (record: ClinicalRecord) => JSON.stringify([labCopyStatus(record), labWithdrewAny(record), (record.ownProgress as Record<string, unknown> | undefined)?.lastResultAt])

/** Whether the lab request, as read, is one that can go to this hospital's own laboratory: active, and not with another facility. */
export const canGoToLab = (record: ClinicalRecord) => record.status === 'active' && !routedElsewhere(readOrderRoute(record.orderRoute))

/**
 * A warning's own words beside the request as read, so that the two never contradict each other: never that Lab may hold
 * it where the laboratory has no copy, nor that the laboratory may not have it where it has one.
 */
export function besideProgress(text: string, record: ClinicalRecord): string {
  if (labHasNoCopy(record)) return text.replace(LAB_MAY_HOLD_LATER, '')
  return labHasCopy(record) ? text.replace(LAB_MAY_LACK_IT, '') : text
}

/** A warning without its part that asks for Send to Lab, where the request, read since, can't be sent there any more or needn't be. */
export const askedBeside = (text: string, record: ClinicalRecord) =>
  canGoToLab(record) && !labHoldsThisVersion(record) && !labNeedsNewRequest(record) && !labWithdrewAny(record) ? text : text.replace(ASKS_TO_SEND, '.')

/** `said` (words.ts labHasIt) where the request is still at `version` and the laboratory has a copy: it can hold no other. */
export function onceReceived(said: string | undefined, version: number | null): (record: ClinicalRecord) => string | null {
  return record => said && version !== null && rowVersion(record.rowVersion) === version && labHasCopy(record) ? said : null
}

/**
 * Why "Cancel request" didn't cancel it, by the request as read since: a cancellation isn't passed to the laboratory, so
 * the page doesn't cancel it here once the laboratory may have it, unless it rejected the sample: then it does nothing more.
 */
export function notCancelledText(record: ClinicalRecord | undefined, laboratory: string): string {
  if (record?.status === 'cancelled') return 'This lab request is already cancelled.'
  if (record && labResultWithdrawn(record)) return `This lab request changed since it was loaded, so it was not cancelled. ${CHECK_REQUEST}`
  if (record && labHasCopy(record) && !labNeedsNewRequest(record)) return `${named(laboratory)} has this request now, so it was not cancelled here. ${CONTACT_TO_STOP}`
  if (record && canGoToLab(record) && !cancelsHere(record)) return `${CANCEL_NOT_CHECKED} ${CONTACT_TO_STOP}`
  return `This lab request changed since it was loaded, so it was not cancelled. ${CHECK_REQUEST}`
}

/** How a cancellation of a lab request ended: never sent, as the check before it failed, refused, or sent with no answer. */
export type CancelEnd = 'unchecked' | 'refused' | 'unanswered'

/** Whether a request still open here waits for the test to be asked for again: its result was withdrawn, and it is with no other facility. */
export const asksAgain = (record: ClinicalRecord) => (record.status === 'active' || record.status === 'on_hold')
  && !routedElsewhere(readOrderRoute(record.orderRoute)) && labResultWithdrawn(record)

/** Whether a lab request can be cancelled here, as no laboratory is working on it: it has no copy of it, rejected its sample, or withdrew its result. */
export const cancelsHere = (record: ClinicalRecord) => labHasNoCopy(record) || labNeedsNewRequest(record) || asksAgain(record)

/** Whether the lab request, as read, is as it was at `version` and can still be cancelled here. */
export const canBeCancelled = (record: ClinicalRecord, version: number | null) => cancelsHere(record) && rowVersion(record.rowVersion) === version

/**
 * What a cancellation that didn't cancel the request says, or may not have, by the request as read since (`undefined`: it
 * couldn't be read). Nothing where it is cancelled, whom to contact where the laboratory has it; that it still stands only
 * where it is as it was when "Cancel request" was pressed, at that `version`. Lane D's words (28 Dec 2026).
 */
export function cancelEndText(end: CancelEnd, record: ClinicalRecord | undefined, laboratory: string, version: number | null): string {
  if (!record) return `${end === 'unanswered' ? CANCEL_UNCONFIRMED : CANCEL_NOT_THROUGH} ${CHECK_REQUEST}`
  if (record.status === 'cancelled') return ''
  if (labHasCopy(record) && !labResultWithdrawn(record) && !labNeedsNewRequest(record)) return notCancelledText(record, laboratory)
  if (end === 'unchecked') return cancelsHere(record) ? `${CANCEL_NOT_CHECKED} Try again.` : notCancelledText(record, laboratory)
  if (!canBeCancelled(record, version)) return `${end === 'unanswered' ? CANCEL_UNCONFIRMED : CANCEL_NOT_THROUGH} ${CHECK_REQUEST}`
  return end === 'unanswered' ? `${CANCEL_UNCONFIRMED} ${STILL_STANDS} Cancel it again${labResultWithdrawn(record) ? '' : ' if the test should not be done'}.` : `${CANCEL_NOT_THROUGH} ${STILL_STANDS}`
}

/**
 * What a cancelled request that the laboratory has a copy of says, by what it has done since: a cancellation isn't passed
 * on to it, and a result on a cancelled request is easily missed (Lane D, 28 Dec 2026). Null where the read shows no copy,
 * where the laboratory withdrew the result, as there is no test to stop then, and where it rejected the sample: it does
 * nothing more on it, so there is no one to tell.
 */
export function cancelNotTold(record: ClinicalRecord, laboratory: string): string | null {
  if (labSampleRejected(record)) return null
  switch (labCopyStatus(record)) {
    case null:
    case 'result_withdrawn': return null
    case 'results_ready': return `This request was cancelled here, but ${laboratory} did the test and the results are ready. Check them.`
    case 'some_results_ready': return `This request was cancelled here, but ${laboratory} has some results ready. Check them, and contact the laboratory if the rest should not be done.`
    default: return `${named(laboratory)} has this request, and isn’t told that it was cancelled here. ${CONTACT_TO_STOP}`
  }
}

/**
 * What to do about a request the laboratory has no copy of where the patient stopped it going to another laboratory:
 * whether they want the test here is theirs to say, first of all. Lane D's words (28 Dec 2026).
 */
export const askPatientFirst = (canSend: boolean) => canSend ? 'Ask the patient before you send it.'
  : 'Ask the patient if they still want the test here. If they do, someone who may send requests to Lab can send it.'

/** Lane D's words for it (28 Dec 2026), naming the laboratory as "Sent to Demo Hospital laboratory" does. */
export function notReceivedText(laboratory = 'the laboratory'): string {
  return `Not received by ${laboratory} yet`
}

/**
 * The words for an order's `ownProgress`, or null when there is nothing to say: no `ownProgress` (a backend before
 * ORD-3), or `not_received` (a draft, never sent; an order with no work here, whose progress is on its route; or a
 * prescription, which the patient may take elsewhere). An active lab request the laboratory has no copy of says so.
 */
export function ownProgressText(kind: OrderKind, record: ClinicalRecord, now: Date = new Date(), laboratory?: string): string | null {
  return ownProgressWords(kind, { status: record.status, ownProgress: record.ownProgress, orderRoute: record.orderRoute }, now, laboratory)
}

/**
 * The same words from an order's `ownProgress` and `orderRoute` alone, as any read carries them: the visit's order
 * lists, and "Ordered by me" (MY-1), whose rows carry ORD-3's `ownProgress` in the same shape.
 *
 * Given `laboratory`, the name of this hospital's own laboratory (orders.ts ownDepartment), a lab request it received
 * says where it went instead: "Sent to Demo Hospital laboratory at 10:40" (QA of 1 Dec, item 5). ORD-3 reads only this
 * facility's own work, so that laboratory is the one that received it. A request whose sample the laboratory rejected says
 * that instead ("Sample rejected 11:05"), whatever `laboratory` is.
 */
export function ownProgressWords(kind: OrderKind, record: { readonly status?: unknown; readonly ownProgress?: unknown; readonly orderRoute?: unknown },
  now: Date = new Date(), laboratory?: string): string | null {
  const words = progressWords(kind, record, now, laboratory)
  return words && kind === 'laboratory' && labWithdrewAny(record) && !labResultWithdrawn(record) ? `${words}. ${ONE_WITHDRAWN}` : words
}

function progressWords(kind: OrderKind, record: Parameters<typeof ownProgressWords>[1], now: Date, laboratory?: string): string | null {
  const progress = record.ownProgress
  if (progress === undefined || progress === null) return null
  if (typeof progress !== 'object' || Array.isArray(progress)) return PROGRESS_UNAVAILABLE
  const value = progress as Record<string, unknown>
  const status = typeof value.status === 'string' ? value.status : ''
  if (!(kind === 'pharmacy' ? PHARMACY_STATUSES : LAB_STATUSES).has(status)) return PROGRESS_UNAVAILABLE
  if (status === 'not_received') return kind === 'laboratory' && labHasNoCopy(record) ? notReceivedText(laboratory) : null
  if (status === 'unknown') return PROGRESS_UNAVAILABLE
  if (kind === 'laboratory' && labSampleRejected(record)) return at('Sample rejected', value.sampleRejectedAt, now)
  if (status === 'received' && kind === 'laboratory' && laboratory) {
    const time = progressTime(value.receivedAt, now)
    return time ? `Sent to ${laboratory} at ${time}` : `Sent to ${laboratory}`
  }
  if (status === 'received') return at('Received', value.receivedAt, now)
  if (kind === 'pharmacy') {
    switch (status) {
      // ORD-4 (planned): "Accepted 10:52" only with its time. Without one this is the pharmacy having it, as before
      // ORD-4, and "Accepted" is never said for it (ORD-4 screen notes, "Before this ships").
      case 'accepted': return progressTime(value.acceptedAt, now) ? at('Accepted', value.acceptedAt, now) : at('Received', value.receivedAt, now)
      case 'dispensed': return at('Dispensed', value.dispensedAt, now)
      case 'dispensing_reversed': return at('Dispensing reversed', value.reversedAt, now)
      case 'withdrawn': return PHARMACY_WITHDRAWN
      default: {
        // sent_elsewhere: where it went is the prescription's own route, when it carries one.
        const facility = readOrderRoute(record.orderRoute)?.receivingFacility.name?.trim()
        return facility ? `Sent to ${facility} by the prescribing team` : SENT_ELSEWHERE
      }
    }
  }
  switch (status) {
    case 'sample_collected': return at('Sample taken', value.collectedAt, now)
    case 'result_withdrawn': return OPEN_REQUEST
    case 'some_results_ready': return at('Some results ready', value.lastResultAt, now)
    default: return at('Results ready', value.lastResultAt, now)
  }
}

/**
 * The progress as a history row's line under its label (Detail.tsx HistoryItem `detail`), or none. Given `laboratory`
 * (orders.ts ownDepartment), a received lab request names it, as the visit's order rows do.
 */
export function progressDetail(kind: OrderKind, record: ClinicalRecord, laboratory?: string): readonly string[] | undefined {
  const progress = ownProgressText(kind, record, undefined, laboratory)
  return progress ? [progress] : undefined
}

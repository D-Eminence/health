import { formatTimeOrDateTime } from '@hid/ui/display'
import type { ClinicalRecord } from '../../../../staff/api'
import { routedElsewhere } from '../../../../staff/orderRoutes'
import type { OrderKind } from './orders'
import { ASKS_TO_SEND, CANCEL_NOT_CHECKED, CANCEL_UNCONFIRMED, CONTACT_TO_STOP, LAB_MAY_HOLD_LATER, LAB_MAY_LACK_IT, named, readOrderRoute, rowVersion } from './words'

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
  'not_received', 'received', 'sample_collected', 'some_results_ready', 'results_ready', 'unknown',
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

/** Whether this hospital's own laboratory has a copy of the lab request, whatever it has done with it since. */
export function labHasCopy(record: ClinicalRecord): boolean {
  const progress = record.ownProgress
  const status = typeof progress === 'object' && progress !== null ? (progress as Record<string, unknown>).status : undefined
  return typeof status === 'string' && LAB_STATUSES.has(status) && status !== 'not_received' && status !== 'unknown'
}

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

/** A warning without its part that asks for Send to Lab, where the request, read since, can't be sent there any more. */
export const askedBeside = (text: string, record: ClinicalRecord) => canGoToLab(record) ? text : text.replace(ASKS_TO_SEND, '.')

/** `said` (words.ts labHasIt) where the request is still at `version` and the laboratory has a copy: it can hold no other. */
export function onceReceived(said: string | undefined, version: number | null): (record: ClinicalRecord) => string | null {
  return record => said && version !== null && rowVersion(record.rowVersion) === version && labHasCopy(record) ? said : null
}

/**
 * Why "Cancel request" didn't cancel it, by the request as read since: a cancellation isn't passed to the laboratory, so
 * the page doesn't cancel it here once the laboratory may have it.
 */
export function notCancelledText(record: ClinicalRecord | undefined, laboratory: string): string {
  if (record?.status === 'cancelled') return 'This lab request is already cancelled.'
  if (record && labHasCopy(record)) return `${named(laboratory)} has this request now, so it was not cancelled here. ${CONTACT_TO_STOP}`
  if (record && canGoToLab(record) && !labHasNoCopy(record)) return `${CANCEL_NOT_CHECKED} ${CONTACT_TO_STOP}`
  return 'This lab request changed since it was loaded, so it was not cancelled. Check the request.'
}

/** How a cancellation of a lab request ended once its page was closed: never sent, refused, or sent with no answer. */
export type CancelEnd = 'unchecked' | 'refused' | 'unanswered'

/**
 * What a cancellation that ended once its page was closed says when the request is opened again, by what the request
 * shows then: nothing where it is cancelled, whom to contact where the laboratory has it. `undefined`: it couldn't be read.
 */
export function cancelEndText(end: CancelEnd, record: ClinicalRecord | undefined, laboratory: string): string {
  if (record?.status === 'cancelled') return ''
  const asIs = !record || labHasNoCopy(record)
  if (end === 'unanswered' && !(record && labHasCopy(record))) {
    return !record ? CANCEL_UNCONFIRMED : `${CANCEL_UNCONFIRMED} ${asIs ? 'This request still stands. Cancel it again if the test should not be done.' : 'Check the request.'}`
  }
  if (!asIs) return notCancelledText(record, laboratory)
  return end === 'refused' ? 'This lab request was not cancelled.' : `${CANCEL_NOT_CHECKED} Try again.`
}

/** Of a cancelled request that the laboratory has a copy of: a cancellation isn't passed on to it. */
export const cancelNotTold = (laboratory: string) => `${named(laboratory)} has this request, and isn’t told that it was cancelled here. ${CONTACT_TO_STOP}`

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
 * facility's own work, so that laboratory is the one that received it.
 */
export function ownProgressWords(kind: OrderKind, record: { readonly status?: unknown; readonly ownProgress?: unknown; readonly orderRoute?: unknown },
  now: Date = new Date(), laboratory?: string): string | null {
  const progress = record.ownProgress
  if (progress === undefined || progress === null) return null
  if (typeof progress !== 'object' || Array.isArray(progress)) return PROGRESS_UNAVAILABLE
  const value = progress as Record<string, unknown>
  const status = typeof value.status === 'string' ? value.status : ''
  if (!(kind === 'pharmacy' ? PHARMACY_STATUSES : LAB_STATUSES).has(status)) return PROGRESS_UNAVAILABLE
  if (status === 'not_received') return kind === 'laboratory' && labHasNoCopy(record) ? notReceivedText(laboratory) : null
  if (status === 'unknown') return PROGRESS_UNAVAILABLE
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

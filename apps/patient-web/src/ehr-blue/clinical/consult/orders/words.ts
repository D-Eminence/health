import { isHidApiError } from '@hid/http'
import type { LabHandoff, OrderRouteSummary } from '../../../../staff/api'
import { refusalText } from '../../../../staff/fieldProblem'
import type { OrderKind } from './orders'

/**
 * Today's order wording and rules that staff/routes/Clinical.tsx keeps private (not exported), word for word, so the
 * blue order pages say exactly what today's page says. Everything Clinical.tsx imports from elsewhere (orderRoutes.ts,
 * OrderRoutes.tsx, fieldProblem.ts, labRevisions.tsx) is imported, not copied. Once Clinical.tsx exports these, this
 * file imports them instead.
 */

export interface StatusOption { readonly value: string; readonly label: string }

/** Clinical.tsx `prescriptionTransitions`. */
export const PRESCRIPTION_TRANSITIONS: Readonly<Record<string, readonly StatusOption[]>> = {
  draft: [{ value: 'active', label: 'Activate' }, { value: 'cancelled', label: 'Cancel' },
    { value: 'entered_in_error', label: 'Mark entered in error' }],
  active: [{ value: 'on_hold', label: 'Put on hold' }, { value: 'completed', label: 'Complete' },
    { value: 'cancelled', label: 'Cancel' }, { value: 'entered_in_error', label: 'Mark entered in error' }],
  on_hold: [{ value: 'active', label: 'Resume' }, { value: 'cancelled', label: 'Cancel' },
    { value: 'entered_in_error', label: 'Mark entered in error' }],
}

/**
 * Clinical.tsx `PHARMACY_NOT_TOLD`, reworded for hid-system 0133 (Clinical.tsx keeps the earlier words). This hospital's
 * own pharmacy cannot dispense the version it holds once the prescription is held, completed, cancelled, entered in
 * error or resumed (0101), and when it got the prescription by the automatic send or the prescriber's send, a hold,
 * cancellation, entry in error or resumption withdraws that send, which the pharmacy sees (0133 D8; completing it marks
 * nothing). A pharmacist's hand-off ("Send to Pharmacy", basis hand_off) has no send to withdraw, so the pharmacy is not
 * told of it (0133 D6 to D8, 0144 A1/A3). The sentence says what happened, never a button's label: the pharmacist's
 * "Send to Pharmacy" may be on the same page. A pharmacy at another facility is not told, and a dispensing already
 * recorded is not undone.
 */
export const PHARMACY_NOT_TOLD = 'This hospital’s pharmacy can no longer dispense the version it was sent once this prescription is put on hold, completed, cancelled or marked entered in error, even after it is resumed. If it went to that pharmacy by itself when it was activated, or when its prescriber sent it, the pharmacy is told of a hold, cancellation, entry in error or resumption. If a pharmacist handed it to the pharmacy instead, the pharmacy is not told: contact the pharmacy. A pharmacy at another facility is not told of this change: if this prescription was sent to one, contact that pharmacy. A dispensing already recorded is not undone. If treatment is to continue, create a new prescription and send it.'

/** Clinical.tsx `ROUTED_LAB_CHOICES`: the changes offered for a lab request sent to another facility. */
export const ROUTED_LAB_CHOICES: Readonly<Record<string, readonly StatusOption[]>> = {
  active: [{ value: 'on_hold', label: 'Put on hold' }, { value: 'completed', label: 'Complete' },
    { value: 'cancelled', label: 'Cancel' }, { value: 'entered_in_error', label: 'Mark entered in error' }],
  on_hold: [{ value: 'cancelled', label: 'Cancel' }, { value: 'entered_in_error', label: 'Mark entered in error' }],
}

/** Clinical.tsx `labRequestChoices`. */
export function labRequestChoices(status: string, canSend: boolean): readonly StatusOption[] {
  const activate = (label: string): readonly StatusOption[] => canSend ? [{ value: 'active', label }] : []
  if (status === 'draft') return [{ value: 'cancelled', label: 'Cancel' },
    { value: 'entered_in_error', label: 'Mark entered in error' }, ...activate('Activate and send to Lab')]
  if (status === 'on_hold') return activate('Resume and send to Lab')
  return []
}

/** Clinical.tsx `LAB_SENT_BY_OTHERS`. */
export const LAB_SENT_BY_OTHERS: Readonly<Record<string, string>> = {
  draft: 'Only someone who may send requests to Lab can activate this draft.',
  on_hold: 'Only someone who may send requests to Lab can resume this request.',
  active: 'If the Laboratory may not have this request, ask someone who may send requests to Lab to use Send to Lab on it, or contact the laboratory.',
}

/** Clinical.tsx `LAB_NOT_TOLD`. */
export const LAB_NOT_TOLD: Readonly<Record<string, string>> = {
  active: 'Lab may already be working on this request. Holding, cancelling, completing or marking it entered in error is not passed to Lab, which keeps working on the version it accepted, so none of these is offered here; contact the laboratory to stop or correct it.',
  on_hold: 'Putting this request on hold was not passed to Lab, which may still be working on the version it accepted. Cancelling it or marking it entered in error would not be passed to Lab either, so neither is offered here; contact the laboratory to stop or correct it.',
}

/**
 * In place of LAB_NOT_TOLD's `active` while the laboratory has no copy of the request (progress.ts labHasNoCopy): Lane D's
 * words (28 Dec 2026) beside "Cancel request", which is offered then.
 */
export const LAB_HAS_NO_COPY = 'The laboratory doesn’t have this request, so cancelling it here is enough.'
/** The same, where the laboratory rejected the request's sample: it does nothing more on it. */
export const LAB_STOPPED = 'The laboratory is no longer working on this request, so cancelling it here is enough.'
/** Beside "Cancel request" where the laboratory withdrew the result (progress.ts labResultWithdrawn). */
export const CANCEL_WHEN_TOLD = 'Cancel this request only after the doctor looking after this patient knows.'
export const CANCEL_REQUEST: StatusOption = { value: 'cancelled', label: 'Cancel request' }
export const CONTACT_TO_STOP = 'Contact the laboratory if the test should not be done.'
/** Above the actions of an active request whose sample this hospital's own laboratory rejected (progress.ts labNeedsNewRequest). */
export const SAMPLE_REJECTED = 'The laboratory rejected the sample, so no result will come from this request. If the test is still needed, it takes a new lab request.'
/** Cancel request, where the page can't tell just before it whether the laboratory has the request. */
export const CANCEL_NOT_CHECKED = 'This page couldn’t check whether the laboratory has this request now, so it was not cancelled.'
/** Cancel request, where its answer never came, and where it was refused or never sent (Lane D, 28 Dec 2026). */
export const CANCEL_UNCONFIRMED = 'Health ID didn’t confirm the cancellation.'
export const CANCEL_NOT_THROUGH = 'Your cancellation did not go through.'
export const STILL_STANDS = 'This request still stands.'
export const CHECK_REQUEST = 'Check the request.'
/** Cancel request, where its answer never came and the request, read again, is cancelled. */
export const IS_CANCELLED = 'This lab request is cancelled.'

/**
 * Today's form hints and notes (Clinical.tsx RecordForm and SendToLab). Send to a pharmacy and Send to Lab are on the
 * order's own page, not in the encounter's list, so the hints say to open the order first.
 */
export const PRESCRIPTION_ROUTING_HINT = 'This saves a draft. To send it to a pharmacy elsewhere, open it and choose Send to a pharmacy.'
export const PRESCRIPTION_HINT = 'This saves a draft. The pharmacy accepts and dispenses it as a next step.'
/** Classic's both-or-neither rule for a dose (Clinical.tsx RecordForm :505-510), word for word. */
export const DOSE_PAIR = 'Enter both dose quantity and dose unit, or leave both blank.'
export const DOSE_NUMBER_TEXT = 'Enter the dose as a number, like 0.5 or 250 (up to 4 decimal places).'
/** The largest dose the record keeps (hid-system 0004, numeric(12,4)). */
export const DOSE_MAX = 99_999_999.9999
export const DOSE_TOO_LARGE = 'This dose is too large. Check the number and its unit.'
export const LAB_ACTIVE_NOTE = 'Active creation saves the request, then asks Lab to accept it. If Lab does not, the request stays saved and active, even when an error is shown: check the list before creating it again, then open the request and use Send to Lab.'
export const LAB_SEND_HINT = 'Sends this active request to Lab if Lab does not have it yet. Lab keeps one work item per request, so sending again changes nothing Lab already holds.'
/** Classic's refusal of a create without write access (staff/routes/Clinical.tsx:1492, :1676) and its result (:1502). */
export const NO_CHANGES = 'Your access doesn’t allow changes to this patient’s records.'
export const SAVED = 'Clinical record saved.'

/** The draft warning under "Request handling" (Clinical.tsx RecordForm). */
export function labDraftWarning(sendingElsewhere: boolean, canSendToLab: boolean, routable: boolean): string {
  if (sendingElsewhere) return 'The request is saved as a draft, then sent to the laboratory you choose: sending it activates it. If it can’t be sent, it stays a draft.'
  return `A draft is not sent to the Laboratory until it is activated.${canSendToLab ? '' : routable
    ? ' Only someone who may send requests to this facility’s Lab can activate it here; you can send it to another laboratory.'
    : ' Only someone who may send requests to Lab can activate it or create an active request.'}`
}

const LAB_REFUSALS: ReadonlySet<number> = new Set([400, 403, 409])

/** Clinical.tsx `handoffNames`: the saved request and Lab's code a 409 LAB_HANDOFF_REFUSED's detail names (never shown). */
export function handoffNames(message: string) {
  const named = /Lab request ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) is saved and active in the EHR, but Lab refused it \(([A-Z][A-Z0-9_]{0,63})\)/i.exec(message)
  return { requestId: named?.[1], code: named?.[2] }
}

/** Clinical.tsx `sendItFrom`. */
export function sendItFrom(canSend: boolean) {
  return canSend ? 'use Send to Lab on the request' : 'someone who may send requests to Lab must use Send to Lab on the request'
}

/** The part of a warning that asks for it: left out where the request as read can't be sent to Lab. */
export const ASKS_TO_SEND = /(?:, and if it is still needed,|[.:] (?:once that is resolved|to send it again),|\.) (?:someone who may send requests to Lab must )?use Send to Lab on (?:the request|it)\.$/i

export interface LabOutcome {
  readonly text: string
  readonly accepted: boolean
  readonly sendable?: boolean
  readonly listChanged?: boolean
  /** Said in place of `text` once the request, read since at the version saved, shows that the laboratory has it (labHasIt). */
  readonly received?: string
}

/**
 * Lane D's words (28 Dec 2026) in place of a warning that the laboratory may not have a request, where the read since
 * shows that it has: "Demo Hospital laboratory has this request." `laboratory` is orders.ts ownDepartment.
 *
 * The read doesn't say which version the laboratory holds, so this stands only where it can't be an earlier one: after a
 * create or the first activation of a draft, and after Send to Lab where the laboratory had no copy before, each only
 * while the request is still at the version saved or sent. Everywhere else the warning stays: after a resume the
 * laboratory may hold the version from before the hold.
 */
export const labHasIt = (laboratory: string) => `${named(laboratory)} has this request.`
/** The laboratory's name at the start of a sentence. */
export const named = (laboratory: string) => `${laboratory.charAt(0).toUpperCase()}${laboratory.slice(1)}`

/** What a request that changed before Lab accepted it says of Lab: left out once the order, read since, says otherwise. */
export const LAB_MAY_HOLD_LATER = ', and Lab may hold that later version'
/** What a warning says of a laboratory that may not have the request: left out where the order shows that it has a copy. */
export const LAB_MAY_LACK_IT = /, so the (?:Laboratory (?:may|does) not have it|request may not have been sent)/

/**
 * Clinical.tsx `labHandoffOutcome`. Given `laboratory` (orders.ts ownDepartment), an accepted send names where it went,
 * as creating an active request does: "Lab request activated and sent to Demo Hospital laboratory." (QA of 1 Dec, item 5).
 */
export function labHandoffOutcome(handoff: LabHandoff | null, done: string, canSend: boolean, laboratory?: string): LabOutcome {
  const received = laboratory && done !== 'resumed' ? labHasIt(laboratory) : undefined
  switch (handoff?.state) {
    case 'accepted':
      return { accepted: true, text: laboratory ? `Lab request ${done} and sent to ${laboratory}.` : `Lab request ${done} and accepted by Lab.` }
    case 'already_accepted':
      return { accepted: false, sendable: false, text: `Lab request ${done} in the EHR, but Lab holds an earlier version of it, so this change is not in Lab. Contact the laboratory.` }
    case 'failed': {
      if (handoff.code === 'LAB_ORDER_NOT_CURRENT') return { accepted: false, sendable: true, listChanged: true,
        text: `Lab request ${done} in the EHR, but it changed again before Lab accepted it${LAB_MAY_HOLD_LATER}: check the request, and if it is still needed, ${sendItFrom(canSend)}.` }
      return { accepted: false, sendable: true, received, text: LAB_REFUSALS.has(handoff.status)
        ? `Lab request ${done} in the EHR: its status is saved, but Lab refused it. Once that is resolved, ${sendItFrom(canSend)}.`
        : `Lab request ${done} in the EHR: its status is saved, but Lab did not confirm it, so the Laboratory may not have it: to send it again, ${sendItFrom(canSend)}.` }
    }
    case 'not_sent':
      if (handoff.code === 'ORDER_ROUTED') return { accepted: true, text: `Lab request ${done}. It was sent to another facility, so it was not sent to this facility’s Lab.` }
      return { accepted: false, sendable: false, received, text: `Lab request ${done} in the EHR, not sent to Lab: your role cannot send requests to Lab. Someone who may send requests to Lab must use Send to Lab on it.` }
    default:
      return { accepted: false, sendable: false, received, text: done === 'resumed'
        ? 'Lab request resumed in the EHR, but Lab was not told of the resumption: it may hold the version it accepted before the hold, or may never have received this request. Contact the laboratory to confirm the test is ordered.'
        : `Lab request ${done} in the EHR; Lab was not asked to accept it, so the Laboratory does not have it. Contact the laboratory to order the test.` }
  }
}

/**
 * A send to another facility from the order's own page that had no answer, where the order doesn't show it yet: Lane D's
 * words (28 Dec 2026). "Or print": a paper copy of a prescription that went as well could be dispensed twice.
 */
export const mayHaveGone = (kind: OrderKind, facility: string) => `Health ID did not answer, so this ${kind === 'pharmacy' ? 'prescription' : 'lab request'} may or may not have been sent to ${facility}. Open it again in a minute to check, before you ${kind === 'pharmacy' ? 'send or print it' : 'send it again'}.`

/** What a records read after a change came to (Clinical.tsx `Reload`). */
export type Reload = readonly unknown[] | 'failed' | null

/** Clinical.tsx `reloadSentence`. */
export function reloadSentence(reload: Reload, what: string, listChanged: boolean) {
  if (reload === 'failed') return ` The list could not be reloaded; refresh it to see the ${what}.`
  return Array.isArray(reload) && listChanged ? ' The list was reloaded.' : ''
}

/** `otherwise`: said in place of `text` where the request, read since, can't be sent from the page any more. */
export interface LabSendRefusal { readonly text: string; readonly otherwise?: string; readonly reload?: boolean; readonly retry?: boolean; readonly held?: boolean }

/** After a send with no clear answer, where the request read again is not the one that was sent. */
export const LAB_SEND_CHANGED = 'This lab request changed while it was being sent, and Lab did not confirm that it accepted it: check the request, and send it again if it is still needed.'
/** The same where it can't be sent from the page any more, in Lane D's words (28 Dec 2026). */
export const LAB_SEND_CHANGED_OVER = 'This lab request changed while it was being sent, and Lab did not confirm that it accepted it. Check the request, and contact the laboratory if the test should not be done.'
/** The same where the laboratory rejected its sample: it does nothing more on it, so there is no one to contact. */
export const LAB_SEND_CHANGED_REJECTED = 'This lab request changed while it was being sent, and Lab did not confirm that it accepted it. Check the request.'

/**
 * Lane D's words (28 Dec 2026) where Lab accepted a send, and the request read since is at a later version: a warning, as
 * there is something left to do. The first sentence alone where the page can't tell that it has changed.
 */
export const LAB_ACCEPTED_AS_SENT = 'Lab accepted this lab request as it was when it was sent.'
export const LAB_ACCEPTED_EARLIER = `${LAB_ACCEPTED_AS_SENT} It has changed since, and Lab isn’t told of the change. Contact the laboratory.`

/**
 * Clinical.tsx `labSendRefusal`: what a refused Send to Lab means. `asks`: whether it may ask to send again. Not once Lab
 * has answered that it holds an earlier version, which another send can't help, nor while the request may have been sent to
 * another facility: the page then says what to do instead.
 */
export function labSendRefusal(caught: unknown, asks = true): LabSendRefusal {
  if (!isHidApiError(caught)) return { retry: true, text: refusalText(caught, `The lab request could not be sent to Lab.${asks ? ' Send it again.' : ''}`) }
  if (caught.status === 412 || caught.code === 'LAB_ORDER_NOT_CURRENT') {
    const changed = 'This lab request changed since it was loaded, so it was not sent to Lab. Check the request.'
    return asks ? { reload: true, otherwise: changed,
      text: 'This lab request changed since it was loaded, so it was not sent to Lab: check the request, and send it again if it is still needed.' }
      : { reload: true, text: changed }
  }
  if (caught.code === 'LAB_REQUEST_NOT_ELIGIBLE') return { reload: true,
    text: 'This lab request is no longer active, so it was not sent to Lab.' }
  if (caught.code === 'LAB_ORDER_ALREADY_ACCEPTED') return { held: true,
    text: 'Lab already holds an earlier version of this request, so this version was not sent and its changes are not in Lab. Contact the laboratory.' }
  if (caught.code === 'LAB_ACCESS_DENIED') return { text: 'Lab does not allow you to accept this order for this patient.' }
  if (caught.code === 'LAB_REQUEST_ROUTED') return { reload: true,
    text: 'This lab request was sent to a laboratory at another facility, so this facility’s Lab can’t take it.' }
  if (caught.status === 502 || caught.code === 'LAB_HANDOFF_UNCONFIRMED') return { retry: true,
    text: `Lab did not confirm that it accepted this request${asks ? ', so the Laboratory may not have it: send again.' : '.'}` }
  if (caught.status === 0 || caught.status === 408 || caught.status >= 500) return { retry: true,
    text: `We couldn’t reach the laboratory${asks ? ', so the request may not have been sent. Send it again.' : '.'}` }
  if (caught.status === 404) return { reload: true,
    text: 'The EHR did not find this lab request to send, or cannot send a saved request to Lab. Contact the laboratory if the test is still needed.' }
  if (caught.status === 401) return { text: refusalText(caught, 'Sign in again to send this request to Lab.') }
  return { text: 'This lab request was not sent to Lab: it was refused. Contact the laboratory if the test is still needed.' }
}

/** Clinical.tsx `handoffPrescription`: what an IDEMPOTENCY_CONFLICT from Send to Pharmacy says. */
export const PHARMACY_ALREADY_HOLDS = 'Pharmacy already holds work for this prescription, sent earlier, perhaps at an earlier version or with another reason, so it was not sent again. If the prescription changed since, contact the pharmacy: it may refuse to dispense the version it holds, and if it cannot dispense it, create a new prescription and send that.'

/**
 * Clinical.tsx `handoffPrescription`: the refusals that mean the prescription changed under the handoff, or that
 * Pharmacy's own check of it refused it (hid-system 0100); each is answered by reading the order again.
 */
export function prescriptionChanged(caught: unknown): string | null {
  if (!isHidApiError(caught)) return null
  if (caught.code === 'PHARMACY_PRESCRIPTION_NOT_ELIGIBLE') return 'This prescription no longer matches what was sent (it was changed, put on hold or cancelled meanwhile), so Pharmacy did not accept it.'
  if (caught.status === 412 || caught.code === 'PRESCRIPTION_SOURCE_VERSION_MISMATCH') return 'This prescription changed since it was loaded, so it was not sent to Pharmacy: check it, and send it again if it is still needed.'
  if (caught.code === 'PRESCRIPTION_NOT_ELIGIBLE' || caught.code === 'PRESCRIPTION_SOURCE_NOT_ACTIVE') return 'This prescription is no longer active, so it was not sent to Pharmacy.'
  if (caught.code === 'PRESCRIPTION_ROUTED') return 'This prescription was sent to a pharmacy at another facility, so this facility’s Pharmacy can’t take it.'
  if (caught.code === 'PRESCRIPTION_SOURCE_NOT_FOUND' || caught.code === 'PRESCRIPTION_SOURCE_MISMATCH') return 'This prescription can’t be sent to Pharmacy as it is: check it, and try again if it is still needed.'
  return null
}

/** Clinical.tsx `releasedResultsRefusal`. */
export function releasedResultsRefusal(caught: unknown): string {
  if (!isHidApiError(caught)) return refusalText(caught, 'Released results could not be loaded.')
  if (caught.status === 404) return caught.code === 'LAB_WORK_ITEM_NOT_FOUND'
    ? 'The laboratory hasn’t accepted this request here yet, or your access to this patient doesn’t cover it.'
    : 'This laboratory doesn’t share results here yet.'
  if (caught.status === 403) return 'You can’t see this request’s lab results here.'
  return refusalText(caught, 'Released results could not be loaded.')
}

/** Clinical.tsx `readOrderRoute`: a route summary, null for none, or undefined when the EHR sent no field. */
export function readOrderRoute(value: unknown): OrderRouteSummary | null | undefined {
  if (value === null) return null
  if (typeof value !== 'object' || value === undefined) return undefined
  const route = value as Partial<OrderRouteSummary>
  if (typeof route.id !== 'string' || typeof route.effectiveState !== 'string' || typeof route.receivingFacility !== 'object'
    || route.receivingFacility === null) return undefined
  return route as OrderRouteSummary
}

/** Clinical.tsx `rowVersion`. */
export function rowVersion(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}

import { isHidApiError } from '@hid/http'
import type { Chart } from '../../parts/chart'

/*
 * "Discussed with the patient" (owner Q24, 4 Nov): a doctor or clinician with write access marks a released sensitive
 * or critical lab result as discussed, so the patient's chat may then use it, or withdraws that mark with a reason.
 * The server is hid-system #466 (lab-api, migration 0188, not live); the shapes below are read from
 * its code (result-discussions.service.ts, dto/result-discussion.dto.ts) and its contract (docs/INTERFACE_CONTRACT.md,
 * the section "Discussed with the patient"):
 *   - GET  /api/v1/lab/patients/:patientId/result-discussions?cursor=&limit=: the patient's gated results, each at its
 *     last released version, with the latest mark on that version (`discussion`), a page at a time. A page can be short,
 *     or empty, while `nextCursor` is set: only a null `nextCursor` ends the list;
 *   - POST .../results/:resultId/discussion, body { resultVersion }, with an Idempotency-Key;
 *   - POST .../results/:resultId/discussion/withdrawal, body { resultVersion, reasonCode, reason }, with an
 *     Idempotency-Key.
 * A mark covers one result version: a corrected result released again is held again until it is discussed.
 * Until a backend serves the routes nothing at all is shown: no member holds the right to mark before then, so nothing is
 * even asked, and a 404 (whatever it says) is the same answer. A member who may not read them (403) sees nothing either. A
 * list that is served and can't be read is said (`listFailed`), since a mark, or the button for one, is then missing.
 */

/** The permission to mark or withdraw (doctor and clinician, hid-system 0188). */
export const DISCUSSED_PERMISSION = 'lab.result.discuss'

/** Why a mark is withdrawn (lab-api WITHDRAWAL_REASON_CODES), each in plain words. */
export const WITHDRAWAL_REASONS = [
  { code: 'marked_in_error', words: 'Marked by mistake' },
  { code: 'not_yet_discussed', words: 'Not discussed with the patient yet' },
  { code: 'wrong_patient', words: 'Marked for the wrong patient' },
  { code: 'other', words: 'Another reason' },
] as const
export type WithdrawalReasonCode = (typeof WITHDRAWAL_REASONS)[number]['code']

/** A withdrawal reason code in plain words; an unknown code is said as "Another reason". */
export function reasonWords(code: string | null | undefined): string {
  return WITHDRAWAL_REASONS.find(reason => reason.code === code)?.words ?? 'Another reason'
}

/** The reason's length the server takes, trimmed (lab-api WithdrawResultDiscussionDto), in characters (reasonLength). */
export const WITHDRAW_REASON_MIN = 8
export const WITHDRAW_REASON_MAX = 500

/** A reason's length as the server counts it: the trimmed text's code points, so an emoji is one character, not two. */
export function reasonLength(reason: string): number {
  return [...reason.trim()].length
}

/** The latest mark on the result's last released version. */
export interface Discussion {
  readonly state: 'discussed' | 'withdrawn'
  readonly eventNo: number
  readonly at: string
  /**
   * Who wrote it: a clinician ('staff', named by membership), or Health ID itself ('system': an owner-signed undo, or two
   * joined records separated again; always a withdrawal, which names no member). Its own words (`bySystem`) may name a
   * migration, so the screen says who withdrew the mark in plain words instead.
   */
  readonly actorKind: 'staff' | 'system'
  /** Null for a 'system' event, and for one just made here (the answer names no member). */
  readonly byMembershipId: string | null
  /** Only for a withdrawal. */
  readonly reasonCode: string | null
}

/** One gated result of the list (lab-api ResultDiscussionItem). */
export interface DiscussionItem {
  readonly resultId: string
  readonly resultVersion: number
  /** Why it is held back; any of the three on its own. `earlierVersion`: a version released before this one was (hid-system #466). */
  readonly gate: { readonly sensitive: boolean; readonly critical: boolean; readonly earlierVersion: boolean }
  /** Null at the laboratory that did the test for another facility: it can't see that facility's consultation. */
  readonly finishedVisit: boolean | null
  readonly discussion: Discussion | null
  /**
   * The result is on a record that was joined to this patient's: it can be marked, and the patient's chat never uses it,
   * marked or not. False too in an answer from before the field.
   */
  readonly fromMergedRecord: boolean
  /** Null there too, while a mark is active: what the patient's chat uses isn't known here. */
  readonly visibleToPatient: boolean | null
}

/** One page of the list, or every page read so far (discussedApi.list). */
export interface DiscussionList {
  readonly results: ReadonlyMap<string, DiscussionItem>
  /** The next page's cursor, whatever this page held; null at the end of the list. */
  readonly nextCursor: string | null
}

/** The answer to a mark or a withdrawal. */
export interface DiscussionAnswer {
  readonly resultId: string
  readonly resultVersion: number
  readonly state: 'discussed' | 'withdrawn'
  readonly eventNo: number
  readonly at: string
  readonly fromMergedRecord: boolean
  readonly visibleToPatient: boolean | null
}

type Raw = Record<string, unknown>
const isObject = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
const isKnownOrNot = (value: unknown): value is boolean | null => typeof value === 'boolean' || value === null
const isVersion = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1

function readDiscussion(value: unknown): Discussion | null | undefined {
  if (value === null) return null
  if (!isObject(value)) return undefined
  const { state, eventNo, at, actorKind, byMembershipId, reasonCode } = value
  if ((state !== 'discussed' && state !== 'withdrawn') || typeof eventNo !== 'number' || !isText(at)) return undefined
  const given = { state, eventNo, at, reasonCode: state === 'withdrawn' && isText(reasonCode) ? reasonCode : null } as const
  if (actorKind === 'staff' && isText(byMembershipId)) return { ...given, actorKind, byMembershipId }
  // The undo only withdraws: a mark that names no member is not that shape.
  if (actorKind === 'system' && state === 'withdrawn') return { ...given, actorKind, byMembershipId: null }
  return undefined
}

function readItem(value: unknown): DiscussionItem | null {
  if (!isObject(value) || !isText(value.resultId) || !isVersion(value.resultVersion) || !isObject(value.gate)) return null
  // An older answer has no `earlierVersion`: nothing is known to have been held back before.
  const { sensitive, critical, earlierVersion = false } = value.gate
  if (typeof sensitive !== 'boolean' || typeof critical !== 'boolean' || typeof earlierVersion !== 'boolean') return null
  const { fromMergedRecord = false } = value
  if (!isKnownOrNot(value.finishedVisit) || !isKnownOrNot(value.visibleToPatient) || typeof fromMergedRecord !== 'boolean') return null
  const discussion = readDiscussion(value.discussion)
  if (discussion === undefined) return null
  return { resultId: value.resultId, resultVersion: value.resultVersion, gate: { sensitive, critical, earlierVersion }, finishedVisit: value.finishedVisit,
    discussion, fromMergedRecord, visibleToPatient: value.visibleToPatient }
}

/** One page of the list; null when it is not that shape (it can't be read). A malformed row is left out. */
export function readDiscussionList(value: unknown): DiscussionList | null {
  if (!isObject(value) || !Array.isArray(value.results)) return null
  const results = new Map<string, DiscussionItem>()
  for (const row of value.results) {
    const item = readItem(row)
    if (item) results.set(item.resultId, item)
  }
  return { results, nextCursor: isText(value.nextCursor) ? value.nextCursor : null }
}

/** A mark's or a withdrawal's answer; null when it is not that shape: nothing is then known of what became of it. */
export function readDiscussionAnswer(value: unknown): DiscussionAnswer | null {
  if (!isObject(value) || !isText(value.resultId) || !isVersion(value.resultVersion) || typeof value.eventNo !== 'number'
    || !isKnownOrNot(value.visibleToPatient)) return null
  const given = { resultId: value.resultId, resultVersion: value.resultVersion, eventNo: value.eventNo,
    fromMergedRecord: value.fromMergedRecord === true, visibleToPatient: value.visibleToPatient }
  if (value.state === 'discussed' && isText(value.discussedAt)) return { ...given, state: 'discussed', at: value.discussedAt }
  if (value.state === 'withdrawn' && isText(value.withdrawnAt)) return { ...given, state: 'withdrawn', at: value.withdrawnAt }
  return null
}

/** The list item once it is marked: the new mark on the same version. After a withdrawal the results are read again. */
export function afterMark(item: DiscussionItem, answer: DiscussionAnswer): DiscussionItem {
  // The answer names no member; the list read next names the one who made the change.
  return { ...item, fromMergedRecord: answer.fromMergedRecord, visibleToPatient: answer.visibleToPatient,
    discussion: { state: answer.state, eventNo: answer.eventNo, at: answer.at, actorKind: 'staff', byMembershipId: null, reasonCode: null } }
}

/**
 * Held back from the patient's chat, as far as is known here: a sensitive or critical result, or one an earlier version of
 * which was held back, that the patient does not see.
 */
export function isHeld(item: DiscussionItem): boolean {
  return (item.gate.sensitive || item.gate.critical || item.gate.earlierVersion) && !item.visibleToPatient
}

/**
 * Only a member who may mark or withdraw sees any of this: direct care (never emergency access), write access to the
 * patient (never read-only), and lab.result.discuss.
 */
export function mayMarkDiscussed(chart: Chart | undefined): boolean {
  return !!chart && chart.purpose === 'direct-care' && chart.canWrite && chart.can(DISCUSSED_PERMISSION)
}

/** First in both confirms: the last step before a sensitive or critical result can reach the patient's chat (clinical wording, approved). */
const TOLD_FIRST = 'Mark this only after you have told the patient the result and what it means.'

/**
 * A consultation that isn't finished may never be: `finishedVisit` is false too for a cancelled, imported or wrong-patient
 * one and for a cancelled request, and the answer doesn't say which. So no words promise that the chat will use the result.
 */
export const DISCUSSED_WORDS = {
  reading: 'Reading whether this result was discussed with the patient…',
  newerVersion: 'This result has a newer version. Refresh the released results.',
  listFailed: 'Which results were discussed with the patient could not be read. Refresh the released results to try again.',
  mark: 'Mark as discussed with the patient',
  markBody: `${TOLD_FIRST} The patient's chat can then use this result.`,
  markBodyVisitOpen: `${TOLD_FIRST} The patient's chat can use this result only if its consultation is finished. It never uses results from cancelled, imported or wrong-patient ones.`,
  markBodyNotKnown: `${TOLD_FIRST} The patient's chat may then use this result.`,
  markBodyOtherRecord: `${TOLD_FIRST} This result is from the other record of this patient, so the patient's chat doesn't use it.`,
  markBodyCancelled: `${TOLD_FIRST} This request was cancelled, so the patient's chat doesn't use its results.`,
  markBodyInError: `${TOLD_FIRST} This request was marked entered in error, so the patient's chat doesn't use its results.`,
  earlierHeld: 'An earlier version of this result was sensitive or critical, and the patient may already know it. Mark this one only after you have discussed the correction.',
  markFailed: 'The result could not be marked as discussed. Try again.',
  markChecking: 'Health ID did not confirm the mark. Reading it again…',
  markUnknown: 'Health ID did not confirm the mark, so this result may or may not be marked as discussed with the patient. You can mark it again: it can\'t be marked twice.',
  markNotThere: 'Health ID did not confirm the mark, and this result is not marked. Mark it again if you have told the patient.',
  markUnconfirmed: (result: number, version: number) => `Result ${result}, version ${version}: Health ID did not confirm the mark, so it isn't known whether it was marked as discussed with the patient.`,
  markNotMade: (result: number, version: number) => `Result ${result}, version ${version}: Health ID did not confirm the mark, and this result is not marked.`,
  markedNow: (result: number, version: number) => `Result ${result}, version ${version}: marked as discussed with the patient.`,
  /** The laboratory withdrew the result while the page was open, so the mark was refused and the results are read again. */
  labWithdrew: (result: number, version: number) => `Result ${result}, version ${version}: the laboratory withdrew this result, so it can't be marked. Do not use it.`,
  labWithdrewBelow: 'See below what to tell the patient.',
  labWithdrewUnread: 'Refresh the results to see what to tell the patient.',
  /** The button under a mark and the one that confirms it: never "Withdraw" alone, which reads as withdrawing the result. */
  withdraw: 'Withdraw the mark',
  withdrawBody: 'Without the mark, the patient\'s chat doesn\'t use this result.',
  withdrawFailed: 'The mark could not be withdrawn. Try again.',
  withdrawChecking: 'Health ID did not confirm the withdrawal. Reading it again…',
  withdrawUnknown: 'Health ID did not confirm the withdrawal, so this result may or may not still be marked as discussed with the patient. You can withdraw the mark again: it can\'t be withdrawn twice.',
  withdrawNotThere: 'Health ID did not confirm the withdrawal, and this result is still marked. Withdraw the mark again if it is wrong.',
  withdrawUnconfirmed: (result: number, version: number) => `Result ${result}, version ${version}: Health ID did not confirm the withdrawal, so it isn't known whether the mark was withdrawn.`,
  withdrawNotMade: (result: number, version: number) => `Result ${result}, version ${version}: Health ID did not confirm the withdrawal, and this result is still marked.`,
  withdrawnNow: (result: number, version: number) => `Result ${result}, version ${version}: the mark was withdrawn.`,
  reasonCode: 'Why are you withdrawing the mark?',
  reasonCodeMissing: 'Choose why you are withdrawing the mark.',
  choose: 'Choose a reason',
  reason: 'Reason for withdrawing the mark',
  reasonShort: `Give a reason of at least ${WITHDRAW_REASON_MIN} characters.`,
  reasonLong: `Keep the reason to ${WITHDRAW_REASON_MAX} characters or fewer.`,
  /** The day is the mark's, not the talk's. */
  discussedOn: (date: string) => `Marked as discussed with the patient${date ? ` on ${date}` : ''}`,
  visitOpen: 'The patient\'s chat doesn\'t use this result. It uses results only from finished consultations, never from cancelled, imported or wrong-patient ones.',
  requestCancelled: 'The patient\'s chat doesn\'t use this result, because the request was cancelled.',
  requestInError: 'The patient\'s chat doesn\'t use this result, because the request was marked entered in error.',
  otherRecord: 'This result is from the other record of this patient. The patient\'s chat doesn\'t use it.',
  correctingNotMarked: 'You can mark this result once the lab has released the corrected one. If you have already told the patient about it, tell them that the lab is correcting it.',
  correctingMarked: 'Tell the patient that the lab is correcting this result.',
  notKnownHere: 'The patient\'s chat may use this result. It can\'t be checked here, because another facility ordered the test.',
  withdrawnOn: (date: string, discussion: Pick<Discussion, 'actorKind' | 'reasonCode'>) => `Mark withdrawn${date ? ` on ${date}` : ''}${
    discussion.actorKind === 'system' ? ' by Health ID, not by a clinician. Mark it again only if it was discussed with the patient'
      : `: ${reasonWords(discussion.reasonCode).toLowerCase()}`}.`,
} as const

/** A request whose results the patient's chat never uses: cancelled, or marked entered in error. Null for any other. */
export type RequestEnded = 'cancelled' | 'entered_in_error' | null

/** Which of the two a request's status says. */
export const requestEnded = (status: string): RequestEnded => status === 'cancelled' || status === 'entered_in_error' ? status : null

/** What else is so of the result on the page: the laboratory is correcting it, or its request has ended so. */
export interface ResultNow { readonly correcting: boolean; readonly request: RequestEnded }

/**
 * What the question before a mark says. A joined record comes first, as nothing else then decides what the chat uses; a
 * cancelled request, or one marked entered in error, next, whatever became of its consultation. The clinical lead's order.
 */
export function markQuestion(item: DiscussionItem, { request }: ResultNow): string {
  if (item.fromMergedRecord) return DISCUSSED_WORDS.markBodyOtherRecord
  if (request) return request === 'cancelled' ? DISCUSSED_WORDS.markBodyCancelled : DISCUSSED_WORDS.markBodyInError
  if (item.finishedVisit === null) return DISCUSSED_WORDS.markBodyNotKnown
  return item.finishedVisit ? DISCUSSED_WORDS.markBody : DISCUSSED_WORDS.markBodyVisitOpen
}

/** What the question before a withdrawal says of the chat; null where only the question is asked: the mark changes nothing there. */
export function withdrawQuestion(item: DiscussionItem, { correcting }: ResultNow): string | null {
  return item.fromMergedRecord || correcting ? null : DISCUSSED_WORDS.withdrawBody
}

/**
 * What is said of the chat under a marked result, never more than one sentence: that it doesn't use it, and why, or that it
 * can't be known here. Null where it uses it, and while the laboratory is correcting it, when only the correction is said.
 * `visibleToPatient` alone decides: an answer to a mark says it anew, and the consultation is then still as the list had it.
 */
export function chatWords(item: DiscussionItem, { correcting, request }: ResultNow): string | null {
  if (item.fromMergedRecord) return DISCUSSED_WORDS.otherRecord
  if (correcting) return null
  if (request) return request === 'cancelled' ? DISCUSSED_WORDS.requestCancelled : DISCUSSED_WORDS.requestInError
  if (item.visibleToPatient === null) return DISCUSSED_WORDS.notKnownHere
  return item.visibleToPatient ? null : DISCUSSED_WORDS.visitOpen
}

/**
 * What became of a change with no clear answer, by the marks read after it: `item` is what that list says of the result,
 * undefined where the list can't be read, isn't served or no longer has it. Only then, or where it is at another version, is it not known.
 */
export function afterNoAnswer(change: 'mark' | 'withdraw', result: number, version: number, item: DiscussionItem | undefined): string {
  const words = DISCUSSED_WORDS
  const marked = item?.discussion?.state === 'discussed'
  if (change === 'mark') return (item?.resultVersion !== version ? words.markUnconfirmed : marked ? words.markedNow : words.markNotMade)(result, version)
  return (item?.resultVersion !== version ? words.withdrawUnconfirmed : marked ? words.withdrawNotMade : words.withdrawnNow)(result, version)
}

/** Whether a mark was refused because the laboratory has withdrawn the result: a version of it, whichever that is. */
export const labWithdrewIt = (caught: unknown) => isHidApiError(caught) && caught.status === 409 && caught.code === 'RESULT_ENTERED_IN_ERROR'

/** A refused mark or withdrawal in plain words: never the server's own text or code. */
export function discussedProblem(caught: unknown, fallback: string): string {
  if (!isHidApiError(caught)) return fallback
  if (caught.status === 403) {
    return caught.code === 'PATIENT_ACCESS_DENIED'
      ? 'Your access to this patient does not let you change this. Open the patient again, or ask for write access.'
      : 'Your account cannot mark results as discussed with the patient here.'
  }
  if (caught.status === 409) {
    switch (caught.code) {
      case 'RESULT_VERSION_CHANGED': return 'This result has a newer version. Refresh the results and check it before you try again.'
      case 'RESULT_NOT_RELEASED': return 'This version of the result is not released. Refresh the results.'
      case 'RESULT_ENTERED_IN_ERROR': return 'The laboratory withdrew this result. Do not use it. Refresh the results to see what to tell the patient.'
      case 'RESULT_NOT_DISCUSSED': return 'This result is no longer marked as discussed. Refresh the results.'
      case 'RESULT_DISCUSSION_CHANGED': return 'The mark on this result was changed since this page was read. Refresh the results.'
      default: return 'This could not be saved because the result changed. Refresh the results and try again.'
    }
  }
  if (caught.status === 404) return 'This result could not be found. Refresh the results.'
  return fallback
}

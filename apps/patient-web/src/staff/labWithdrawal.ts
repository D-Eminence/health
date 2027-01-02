import { formatDate, formatDateTime } from '@hid/ui/display'
import type { LabResult, LabResultRevision } from './api'

/**
 * A result that its own laboratory withdrew (INTERFACE_CONTRACT.md, "Withdrawing a result"), wherever this website shows
 * one: always "Withdrawn", and never its value, on a screen or on paper. Only the laboratory's own staff can still read the
 * value, in the result's history, so that a doctor who asks what it was can be told.
 *
 * Read by what the answer says of the result or by its status, so it holds for either backend: a newer one sends
 * `withdrawal` and none of the values outside the laboratory; an earlier one sends the values with a status of entered in
 * error and nothing more. The values are left out here in both.
 */
export type WithdrawReason = 'other_person' | 'sample_mix_up' | 'sample_unusable' | 'result_not_reliable' | 'wrong_test_or_double'

/** The five reasons in the order they are asked. */
export const WITHDRAW_REASONS: readonly WithdrawReason[] = ['other_person', 'sample_mix_up', 'sample_unusable', 'result_not_reliable', 'wrong_test_or_double']

export const REASON_WORDS: Readonly<Record<WithdrawReason, string>> = {
  other_person: 'This result belongs to another person',
  sample_mix_up: 'The sample may not be this patient’s',
  sample_unusable: 'The sample was not good enough',
  result_not_reliable: 'The test or the machine went wrong',
  wrong_test_or_double: 'Wrong test, or entered twice',
}

/** The reason as sent, where this website knows it; null for none, and for one added to the backend later. */
export const withdrawReason = (value: unknown): WithdrawReason | null => WITHDRAW_REASONS.find(reason => reason === value) ?? null

/**
 * Whether a value withdrawn for this reason may still be true for the patient: the sample or the machine was in doubt, or nobody said why. The
 * commonest is a high potassium from a haemolysed sample (the clinical lead, 30 Dec 2026).
 */
const mayStillBeTrue = (reason: WithdrawReason | null) => reason !== 'other_person' && reason !== 'wrong_test_or_double'

/** The withdrawal as an answer carries it. */
export interface LabWithdrawal {
  readonly at: string
  /** One of the five reasons; null where it was not recorded. */
  readonly reason: string | null
  /** Lab staff reads only: whether the reader withdrew it. */
  readonly byYou?: boolean
  /** When it could first be seen outside the laboratory, and whether it was flagged critical. A backend that doesn't say sends neither. */
  readonly releasedAt?: string | null
  readonly wasCritical?: boolean
}

/** The permission to withdraw a result, which only laboratory staff hold: with it, the history of a withdrawn one shows its values. */
export const WITHDRAW_PERMISSION = 'lab.result.entered-in-error'

type Withdrawable = Pick<LabResult, 'status' | 'withdrawal'>

/** Whether the result is withdrawn: nothing of it may be shown. */
export const isWithdrawn = (result: Withdrawable) => result.status === 'entered_in_error' || Boolean(result.withdrawal)

/** Whether this version was withdrawn, whatever became of the result since. */
export const withdrawnVersion = (revision: Pick<LabResultRevision, 'verificationStatus'>) => revision.verificationStatus === 'entered_in_error'

/**
 * Whether an earlier version was withdrawn and a newer one saved over it: the laboratory can only withdraw that one too. hid-system now reads such
 * a result as withdrawn altogether, so only a lab-api from before that answers one: while it is being replaced, or after going back to it.
 */
export const savedOverWithdrawn = (result: Withdrawable & Pick<LabResult, 'revisions'>) => !isWithdrawn(result) && result.revisions.some(withdrawnVersion)

export const WITHDRAWN = 'Withdrawn'
/** Beside a withdrawn value that is shown when asked for. */
export const DO_NOT_USE = 'Withdrawn. Do not use it.'
/** In its place on a print of the request's other results. */
export const WITHDRAWN_NOT_PRINTED = 'Not printed: the lab withdrew this result.'
export const VERSION_WITHDRAWN = 'The laboratory withdrew this version. Do not use it.'

/** Why, as a part of a sentence, or '' where it isn't known. */
function why(withdrawal: LabResult['withdrawal'], otherPerson: string): string {
  const reason = withdrawReason(withdrawal?.reason)
  if (!reason) return ''
  const words = reason === 'other_person' ? otherPerson : REASON_WORDS[reason]
  return `: ${words[0]!.toLowerCase()}${words.slice(1)}`
}

/**
 * For whoever may act on it: when and why, where that is known, and for every reason since when it could be seen, and to look again at
 * what was decided: a wrong value may have led to a wrong decision, whatever made it wrong. The clinical lead's words (30 Dec 2026).
 */
export function withdrawnByLab({ withdrawal }: Pick<LabResult, 'withdrawal'>): string {
  const day = formatDate(withdrawal?.at, '')
  const seen = formatDateTime(withdrawal?.releasedAt, '')
  const other = withdrawReason(withdrawal?.reason) === 'other_person'
  return `Withdrawn${other ? '' : ' by the laboratory'}${day ? ` on ${day}` : ''}${why(withdrawal, 'this was not this patient’s result')}.${other ? '' : ' Do not use it.'}`
    + `${seen ? ` It could be seen from ${seen}.` : ''} Look again at anything decided because of it. The laboratory can tell you what it said. If the patient was told this result, tell them it was withdrawn.`
}

/** Lab's flag of a critical value. */
export const isCritical = (revision: Pick<LabResultRevision, 'abnormalFlag'> | undefined) => revision?.abnormalFlag === 'critical_candidate'

/**
 * Whether the result was critical outside the laboratory: any released version flagged so, as hid-system's `wasCritical`. The one rule for
 * the laboratory's window and the clinician's page, so that both say the same.
 */
export const releasedCritical = (revisions: readonly Pick<LabResultRevision, 'abnormalFlag' | 'releaseStatus'>[]) =>
  revisions.some(revision => revision.releaseStatus === 'released' && isCritical(revision))

/**
 * What takes the place of a critical result that was withdrawn, or null where it wasn't critical: no value, no flag, and nothing to close it.
 * What to do goes by the reason: one that may still be true is not over because it was withdrawn.
 */
export function criticalWithdrawn({ withdrawal, revisions }: Pick<LabResult, 'withdrawal' | 'revisions'>): string | null {
  if (!withdrawal?.wasCritical && !releasedCritical(revisions)) return null
  const reason = withdrawReason(withdrawal?.reason)
  return `A critical result was withdrawn${why(withdrawal, 'it was not this patient’s')}. ${mayStillBeTrue(reason) ? 'It may still be true. See the patient, and repeat the test now.'
    : reason === 'other_person' ? 'Look again at anything done because of it.' : 'Look at the results that stand, and phone the lab if you are unsure.'}`
}

/** Whether every withdrawn result shown is a critical one that says to repeat the test now: nothing beside it says "if it is still needed". */
export function repeatNow(results: readonly LabResult[]): boolean {
  const gone = results.filter(isWithdrawn)
  return gone.length > 0 && gone.every(result => criticalWithdrawn(result) && mayStillBeTrue(withdrawReason(result.withdrawal?.reason)))
}

/**
 * Which of its versions was critical: the one released last, which is the value shown, one released before it, else the one waiting, or one
 * before that. A laboratory phones an urgent value before it releases it, so one never released counts here; the clinician's rule doesn't.
 */
function criticalVersion(result: LabResult): 'released' | 'earlier' | 'waiting' | null {
  if (releasedCritical(result.revisions)) return isCritical(result.revisions.filter(revision => revision.releaseStatus === 'released').at(-1)) ? 'released' : 'earlier'
  if (isCritical(result.revisions.find(revision => revision.version === result.currentVersion))) return 'waiting'
  return result.revisions.some(isCritical) ? 'earlier' : null
}

/**
 * For the laboratory, before a withdrawal and after: that it was critical, and which version, or null. It gives no value away. `said`: whoever
 * checked it, or takes it back, answered that it needs a doctor now, which counts as much as a flag. `once`: of a corrected one only the server
 * says it, and it may be because the patient was phoned about it before.
 */
export function wasCriticalWords(result: LabResult, said: boolean | 'once' = false): string | null {
  const critical = criticalVersion(result)
  if (!critical && (said || result.withdrawal?.wasCritical)) return said === 'once' ? 'This result needed a doctor now.' : 'This result was marked as needing a doctor now.'
  // Read from the versions, so that a correction that was waiting is still called that once the result is withdrawn.
  return critical && `${critical === 'earlier' ? 'An earlier version of this result'
    : critical === 'waiting' && result.revisions.some(revision => revision.releaseStatus === 'released') ? 'The waiting correction' : 'This value'} was critical.`
}

/** The first thing to do about one that was another person's, or from another person's sample. */
export const FIND_WHOSE_NOW = 'Find out whose sample it was, and phone that patient’s clinician now, or the patient if no doctor asked for it.'

/** Who asked for the test: a walk-in's new request is made by the laboratory itself, and there may be no doctor to phone. */
export interface AskedBy { readonly walkIn: boolean; /** Null while it isn't known: the request couldn't be read, or not yet. */ readonly doctor: boolean | null
  /** Known to be 18 or older: else there may be an adult to phone for the child. */
  readonly adult?: boolean }

/**
 * What a critical value asks of its laboratory once it is withdrawn, first of all and by the reasons given, one line each; none where it wasn't
 * critical. `again` says whether they ask for the test again already.
 */
export function criticalSteps(result: LabResult, reasons: readonly WithdrawReason[], asked: AskedBy, said: boolean | 'once' = false): { readonly steps: readonly string[]; readonly again: boolean } {
  const critical = wasCriticalWords(result, said)
  if (!critical) return { steps: [], again: false }
  const again = reasons.length === 0 || reasons.some(mayStillBeTrue)
  const [first, ...rest] = [
    reasons.some(reason => reason === 'other_person' || reason === 'sample_mix_up')
      ? FIND_WHOSE_NOW : '',
    // Nobody else will see a patient no doctor asked for: the laboratory's call is all there is.
    again ? `It may still be true for this patient. ${asked.doctor ? '' : `Phone them${asked.adult ? '' : ', or the adult named for a child,'} now: they should go to a hospital now if they feel unwell. `}${
      asked.walkIn ? 'Make' : 'Ask the doctor for'} a new request now, and take a new sample at once.` : '',
    reasons.includes('wrong_test_or_double') ? 'Check now that the right result is there.' : '',
  ].filter(Boolean)
  return { steps: [`${critical} ${first}`, ...rest], again }
}

/** What whoever acted on a request's released results has to read before anything else, once each: what was withdrawn, the critical ones first. */
export function lookAgain(results: readonly LabResult[]): readonly string[] {
  const gone = results.filter(isWithdrawn)
  return [...new Set([
    ...gone.map(criticalWithdrawn),
    ...gone.map(result => criticalWithdrawn(result) ? null : `A result was withdrawn${why(result.withdrawal, 'it was not this patient’s')}. Look again at anything decided because of it.`),
  ])].filter(words => words !== null)
}

/**
 * Whether none of the released results is the one that the laboratory says it withdrew: then that one was never released. Not where a version
 * of one was withdrawn, as a lab-api from before lists it.
 */
export const neverReleased = (results: readonly LabResult[]) => !results.some(result => isWithdrawn(result) || result.revisions.some(withdrawnVersion))
/** The laboratory phones an urgent value before it releases it, so whoever reads this may know it all the same. */
const IF_PHONED = 'If the lab phoned it to you, do not use it.'
export const NEVER_RELEASED = `The result the lab withdrew was never released here. ${IF_PHONED}`
/** The same where the line above it says already what the lab withdrew. */
export const THAT_NEVER_RELEASED = `That result was never released here. ${IF_PHONED}`

/** A request whose result was withdrawn, and one whose other results stand, or are still to come. */
export const LAB_WITHDREW = 'The lab withdrew this result.'
export const LAB_WITHDREW_ONE = 'The lab withdrew a result on this request.'
/** What its own page asks for, only once it has read the released results: before that nothing says whether a critical one has to be repeated now. */
export const ASK_AGAIN = `${LAB_WITHDREW} Ask for the test again if it is still needed.`
export const ASK_ONE_AGAIN = `${LAB_WITHDREW_ONE} Ask for that test again if it is still needed.`
/** Wherever the request is listed: its progress doesn't say whether the result was critical, so this never says that the test is optional. */
export const OPEN_REQUEST = `${LAB_WITHDREW} Open the request to see what to do.`
/** On its own page, where the released results couldn't be read, and where it can't show them. */
const MAY_BE_CRITICAL = 'It may have been critical: phone the lab.'
export const WHY_NOT_READ = `We couldn’t read why. ${MAY_BE_CRITICAL}`
export const WHY_NOT_SHOWN = `This page can’t show why. ${MAY_BE_CRITICAL}`
export const ONE_WITHDRAWN = 'A result was withdrawn.'

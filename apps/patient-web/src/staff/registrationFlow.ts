import { useRef } from 'react'
import { HidApiError, plainErrorText } from '@hid/http'
import { staffApi, type RegistrationCase, type RegistrationCaseList, type RegistrationCaseListItem, type ResolveNinInput } from './api'
import { NIN_DETAILS_CHECK, NIN_HELD_FEW_MINUTES, NIN_IN_PROGRESS, NIN_NOT_VERIFIED_TEXT, NIN_TAKING_LONGER, ninProviderText } from '../ninCheck'

/*
 * The parts of facility registration (NIN check → case → approve or link → enroll) that more than one screen uses:
 * the Registration page and a walk-in's "New Health ID" at the pharmacy or the lab. Each screen keeps its own form.
 */

/** A case that has a Health ID: made new, linked to the one they had, or found already on Health ID. */
export const REGISTRATION_COMPLETED: ReadonlySet<RegistrationCase['status']> =
  new Set<RegistrationCase['status']>(['approved_new_identity', 'linked_existing', 'resolved_existing_identity'])

/** The gender values Identity takes on a NIN check, in the order they are offered. */
export const REGISTRATION_GENDERS: ReadonlyArray<{ value: NonNullable<ResolveNinInput['gender']>; label: string }> = [
  { value: 'female', label: 'Female' }, { value: 'male', label: 'Male' }, { value: 'intersex', label: 'Intersex' },
  { value: 'other', label: 'Other' }, { value: 'unknown', label: 'Unknown' },
]

/** Whether a Health ID has this NIN with another name or date of birth: nothing was started, and the same person is found by typing those. */
export const isWrittenDifferently = (caught: unknown) => caught instanceof HidApiError && caught.code === 'NIN_RECORD_DIFFERS'

/** Plain words for the refusals registration knows; never Identity's own text. */
const REGISTRATION_REFUSALS: Readonly<Record<string, string>> = {
  NIN_ALREADY_REGISTERED: 'This person already has a Health ID. Search for them instead.',
  // A name or date of birth that isn't the NIN record's or, for a NIN that is on a Health ID already, not that patient's own there:
  // Identity answers both alike, and never says which, or whose it is.
  NIN_VERIFICATION_FAILED: `${NIN_DETAILS_CHECK} If this NIN is already on a Health ID, type the name and date of birth as they are on it.`,
  // The NIN service confirmed what was typed, and a Health ID has this NIN with another name or date of birth. Until the desk can
  // look at both and say whether it is the same person, this is what finds them. What the answer says of the record isn't shown.
  NIN_RECORD_DIFFERS: 'This NIN is on a Health ID with another name or date of birth. If it is the same person, type the name and date of birth as they are on the Health ID. If it is someone else, stop and tell an approver.',
  // The NIN check's own answers (ninCheck.ts); a screen that can say when a held NIN may be checked says that instead.
  NIN_CHECK_IN_PROGRESS: NIN_IN_PROGRESS,
  NIN_CHECK_HELD: NIN_HELD_FEW_MINUTES,
  QOREID_TIMEOUT: NIN_TAKING_LONGER,
  NIN_DETAILS_INVALID: NIN_DETAILS_CHECK,
  NIN_NOT_VERIFIED: NIN_NOT_VERIFIED_TEXT,
  // One open registration per NIN, wherever it was started: it opens only at its own facility.
  NIN_REGISTRATION_IN_PROGRESS: 'This person’s registration has already been started, here or at another facility, and isn’t finished. If it was started here, open it with its Registration ID.',
  REGISTRATION_REVIEW_SECOND_PERSON_REQUIRED: 'Another approver must decide this registration, because you started it.',
}

/**
 * A registration step's refusal in plain words (plainErrorText), or the step's own `fallback`. Never Identity's text.
 * `statuses`: the step's own words for a status, where the shared ones can't be followed on its screen.
 */
export function registrationErrorText(error: unknown, fallback: string, statuses?: Readonly<Partial<Record<number, string>>>) {
  // NIN checks off at this facility, or the NIN service not answering: its own words, not "Health ID isn't available".
  return ninProviderText(error) ?? plainErrorText(error, fallback, { codes: REGISTRATION_REFUSALS, audience: 'facility', ...(statuses ? { statuses } : {}) })
}

/** The statuses a registration waits for a decision in. */
export const REGISTRATION_UNDECIDED: ReadonlySet<RegistrationCase['status']> =
  new Set<RegistrationCase['status']>(['pending_new_identity_approval', 'review_required'])
/** Said over a decision that was there already: someone else's, or the member's own whose answer was lost. */
export const REGISTRATION_ALREADY_DECIDED = 'This registration has already been decided. The decision is shown here, and nothing was changed now.'
const ALREADY_CLOSED = 'This registration was already closed. Nothing was changed now.'
const alreadyDone = ({ status }: RegistrationCase) => (status === 'cancelled' ? ALREADY_CLOSED : REGISTRATION_ALREADY_DECIDED)

/** A listed patient whose record is still active (hid-system #472; an Identity before it doesn't say, and refuses the link). */
export const canBeLinked = (candidate: { readonly active?: boolean }) => candidate.active !== false
export const NO_LONGER_ACTIVE = 'No longer active'
/** Under review with nobody listed whose record is still active: a link is refused for each. */
export const NOBODY_TO_LINK = 'This person may already be on Health ID, but the records listed here are no longer active, so nobody can be linked.'

/** Whether the possible matches aren't shown to this member: then nothing is said of them, or of how many there are. */
export const matchesHidden = ({ status, candidatesShown }: RegistrationCase) => status === 'review_required' && candidatesShown === false
/** What is said in their place: who decides it, and who started it. */
export function waitingText({ createdByMe, createdByName }: RegistrationCase): string {
  if (createdByMe) return 'Waiting for an approver at this facility to decide. You started this registration, so it must be someone else.'
  const name = createdByName?.trim()
  return `Waiting for an approver at this facility to decide.${name ? ` Started by ${name}.` : ''}`
}

/**
 * Whether an approver may be offered Close: an undecided registration with a NIN. An Identity before hid-system #472 has no such
 * thing. Under review it is known by an answer without `candidatesShown`, and Close isn't offered. With nobody listed both
 * answer the same: Close is offered, and where it isn't there, closeRefused() says so in plain words, and it isn't offered on that
 * reading of it again (`cannotClose`). Read again, it is: Identity may have it by then.
 */
export function canBeClosed(registration: RegistrationCase): boolean {
  const { status, identityEvidence, candidatesShown } = registration
  return identityEvidence === 'nin'
    && (status === 'pending_new_identity_approval' ? !cannotClose.has(registration) : status === 'review_required' && candidatesShown !== undefined)
}
const cannotClose = new WeakSet<RegistrationCase>()

/**
 * Whether a decision was refused because a patient has this NIN already: nobody can be linked or made new for it then, so Close is
 * all that is left. approve-new says it by code only where that patient got the NIN as it ran. Where they had it before, it
 * answers a plain CONFLICT, told apart by its text only.
 */
export const isNinTaken = (caught: unknown) => caught instanceof HidApiError && caught.status === 409
  && (caught.code === 'NIN_ALREADY_LINKED' || (caught.code === 'CONFLICT' && caught.detail === 'This NIN is already linked to a canonical patient'))
/** How checking the NIN again finds that patient: any other name or date of birth is refused (NIN_VERIFICATION_FAILED, NIN_RECORD_DIFFERS). */
export const AS_ON_THEIR_HEALTH_ID = 'with the name and date of birth on their Health ID'
export const ninTakenText = (registration: RegistrationCase) => 'A patient already has this NIN, so nobody can be linked and no Health ID can be made here.'
  + (canBeClosed(registration) ? ` Close this registration, then check their NIN again, ${AS_ON_THEIR_HEALTH_ID}, to find them.` : ' It can’t be closed here yet. Open it again later to try.')

/** Why the person chosen can't be linked (identity-api linkExisting). It stays so, so neither says to try again. */
const LINK_REFUSED: Readonly<Record<string, string>> = {
  PATIENT_ALREADY_HAS_NIN: 'They were not linked. This patient’s record already has a different NIN, so this is probably someone else.',
  PATIENT_NOT_A_REVIEW_CANDIDATE: 'They were not linked. This record is no longer active.',
}
function linkRefused(caught: unknown): string | null {
  return caught instanceof HidApiError && Object.prototype.hasOwnProperty.call(LINK_REFUSED, caught.code) ? LINK_REFUSED[caught.code]! : null
}

/**
 * That refusal with what is left to do on the screen, or null for any other: the others listed for `registration`, and a new
 * Health ID where the screen offers this member one past a match (`offersNew`). A new one is not suggested in place of a
 * record that is no longer active: they may have another.
 */
export function linkRefusedText(caught: unknown, registration: RegistrationCase, patientId: string, offersNew: boolean): string | null {
  const why = linkRefused(caught)
  if (why === null) return null
  const others = registration.candidates?.some(candidate => candidate.patientId !== patientId && canBeLinked(candidate)) === true
  const makeNew = offersNew && caught instanceof HidApiError && caught.code === 'PATIENT_ALREADY_HAS_NIN'
  if (others) return `${why} Check the other matches${makeNew ? ', or create a new Health ID' : ''}.`
  return makeNew ? `${why} You can create a new Health ID.` : why
}

/** The answers to a decision that can mean the registration is no longer as the screen has it. */
const MAY_HAVE_CHANGED: ReadonlySet<number> = new Set([403, 409, 412])

/**
 * After a refused decision. Someone else may have decided the registration meanwhile, or changed it: Identity decides on
 * the patients who match it now, and lists whoever it finds when an approver opens it (hid-system 0177), here or anywhere
 * since this screen read it. So the registration is read again, with a NIN or without: what the case says now counts, not
 * which kind it is. `found` is what it says now, where that is not what the screen has: the screen shows it, a decision
 * already made as well as someone it had not listed, and nothing is decided until they are looked at. `text` is what to
 * say, or null for the refusal's own words; `seeThem` ends it where the read gave nobody new (it failed). Identity's code
 * picks words only. An Identity that lists nobody later (before 0177, or for one without a NIN) changes nothing here: a
 * refusal keeps its own words, and the screen what it showed, unless it was decided meanwhile. `linkTo`: the patient chosen,
 * or null where the decision was a new Health ID. One is offered past a match to who did not start the registration (0177),
 * where the screen has that (`offersNew`).
 */
export async function afterRefusedDecision(facilityId: string, shown: RegistrationCase, linkTo: string | null, caught: unknown,
  seeThem: string, offersNew = true): Promise<{ readonly found: RegistrationCase | null; readonly text: string | null }> {
  if (!(caught instanceof HidApiError) || !MAY_HAVE_CHANGED.has(caught.status)) return { found: null, text: null }
  let now: RegistrationCase | null = null
  try { now = await staffApi.registrationCase(facilityId, shown.caseId) } catch { /* said below: nothing was read */ }
  if (now && !REGISTRATION_UNDECIDED.has(now.status)) return { found: now, text: alreadyDone(now) }
  const seen = new Set((shown.candidates ?? []).map(candidate => candidate.patientId))
  const listed = now?.status === 'review_required'
    && now.candidates?.some(candidate => !seen.has(candidate.patientId)) === true
  // Its version stays as it was when a patient listed for it is no longer active.
  const gone = (item: RegistrationCase | null) => item?.candidates?.filter(candidate => !canBeLinked(candidate)).length ?? 0
  // Read before Identity could close one (hid-system #472), and it can now.
  const closes = now !== null && canBeClosed(now) && !canBeClosed(shown)
  const found = now && (listed || closes || now.status !== shown.status || now.version !== shown.version || gone(now) !== gone(shown)) ? now : null
  // Matches the screen could not show before are not said to be found since.
  const since = listed && (seen.size > 0 || shown.status !== 'review_required')
  if (!since && caught.code !== 'REGISTRATION_NEW_MATCH_FOUND') {
    const onScreen = found ?? shown
    return { found, text: linkTo === null ? null : linkRefusedText(caught, onScreen, linkTo, offersNew && onScreen.createdByMe === false) }
  }
  const refused = linkTo === null ? 'No Health ID was created.' : linkRefused(caught) ?? 'They were not linked.'
  return { found, text: `${refused} ${seen.size ? 'Another' : 'A'} possible match has been found since, and must be checked first. ${listed ? 'Everyone found is listed here.' : seeThem}` }
}

/** After a Close without an answer: said over the reason, and on the page once that is left. */
export const CLOSE_UNKNOWN = 'We don’t know if it was closed. Press Close registration again. Nothing is done twice.'

/**
 * After a refused Close, in plain words. `again`: the same press can still work, so what was written stays. Else the registration is
 * read again, and `found` is what it says now. A 404 for a
 * registration that is here means that this Identity has no Close.
 */
export async function closeRefused(facilityId: string, shown: RegistrationCase, caught: unknown): Promise<{
  readonly again: boolean; readonly found: RegistrationCase | null; readonly text: string
}> {
  const status = caught instanceof HidApiError ? caught.status : 0
  if (status < 400 || status === 408 || status >= 500) return { again: true, found: null, text: CLOSE_UNKNOWN }
  if (status === 400) return { again: true, found: null, text: 'It wasn’t closed. Check what you wrote, then try again.' }
  if (![403, 404, 409, 412].includes(status)) return { again: true, found: null, text: `It wasn’t closed. ${registrationErrorText(caught, 'Try again.')}` }
  let found: RegistrationCase | null = null
  try { found = await staffApi.registrationCase(facilityId, shown.caseId) } catch (unread) {
    if (status === 404 && !(unread instanceof HidApiError && unread.status === 404)) return { again: true, found: null, text: 'It wasn’t closed. Try again.' }
  }
  if (found && !REGISTRATION_UNDECIDED.has(found.status)) return { again: false, found, text: alreadyDone(found) }
  const code = caught instanceof HidApiError ? caught.code : ''
  if (status === 404 && found) {
    cannotClose.add(found)
    return { again: false, found, text: 'Registrations can’t be closed here yet. Nothing was changed.' }
  }
  return { again: false, found, text: code === 'REGISTRATION_CASE_ALREADY_DECIDED' ? 'This registration has already been decided or closed. Nothing was changed now.'
    : `It wasn’t closed. ${status === 403 ? 'Only someone who approves registrations at this facility can close it.'
      : status === 404 ? 'We couldn’t find this registration at this facility.'
        : code === 'REGISTRATION_CASE_HAS_NO_NIN' ? 'Only a registration with a NIN can be closed.'
          : 'This registration changed since you opened it. Check it again first.'}` }
}

/** How many pages of the list registeredAs reads at most: 2,000 registrations at one stage. */
const LIST_PAGES = 20

/**
 * Whose registration this is, as it was registered. Identity leaves that out of a case it is asked for by its ID while it only
 * waits, and once it is decided (and before hid-system 0177 always), but gives approvers it in the facility's list. That list is
 * asked for this one's own stage and kind only, newest first, and no further than it: it shows other people. It says too when it was
 * started, and whether this member did. null where it isn't there.
 */
export async function registeredAs(facilityId: string, { caseId, status, identityEvidence }: RegistrationCase): Promise<RegistrationCaseListItem | null> {
  let cursor: string | null = null
  for (let page = 0; page < LIST_PAGES; page += 1) {
    const list: RegistrationCaseList = await staffApi.listRegistrationCases(facilityId, { view: 'facility', status, limit: 100, ...(identityEvidence ? { evidence: identityEvidence } : {}), ...(cursor ? { cursor } : {}) })
    const listed = list.cases.find(item => item.caseId === caseId)
    if (listed) return listed.fullName.trim() ? listed : null
    if (!list.nextCursor) return null
    cursor = list.nextCursor
  }
  return null
}

/** Idempotency keys stay in component memory only and are reused for an unchanged retry. */
export function useCommandKey() {
  const previous = useRef<{ signature: string; key: string } | null>(null)
  return {
    forInput(signature: string) {
      if (previous.current?.signature !== signature) previous.current = { signature, key: crypto.randomUUID() }
      return previous.current.key
    },
    clear() { previous.current = null },
  }
}

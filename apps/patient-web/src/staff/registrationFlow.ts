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

/** Plain words for the refusals registration knows; never Identity's own text. */
const REGISTRATION_REFUSALS: Readonly<Record<string, string>> = {
  NIN_ALREADY_REGISTERED: 'This person already has a Health ID. Search for them instead.',
  NIN_MISMATCH: 'The details don’t match the NIN record. Check the name and date of birth, then try again.',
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
  const others = registration.candidates?.some(candidate => candidate.patientId !== patientId) === true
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
 * or null where the decision was a new Health ID. One is offered past a match to who did not start the registration (0177).
 */
export async function afterRefusedDecision(facilityId: string, shown: RegistrationCase, linkTo: string | null, caught: unknown,
  seeThem: string): Promise<{ readonly found: RegistrationCase | null; readonly text: string | null }> {
  if (!(caught instanceof HidApiError) || !MAY_HAVE_CHANGED.has(caught.status)) return { found: null, text: null }
  let now: RegistrationCase | null = null
  try { now = await staffApi.registrationCase(facilityId, shown.caseId) } catch { /* said below: nothing was read */ }
  if (now && !REGISTRATION_UNDECIDED.has(now.status)) return { found: now, text: REGISTRATION_ALREADY_DECIDED }
  const seen = new Set((shown.candidates ?? []).map(candidate => candidate.patientId))
  const listed = now?.status === 'review_required'
    && now.candidates?.some(candidate => !seen.has(candidate.patientId)) === true
  const found = now && (listed || now.status !== shown.status || now.version !== shown.version) ? now : null
  // Matches the screen could not show before are not said to be found since.
  const since = listed && (seen.size > 0 || shown.status !== 'review_required')
  if (!since && caught.code !== 'REGISTRATION_NEW_MATCH_FOUND') {
    const onScreen = found ?? shown
    return { found, text: linkTo === null ? null : linkRefusedText(caught, onScreen, linkTo, onScreen.createdByMe === false) }
  }
  const refused = linkTo === null ? 'No Health ID was created.' : linkRefused(caught) ?? 'They were not linked.'
  return { found, text: `${refused} ${seen.size ? 'Another' : 'A'} possible match has been found since, and must be checked first. ${listed ? 'Everyone found is listed here.' : seeThem}` }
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

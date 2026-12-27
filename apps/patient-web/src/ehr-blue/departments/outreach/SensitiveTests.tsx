import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { isHidApiError } from '@hid/http'
import { EhrInput, EhrSelect } from '@hid/ui/ehr'
import { ShieldCheck } from 'lucide-react'
import { FormActions } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader } from '../../../kasuwa/ui'
import {
  staffApi, type OutreachFollowUpField, type OutreachSensitiveConsentMethod, type OutreachSensitiveTest, type OutreachSensitiveTestCode, type OutreachSensitiveTestInput,
  type OutreachSensitiveTestResult, type OutreachSensitiveTests,
} from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import {
  SAFEGUARDING_AGE, SAFEGUARDING_TEXT, SENSITIVE_CONSENT_METHODS, SENSITIVE_KEPT_ON_PHONE, SENSITIVE_TEST_CONSENT_AGE, SENSITIVE_TEST_NOTICE_VERSION,
  SENSITIVE_WHO_CAN_SEE, sensitiveTestNotice,
} from '../../../outreachTerms'
import { dateText } from '../parts/format'
import { controlProps, ErrorBox, OutreachField, type FieldErrors } from './outreachParts'
import { SENSITIVE_TEST_OFF } from './screening'
import { healthIdUnavailable, noConnection, sendSensitiveNow } from './offlineQueue'
import {
  incompleteNamed, keepSensitiveTests, onSensitiveChange, rebaseSensitiveSave, removeSensitiveFor, sensitiveInputOf, sensitiveKeptFor, sensitiveRefusal,
  SENSITIVE_CLASH_CODES, SENSITIVE_INVALID, SENSITIVE_NOT_ALLOWED, SENSITIVE_NOT_FOUND, SENSITIVE_PAUSED, SENSITIVE_PREGNANCY_NOT_APPLICABLE, SENSITIVE_REDACTED,
  SENSITIVE_ROUTE_NOT_SERVED, testSwitchedOff,
  type PendingSensitiveTests, type SensitiveTarget,
} from './sensitiveQueue'

/*
 * Sensitive tests at an outreach event (outreach-api 0171; owner, 17 Dec 2026: "yes add respiration, HIV, AID and
 * hepatitis A, B, C and others if theres any" and "give genotype its own protected field"; the DPO approved recording
 * these results under the safeguards promised): the HIV, hepatitis B (HBsAg), hepatitis C (anti-HCV), hepatitis A (IgM)
 * and syphilis rapid tests, a urine pregnancy test and a genotype. One result a test, with who agreed, the tester, who
 * tested and counselled, HIV pre-test counselling, and for a reactive or positive result the result given in person,
 * post-test counselling and where they were referred. The words a result shows are the clinical lead's (review of 17
 * Dec 2026, "approve with changes"; sign-off of the same day; final check of health#399).
 *
 * The owner's decisions of 17 Dec 2026, which overrule earlier conditions:
 * - "Remember "trained tester" rule should not be enforce. Not trained tester required cause they are all with our own
 *   verification methods": the organisation verifies its testers itself, so there is no "trained" tick, and "Tested and
 *   counselled by" is an answer like any other (the clinical lead had made both a blocking condition of her sign-off).
 * - "Just make sure no field is required not to be able to summit. Cause multiple people can be imputing things on the
 *   same simultaneously or after the other. They should be able to save at any point": nothing left empty stops a save
 *   (the tester, pre-test counselling, the follow-up of a reactive or positive result, who agreed, the guardian's name).
 *   The prompts and the advice are all still shown. Only a value Outreach can't take (a name over 100 characters, say)
 *   is marked. No label says "optional": a field with no mark is one.
 * - "Remove the consent tick, the age tick box at the registration covers it": the registration's agreement covers the
 *   sensitive tests, replacing the tick a test the DPO had approved (the DPO is being told). "Who agreed" stays, an
 *   answer: a result is sent as agreed to (with the notice's version) when it is given.
 * A save that clashes with someone else's (another station saved this person's results meanwhile) is put on top of
 * theirs and sent again at once: only the tests this volunteer changed go, and where both changed the same test, this
 * volunteer's result is kept and the page says which.
 *
 * On the page only where Outreach offers a test (offers.sensitiveTests: every test is on for every outreach group and
 * hospital, the owner's decision of 17 Dec 2026, DPO signed; the database owner can switch a test off at one facility in
 * an emergency) and the membership may read them (outreach.sensitive-test.read); written with .write. outreach-api 0171
 * grants both to clinicians and nurses at hospitals and clinics and to every member of an outreach group, organisers
 * and volunteers alike (owner, 17 Dec 2026: any outreach group can, with no tester role required). A pregnancy test is
 * offered at ages 10 to 55 (the clinical lead's final check of #399), unless the registration says male: a registration's
 * sex defaults to not known and can't be changed later, so a female-only rule would leave out women registered without
 * one (outreach-api 0171 refuses a pregnancy result only for a male).
 *
 * On Health ID Outreach's own site (`keepOnDevice`: outreach. hosts, the outreach group's phones; owner, 17 Dec 2026: "the
 * save on the device should be auto"), a save that can't reach Health ID, or that Health ID can't take just now, is kept
 * on this device and sent when signal returns (sensitiveQueue.ts: its own IndexedDB database, for this account only,
 * 14 days at most, deleted once sent and on sign-out), and a registration still waiting on this device can have results
 * too, sent after it. On the hospital EHR's site (shared desktops: the clinical lead's safeguard) they are online only:
 * with no signal the section says to record the result on paper. Either way nothing goes to sessionStorage or
 * localStorage, this tab's memory of drafts, the page's memory of what was last read, error reports or telemetry,
 * exports, the slip, the readings or the totals. A refusal is said in fixed words, never with a value sent back.
 *
 * "Follow-up needed" (hid-system#447): since nothing left empty stops a save, a reactive or positive result can be saved
 * before the person was given it, counselled or referred. Outreach then says so on the result (`followUpNeeded`,
 * `followUpMissing`), and this section marks it "Follow-up not recorded" with what is missing. Only here and on the
 * "Follow-up needed" list (OutreachFollowUps.tsx), never on a card or beside a name elsewhere: it would say the result was
 * reactive. That list opens this section with `followUpOnly`: only the results whose follow-up is to be recorded, without
 * the notice and the questions asked when a test is done. Recording a follow-up keeps who tested, who tested and
 * counselled and who agreed as saved: often another person records it, days later.
 */

/** The tests, in the order the page draws them. */
export const SENSITIVE_TEST_CODES: readonly OutreachSensitiveTestCode[] = ['hiv', 'hbsag', 'anti_hcv', 'anti_hav_igm', 'syphilis', 'pregnancy', 'genotype']
/** Tests whose reactive or positive result needs follow-up (all but genotype). */
const FOLLOW_UP_RESULTS: ReadonlySet<string> = new Set(['reactive', 'positive'])
/** Tests where the page asks who did the test and the counselling ("Tested and counselled by"): an answer, never needed. */
export const COUNSELLED_TESTS: ReadonlySet<OutreachSensitiveTestCode> = new Set(['hiv', 'syphilis', 'hbsag', 'anti_hcv'])
/** Results that, for someone under SAFEGUARDING_AGE, follow the facility's safeguarding policy: a pregnancy or an STI. */
const SAFEGUARDING_TESTS: ReadonlySet<OutreachSensitiveTestCode> = new Set(['pregnancy', 'hiv', 'syphilis', 'hbsag', 'anti_hcv'])

type Choice = { readonly value: OutreachSensitiveTestResult; readonly label: string }
/** A rapid test's results, in the words the page uses: never "positive". */
export const RAPID_TEST: readonly Choice[] = [
  { value: 'non_reactive', label: 'Non-reactive' },
  { value: 'reactive', label: 'Reactive' },
  { value: 'invalid', label: 'Invalid (no control line)' },
  { value: 'not_done', label: 'Not done' },
]
/** A urine pregnancy test's results. */
export const PREGNANCY_TEST: readonly Choice[] = [
  { value: 'positive', label: 'Positive' },
  { value: 'negative', label: 'Negative' },
  { value: 'invalid', label: 'Invalid (no control line)' },
  { value: 'not_done', label: 'Not done' },
]
/** A genotype's results. */
export const GENOTYPE_TEST: readonly Choice[] = [
  { value: 'AA', label: 'AA' }, { value: 'AS', label: 'AS' }, { value: 'AC', label: 'AC' }, { value: 'SS', label: 'SS' },
  { value: 'SC', label: 'SC' }, { value: 'CC', label: 'CC' }, { value: 'invalid', label: 'Invalid' }, { value: 'not_done', label: 'Not done' },
]
export function resultChoices(code: OutreachSensitiveTestCode): readonly Choice[] {
  return code === 'pregnancy' ? PREGNANCY_TEST : code === 'genotype' ? GENOTYPE_TEST : RAPID_TEST
}

/** Each test's label and hint. */
export const SENSITIVE_TESTS: Readonly<Record<OutreachSensitiveTestCode, { readonly label: string; readonly hint?: string }>> = {
  hiv: { label: 'HIV rapid test', hint: 'Pre-test counselling comes first. This is the first test of the national testing algorithm only.' },
  hbsag: { label: 'Hepatitis B rapid test (HBsAg)' },
  anti_hcv: { label: 'Hepatitis C rapid test (anti-HCV)' },
  anti_hav_igm: { label: 'Hepatitis A rapid test (IgM)' },
  syphilis: { label: 'Syphilis rapid test' },
  pregnancy: { label: 'Urine pregnancy test' },
  genotype: { label: 'Genotype' },
}

/**
 * What a result means for the person, in the clinical lead's words (review and sign-off, 17 Dec 2026). Fixed words, never
 * saved. A hepatitis A IgM result is never said to need a confirmation test. A genotype always says it is a screening
 * result (AA has no other advice), and at age 0 (under 1 year: months are not known) that under 6 months it can mislead.
 */
export const SENSITIVE_HINTS = {
  invalid: 'Repeat with a new kit before the person leaves. If it is invalid again, record Invalid and refer for a lab test.',
  invalidAgain: 'Invalid twice: refer for a lab test.',
  confirm: 'Needs a confirmation test and referral.',
  hivReactive: 'One reactive rapid test is not a diagnosis. A trained HTS provider confirms it with the national algorithm (a second test, then a tie-breaker), the same day if possible.',
  /** Under 2 years (the safe side of 18 months; the clinical lead's final check of #399): instead of the two lines above. */
  hivInfant: 'Under 2 years, a reactive rapid test can be the mother\u2019s antibodies: don\u2019t confirm it with more rapid tests. Refer today for early infant diagnosis (an HIV PCR test).',
  hivNonReactive: 'If they may have been exposed in the last 3 months, they should be tested again.',
  hbsagReactive: 'Refer for a liver assessment. Their household and sexual contacts should be tested or vaccinated.',
  hbsagNonReactive: 'Advise hepatitis B vaccination.',
  hcvReactive: 'Refer for an HCV RNA test: the antibody stays reactive after an infection has cleared.',
  havReactive: 'See a clinician today (recent hepatitis A infection).',
  syphilisReactive: 'Their partners should be told, to be tested and treated.',
  /** First, and instead of the confirmation line (the clinical lead's final check of #399). */
  syphilisPregnant: 'She is pregnant: treat today or refer to antenatal care today. Don\u2019t wait for a confirmation test.',
  /** A woman with no pregnancy result. */
  syphilisMaybePregnant: 'If she is pregnant or says she is: treat today or refer to antenatal care today. Don\u2019t wait for a confirmation test.',
  pregnancyPositive: 'Refer for antenatal care. If she has pain or bleeding, she must go to hospital the same day (possible ectopic pregnancy).',
  genotypeDisease: 'Refer to a sickle cell clinic.',
  genotypeCarrier: 'Carrier: give genetic counselling advice.',
  genotypeHbC: 'See a clinician: haemoglobin C disease (not sickle cell, but it can cause anaemia). Give genetic counselling advice too.',
  genotypeScreening: 'An outreach genotype is a screening result. SS and SC are confirmed at the clinic. AS and AC need a lab test (electrophoresis or HPLC) before anyone relies on them, for example for a partner’s choice.',
  genotypeInfant: 'Under 6 months a result can mislead: repeat after 6 months or confirm at the clinic.',
} as const

/** The person as registered, for the words a result shows and who must agree. */
export interface SensitivePerson {
  readonly ageYears?: number
  readonly sex?: string
}
const isFemale = (sex: string | undefined) => String(sex ?? '').trim().toLowerCase() === 'female'
const isMale = (sex: string | undefined) => String(sex ?? '').trim().toLowerCase() === 'male'
const underAge = (ageYears: number | undefined, age: number) => ageYears !== undefined && Number.isFinite(ageYears) && ageYears < age
/** The ages a pregnancy test is offered at (the clinical lead's final check of #399). */
export const PREGNANCY_TEST_AGES = { from: 10, to: 55 } as const
/**
 * Whether a pregnancy test is offered for this person: at ages 10 to 55 (an age not known is offered), unless the
 * registration says male (a sex not known or other is offered: it defaults to not known and can't be changed later).
 */
export function pregnancyTestOffered(person: SensitivePerson): boolean {
  if (isMale(person.sex)) return false
  const age = person.ageYears
  if (age === undefined || !Number.isFinite(age)) return true
  return Math.floor(age) >= PREGNANCY_TEST_AGES.from && Math.floor(age) <= PREGNANCY_TEST_AGES.to
}

/**
 * The words a test's result shows, in order (nothing for a result with none). `pregnant`: a positive pregnancy test here;
 * `pregnancyResult`: whether a pregnancy result (positive or negative) is recorded here.
 */
export function sensitiveHints(code: OutreachSensitiveTestCode, result: string, repeatedAfterInvalid: boolean,
  context: SensitivePerson & { readonly pregnant?: boolean; readonly pregnancyResult?: boolean } = {}): string[] {
  const hints: string[] = []
  if (result === 'invalid') return [repeatedAfterInvalid ? SENSITIVE_HINTS.invalidAgain : SENSITIVE_HINTS.invalid]
  const reactive = result === 'reactive'
  switch (code) {
    case 'hiv':
      // Under 2 years, more rapid tests can't confirm it (the mother's antibodies): early infant diagnosis instead.
      if (reactive && underAge(context.ageYears, 2)) hints.push(SENSITIVE_HINTS.hivInfant)
      else if (reactive) hints.push(SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.hivReactive)
      if (result === 'non_reactive') hints.push(SENSITIVE_HINTS.hivNonReactive)
      break
    case 'hbsag':
      if (reactive) hints.push(SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.hbsagReactive)
      if (result === 'non_reactive') hints.push(SENSITIVE_HINTS.hbsagNonReactive)
      break
    case 'anti_hcv':
      if (reactive) hints.push(SENSITIVE_HINTS.confirm, SENSITIVE_HINTS.hcvReactive)
      break
    case 'anti_hav_igm':
      if (reactive) hints.push(SENSITIVE_HINTS.havReactive)
      break
    case 'syphilis':
      if (reactive) {
        // Pregnant: her line leads, and there is no confirmation line (treat today, don't wait for one).
        if (context.pregnant) hints.push(SENSITIVE_HINTS.syphilisPregnant)
        else {
          hints.push(SENSITIVE_HINTS.confirm)
          if (isFemale(context.sex) && !context.pregnancyResult) hints.push(SENSITIVE_HINTS.syphilisMaybePregnant)
        }
        hints.push(SENSITIVE_HINTS.syphilisReactive)
      }
      break
    case 'pregnancy':
      if (result === 'positive') hints.push(SENSITIVE_HINTS.pregnancyPositive)
      break
    case 'genotype':
      if (result === 'not_done') break
      if (result === 'SS' || result === 'SC') hints.push(SENSITIVE_HINTS.genotypeDisease)
      if (result === 'AS' || result === 'AC') hints.push(SENSITIVE_HINTS.genotypeCarrier)
      if (result === 'CC') hints.push(SENSITIVE_HINTS.genotypeHbC)
      hints.push(SENSITIVE_HINTS.genotypeScreening)
      if (context.ageYears !== undefined && Number.isFinite(context.ageYears) && Math.floor(context.ageYears) === 0) hints.push(SENSITIVE_HINTS.genotypeInfant)
      break
  }
  if ((reactive || result === 'positive') && SAFEGUARDING_TESTS.has(code) && underAge(context.ageYears, SAFEGUARDING_AGE)) hints.push(SAFEGUARDING_TEXT)
  return hints
}

export const SENSITIVE_NEEDS_SIGNAL = 'Needs signal. Record this result on paper for now.'
export const SENSITIVE_SAVED = 'Results saved.'
export const SENSITIVE_NOT_LOADED = 'These results could not be loaded. Please try again.'
export const SENSITIVE_FAILED = 'These results could not be saved. Please try again.'
export { SENSITIVE_TEST_OFF, SENSITIVE_INVALID, SENSITIVE_NOT_ALLOWED, SENSITIVE_PAUSED, SENSITIVE_REDACTED, SENSITIVE_NOT_FOUND, SENSITIVE_PREGNANCY_NOT_APPLICABLE }
export const SENSITIVE_CLASH = 'Someone else saved results for this person while you were typing. Press Show their results, then enter yours again if they differ.'
/**
 * A save that clashed with someone else's, put on top of theirs and sent again (owner, 17 Dec 2026): `both` names the
 * tests both recorded differently, where this volunteer's result was kept.
 */
export function sensitiveSavedOverText(both: readonly string[]): string {
  const said = 'Someone else saved results for this person too. Yours are saved with theirs.'
  return both.length ? `${said} You both recorded ${both.join(', ')}: yours replaced theirs.` : said
}
/** On Health ID Outreach's own site, a save with no signal, kept on this phone. */
export const SENSITIVE_KEPT = 'No signal. These results are saved on this phone and will be sent when there is signal.'
/** The same, for a save Health ID couldn't take just now (a server fault, too many requests: the signal was fine). */
export const SENSITIVE_KEPT_UNAVAILABLE = 'Health ID isn’t available right now. These results are saved on this phone and will be sent automatically.'
/** A save for a registration still waiting on this phone: sent after it. */
export const SENSITIVE_KEPT_AFTER_REGISTRATION = 'Saved on this phone. They are sent after this person’s registration, when there is signal.'
/** Any of these, in a browser that can't keep them after a reload (kept in this page's memory only). */
export const SENSITIVE_KEPT_PAGE = 'These results are saved on this page only: this browser can’t keep them after a reload. Stay on this page until they are sent, and record them on paper too.'
/** Why a save was kept on this device, and whether it outlives a reload. */
export function sensitiveKeptText(why: 'connection' | 'unavailable' | 'after-registration', durable: boolean): string {
  if (!durable) return SENSITIVE_KEPT_PAGE
  return why === 'after-registration' ? SENSITIVE_KEPT_AFTER_REGISTRATION : why === 'unavailable' ? SENSITIVE_KEPT_UNAVAILABLE : SENSITIVE_KEPT
}
const KEPT_NOTICES: ReadonlySet<string> = new Set([SENSITIVE_KEPT, SENSITIVE_KEPT_UNAVAILABLE, SENSITIVE_KEPT_AFTER_REGISTRATION, SENSITIVE_KEPT_PAGE])
/** Results kept on this device, not sent yet. */
export const SENSITIVE_WAITING = 'Waiting to send. These results are saved on this phone until they are sent.'
/** Kept results someone else's save beat, opened here. */
export const SENSITIVE_KEPT_CLASH = 'Someone else saved results for this person before yours were sent. Press Show their results, then enter yours again if they differ.'
/** Results kept on this device, read with signal: sent. */
export const SENSITIVE_SENT = 'The results saved on this phone have been sent.'
export const SENSITIVE_NOTHING = 'Choose at least one result before saving.'
/**
 * Who tested and counselled: an answer, never needed (the owner's decision of 17 Dec 2026: trained-tester status is not
 * enforced here, because the organisation verifies its testers itself). There is no "trained" tick.
 */
export const SENSITIVE_COUNSELLOR_LABEL = 'Tested and counselled by'
export const SENSITIVE_COUNSELLOR_HINT = 'For an HIV, syphilis, hepatitis B or hepatitis C result. It can be the same person as Tested by.'
/** Said only where an older Outreach names it as missing (422 OUTREACH_SENSITIVE_TEST_INCOMPLETE). */
export const SENSITIVE_COUNSELLOR_NEEDED = 'Enter the name of the person who did the test and the counselling. It can be the same person as Tested by.'
/**
 * Under the age of consent (18, confirmed by the clinical lead): a parent or legal guardian agrees; no other exception.
 * "Who agreed" then offers only them.
 */
export const SENSITIVE_MINOR_CONSENT = `They are under ${SENSITIVE_TEST_CONSENT_AGE}: their parent or legal guardian agrees for them. A caregiver who isn’t their legal guardian can’t agree.`
/** Ends with the clinical lead's own sentence (sign-off, 17 Dec 2026). */
export const SENSITIVE_MINOR_REFER = 'If no parent or legal guardian is here, don’t test them. Refer to an adolescent-friendly testing service.'
export const SENSITIVE_UNCHANGED = 'Nothing has changed since these results were saved.'
/** A result whose follow-up is not recorded yet: said only in this section and on the "Follow-up needed" list. */
export const FOLLOW_UP_NOT_RECORDED = 'Follow-up not recorded'
/** What a follow-up can still miss, in words, in the order Outreach says them. */
export const FOLLOW_UP_WORDS: Readonly<Record<OutreachFollowUpField, string>> = {
  resultGivenInPerson: 'result given to them in person', posttestCounselled: 'post-test counselling', referredTo: 'where they were referred',
}
/** What of a follow-up is still missing, as Outreach says it: only the parts this page has words for, in their order. */
export function followUpMissing(missing: unknown): OutreachFollowUpField[] {
  return Array.isArray(missing) ? (Object.keys(FOLLOW_UP_WORDS) as OutreachFollowUpField[]).filter(field => missing.includes(field)) : []
}
/** "Still to record: post-test counselling, where they were referred." */
export function followUpText(missing: readonly OutreachFollowUpField[]): string {
  return missing.length ? `Still to record: ${missing.map(field => FOLLOW_UP_WORDS[field]).join(', ')}.` : 'Still to be recorded.'
}
/** The follow-up of a result whose test is switched off here: Outreach takes no change to it until the test is on again. */
export const FOLLOW_UP_OFF = 'This test is switched off here right now, so its follow-up can’t be saved. Keep it on paper. They stay on the “Follow-up needed” list.'
/** On a follow-up opened from the list, where the result is only shown: a wrong one is put right where it was recorded. */
export const FOLLOW_UP_WRONG_RESULT = 'If this result is wrong, correct it in their registration.'
/** Opened from the list with nothing left to record: someone else recorded it meanwhile, or changed the result. */
export const FOLLOW_UP_NOTHING_LEFT = 'Nothing is left to record. Someone may have recorded their follow-up already.'
export const FOLLOW_UP_DONE = 'Follow-up recorded. They’re off the “Follow-up needed” list.'
export const FOLLOW_UP_PART_SAVED = 'Saved. They stay on the “Follow-up needed” list until the rest is recorded.'
/** Opened from the list with no signal: which results wait isn't known, and the list is never kept on the device. */
export const FOLLOW_UP_NEEDS_SIGNAL = 'No signal, so their results can’t be opened. Keep the follow-up on paper, then try again when there is signal.'
export const FOLLOW_UP_UNAVAILABLE = 'Health ID isn’t available right now. Keep the follow-up on paper, then try again.'
/**
 * A test switched off while the page was open (its label): nothing of that save was kept, what was typed for it stays on
 * screen to copy, and the next save leaves it out (`rest`: others were typed too), so it never stops another result.
 */
export function testOffText(label: string, rest: boolean, followUp: boolean): string {
  const list = followUp ? ' They stay on the “Follow-up needed” list.' : ''
  return rest ? `${label} is switched off here right now, so nothing was saved. Write that one on paper first, then save again to save the rest.${list}`
    : `${label} is switched off here right now, so it wasn’t saved. Write it on paper and ask your clinical lead.${list}`
}
/** Who sees them, in the clinical lead's words (final check of health#399). */
export const SENSITIVE_WHO_SEES = `${SENSITIVE_WHO_CAN_SEE} They are not kept on this device, printed on the slip or exported.`
/** Where a save with no signal is kept on this device (Health ID Outreach's own site). */
export const SENSITIVE_WHO_SEES_KEPT = `${SENSITIVE_WHO_CAN_SEE} ${SENSITIVE_KEPT_ON_PHONE} They are not printed on the slip or exported.`

/** One test as typed. */
export interface TestForm {
  readonly result: '' | OutreachSensitiveTestResult
  readonly hivPretestCounselled: boolean
  readonly repeatedAfterInvalid: boolean
  readonly resultGivenInPerson: boolean
  readonly posttestCounselled: boolean
  readonly referredTo: string
}
/** The section as typed: each test, and who is testing, who tested and counselled, and who agreed. */
export interface SensitiveForm {
  readonly tests: Readonly<Record<OutreachSensitiveTestCode, TestForm>>
  readonly testerName: string
  readonly counsellorName: string
  readonly consentMethod: '' | OutreachSensitiveConsentMethod
  readonly guardianName: string
}
type TestField = Exclude<keyof TestForm, 'result'> | 'result'
/** A field an error is said on: a test's (`hiv-result`) or the section's. */
export type SensitiveField = `${OutreachSensitiveTestCode}-${TestField}` | 'testerName' | 'counsellorName' | 'consentMethod' | 'guardianName'
/** The section's own fields, in the order drawn. */
const SHARED_FIELDS = ['testerName', 'counsellorName', 'consentMethod', 'guardianName'] as const

const EMPTY_TEST: TestForm = {
  result: '', hivPretestCounselled: false, repeatedAfterInvalid: false, resultGivenInPerson: false, posttestCounselled: false, referredTo: '',
}
const squeeze = (value: string) => value.trim().replace(/\s+/g, ' ')

function testFormOf(row: OutreachSensitiveTest | undefined): TestForm {
  if (!row) return EMPTY_TEST
  return {
    result: row.result, hivPretestCounselled: row.hivPretestCounselled === true,
    repeatedAfterInvalid: row.repeatedAfterInvalid === true, resultGivenInPerson: row.resultGivenInPerson === true,
    posttestCounselled: row.posttestCounselled === true, referredTo: row.referredTo ?? '',
  }
}
const sameTestForm = (a: TestForm, b: TestForm) => (Object.keys(EMPTY_TEST) as (keyof TestForm)[]).every(key => a[key] === b[key])

/** The results Health ID holds, as answered. */
const heldTests = (saved: OutreachSensitiveTests | null | undefined): readonly OutreachSensitiveTest[] => (Array.isArray(saved?.tests) ? saved.tests.filter(Boolean) : [])
/** The results Health ID holds, one a test, of the tests this page knows. */
export function savedRows(saved: OutreachSensitiveTests | null | undefined): OutreachSensitiveTest[] {
  const rows = heldTests(saved)
  return SENSITIVE_TEST_CODES.flatMap(code => rows.filter(row => row?.test === code).slice(0, 1))
}

/** The form for the results Health ID holds: each test as saved, the tester and agreement empty for this save. */
export function sensitiveFormOf(saved: OutreachSensitiveTests | null | undefined): SensitiveForm {
  const rows = savedRows(saved)
  const tests = Object.fromEntries(SENSITIVE_TEST_CODES.map(code => [code, testFormOf(rows.find(row => row.test === code))])) as Record<OutreachSensitiveTestCode, TestForm>
  return { tests, testerName: '', counsellorName: '', consentMethod: '', guardianName: '' }
}

/**
 * The form checked as Outreach checks it: the results to send (each test drawn whose result is new or changed, with this
 * save's tester and agreement), and the errors by field. A test left out (unchanged, or not drawn: switched off since,
 * say) stays as Outreach holds it: a result is never deleted, only changed or made Not done. Nothing left empty is an
 * error (the owner's decision of 17 Dec 2026): only a value Outreach can't take (too long), or a person under the age of
 * consent recorded as agreeing themselves (kept on this device by an earlier save, say).
 * A result is sent as agreed to, with the notice's version, when "Who agreed" is answered; otherwise as not answered
 * (the registration's agreement covers the sensitive tests: the owner's decision of 17 Dec 2026).
 * Outreach replaces the whole result with what is sent. So where the result itself is unchanged (its follow-up recorded
 * later, often by someone else), who tested, who tested and counselled and who agreed go back as saved, unless answered
 * again here: a save of the follow-up never wipes them.
 */
export function checkSensitiveTests(form: SensitiveForm, shown: readonly OutreachSensitiveTestCode[], saved: OutreachSensitiveTests | null,
  person: SensitivePerson = {}): { tests: OutreachSensitiveTestInput[]; errors: Partial<Record<SensitiveField, string>> } {
  const errors: Partial<Record<SensitiveField, string>> = {}
  const rows = savedRows(saved)
  const tests: OutreachSensitiveTestInput[] = []
  const minor = underAge(person.ageYears, SENSITIVE_TEST_CONSENT_AGE)
  const testerName = squeeze(form.testerName)
  const method = form.consentMethod || null
  const guardianName = method === 'guardian' ? squeeze(form.guardianName) : ''
  const counsellorName = squeeze(form.counsellorName)
  let changed = false
  let counselled = false
  for (const code of shown) {
    const row = rows.find(saved => saved.test === code)
    const typed = form.tests[code] ?? EMPTY_TEST
    if (!typed.result || (row && sameTestForm(typed, testFormOf(row)))) continue
    changed = true
    const result = typed.result
    const followUp = FOLLOW_UP_RESULTS.has(result)
    const agreed = result !== 'not_done' && method !== null
    const before = row?.result === result ? row : undefined
    const asks = COUNSELLED_TESTS.has(code) && result !== 'not_done'
    if (asks) counselled = true
    const referredTo = followUp ? squeeze(typed.referredTo) : ''
    if (referredTo.length > 200) errors[`${code}-referredTo`] = 'Keep this to 200 characters.'
    tests.push({
      test: code, result,
      ...(before && !agreed ? { consented: before.consented === true, consentMethod: before.consentMethod ?? null, guardianName: before.guardianName ?? null }
        : { consented: agreed, consentMethod: agreed ? method : null, guardianName: agreed && method === 'guardian' ? guardianName || null : null }),
      hivPretestCounselled: code === 'hiv' ? typed.hivPretestCounselled : null,
      repeatedAfterInvalid: result === 'invalid' && typed.repeatedAfterInvalid,
      resultGivenInPerson: followUp ? typed.resultGivenInPerson : null,
      posttestCounselled: followUp ? typed.posttestCounselled : null,
      referredTo: followUp ? referredTo || null : null,
      testerName: testerName || before?.testerName || null,
      counsellorName: (asks && counsellorName) || before?.counsellorName || null,
      ...(before?.testerTrained ? { testerTrained: true } : {}),
      consentNoticeVersion: agreed ? SENSITIVE_TEST_NOTICE_VERSION : before?.consentNoticeVersion ?? null,
    })
  }
  if (changed && testerName.length > 100) errors.testerName = 'Keep the name to 100 characters.'
  if (counselled && counsellorName.length > 100) errors.counsellorName = 'Keep the name to 100 characters.'
  if (changed && minor && method === 'self') errors.consentMethod = SENSITIVE_MINOR_CONSENT
  if (changed && guardianName.length > 100) errors.guardianName = 'Keep the name to 100 characters.'
  return { tests, errors }
}

/**
 * What a field says when an older Outreach names it as missing (422 OUTREACH_SENSITIVE_TEST_INCOMPLETE). This page never
 * asks for any of them before saving (the owner's decision of 17 Dec 2026).
 */
const TEST_FIELD_TEXT: Readonly<Partial<Record<TestField, string>>> = {
  hivPretestCounselled: 'An HIV result can be recorded only after pre-test counselling. Tick once it was given.',
  resultGivenInPerson: 'Give this result in person, then tick.',
  posttestCounselled: 'Give post-test counselling, then tick.',
  referredTo: 'Enter the clinic or service they were referred to.',
}
const SHARED_FIELD_TEXT: Readonly<Record<typeof SHARED_FIELDS[number], string>> = {
  testerName: 'Enter the name of the person doing these tests.',
  counsellorName: SENSITIVE_COUNSELLOR_NEEDED,
  consentMethod: 'Choose who agreed to the tests.',
  guardianName: 'Enter the name of the parent or legal guardian who agreed.',
}

/**
 * The field a refusal names as missing (422 OUTREACH_SENSITIVE_TEST_INCOMPLETE), with what it says, when it is one this
 * section draws; null otherwise (then the refusal is said in fixed words under the form).
 */
export function incompleteField(caught: unknown, shown: readonly OutreachSensitiveTestCode[]): { readonly field: SensitiveField; readonly text: string } | null {
  const named = incompleteNamed(caught)
  if (!named) return null
  const shared = SHARED_FIELDS.find(field => field === named.field)
  if (shared) return { field: shared, text: SHARED_FIELD_TEXT[shared] }
  const test = shown.find(code => code === named.test)
  const text = test ? TEST_FIELD_TEXT[named.field as TestField] : undefined
  return test && text ? { field: `${test}-${named.field}` as SensitiveField, text } : null
}

/** The order errors are focused in: the section's fields, then each test's, as drawn. */
function fieldOrder(shown: readonly OutreachSensitiveTestCode[]): SensitiveField[] {
  // As drawn: HIV's pre-test counselling tick comes above its result.
  const each: readonly TestField[] = ['hivPretestCounselled', 'result', 'repeatedAfterInvalid', 'resultGivenInPerson', 'posttestCounselled', 'referredTo']
  return [...SHARED_FIELDS, ...shown.flatMap(code => each.map(field => `${code}-${field}` as SensitiveField))]
}

/** The save never reached Health ID: no network, or no answer in time. */
function noSignal(error: unknown): boolean {
  return noConnection(error)
}

/** A refusal in fixed words (never Outreach's own text, which could carry a value). */
function refusalText(caught: unknown): string {
  if (noSignal(caught)) return SENSITIVE_NEEDS_SIGNAL
  if (!isHidApiError(caught)) return SENSITIVE_FAILED
  return sensitiveRefusal(caught) ?? (caught.status === 403 ? SENSITIVE_NOT_ALLOWED : SENSITIVE_FAILED)
}

/** Someone else saved since this was read: 409 a first save, 412 a newer version, 428 a version that is not one. */
const CLASH = SENSITIVE_CLASH_CODES
/** How many times a save is put on top of someone else's and sent again, before it is left for the volunteer to check. */
const REBASE_ROUNDS = 2
/** The 404 codes that mean Outreach does not serve the route yet. */
const ROUTE_NOT_SERVED = SENSITIVE_ROUTE_NOT_SERVED

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'failed'; readonly text: string }
  /**
   * `offered`: the tests the read itself says are switched on here, when it says (fresher than the screening read's).
   * `offline`: not read (no signal, on Health ID Outreach's own site): a save is kept on this device, typed on nothing read.
   * `offlineWhy`: why it wasn't read (no signal, or Health ID not available just now).
   */
  | { readonly kind: 'ready'; readonly saved: OutreachSensitiveTests | null; readonly offered?: readonly string[]; readonly offline?: true
    readonly offlineWhy?: 'connection' | 'unavailable' }

/** When the results were last saved: the latest a test was changed, where Outreach says. */
function lastSaved(saved: OutreachSensitiveTests | null): string | undefined {
  const times = savedRows(saved).map(row => row.updatedAt || row.recordedAt || '').filter(Boolean).sort()
  return times[times.length - 1]
}

/** The form with the results kept on this device for this registration laid over what Health ID holds. */
function withKept(form: SensitiveForm, kept: PendingSensitiveTests | null): SensitiveForm {
  if (!kept) return form
  const tests = { ...form.tests }
  for (const row of kept.tests) if (SENSITIVE_TEST_CODES.includes(row.test)) tests[row.test] = testFormOf(row)
  const agreed = kept.tests.find(row => row.consented && row.consentMethod)
  const counselled = kept.tests.find(row => row.counsellorName)
  return { tests, testerName: kept.tests.find(row => row.testerName)?.testerName ?? form.testerName,
    counsellorName: counselled?.counsellorName ?? form.counsellorName,
    consentMethod: agreed?.consentMethod ?? form.consentMethod, guardianName: agreed?.guardianName ?? form.guardianName }
}

/** Results kept on this device for this registration, as the section says them (never their values). */
type Kept = Pick<PendingSensitiveTests, 'entryId' | 'state' | 'refusal'>

export function SensitiveTests({ facilityId, caseId, pending, tests, sex, ageYears, canWrite, accountId, keepOnDevice = false, followUpOnly = false, onFollowUp, onUnsaved }: {
  readonly facilityId: string
  /** The registration Health ID holds; or `pending`, one still waiting on this device (only with `keepOnDevice`). */
  readonly caseId?: string
  readonly pending?: { readonly localCommandId: string; readonly temporaryPatientId: string }
  /** The tests Outreach says are switched on at this facility (offers.sensitiveTests). */
  readonly tests: readonly string[]
  /** The person's sex as registered: no pregnancy test for a male. */
  readonly sex?: string
  /** The person's age as registered: under the age of consent a parent or guardian agrees. */
  readonly ageYears?: number
  /** outreach.sensitive-test.write: otherwise the results are read only. */
  readonly canWrite: boolean
  /** The account saving: what is kept on this device is its own. */
  readonly accountId?: string
  /** Health ID Outreach's own site (outreach. hosts): a save with no signal is kept on this device and sent later. */
  readonly keepOnDevice?: boolean
  /** Opened from "Follow-up needed": only the results whose follow-up is to be recorded, and their follow-up. */
  readonly followUpOnly?: boolean
  /** Told what of this person's follow-up is still missing, each time Outreach answers with it (none: they are off the list). */
  readonly onFollowUp?: (missing: readonly OutreachFollowUpField[]) => void
  /** Told whether anything typed here is neither saved nor kept on this device. */
  readonly onUnsaved?: (unsaved: boolean) => void
}) {
  const keeps = keepOnDevice && Boolean(accountId) && canWrite
  const target: SensitiveTarget | null = pending && keeps ? { localCommandId: pending.localCommandId, temporaryPatientId: pending.temporaryPatientId }
    : caseId ? { caseId } : null
  const targetKey = target ? JSON.stringify(target) : ''
  const subject = pending ? `pending-${pending.localCommandId}` : caseId ?? ''
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [form, setForm] = useState<SensitiveForm>(() => sensitiveFormOf(null))
  const [problems, setProblems] = useState<FieldErrors<SensitiveField>>({ errors: {}, seq: 0 })
  const [formError, setFormError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  // Results kept on this device for this registration (Health ID Outreach's own site only): how they stand, never values.
  const [kept, setKept] = useState<Kept | null>(null)
  // The form as last read, saved or kept here: anything typed since is not saved.
  const [settled, setSettled] = useState<SensitiveForm>(form)
  // The tests whose follow-up was to be recorded when read here: with `followUpOnly` they stay on the page once saved, so a
  // slip can be put right at once.
  const [toFollowUp, setToFollowUp] = useState<ReadonlySet<string>>(new Set())
  // Tests a save was refused for because they are switched off here (409): drawn as typed, never sent again from this page.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  const onFollowUpRef = useRef(onFollowUp)
  onFollowUpRef.current = onFollowUp
  const keptRef = useRef<Kept | null>(null)
  keptRef.current = kept
  // The save last sent and its key: the same results sent again (after a lost answer) reuse the key, so they are saved
  // once. In this component's memory, and with the results when kept on this device.
  const attempt = useRef<{ signature: string; key: string } | null>(null)
  const focus = useFocusById()
  const id = (field: string) => `outreach-sensitive-${subject}-${field}`
  const headingId = id('heading')
  const errorId = id('error')
  const person: SensitivePerson = { ageYears, sex }
  const offered = read.kind === 'ready' && read.offered ? read.offered : tests
  const saved = read.kind === 'ready' ? read.saved : null
  const rows = savedRows(saved)
  // A pregnancy test is not offered at every age, but one recorded whose follow-up is to be recorded always is.
  const needsFollowUp = (code: string) => rows.some(row => row.test === code && row.followUpNeeded === true)
  const shown = SENSITIVE_TEST_CODES.filter(code => offered.includes(code) && (followUpOnly ? toFollowUp.has(code)
    : code !== 'pregnancy' || pregnancyTestOffered(person) || needsFollowUp(code)))
  const unsaved = canWrite && shown.some(code => !sameTestForm(form.tests[code], settled.tests[code]))
  useEffect(() => { onUnsaved?.(unsaved) }, [onUnsaved, unsaved])

  const showRead = useCallback((saved: OutreachSensitiveTests | null, offers?: { readonly sensitiveTests?: unknown }, keptEntry: PendingSensitiveTests | null = null,
    offline: false | 'connection' | 'unavailable' = false) => {
    const offered = Array.isArray(offers?.sensitiveTests) ? offers.sensitiveTests.filter((code): code is string => typeof code === 'string') : undefined
    setRead(current => ({ kind: 'ready', saved, offered: offered ?? (current.kind === 'ready' ? current.offered : undefined), ...(offline ? { offline: true as const, offlineWhy: offline } : {}) }))
    const next = withKept(sensitiveFormOf(saved), keptEntry)
    setForm(next)
    setSettled(next)
    setKept(keptEntry ? { entryId: keptEntry.entryId, state: keptEntry.state, refusal: keptEntry.refusal } : null)
    attempt.current = null
    // What of the follow-up is missing, where Outreach says (hid-system#447), over all of this person's results, a test this
    // page has no words for too: they are off the list only once none needs any.
    const held = heldTests(saved)
    const waiting = held.filter(row => row.followUpNeeded === true)
    setToFollowUp(current => (waiting.every(row => current.has(row.test)) ? current : new Set([...current, ...waiting.map(row => row.test)])))
    if (!offline && (waiting.length > 0 || held.every(row => typeof row.followUpNeeded === 'boolean'))) {
      onFollowUpRef.current?.(followUpMissing(waiting.flatMap(row => row.followUpMissing ?? [])))
    }
  }, [])

  const load = useCallback(async (signal?: AbortSignal) => {
    const where: SensitiveTarget | null = targetKey ? JSON.parse(targetKey) as SensitiveTarget : null
    let keptEntry = keeps && accountId && where ? await sensitiveKeptFor(accountId, facilityId, where) : null
    if (signal?.aborted) return
    // A registration still on this device: Health ID holds nothing for it yet.
    if (!where || !('caseId' in where)) { showRead(null, undefined, keptEntry); return }
    try {
      // Kept here, and there may be signal: sent first, so what is read is what Health ID holds now.
      let sent = false
      if (keptEntry?.state === 'waiting') {
        const outcome = await sendSensitiveNow(keptEntry.entryId)
        if (signal?.aborted) return
        if (outcome.kind === 'sent' || outcome.kind === 'gone') sent = outcome.kind === 'sent'
        keptEntry = accountId ? await sensitiveKeptFor(accountId, facilityId, where) : null
      }
      const answer = await staffApi.outreachSensitiveTests(facilityId, where.caseId, signal)
      if (signal?.aborted) return
      showRead(answer?.sensitiveTests ?? null, answer?.offers, keptEntry)
      if (sent && !keptEntry) setNotice(SENSITIVE_SENT)
    } catch (caught) {
      if (signal?.aborted) return
      if (isHidApiError(caught) && caught.status === 404 && ROUTE_NOT_SERVED.has(caught.code)) setRead({ kind: 'hidden' })
      // With no signal on Health ID Outreach's own site: results can still be saved, on this phone. Not a follow-up opened
      // from the list: which results it is for was never read.
      else if (followUpOnly && (noSignal(caught) || healthIdUnavailable(caught))) {
        setRead({ kind: 'failed', text: healthIdUnavailable(caught) ? FOLLOW_UP_UNAVAILABLE : FOLLOW_UP_NEEDS_SIGNAL })
        setKept(keptEntry ? { entryId: keptEntry.entryId, state: keptEntry.state, refusal: keptEntry.refusal } : null)
      } else if (keeps && (noSignal(caught) || healthIdUnavailable(caught))) showRead(null, undefined, keptEntry, healthIdUnavailable(caught) ? 'unavailable' : 'connection')
      else {
        const text = refusalText(caught)
        setRead({ kind: 'failed', text: text === SENSITIVE_FAILED ? SENSITIVE_NOT_LOADED : text })
      }
    }
  }, [facilityId, targetKey, keeps, accountId, followUpOnly, showRead])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // Kept results sent (or marked) by the page's queue meanwhile: said, and read again once they are gone.
  useEffect(() => {
    if (!keeps || !accountId || !targetKey) return undefined
    const where = JSON.parse(targetKey) as SensitiveTarget
    return onSensitiveChange(() => {
      const before = keptRef.current
      if (!before) return
      void sensitiveKeptFor(accountId, facilityId, where).then(entry => {
        if (!entry) { setKept(null); attempt.current = null; if (before.state === 'waiting') { setNotice(SENSITIVE_SENT); void load() } }
        else if (entry.state !== before.state) setKept({ entryId: entry.entryId, state: entry.state, refusal: entry.refusal })
      })
    })
  }, [keeps, accountId, facilityId, targetKey, load])

  if (read.kind === 'hidden' || !target) return null
  // Every test switched off here: nothing to draw, but for a result already saved (its follow-up may still be to be recorded).
  if (shown.length === 0 && !followUpOnly && rows.length === 0) return null

  function clearError(field: SensitiveField) {
    setNotice('')
    setProblems(previous => {
      if (!previous.errors[field]) return previous
      const errors = { ...previous.errors }
      delete errors[field]
      return { errors, seq: previous.seq }
    })
  }
  function updateShared<K extends typeof SHARED_FIELDS[number]>(field: K, value: SensitiveForm[K]) {
    setForm(current => ({ ...current, [field]: value }))
    clearError(field)
  }
  function updateTest<K extends keyof TestForm>(code: OutreachSensitiveTestCode, field: K, value: TestForm[K]) {
    setForm(current => ({ ...current, tests: { ...current.tests, [code]: { ...current.tests[code], [field]: value } } }))
    clearError(`${code}-${field}`)
  }

  async function showTheirs() {
    if (!caseId || !target) return
    setBusy(true)
    setFormError('')
    try {
      const answer = await staffApi.outreachSensitiveTests(facilityId, caseId)
      setConflict(false)
      // Kept results someone else's beat: what they hold is shown, and this device's copy goes (entered again if it differs).
      if (keeps && accountId && keptRef.current) await removeSensitiveFor(accountId, facilityId, target)
      showRead(answer?.sensitiveTests ?? null, answer?.offers)
    } catch (caught) {
      setFormError(refusalText(caught))
      focus(errorId)
    } finally {
      setBusy(false)
    }
  }

  /** Keeps this save on this device (Health ID Outreach's own site): sent when there is signal. */
  async function keepHere(body: OutreachSensitiveTestInput[], key: string, saved: OutreachSensitiveTests | null, offline: boolean, attempted: boolean,
    why: 'connection' | 'unavailable' = 'connection') {
    if (!accountId || !target) return
    const rows = savedRows(saved)
    const { entry, durable } = await keepSensitiveTests({
      accountId, facilityId, target, tests: body, idempotencyKey: key, attempted,
      baseVersion: 'localCommandId' in target ? null : offline ? 'unknown' : saved?.version ?? null,
      base: 'localCommandId' in target ? {} : offline ? null : Object.fromEntries(body.map(test => {
        const before = rows.find(row => row.test === test.test)
        return [test.test, before ? sensitiveInputOf(before) : null]
      })),
    })
    setSettled(form)
    setKept({ entryId: entry.entryId, state: entry.state, refusal: entry.refusal })
    setNotice(sensitiveKeptText('localCommandId' in entry.target ? 'after-registration' : why, durable))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || read.kind !== 'ready' || !canWrite) return
    setFormError('')
    setNotice('')
    setConflict(false)
    const { tests: body, errors } = checkSensitiveTests(form, shown.filter(code => !off.has(code)), saved, person)
    const first = fieldOrder(shown).find(field => errors[field])
    if (first) {
      const here = document.activeElement?.id === id(first)
      setProblems(previous => ({ errors, alert: here ? first : undefined, seq: previous.seq + 1 }))
      if (!here) focus(id(first))
      return
    }
    setProblems(previous => (Object.keys(previous.errors).length ? { errors: {}, seq: previous.seq } : previous))
    if (body.length === 0) {
      const refused = shown.find(code => off.has(code) && !sameTestForm(form.tests[code], settled.tests[code]))
      setFormError(refused ? testOffText(SENSITIVE_TESTS[refused].label, false, needsFollowUp(refused)) : rows.length ? SENSITIVE_UNCHANGED : SENSITIVE_NOTHING)
      focus(errorId)
      return
    }
    const version = saved?.version ?? null
    const signature = JSON.stringify([body, version])
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    const key = attempt.current.key
    setBusy(true)
    try {
      // Not read (no signal), or a registration still on this device: kept here straight away.
      if (keeps && (read.offline || pending)) { await keepHere(body, key, saved, Boolean(read.offline), false, read.offlineWhy); return }
      if (!caseId) return
      // Someone else's save first (409, 412, 428, or the key used): theirs is read and only the tests this volunteer
      // changed are sent on top, with a new key (the owner's decision of 17 Dec 2026). A test both changed keeps this
      // volunteer's result, and is said. After REBASE_ROUNDS clashes, left for the volunteer to check.
      let sending = body
      let on = version
      let sendKey = key
      let clashed = false
      const both = new Set<string>()
      let answer: { sensitiveTests: OutreachSensitiveTests | null } | null = null
      for (let round = 0; ; round += 1) {
        try {
          answer = await staffApi.saveOutreachSensitiveTests(facilityId, caseId, sending, { idempotencyKey: sendKey, version: on })
          break
        } catch (caught) {
          if (!(isHidApiError(caught) && CLASH.has(caught.code)) || round >= REBASE_ROUNDS) throw caught
          const held = (await staffApi.outreachSensitiveTests(facilityId, caseId))?.sensitiveTests ?? null
          const rebased = rebaseSensitiveSave(held, body, saved)
          clashed = true
          for (const code of rebased.both) both.add(SENSITIVE_TESTS[code].label)
          if (rebased.tests.length === 0) { answer = { sensitiveTests: held }; break }
          sending = rebased.tests
          on = held?.version ?? null
          sendKey = crypto.randomUUID()
          attempt.current = { signature: JSON.stringify([sending, on]), key: sendKey }
        }
      }
      attempt.current = null
      if (keeps && accountId && keptRef.current) { await removeSensitiveFor(accountId, facilityId, target!); setKept(null) }
      showRead(answer?.sensitiveTests ?? null)
      const left = heldTests(answer?.sensitiveTests).some(row => row.followUpNeeded === true)
      setNotice(clashed ? sensitiveSavedOverText([...both]) : !followUpOnly ? SENSITIVE_SAVED : left ? FOLLOW_UP_PART_SAVED : FOLLOW_UP_DONE)
    } catch (caught) {
      const code = isHidApiError(caught) ? caught.code : ''
      const named = incompleteField(caught, shown)
      const switchedOff = shown.find(test => test === testSwitchedOff(caught))
      if (CLASH.has(code)) { attempt.current = null; setConflict(true); focus(errorId) }
      else if (switchedOff) {
        // Left out from now on, so it never stops the others being saved; what was typed for it stays on screen to copy.
        attempt.current = null
        setOff(current => new Set([...current, switchedOff]))
        setFormError(testOffText(SENSITIVE_TESTS[switchedOff].label, body.length > 1, needsFollowUp(switchedOff)))
        focus(errorId)
      }
      else if (named) {
        // Outreach named what is missing (422 OUTREACH_SENSITIVE_TEST_INCOMPLETE): said on that field, which takes focus.
        attempt.current = null
        const here = document.activeElement?.id === id(named.field)
        setProblems(previous => ({ errors: { [named.field]: named.text }, alert: here ? named.field : undefined, seq: previous.seq + 1 }))
        if (!here) focus(id(named.field))
      }
      else if (keeps && (noSignal(caught) || healthIdUnavailable(caught))) {
        // No signal, or Health ID couldn't take it just now: kept on this phone with its key, sent once there is signal.
        try {
          await keepHere(body, key, saved, false, true, healthIdUnavailable(caught) ? 'unavailable' : 'connection')
        } catch {
          setFormError(SENSITIVE_NEEDS_SIGNAL)
          focus(errorId)
        }
      } else {
        // A lost answer, a timeout or a server fault may come after Outreach stored the save: the same key is sent again
        // with the same results, so they are saved once. Anything else starts a new attempt.
        if (!(noSignal(caught) || healthIdUnavailable(caught))) attempt.current = null
        setFormError(refusalText(caught))
        focus(errorId)
      }
    } finally {
      setBusy(false)
    }
  }

  const readOnly = !canWrite || busy
  const pregnant = form.tests.pregnancy.result === 'positive'
  const pregnancyResult = pregnant || form.tests.pregnancy.result === 'negative'
  const field = (key: SensitiveField) => ({ error: problems.errors[key], alert: problems.alert === key, seq: problems.seq })
  const control = (key: SensitiveField, hint = false) => controlProps(id(key), problems.errors[key], hint)
  const checkbox = (name: SensitiveField, checked: boolean, onChange: (checked: boolean) => void, label: string, locked = readOnly) => {
    const error = problems.errors[name]
    return (
      <div className="flex flex-col gap-1">
        <label className="flex items-start gap-3 text-body text-ink" htmlFor={id(name)}>
          <input type="checkbox" className="mt-1 size-5" checked={checked} disabled={locked}
            onChange={event => onChange(event.target.checked)} {...controlProps(id(name), error)} />
          <span>{label}</span>
        </label>
        {error ? <p id={`${id(name)}-error`} className="hid-ehr-error">{problems.alert === name ? <span key={problems.seq} role="alert">{error}</span> : error}</p> : null}
      </div>
    )
  }
  const tick = (code: OutreachSensitiveTestCode, key: 'hivPretestCounselled' | 'repeatedAfterInvalid' | 'resultGivenInPerson' | 'posttestCounselled',
    label: string) => checkbox(`${code}-${key}`, form.tests[code][key], checked => updateTest(code, key, checked), label, readOnly || off.has(code))
  const hintsFor = (code: OutreachSensitiveTestCode, result: string, repeated: boolean) => {
    const hints = sensitiveHints(code, result, repeated, { ...person, pregnant, pregnancyResult })
    return hints.length ? (
      <div aria-live="polite"><Alert intent={FOLLOW_UP_RESULTS.has(result) || code === 'anti_hav_igm' ? 'warning' : 'info'} live={false}>
        <ul className="m-0 pl-5">{hints.map(hint => <li key={hint}>{hint}</li>)}</ul>
      </Alert></div>
    ) : null
  }
  const resultWords = (code: OutreachSensitiveTestCode, result: string) => resultChoices(code).find(choice => choice.value === result)?.label ?? ''

  /** "Follow-up not recorded", and what of it, for a saved result that Outreach says still needs it. */
  const followUpNote = (missing: readonly OutreachFollowUpField[]) => (
    <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-body text-ink">
      <Badge size="sm" tone="warn">{FOLLOW_UP_NOT_RECORDED}</Badge><span>{followUpText(missing)}</span>
    </p>
  )

  const testBlock = (code: OutreachSensitiveTestCode) => {
    const test = SENSITIVE_TESTS[code]
    const typed = form.tests[code]
    const resultKey = `${code}-result` as SensitiveField
    const row = rows.find(saved => saved.test === code)
    const wasSaved = row !== undefined
    const followUp = FOLLOW_UP_RESULTS.has(typed.result)
    const locked = readOnly || off.has(code)
    // What Outreach says is missing; with a save kept on this device for it, only what that save doesn't hold either.
    const missing = followUpMissing(row?.followUpMissing).filter(part => kept?.state !== 'waiting' || !typed[part])
    const notRecorded = followUp && row?.followUpNeeded === true && (kept?.state !== 'waiting' || missing.length > 0)
    return (
      <fieldset key={code} className="m-0 flex min-w-0 flex-col gap-3 border-0 border-t border-line p-0 pt-4" aria-labelledby={id(`${code}-legend`)}>
        <legend className="sr-only">{test.label}</legend>
        <h3 id={id(`${code}-legend`)} aria-hidden="true" className="m-0 text-title-3 text-ink">{test.label}</h3>
        {followUpOnly ? (
          <p className="m-0 text-body text-ink"><strong>Result:</strong> {resultWords(code, typed.result)}. <span className="text-ink-2">{FOLLOW_UP_WRONG_RESULT}</span></p>
        ) : <>
        {code === 'hiv' ? tick(code, 'hivPretestCounselled', 'Pre-test counselling given') : null}
        <OutreachField id={id(resultKey)} label="Result" hint={test.hint} {...field(resultKey)}>
          <EhrSelect name={resultKey} value={typed.result} disabled={locked} aria-label={`${test.label} result`}
            onChange={event => updateTest(code, 'result', event.target.value as TestForm['result'])} {...control(resultKey, Boolean(test.hint))}>
            {/* A result Health ID holds can't be removed: it can be changed, or made Not done. */}
            {wasSaved ? null : <option value="">Not recorded</option>}
            {resultChoices(code).map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </EhrSelect>
        </OutreachField>
        {typed.result === 'invalid' ? tick(code, 'repeatedAfterInvalid', 'Repeated with a new kit, invalid again') : null}
        </>}
        {typed.result ? hintsFor(code, typed.result, typed.repeatedAfterInvalid) : null}
        {notRecorded ? followUpNote(missing) : null}
        {followUp ? <>
          {tick(code, 'resultGivenInPerson', 'Result given to them in person')}
          {tick(code, 'posttestCounselled', 'Post-test counselling given')}
          <OutreachField id={id(`${code}-referredTo`)} label="Referred to" hint="The clinic or service. Kept with this result only." {...field(`${code}-referredTo`)}>
            <EhrInput name={`${code}-referredTo`} value={typed.referredTo} readOnly={locked} maxLength={200} autoComplete="off"
              onChange={event => updateTest(code, 'referredTo', event.target.value)} {...control(`${code}-referredTo`, true)} />
          </OutreachField>
        </> : null}
      </fieldset>
    )
  }

  /** A saved result, read only: for a membership that may not write, and for a test no longer offered here. */
  const savedLine = (row: OutreachSensitiveTest) => (
    <li key={row.test} className="flex flex-col gap-1">
      <span><strong>{SENSITIVE_TESTS[row.test].label}:</strong> {resultWords(row.test, row.result)}.{row.testerName ? ` Tested by ${row.testerName}.` : ''}
        {row.counsellorName ? ` ${SENSITIVE_COUNSELLOR_LABEL} ${row.counsellorName}.` : ''}
        {row.referredTo ? ` Referred to ${row.referredTo}.` : ''}</span>
      {hintsFor(row.test, row.result, row.repeatedAfterInvalid === true)}
      {row.followUpNeeded === true ? followUpNote(followUpMissing(row.followUpMissing)) : null}
      {row.followUpNeeded === true && canWrite ? <span className="text-ink-2">{FOLLOW_UP_OFF}</span> : null}
    </li>
  )

  let body: ReactNode
  if (read.kind === 'loading') body = <p role="status" className="m-0 text-body text-ink-3">Loading results…</p>
  else if (read.kind === 'failed') {
    body = <div className="flex flex-col items-start gap-3"><ErrorBox message={read.text} />
      <Button onClick={() => { setRead({ kind: 'loading' }); void load() }}>Try again</Button></div>
  } else if (followUpOnly && toFollowUp.size === 0) {
    body = <p className="m-0 text-body text-ink-2">{FOLLOW_UP_NOTHING_LEFT}</p>
  } else if (!canWrite) {
    const listed = followUpOnly ? rows.filter(row => toFollowUp.has(row.test)) : rows
    body = listed.length ? <ul className="m-0 flex list-none flex-col gap-3 p-0 text-body text-ink">{listed.map(savedLine)}</ul>
      : <p className="m-0 text-body text-ink-2">No results recorded.</p>
  } else {
    const elsewhere = rows.filter(row => !shown.includes(row.test) && (!followUpOnly || toFollowUp.has(row.test)))
    const minor = underAge(ageYears, SENSITIVE_TEST_CONSENT_AGE)
    // Who tested and counselled: asked wherever an HIV, syphilis, hepatitis B or C test is drawn (an answer, never needed).
    const counselling = shown.some(code => COUNSELLED_TESTS.has(code))
    // Under the age of consent only a parent or legal guardian can agree, so only they are offered.
    const methods = minor ? SENSITIVE_CONSENT_METHODS.filter(option => option.value === 'guardian') : SENSITIVE_CONSENT_METHODS
    body = (
      <form className="flex flex-col gap-4" noValidate aria-labelledby={headingId} onSubmit={event => void save(event)}>
        {/* Asked when a test is done, not when its follow-up is recorded, which keeps who tested and who agreed as saved. */}
        {followUpOnly || shown.length === 0 ? null : <>
        <Alert intent="info" title="Read this to them first">
          {sensitiveTestNotice(shown, keeps).map(paragraph => <p key={paragraph} className="m-0">{paragraph}</p>)}
        </Alert>
        <OutreachField id={id('testerName')} label="Tested by" hint="Your name: the person doing these tests." {...field('testerName')}>
          <EhrInput name="testerName" value={form.testerName} readOnly={readOnly} maxLength={100} autoComplete="off"
            onChange={event => updateShared('testerName', event.target.value)} {...control('testerName', true)} />
        </OutreachField>
        {counselling ? (
          <OutreachField id={id('counsellorName')} label={SENSITIVE_COUNSELLOR_LABEL} hint={SENSITIVE_COUNSELLOR_HINT} {...field('counsellorName')}>
            <EhrInput name="counsellorName" value={form.counsellorName} readOnly={readOnly} maxLength={100} autoComplete="off"
              onChange={event => updateShared('counsellorName', event.target.value)} {...control('counsellorName', true)} />
          </OutreachField>
        ) : null}
        <OutreachField id={id('consentMethod')} label="Who agreed"
          hint={minor ? `${SENSITIVE_MINOR_CONSENT} ${SENSITIVE_MINOR_REFER}` : undefined} {...field('consentMethod')}>
          <EhrSelect name="consentMethod" value={form.consentMethod} disabled={readOnly}
            onChange={event => updateShared('consentMethod', event.target.value as SensitiveForm['consentMethod'])} {...control('consentMethod', minor)}>
            <option value="">Not recorded</option>
            {methods.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </EhrSelect>
        </OutreachField>
        {form.consentMethod === 'guardian' ? (
          <OutreachField id={id('guardianName')} label="Parent or legal guardian’s name" {...field('guardianName')}>
            <EhrInput name="guardianName" value={form.guardianName} readOnly={readOnly} maxLength={100} autoComplete="off"
              onChange={event => updateShared('guardianName', event.target.value)} {...control('guardianName')} />
          </OutreachField>
        ) : null}
        </>}
        {shown.map(testBlock)}
        {elsewhere.length ? (
          <div className="flex flex-col gap-2 border-t border-line pt-4">
            <p className="m-0 text-body text-ink-2">Recorded earlier (these tests aren’t offered here now):</p>
            <ul className="m-0 flex list-none flex-col gap-3 p-0 text-body text-ink">{elsewhere.map(savedLine)}</ul>
          </div>
        ) : null}
        <div id={errorId} tabIndex={-1} className="flex flex-col items-start gap-3 outline-none">
          <ErrorBox message={conflict ? SENSITIVE_CLASH : formError || (kept?.state === 'clash' ? SENSITIVE_KEPT_CLASH : kept?.state === 'refused' ? kept.refusal ?? SENSITIVE_INVALID : '')} />
          {(conflict || kept?.state === 'clash') && caseId ? <Button aria-busy={busy || undefined} onClick={() => { if (!busy) void showTheirs() }}>Show their results</Button> : null}
        </div>
        {shown.length > 0 ? (
          <FormActions sticky={false}>
            <Button type="submit" variant="primary" size="lg" aria-busy={busy || undefined} aria-disabled={busy || undefined}>
              {busy ? 'Saving…' : followUpOnly ? 'Save follow-up' : 'Save results'}</Button>
          </FormActions>
        ) : null}
      </form>
    )
  }

  const when = lastSaved(saved)
  const whoSees = keeps ? SENSITIVE_WHO_SEES_KEPT : SENSITIVE_WHO_SEES
  return (
    <Card aria-labelledby={headingId}>
      <CardHeader as="h2" titleId={headingId} icon={ShieldCheck} iconTone="brand" title="Sensitive tests"
        description={when ? `Last saved ${dateText(when)}. ${whoSees}` : whoSees} />
      <div className="flex flex-col gap-4 p-5">
        <div role="status">{notice ? <Alert intent={KEPT_NOTICES.has(notice) ? 'warning' : 'success'} live={false} title={notice}>{null}</Alert>
          : kept?.state === 'waiting' ? <Alert intent="info" live={false} title={SENSITIVE_WAITING}>{null}</Alert> : null}</div>
        {body}
      </div>
    </Card>
  )
}

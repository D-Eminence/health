import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { isHidApiError } from '@hid/http'
import { EhrInput, EhrSelect } from '@hid/ui/ehr'
import { ShieldCheck } from 'lucide-react'
import { FormActions } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader } from '../../../kasuwa/ui'
import {
  staffApi, type OutreachSensitiveConsentMethod, type OutreachSensitiveTest, type OutreachSensitiveTestCode, type OutreachSensitiveTestInput,
  type OutreachSensitiveTestResult, type OutreachSensitiveTests,
} from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { OUTREACH_ACCESS_ENDED } from '../../../staff/outreachAccess'
import {
  SAFEGUARDING_AGE, SAFEGUARDING_TEXT, SENSITIVE_CONSENT_METHODS, SENSITIVE_KEPT_ON_PHONE, SENSITIVE_TEST_CONSENT_AGE, SENSITIVE_TEST_NOTICE_VERSION,
  SENSITIVE_WHO_CAN_SEE, sensitiveTestNotice,
} from '../../../outreachTerms'
import { dateText } from '../parts/format'
import { CheckRow, NOT_DONE, useOpenRow } from './CheckRow'
import { controlProps, ErrorBox, OutreachField, type FieldErrors } from './outreachParts'
import { CAMPAIGN_ENDED_READ_ONLY, CAMPAIGN_ENDED_REFUSED, CAMPAIGN_ENDED_REFUSED_PAGE, REMOVE_TYPED_ASK, SENSITIVE_TEST_OFF, TYPED_NOT_SAVED } from './screening'
import { healthIdUnavailable, noConnection, sendSensitiveNow, sensitiveLock, waitedLimit, type SessionWait } from './offlineQueue'
import { onGiveUpWork, unsavedSensitiveTests } from './tabMemory'
import {
  changeSensitive, clashingTests, endedTest, heldRow, heldRows, incompleteNamed, memorySensitiveStore, onSensitiveChange, outreachSensitiveStore, ownRecorded, ownRows, refusedIn, removeSensitiveTests, sameAgreement, sameTestResult,
  sensitiveInputOf, sensitiveKeptFor, sensitiveRefusal, SENSITIVE_INVALID, SENSITIVE_NOT_ALLOWED, SENSITIVE_NOT_FOUND, SENSITIVE_PREGNANCY_NOT_APPLICABLE, SENSITIVE_REDACTED,
  SENSITIVE_ROUTE_NOT_SERVED, stillKept, stopOf, testSwitchedOff, toSend, typedAt, wasClearedHere, wasSentHere,
  type PendingSensitiveTests, type SensitiveChange, type SensitiveStore, type SensitiveTarget,
} from './sensitiveQueue'
import { saveSensitive, type Recalled, type SensitiveSave, type SensitiveSaved } from './sensitiveSave'
import { caseMadeFor } from './sentRegistrations'
import { goneOn, saveBegins, saveEnds, TYPE_AGAIN, useTypedWhileSaving, type Meanwhile } from './typedWhileSaving'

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
 * What was typed is held apart from what is shown: for each test touched here, what was on screen for it at that moment
 * goes with it (`Typed.seen`), so a result someone else recorded that nobody here has seen is always found and said, on
 * this page or by the phone later. A test not touched is never saved again; a name shown is never taken for one typed.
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
 * Recording a follow-up keeps who tested, who tested and counselled and who agreed as saved: often another person records
 * it, days later.
 */

/** The tests, in the order the page draws them. */
export const SENSITIVE_TEST_CODES: readonly OutreachSensitiveTestCode[] = ['hiv', 'hbsag', 'anti_hcv', 'anti_hav_igm', 'syphilis', 'pregnancy', 'genotype']
/** Tests whose reactive or positive result needs follow-up (all but genotype). */
const FOLLOW_UP_RESULTS: ReadonlySet<string> = new Set(['reactive', 'positive'])
/** Genotypes whose words send the person to a clinic or a clinician. */
const GENOTYPE_TO_SEE: ReadonlySet<string> = new Set(['SS', 'SC', 'CC'])
/** Results the volunteer has to do something about before the person leaves: their words stay in sight, and "Next person" waits for them. */
const TO_ACT_ON: ReadonlySet<string> = new Set([...FOLLOW_UP_RESULTS, 'invalid', ...GENOTYPE_TO_SEE])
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

/** The words that ask for a referral or treatment today, whatever the other warnings: red, and first (Lane D, 30 Dec 2026). */
const TODAY: ReadonlySet<string> = new Set([SENSITIVE_HINTS.hivInfant, SENSITIVE_HINTS.syphilisPregnant])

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
/** Reading them refused (403): nothing was being recorded. */
export const SENSITIVE_NOT_OPENED = 'Your role can’t open these results. Ask your clinical lead.'
export { SENSITIVE_TEST_OFF, SENSITIVE_INVALID, SENSITIVE_NOT_ALLOWED, SENSITIVE_REDACTED, SENSITIVE_NOT_FOUND, SENSITIVE_PREGNANCY_NOT_APPLICABLE }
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
/** The session ended before these could be sent. */
export const SENSITIVE_KEPT_SESSION = 'These results are saved on this phone. Sign in again to send them.'
/** Health ID has paused the outreach group. */
export const SENSITIVE_KEPT_PAUSED = 'This outreach group is paused. These results are saved on this phone and will be sent when it is open again.'
export const SENSITIVE_GROUP_PAUSED = 'This outreach group is paused, so nothing can be saved right now. Keep it on paper.'
/** Any of these, in a browser that can't keep them after a reload (kept in this page's memory only). */
export const SENSITIVE_KEPT_PAGE = 'These results are saved on this page only: this browser can’t keep them after a reload. Stay on this page until they are sent, and record them on paper too.'
/** Why a save was kept on this device, and whether it outlives a reload. */
export function sensitiveKeptText(why: 'connection' | 'unavailable' | 'after-registration' | SessionWait | 'paused', durable: boolean): string {
  if (!durable) return SENSITIVE_KEPT_PAGE
  return { 'after-registration': SENSITIVE_KEPT_AFTER_REGISTRATION, unavailable: SENSITIVE_KEPT_UNAVAILABLE, session: SENSITIVE_KEPT_SESSION, membership: OUTREACH_ACCESS_ENDED, paused: SENSITIVE_KEPT_PAUSED,
    connection: SENSITIVE_KEPT }[why]
}
/** A result kept on this device that wasn't sent, whose test is switched off here now: said in full, to copy to paper. */
export function keptOffText(code: OutreachSensitiveTestCode, result: string): string {
  return `${SENSITIVE_TESTS[code].label}: ${resultWords(code, result)}. This result on this phone wasn’t sent, and the test is switched off here. Keep it on paper and ask your clinical lead.`
}
/** Other people's saves for this person came first each time: kept on this phone. */
export const SENSITIVE_KEPT_CROWDED = 'Other people are saving results for this person right now. These results are saved on this phone and will be sent automatically.'
/** Said with a save whose answer never came, where someone else had recorded another result (their labels). */
export function overKeptText(labels: readonly string[]): string {
  return `Someone else recorded another result: ${labels.join(', ')}. Open this person again when there is signal, and check what is saved.`
}
/** Put back here, or taken back, but someone else has recorded another result: theirs is what is shown. */
export function theirsStaysText(labels: readonly string[]): string {
  return `Someone else has recorded another result, so theirs stays and is shown here: ${labels.join(', ')}.`
}
const NOT_ADDED = 'What you added here (who tested, a tick or a referral) wasn’t saved with it.'
/** Something was only added to a result, and someone else has recorded another since: a name stays in its box. */
export function namesPassedText(labels: readonly string[]): string {
  return `${theirsStaysText(labels)} ${NOT_ADDED}`
}
/** The same, where another page of this phone has kept another result since. */
export function newerHereText(labels: readonly string[]): string {
  return `A newer result from this phone stays and is shown here: ${labels.join(', ')}. ${NOT_ADDED}`
}
/** Taken back after a save with no answer, on the hospital EHR's site, where nothing is kept: Health ID doesn't hold it. */
export function notSavedText(labels: readonly string[]): string {
  return `Not saved in Health ID: ${labels.join(', ')}.`
}
/** "Show their results" couldn't: what was typed here, and any copy kept, is as it was. */
export const SENSITIVE_THEIRS_NEEDS_SIGNAL = 'Needs signal to show their results. Yours are still here. Try again when there is signal.'
export const SENSITIVE_THEIRS_NOT_SHOWN = 'Their results can’t be shown right now. Yours are still here. Please try again.'
/** After "Show their results". */
export function shownNowText(labels: readonly string[]): string {
  return `What Health ID holds now is shown here${labels.length ? `: ${labels.join(', ')}` : ''}.`
}
/** Kept results Health ID refused (their labels), while others kept with them were sent or still wait. */
export function keptRefusedText(labels: readonly string[], refusal: string): string {
  return `Not sent: ${labels.join(', ')}. ${refusal}`
}
/** Results kept on this device, not sent yet. */
export const SENSITIVE_WAITING = 'Waiting to send. These results are saved on this phone until they are sent.'
/** This phone's storage can't be read just now: whether anything is kept there isn't known. */
export const SENSITIVE_UNREADABLE = 'Results saved on this phone can’t be read just now. Any that are there are still saved. Open this page again in a moment.'
/** The same as below, where it is this volunteer's own earlier result. */
export const SENSITIVE_KEPT_CLASH_OWN = 'You recorded another result for this person before this one was sent. Press Show their results, then enter this one again if they differ.'
/** Kept results another one beat, opened here with no signal: whose that is isn't known. */
export const SENSITIVE_KEPT_CLASH_UNREAD = 'Another result was recorded for this person before yours was sent. When there is signal, press Show their results, then enter yours again if they differ.'
/** Kept results someone else's save beat, opened here. */
export const SENSITIVE_KEPT_CLASH = 'Someone else saved results for this person before yours were sent. Press Show their results, then enter yours again if they differ.'
/** The same, for only some of the results kept here (their labels): the others are still sent by themselves. */
export function keptClashText(labels: readonly string[], read = true): string {
  return read ? `Someone else recorded another result before yours was sent: ${labels.join(', ')}. Press Show their results, then enter yours again if they differ.`
    : `Another result was recorded before yours was sent: ${labels.join(', ')}. When there is signal, press Show their results, then enter yours again if they differ.`
}
/** Results kept on this device and put back as they were: this device's copy is gone, so they are never sent. */
export function keptRemovedText(labels: readonly string[]): string {
  return `Removed from this phone, so it won’t be sent: ${labels.join(', ')}.`
}
/** Put back while this phone's storage can't be written: its copy is still there. */
export function notTakenOffText(labels: readonly string[]): string {
  return `Still on this phone, so it may be sent: ${labels.join(', ')}. This phone couldn’t take it off. Please try again.`
}
/** Changed here while this phone's storage can't be written: the result as it was before is still there. */
export function notReplacedText(labels: readonly string[]): string {
  return `An earlier result is still on this phone, so it may be sent: ${labels.join(', ')}. This phone couldn’t change it. Please save again.`
}
/** What was changed here never reached this phone's storage, and the phone then sent the result as it was before. */
export function earlierSentText(labels: readonly string[]): string {
  return `The earlier result on this phone was sent: ${labels.join(', ')}. Save again to put this one in its place.`
}
/** Beside "have been sent": what is typed here wasn't among them. */
export function notSavedYetText(labels: readonly string[]): string {
  return `Not saved yet: ${labels.join(', ')}.`
}
/** Results typed in the same save as one Health ID refused, not saved either (the hospital EHR's site keeps none). */
export function alsoNotSavedText(labels: readonly string[], signal: boolean): string {
  return `Not saved: ${labels.join(', ')}. ${signal ? 'Please try again.' : 'Needs signal. Record it on paper for now.'}`
}
/** A result put back to "Not recorded" that Health ID holds already: it takes a change, never a removal. */
export function alreadySentText(labels: readonly string[]): string {
  return `Already sent, so it can’t be taken back: ${labels.join(', ')}. If it is wrong, change it or choose Not done, then save.`
}
/** The same, when it can't be told whether it was sent. */
export function maybeSentText(labels: readonly string[]): string {
  return `It may have been sent already: ${labels.join(', ')}. Open this person again when there is signal, and check what is saved.`
}
/** Results kept on this device, read with signal: sent. */
export const SENSITIVE_SENT = 'The results saved on this phone have been sent.'
/** Kept their 14 days with no signal, while their page was open. */
export const SENSITIVE_EXPIRED = 'Results saved on this phone were removed after 14 days. They were never sent. Record them again if you have them on paper.'
/** Opened with no signal: what was recorded before isn't known here, so it is never said to be not recorded. */
export const SENSITIVE_EARLIER_UNKNOWN = 'Results recorded earlier can’t be shown right now. You can still record new ones: they are saved on this phone.'
export const SENSITIVE_NOT_SHOWN = 'Can’t be shown right now'
/** What a closed test's row says: whether there is a result, never which. */
export const SENSITIVE_ROW_NONE = NOT_DONE
export const SENSITIVE_ROW_RECORDED = 'Recorded'
export const SENSITIVE_ROW_TYPED = 'Not saved yet'
/** Kept on this phone, and can't be sent as it is: Health ID refused it, or someone else recorded another first. */
export const SENSITIVE_ROW_NOT_SENT = 'Not sent'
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
/** Only who tested, counselled or agreed was entered, and no result here showed another. */
export const SENSITIVE_NAMES_ALONE = 'Nothing was saved. Who tested, counselled or agreed is saved with a result: record or change one, then save. To go on without it, empty what you typed there.'
/** The same, where something else was saved. */
export const SENSITIVE_NAMES_NOT_USED = 'What you entered for who tested, counselled or agreed wasn’t added to any result.'
/**
 * Tests switched off while the page was open (their labels): what was typed for it stays on screen to copy, and it is never
 * sent again from this page, so it never stops another result.
 */
export function testOffText(...labels: readonly string[]): string {
  return labels.length === 1 ? `${labels[0]} is switched off here right now, so it wasn’t saved. Write it on paper and ask your clinical lead.`
    : `${labels.join(', ')} are switched off here right now, so they weren’t saved. Write them on paper and ask your clinical lead.`
}
/** The same, under the result itself for as long as it is on screen. */
export const SENSITIVE_OFF_HERE = 'This result isn’t saved: the test is switched off here right now. Write it on paper.'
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

function testFormOf(row: OutreachSensitiveTestInput | undefined): TestForm {
  if (!row) return EMPTY_TEST
  return {
    result: row.result, hivPretestCounselled: row.hivPretestCounselled === true,
    repeatedAfterInvalid: row.repeatedAfterInvalid === true, resultGivenInPerson: row.resultGivenInPerson === true,
    posttestCounselled: row.posttestCounselled === true, referredTo: row.referredTo ?? '',
  }
}
const sameTestForm = (a: TestForm, b: TestForm) => (Object.keys(EMPTY_TEST) as (keyof TestForm)[]).every(key => a[key] === b[key])

/** The results Health ID holds, one a test, of the tests this page knows. */
export function savedRows(saved: OutreachSensitiveTests | null | undefined): OutreachSensitiveTest[] {
  const rows = Array.isArray(saved?.tests) ? saved.tests : []
  return SENSITIVE_TEST_CODES.flatMap(code => rows.filter(row => row?.test === code).slice(0, 1))
}

/** The section's own fields: who tested, who tested and counselled, who agreed. */
type Shared = Pick<SensitiveForm, typeof SHARED_FIELDS[number]>
type SharedField = keyof Shared
/** Who agreed and the guardian's name are one answer. */
const PAIRED: ReadonlySet<SharedField> = new Set(['consentMethod', 'guardianName'])

/** One result to save: as typed, with this phone's own copy of the test (`copy`) and Health ID's (`held`), where there are any. */
export interface TypedResult {
  readonly code: OutreachSensitiveTestCode
  readonly typed: TestForm
  readonly copy?: OutreachSensitiveTestInput
  readonly held?: OutreachSensitiveTestInput
  /** Of the section's own fields, those answered here for this result. Left out: every one answered here (`edited`). */
  readonly edited?: ReadonlySet<SharedField>
  /** What was typed here for the copy it corrects: used where the section's field is empty, as the results kept here differ. */
  readonly own?: Shared
  /** That copy, where the phone has sent it since. */
  readonly sent?: OutreachSensitiveTestInput
}

/**
 * The results to send of those typed here, checked as Outreach checks them, and the errors by field. A test not touched
 * isn't among them: it stays as Outreach holds it (a result is never deleted, only changed or made Not done). Nothing left
 * empty is an error (the owner's decision of 17 Dec 2026): only a value Outreach can't take (too long), or a person under
 * the age of consent recorded as agreeing themselves.
 * A result is sent as agreed to, with the notice's version, when "Who agreed" is answered; otherwise as not answered
 * (the registration's agreement covers the sensitive tests: the owner's decision of 17 Dec 2026).
 * Outreach replaces the whole result with what is sent. So where the result itself is unchanged (its follow-up recorded
 * later, often by someone else), who tested, who tested and counselled and who agreed go back as that test has them,
 * unless answered on this page (`edited`) with no new result typed: `anyNew`, one typed for a test switched off here too:
 * then the answer is that new result's. Recording a follow-up never wipes them, nor gives one test another's.
 * `used`: the section's own fields that went on a result.
 */
export function checkSensitiveTests(results: readonly TypedResult[], shared: Shared, person: SensitivePerson = {},
  { edited = new Set(), anyNew = false }: { readonly edited?: ReadonlySet<SharedField>; readonly anyNew?: boolean } = {}): { tests: OutreachSensitiveTestInput[]; errors: Partial<Record<SensitiveField, string>>; used: ReadonlySet<SharedField> } {
  const errors: Partial<Record<SensitiveField, string>> = {}
  const testerName = squeeze(shared.testerName)
  const counsellorName = squeeze(shared.counsellorName)
  const method = shared.consentMethod || null
  const guardianName = method === 'guardian' ? squeeze(shared.guardianName) : ''
  const used = new Set<SharedField>()
  const tests = results.flatMap(({ code, typed, own, sent, ...before }): OutreachSensitiveTestInput[] => {
    const { result } = typed
    if (!result) return []
    const [copy, held] = [before.copy, before.held].map(row => (row?.result === result ? row : undefined))
    // As this test has them: this phone's copy, and as saved where that says nothing.
    const has = copy ?? held
    // Only this phone's own copy, not sent yet, can have an answer taken off it: one left empty never wipes what is saved.
    const answered = (field: SharedField) => !has || (!anyNew && (before.edited ?? edited).has(field) && (Boolean(shared[field]) || Boolean(copy)))
    // Its own from before, where the field was empty only because the results kept here differ.
    const fromBefore = (field: SharedField) => (!has && !edited.has(field) && !shared[field] ? own?.[field] ?? '' : '')
    const take = (field: 'testerName' | 'counsellorName', value: string, held: string | null | undefined) => {
      if (!answered(field)) return held || null
      used.add(field)
      return value || fromBefore(field) || null
    }
    const followUp = FOLLOW_UP_RESULTS.has(result)
    const done = result !== 'not_done'
    const agreedHere = answered('consentMethod') || (method === 'guardian' && answered('guardianName'))
    const was = before.copy ?? sent
    const corrected = !has && done && was?.consented && fromBefore('consentMethod') ? was : undefined
    const agreement = corrected ?? (agreedHere ? undefined : copy?.consented ? copy : held?.consented ? held : has)
    const guardian = guardianName || (method === 'guardian' && own?.consentMethod === 'guardian' ? fromBefore('guardianName') : '')
    const agreed = done && method !== null
    if (agreedHere && done) { used.add('consentMethod'); used.add('guardianName') }
    const referredTo = followUp ? squeeze(typed.referredTo) : ''
    if (referredTo.length > 200) errors[`${code}-referredTo`] = 'Keep this to 200 characters.'
    return [{
      test: code, result,
      ...(agreement ? { consented: agreement.consented === true, consentMethod: agreement.consentMethod ?? null, guardianName: agreement.guardianName ?? null }
        : { consented: agreed, consentMethod: agreed ? method : null, guardianName: agreed && method === 'guardian' ? guardian || null : null }),
      hivPretestCounselled: code === 'hiv' ? typed.hivPretestCounselled : null,
      repeatedAfterInvalid: result === 'invalid' && typed.repeatedAfterInvalid,
      resultGivenInPerson: followUp ? typed.resultGivenInPerson : null,
      posttestCounselled: followUp ? typed.posttestCounselled : null,
      referredTo: followUp ? referredTo || null : null,
      testerName: take('testerName', testerName, copy?.testerName || held?.testerName),
      counsellorName: COUNSELLED_TESTS.has(code) && done ? take('counsellorName', counsellorName, copy?.counsellorName || held?.counsellorName) : has?.counsellorName || null,
      ...(copy?.testerTrained || held?.testerTrained ? { testerTrained: true } : {}),
      consentNoticeVersion: agreement ? agreement.consentNoticeVersion ?? null : agreed ? SENSITIVE_TEST_NOTICE_VERSION : null,
    }]
  })
  if (used.has('testerName') && testerName.length > 100) errors.testerName = 'Keep the name to 100 characters.'
  if (used.has('counsellorName') && counsellorName.length > 100) errors.counsellorName = 'Keep the name to 100 characters.'
  if (used.has('consentMethod') && underAge(person.ageYears, SENSITIVE_TEST_CONSENT_AGE) && method === 'self') errors.consentMethod = SENSITIVE_MINOR_CONSENT
  if (used.has('guardianName') && guardianName.length > 100) errors.guardianName = 'Keep the name to 100 characters.'
  return { tests, errors, used }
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

/** What every one of these says, or '' when they differ: one test's tester or agreement is never shown as another's. */
function agreedOn<T extends string>(values: readonly (T | null | undefined)[]): T | '' {
  const [first] = values
  return first && values.every(value => value === first) ? first : ''
}
/** Who tested, counselled and agreed as one result has them. */
const sharedIn = (row: OutreachSensitiveTestInput): Shared => ({ testerName: row.testerName ?? '', counsellorName: row.counsellorName ?? '',
  consentMethod: row.consented ? row.consentMethod ?? '' : '', guardianName: row.consented ? row.guardianName ?? '' : '' })
/**
 * The same, of a result kept here, only as typed here: a follow-up carries who tested, counselled and agreed as it was
 * typed on (`on`), and nobody here said those (left out).
 */
function typedShared(row: OutreachSensitiveTestInput, on: OutreachSensitiveTestInput | null | undefined): Partial<Shared> {
  const all = sharedIn(row)
  if (on?.result !== row.result) return all
  const { testerName, counsellorName, consentMethod, guardianName } = all
  return {
    ...(testerName && testerName === on.testerName ? {} : { testerName }), ...(counsellorName && counsellorName === on.counsellorName ? {} : { counsellorName }),
    ...(consentMethod && sameAgreement(row, on) ? {} : { consentMethod, guardianName }),
  }
}
/**
 * Who tested, counselled and agreed, as typed here for the results kept on this device: only where every one of them says
 * the same (each keeps its own when it is sent). Shown, never taken for an answer.
 */
function sharedOf(kept: PendingSensitiveTests | null): Shared {
  const rows = (kept?.tests ?? []).map(row => ({ row, typed: typedShared(row, kept?.base?.[row.test]) }))
  const said = <K extends SharedField>(field: K, which: (row: OutreachSensitiveTestInput) => boolean) => agreedOn(rows.flatMap(({ row, typed }) => {
    const value = typed[field]
    return which(row) && value !== undefined ? [value] : []
  }))
  const done = (row: OutreachSensitiveTestInput) => row.result !== 'not_done'
  const consentMethod = said('consentMethod', done)
  return { testerName: said('testerName', () => true), counsellorName: said('counsellorName', row => done(row) && COUNSELLED_TESTS.has(row.test)),
    consentMethod, guardianName: consentMethod === 'guardian' ? said('guardianName', done) : '' }
}
/**
 * Of the fields answered here, those that correct what this result has (`has`): the ones that showed just that (`was`)
 * when they were first touched. Who agreed and the guardian's name are one answer.
 */
function correcting(edited: ReadonlySet<SharedField>, was: Partial<Shared>, has: Partial<Shared>): Set<SharedField> {
  const showed = (field: SharedField) => has[field] === (was[field] ?? '')
  const agreed = [...PAIRED].filter(field => edited.has(field))
  return new Set([...edited].filter(field => (PAIRED.has(field) ? agreed.every(showed) && (edited.has('consentMethod') || has.consentMethod === 'guardian') : showed(field))))
}

/** What was typed here for a result the phone sent, as Health ID has it now (`held`): one that said nothing says there what someone else recorded. */
function saidThere(typed: Partial<Shared> | undefined, held: OutreachSensitiveTestInput | undefined): Partial<Shared> | undefined {
  if (!typed || !held) return typed
  const there = sharedIn(held)
  return { ...typed, ...(typed.testerName === '' ? { testerName: there.testerName } : {}), ...(typed.counsellorName === '' ? { counsellorName: there.counsellorName } : {}),
    ...(typed.consentMethod === '' ? { consentMethod: there.consentMethod, guardianName: there.guardianName } : {}) }
}

/** One test touched on this page and not saved yet. */
interface Typed {
  readonly form: TestForm
  /**
   * What Health ID was shown to hold for it when it was first touched: a result, or null for none. Undefined: nothing was
   * read, or it was this phone's own copy that was on screen (what that was typed on is kept with it).
   */
  readonly seen: OutreachSensitiveTestInput | null | undefined
  /** What was on screen for it then, this phone's own copy too (null: none). The same result still is its follow-up; any other is a new one. */
  readonly on: OutreachSensitiveTestInput | null
  /** Sent as typed here, by this page alone, with no answer: any of these may be at Health ID until a save from here is answered. */
  readonly unanswered?: readonly OutreachSensitiveTestInput[]
  /** The phone sent its own copy while this was typed over it, or just before: that is what was `seen`, and this what the copy was typed on (null: nothing, or not known). */
  readonly from?: OutreachSensitiveTestInput | null
}
/** What was typed on this page and not saved yet. */
interface Draft {
  readonly tests: Readonly<Partial<Record<OutreachSensitiveTestCode, Typed>>>
  /** The section's own fields, as on screen since a test, or one of them, was first typed: they stay while it does. */
  readonly shared: Partial<Shared>
  /** Those answered here; any other was only shown. */
  readonly edited: ReadonlySet<SharedField>
  /** What each of those showed when it was first touched. */
  readonly was: Partial<Shared>
  /** Those the page put back in their boxes itself: they go with a new result, and on no other until they are typed again. */
  readonly back?: ReadonlySet<SharedField>
}
const NOTHING_TYPED: Draft = { tests: {}, shared: {}, edited: new Set(), was: {} }
/**
 * The draft without these tests, and without the section's own fields once no test is left that they go with. Those in
 * `stay` went with nothing: they stay in their boxes, as put back there by the page. `setBack`: those left only because
 * Health ID refused to put them back as they were: nothing typed in the section's own fields was for them.
 */
function settled(draft: Draft, codes: ReadonlySet<string>, sharedToo: boolean, stay: readonly SharedField[] = [], setBack: ReadonlySet<string> = new Set()): Draft {
  const tests = Object.fromEntries(Object.entries(draft.tests).filter(([code]) => !codes.has(code)))
  const left = Object.entries(tests).flatMap(([code, typed]) => (typed && !setBack.has(code) ? [typed] : []))
  if (!sharedToo || left.some(typed => typed.form.result)) return { ...draft, tests, ...(stay.length && !left.length ? { back: new Set([...(draft.back ?? []), ...stay]) } : {}) }
  if (!stay.length) return { ...NOTHING_TYPED, tests }
  const only = (of: Partial<Shared>) => Object.fromEntries(stay.map(field => [field, of[field] ?? ''])) as Partial<Shared>
  return { tests, shared: only(draft.shared), edited: new Set(stay), was: only(draft.was), back: new Set(stay) }
}
/**
 * The draft, where a test was ticked with no result chosen and none known, over the result Health ID is now known to hold
 * (`held`): what is on record is never drawn as "Not recorded", but for a result of this page's own taken back since, with
 * no tick made after: that one stays taken back, so leaving asks, and Save says it can't be.
 */
function onHeld(draft: Draft, held: OutreachSensitiveTests | null): Draft {
  const now = Object.fromEntries(Object.entries(draft.tests).flatMap(([code, typed]) => {
    const row = typed.on || typed.form.result ? undefined : heldRow(held, code as OutreachSensitiveTestCode)
    const ticked = typed.form.hivPretestCounselled && !row?.hivPretestCounselled
    if (!row || (!ticked && typed.unanswered?.some(({ result }) => result === row.result))) return []
    const [form, seen] = [testFormOf(row), sensitiveInputOf(row)]
    // Asked before a result is chosen: the only one that can be ticked without one.
    return [[code, { form: { ...form, hivPretestCounselled: form.hivPretestCounselled || typed.form.hivPretestCounselled }, seen, on: seen }]]
  }))
  return Object.keys(now).length ? { ...draft, tests: { ...draft.tests, ...now } } : draft
}
const labelsOf = (codes: readonly OutreachSensitiveTestCode[]) => codes.map(code => SENSITIVE_TESTS[code].label)
const versionOf = (held: OutreachSensitiveTests | null | undefined) => held?.version ?? 0
type Codes = ReadonlySet<string>
const NO_FIELDS: ReadonlySet<SharedField> = new Set()
const NO_NAMES: Shared = { testerName: '', counsellorName: '', consentMethod: '', guardianName: '' }

const leftFrom = (before: PendingSensitiveTests, now: PendingSensitiveTests | null) => before.tests.filter(({ test }) => !now?.tests.some(row => row.test === test))
/** The results of `before` that are kept no longer (`now`) since this page cleared them: their 14 days, or their registration's, passed. */
const clearedFrom = (before: PendingSensitiveTests, now: PendingSensitiveTests | null) => leftFrom(before, now).filter(({ test }) => wasClearedHere(before, test))
/** Those past their 14 days that another page of this browser took off: sent, or cleared. Only Health ID can say which. */
const unsureFrom = (before: PendingSensitiveTests, now: PendingSensitiveTests | null) => leftFrom(before, now).filter(({ test }) => !wasClearedHere(before, test)
  && !wasSentHere(before, test) && waitedLimit(typedAt(before, test), sensitiveLock(before.entryId)))
/** The results of `before` that were to be sent and are kept no longer (`now`): sent. */
function goneFrom(before: PendingSensitiveTests, now: PendingSensitiveTests | null): readonly OutreachSensitiveTestInput[] {
  const others = [...clearedFrom(before, now), ...unsureFrom(before, now)]
  return toSend(before).filter(row => !now?.tests.some(({ test }) => test === row.test) && !others.includes(row))
}
/**
 * What the phone took off once sent: how many, which only put back what Health ID had, which carried only who tested,
 * counselled or agreed, and which may have been cleared instead.
 */
interface Went {
  readonly count: number
  readonly undone: readonly OutreachSensitiveTestInput[]
  readonly named: readonly OutreachSensitiveTestInput[]
  readonly unsure: readonly OutreachSensitiveTestInput[]
}
function wentFrom(before: PendingSensitiveTests, now: PendingSensitiveTests | null): Went {
  const gone = goneFrom(before, now)
  return { count: gone.length, undone: gone.filter(row => before.undo?.includes(row.test)), named: gone.filter(row => before.nameOnly?.includes(row.test)), unsure: unsureFrom(before, now) }
}
/** Whether Health ID has none, or another result, for any that may have been cleared: it was never sent. */
const lostFrom = ({ unsure }: Went, held: OutreachSensitiveTests | null) => unsure.some(row => heldRow(held, row.test)?.result !== row.result)
/** Those someone else has recorded otherwise by now. */
const otherwise = (rows: readonly OutreachSensitiveTestInput[], held: OutreachSensitiveTests | null) => rows.filter(row => heldRow(held, row.test)?.result !== row.result).map(({ test }) => test)
/** What became of it, by what Health ID holds now: one put back, or only added to, never went over someone else's newer result. */
function wentText({ count, undone, named }: Went, held: OutreachSensitiveTests | null): string {
  const left = otherwise(undone, held)
  return [count > left.length + otherwise(named, held).length ? SENSITIVE_SENT : '', left.length ? theirsStaysText(labelsOf(left)) : ''].filter(Boolean).join(' ')
}

/** A result in the page's words ("Non-reactive"). */
const resultWords = (code: OutreachSensitiveTestCode, result: string) => resultChoices(code).find(choice => choice.value === result)?.label ?? ''

/** Results typed here, read only, with all that was typed for each: to be written down where they can't be sent as they are. */
function KeptResults({ rows, label = 'Other results' }: { readonly rows: readonly OutreachSensitiveTestInput[]; readonly label?: string }) {
  return <ul aria-label={label} className="m-0 flex list-none flex-col gap-2 p-0 text-body text-ink">{rows.map(row => {
    const agreed = SENSITIVE_CONSENT_METHODS.find(({ value }) => row.consented && value === row.consentMethod)?.label
    return <li key={row.test}><strong>{SENSITIVE_TESTS[row.test]?.label ?? 'Another test'}:</strong> {[
      resultWords(row.test, row.result), row.repeatedAfterInvalid ? 'Repeated after an invalid result' : '', row.hivPretestCounselled ? 'Pre-test counselling given' : '',
      row.resultGivenInPerson ? 'Result given to them in person' : '', row.posttestCounselled ? 'Post-test counselling given' : '',
      row.referredTo ? `Referred to ${row.referredTo}` : '', row.testerName ? `Tested by ${row.testerName}` : '',
      row.counsellorName ? `${SENSITIVE_COUNSELLOR_LABEL} ${row.counsellorName}` : '', agreed ? `Who agreed: ${agreed}${row.guardianName ? `, ${row.guardianName}` : ''}` : '',
    ].filter(Boolean).join('. ')}.</li>
  })}</ul>
}

/** For "Saved on this device" (outreachGroup.tsx), which names no test unless asked. */
export const showKeptResults = (entry: PendingSensitiveTests) => <KeptResults rows={entry.tests} />

/**
 * Whether a saved result stays as it is once the campaign has ended, for someone who may not correct it (contract 48.9). A
 * "Not done" or "Invalid" nobody has changed since says nothing about the person yet: a real result may still go over it.
 */
const staysOnceEnded = (row: OutreachSensitiveTest) => !((row.result === 'not_done' || row.result === 'invalid') && (row.version ?? 1) === 1)
/** What a saved result says about who tested and who agreed stays too; who tested and counselled can still be put right. */
const saidAlready = (row: OutreachSensitiveTestInput, field: SharedField) => (field === 'testerName' ? Boolean(row.testerName) : field !== 'counsellorName' && row.consented === true)

/**
 * Whether results are kept on this device for a registration (`target` null: not asked). With every test switched off here
 * the section would not be drawn, and nobody would learn what wasn't sent: it is, from then on, to say it.
 */
export function useSensitiveKept(accountId: string | undefined, facilityId: string, target: SensitiveTarget | null): boolean {
  const key = accountId && target ? JSON.stringify([accountId, facilityId, target]) : ''
  const [found, setFound] = useState('')
  useEffect(() => {
    if (!key) return undefined
    let open = true
    const [account, facility, where] = JSON.parse(key) as [string, string, SensitiveTarget]
    const look = () => { void sensitiveKeptFor(account, facility, where).then(entry => { if (open && entry && entry !== 'unreadable') setFound(key) }) }
    look()
    const stop = onSensitiveChange(look)
    return () => { open = false; stop() }
  }, [key])
  return key !== '' && found === key
}

/** What this phone still holds of a person's results: none, some to be sent by themselves, or some that can't be as they are. */
export type ResultsKept = 'none' | 'waiting' | 'stuck'

/**
 * What the page around does before it leaves this person: saves the results typed. 'saved' or 'device' only where every
 * one went, or is kept on this device, with nothing for the volunteer to read first; 'ask' where nothing is typed but this
 * page alone holds some, and 'off' where all that is left is for a test switched off here, said before, or has no result chosen: leaving is asked about.
 */
type SensitiveSaid = 'saved' | 'device' | 'stay' | 'off' | 'membership' | 'ended' | 'ended-page'
export interface SensitiveHandle {
  /**
   * `during`: the volunteer's hands since the page's own save was pressed. `later`: only written on this phone, to be sent
   * once they are back: the page has gone with the sign-in, or with their access to the group.
   */
  readonly save: (during: Meanwhile, later?: boolean) => Promise<SensitiveSaid | 'ask'>
  /** Results refused as the campaign has ended that are on this page only. */
  readonly refusedHere: () => boolean
  /**
   * The results to act on (TO_ACT_ON), each test and what to do for the person, in full: those recorded here since the page was
   * opened (`recorded`), and any typed that was not taken as the campaign has ended.
   */
  readonly toActOn: (recorded: boolean) => ReadonlyArray<{ readonly title: string; readonly lines: readonly string[]; readonly refer?: true }>
  /** Results of theirs still on this device: to be sent by themselves, or some that can't be as they are. */
  readonly kept: () => Promise<'none' | 'waiting' | 'stuck'>
}

export function SensitiveTests({ facilityId, caseId, pending, tests, sex, ageYears, canWrite, accountId, membershipId, keepOnDevice = false, handleRef, onTyped, onUnsaved, onKept, onSave, locked: lockedByPage = false,
  savedLocked = false, keptSaid = false, onEnded }: {
  readonly facilityId: string
  /** The registration Health ID holds; or `pending`, one still waiting on this device (only with `keepOnDevice`). */
  readonly caseId?: string
  readonly pending?: { readonly localCommandId: string; readonly temporaryPatientId: string }
  /** The tests Outreach says are switched on at this facility (offers.sensitiveTests); undefined when that isn't known. */
  readonly tests: readonly string[] | undefined
  /** The person's sex as registered: no pregnancy test for a male. */
  readonly sex?: string
  /** The person's age as registered: under the age of consent a parent or guardian agrees. */
  readonly ageYears?: number
  /** outreach.sensitive-test.write: otherwise the results are read only. */
  readonly canWrite: boolean
  /** The account saving: what is kept on this device is its own. */
  readonly accountId?: string
  /** Who saves, as Health ID names who first recorded a result. */
  readonly membershipId?: string | undefined
  /** Health ID Outreach's own site (outreach. hosts): a save with no signal is kept on this device and sent later. */
  readonly keepOnDevice?: boolean
  /** Saves what is typed here for "Next person" (HealthChecks.tsx goOn). */
  readonly handleRef?: MutableRefObject<SensitiveHandle | null>
  /** Told as anything is typed or chosen here. */
  readonly onTyped?: () => void
  /** Told whether results typed here aren't saved, as that changes. */
  readonly onUnsaved?: (unsaved: boolean) => void
  /** Told what this phone still holds of their results, as that changes. */
  readonly onKept?: (kept: ResultsKept) => void
  /** Told as this section's own button saves. */
  readonly onSave?: () => void
  /** Read only while the page goes on to the next person: what was typed then would be left behind. */
  readonly locked?: boolean
  /** The campaign has ended, and this person may not correct saved results: those are read only, but for the counselling and referral. */
  readonly savedLocked?: boolean
  /** The page around says so already. */
  readonly keptSaid?: boolean
  /** Told when Health ID refused a change because the campaign has ended. */
  readonly onEnded?: () => void
}) {
  const keeps = keepOnDevice && Boolean(accountId) && canWrite
  // A registration sent from this page while it was open here: Health ID holds it now, as the case it made.
  const onCase = caseId ?? (pending && keeps ? caseMadeFor(pending.localCommandId) : undefined)
  const target: SensitiveTarget | null = onCase ? { caseId: onCase }
    : pending && keeps ? { localCommandId: pending.localCommandId, temporaryPatientId: pending.temporaryPatientId } : null
  const targetKey = target ? JSON.stringify(target) : ''
  const subject = pending ? `pending-${pending.localCommandId}` : caseId ?? ''
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [draft, setDraft] = useState<Draft>(NOTHING_TYPED)
  const [problems, setProblems] = useState<FieldErrors<SensitiveField>>({ errors: {}, seq: 0 })
  const [formError, setFormError] = useState('')
  // `waiting`: the tests it says are on this phone, not sent yet, so it goes once that is no longer so of any of them.
  // `bySelf`: what the phone sent by itself, beside what is typed here and not saved.
  const [notice, setNotice] = useState<{ readonly text: string; readonly waiting?: readonly OutreachSensitiveTestCode[]; readonly cleared?: true; readonly bySelf?: true } | null>(null)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  // Results kept on this device for this registration (Health ID Outreach's own site only).
  const [kept, setKept] = useState<PendingSensitiveTests | null>(null)
  const keptRef = useRef<PendingSensitiveTests | null>(null)
  // Whether what is kept outlives a reload, and whether it could be read last time.
  const [lasting, setLasting] = useState(true)
  const [unread, setUnread] = useState(false)
  // Kept results changed here though this phone couldn't write the change: what it still has isn't what was recorded last.
  const [behind, setBehind] = useState<ReadonlySet<string>>(new Set())
  // Every test kept here while this page was open: drawn still once sent, where which tests are switched on isn't known.
  const [met, setMet] = useState<readonly string[]>([])
  // Results the phone sent since Health ID last answered here what it holds: shown until it does.
  const [justSent, setJustSent] = useState<readonly OutreachSensitiveTestInput[]>([])
  const sentCount = useRef(0)
  // Tests a save was refused for because they are switched off here (409): drawn as typed, never sent again from this page.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  // Those of them said to be typed and not saved: from then on nothing here stops the page being left, once it has asked.
  const offSaid = useRef<ReadonlySet<string>>(new Set())
  const noResultSaid = useRef<ReadonlySet<string>>(new Set())
  // Results the phone sent while this page was open, with who tested, counselled and agreed as typed here: still corrected from here.
  const sentHere = useRef<ReadonlyMap<string, { readonly row: OutreachSensitiveTestInput; readonly from: OutreachSensitiveTestInput | null }>>(new Map())
  // Typed here, refused because the campaign has ended, and kept by this page alone (the hospital EHR's site): shown to copy.
  const [asidePage, setAsidePage] = useState<readonly OutreachSensitiveTestInput[]>([])
  const [askedRemove, setAskedRemove] = useState(false)
  // Gone from this phone, and not known yet what became of them: past their 14 days, by another page, or only added to a result.
  const unsaid = useRef<Went | undefined>(undefined)
  // Those that only added to a result, with what they were typed on, until what Health ID holds says whether that was saved.
  const added = useRef<readonly { readonly row: OutreachSensitiveTestInput; readonly on: OutreachSensitiveTestInput | null }[]>([])
  const [unheard, setUnheard] = useState(false)
  // Results this device put, or may have put, at Health ID while this page was open: never taken for someone else's.
  const ours = useRef<readonly OutreachSensitiveTestInput[]>([])
  // What Health ID last said it holds, so an answer from before it is never shown over it.
  const known = useRef<OutreachSensitiveTests | null>(null)
  // Where a save is held while it is sent when none is kept on this device: this page's memory.
  const pageStore = useRef<SensitiveStore | null>(null)
  // Whether this section itself is changing what is kept: only the page's queue is listened to, and what it did meanwhile
  // (`missed`) is looked at once this section is done.
  const own = useRef(0)
  /** Whether anything typed here, or held by this page only, is still to save. */
  const typedNow = useRef(false)
  const missed = useRef(false)
  const recheck = useRef<() => void>(() => undefined)
  const done = useCallback((gone = false) => {
    own.current -= 1
    if (own.current > 0 || !missed.current) return
    missed.current = false
    if (!gone) recheck.current()
  }, [])
  // How often what is typed here was given up while this page was open (HealthChecks.tsx).
  const givenUp = useRef(0)
  /**
   * What this page's saves put on this phone, and how each is taken off again, only as that save wrote it: given up, only
   * what the phone had no result of before it; to be deleted (`all`), all of it. The one on its way has no time yet, and
   * is taken off as soon as it is given up: it is sent no more, and opened again, this person never shows it as kept.
   */
  const written = useRef<{ at?: number; readonly off: (all: boolean) => Promise<unknown> }[]>([])
  useEffect(() => onGiveUpWork(since => {
    givenUp.current += 1
    const all = since !== undefined
    const off = written.current.filter(({ at }) => at === undefined || (all && at >= since)).reverse()
    if (all) written.current = written.current.filter(one => !off.includes(one))
    return Promise.all(off.map(one => one.off(all)))
  }), [])
  const focus = useFocusById()
  const id = (field: string) => `outreach-sensitive-${subject}-${field}`
  const headingId = id('heading')
  const errorId = id('error')
  const person: SensitivePerson = { ageYears, sex }
  const saved = read.kind === 'ready' ? read.saved : null
  const rows = savedRows(saved)
  // Which tests are switched on isn't known with no signal after a reload: those kept here are drawn, to be checked.
  const offered = (read.kind === 'ready' ? read.offered : undefined) ?? tests ?? met
  // A result typed for a test switched off meanwhile stays on screen, to copy: it is never sent from here.
  const shown = SENSITIVE_TEST_CODES.filter(code => (offered.includes(code) || Boolean(draft.tests[code]?.form.result)) && (code !== 'pregnancy' || pregnancyTestOffered(person)))
  const offHere = (code: OutreachSensitiveTestCode) => off.has(code) || !offered.includes(code)

  /** What is on screen for a test with nothing typed: this phone's own copy, else what it just sent, else Health ID's. */
  const heldOf = (code: OutreachSensitiveTestCode): OutreachSensitiveTestInput | undefined => justSent.find(row => row.test === code) ?? heldRow(saved, code)
  /** Its saved result, where that stays as it is now that the campaign has ended. */
  const lockedTo = (code: OutreachSensitiveTestCode) => { const row = savedLocked ? heldOf(code) : undefined; return row && staysOnceEnded(row) ? row : undefined }
  // Kept here, and never to go over the result saved, since the campaign has ended (Health ID said so, or another result is
  // there and nobody here may change it): what is saved is on screen, and these beside it, to tell the organiser.
  const readHere = read.kind === 'ready' && !read.offline && Boolean(onCase)
  const beaten = kept && readHere ? clashingTests(saved, kept) : []
  const asideRows = (kept?.tests ?? []).filter(({ test }) => {
    const why = stopOf(kept, test)
    return why && why !== 'clash' ? why.refusal === CAMPAIGN_ENDED_REFUSED : (why === 'clash' || beaten.includes(test)) && lockedTo(test) !== undefined
  })
  const aside = (code: string) => asideRows.some(({ test }) => test === code)
  const copyOf = (code: OutreachSensitiveTestCode) => (aside(code) ? undefined : kept?.tests.find(row => row.test === code))
  const settledForm = (code: OutreachSensitiveTestCode) => testFormOf(copyOf(code) ?? heldOf(code))
  const settledShared = sharedOf(kept && asideRows.length ? { ...kept, tests: kept.tests.filter(({ test }) => !aside(test)) } : kept)
  const shared: Shared = { ...settledShared, ...draft.shared }
  const form: SensitiveForm = {
    ...shared, tests: Object.fromEntries(SENSITIVE_TEST_CODES.map(code => [code, draft.tests[code]?.form ?? settledForm(code)])) as Record<OutreachSensitiveTestCode, TestForm>,
  }

  // Kept on this device and drawn here: those someone else recorded otherwise (the phone's sending says so, or what was
  // just read does), those Health ID refused, and those not sent whose test is switched off here, so not drawn: said, to copy.
  const clashHere = shown.filter(code => !behind.has(code) && !aside(code) && (stopOf(kept, code) === 'clash' || beaten.includes(code)))
  // Changed here, but the phone sent it as it was before.
  const earlierSent = shown.filter(code => { const typed = draft.tests[code]; return behind.has(code) && typed && !copyOf(code) && !sameTestForm(typed.form, settledForm(code)) })
  const refusedHere = shown.flatMap(code => { const why = aside(code) ? { refusal: CAMPAIGN_ENDED_REFUSED } : stopOf(kept, code); return why && why !== 'clash' && !clashHere.includes(code) ? [{ code, refusal: why.refusal }] : [] })
  const waitingHere = kept ? toSend(kept).filter(({ test }) => !clashHere.includes(test) && !aside(test)).map(({ test }) => test) : []
  const notSentOff = (kept?.tests ?? []).filter(({ test }) => SENSITIVE_TEST_CODES.includes(test) && !shown.includes(test) && stopOf(kept, test) !== undefined)

  /** What this phone keeps for them now: as last seen while its storage can't be read, never taken for sent or removed. */
  const keptNow = useCallback(async (): Promise<PendingSensitiveTests | null> => {
    if (!keeps || !accountId || !targetKey) return null
    const where = JSON.parse(targetKey) as SensitiveTarget
    const [entry, store] = await Promise.all([sensitiveKeptFor(accountId, facilityId, where), outreachSensitiveStore()])
    setUnread(entry === 'unreadable')
    setLasting(store.durable)
    return entry === 'unreadable' ? stillKept(keptRef.current, accountId, facilityId, where) : entry
  }, [keeps, accountId, facilityId, targetKey])

  /** What is kept here now. What has gone from it was sent by the phone (or taken off by another page): this volunteer's own. */
  const holdKept = useCallback((entry: PendingSensitiveTests | null) => {
    const before = keptRef.current
    const gone = before ? goneFrom(before, entry) : []
    if (before && gone.length) {
      const only = (test: string) => Boolean(before.nameOnly?.some(code => code === test))
      // Another result of its own, sent since a name was added to the one before it: nothing of someone else's.
      added.current = [...added.current.filter(({ row }) => !gone.some(({ test, result }) => test === row.test && result !== row.result)),
        ...gone.filter(({ test }) => only(test)).map(row => ({ row, on: before.base?.[row.test] ?? null }))]
      ours.current = [...ours.current, ...gone]
      sentHere.current = new Map([...sentHere.current, ...gone.map(row => [row.test, { row, from: before.base?.[row.test] ?? null }] as const)])
      sentCount.current += 1
      // Said to wait for signal until now: sent, whatever becomes of the read after it. One put back, or only added to, is said once that is read.
      setNotice(current => (!current?.waiting?.some(code => gone.some(({ test }) => test === code)) ? current
        : entry || gone.some(({ test }) => before.undo?.includes(test) || only(test)) ? null : { text: SENSITIVE_SENT, bySelf: true }))
      const results = gone.filter(({ test }) => !only(test))
      setJustSent(current => [...current.filter(row => !results.some(({ test }) => test === row.test)), ...results])
      // Typed over a copy the phone has sent now: that copy is what this corrects, or puts back.
      setDraft(current => (gone.some(({ test }) => current.tests[test]) ? { ...current, tests: { ...current.tests, ...Object.fromEntries(gone.flatMap(row => {
        const typed = current.tests[row.test]
        return typed && typed.seen === undefined ? [[row.test, { ...typed, seen: row, from: before.base?.[row.test] ?? null }]] : []
      })) } } : current))
    }
    const codes = (entry?.tests ?? []).map(({ test }) => test as string)
    setMet(current => (codes.every(code => current.includes(code)) ? current : [...new Set([...current, ...codes])]))
    keptRef.current = entry
    setKept(entry)
  }, [])
  /** The same, changed by this section itself: nothing has gone but what it took off. */
  const holdOwn = (entry: PendingSensitiveTests | null) => { keptRef.current = entry; setKept(entry) }

  /** Puts who tested, counselled or agreed back in its box, where it couldn't be added: never beside a result typed since. */
  const nameBack = useCallback((rows: readonly { readonly row: OutreachSensitiveTestInput; readonly on: OutreachSensitiveTestInput | null }[]) => {
    const said = Object.assign({}, ...rows.map(({ row, on }) => typedShared(row, on)).reverse()) as Partial<Shared>
    const fields = (Object.keys(said) as SharedField[]).filter(field => said[field])
    if (fields.length) setDraft(current => {
      const free = Object.keys(current.tests).length ? [] : fields.filter(field => !current.edited.has(field))
      const all = (of: (field: SharedField) => string) => Object.fromEntries(free.map(field => [field, of(field)])) as Partial<Shared>
      return free.length ? { ...current, shared: { ...current.shared, ...all(field => said[field]!) }, edited: new Set([...current.edited, ...free]), was: { ...current.was, ...all(() => '') }, back: new Set([...(current.back ?? []), ...free]) } : current
    })
  }, [])

  /** Shows what Health ID answered, unless it is from before what it said last. `since`: what the phone had sent when it was asked. */
  const showRead = useCallback((saved: OutreachSensitiveTests | null, offers: { readonly sensitiveTests?: unknown } | undefined, offline: false | 'connection' | 'unavailable' = false,
    since = sentCount.current) => {
    const offered = Array.isArray(offers?.sensitiveTests) ? offers.sensitiveTests.filter((code): code is string => typeof code === 'string') : undefined
    const older = !offline && versionOf(saved) < versionOf(known.current)
    if (!offline && !older) { known.current = saved; if (since === sentCount.current) setJustSent([]) }
    if (!offline) setDraft(current => onHeld(current, known.current))
    // Switched on again: recorded here as any other.
    if (offered) setOff(current => (offered.some(code => current.has(code)) ? new Set([...current].filter(code => !offered.includes(code))) : current))
    setRead(current => ({ kind: 'ready', saved: older ? known.current : saved, offered: offered ?? (current.kind === 'ready' ? current.offered : undefined),
      ...(offline ? { offline: true as const, offlineWhy: offline } : {}) }))
  }, [])

  // `again`: read again by itself after a send, with results on screen: they stay when it can't be read, never blanked.
  // `went`: what the phone's queue took off meanwhile, said once it is read what became of it.
  const load = useCallback(async (signal?: AbortSignal, again = false, went?: Went) => {
    const where: SensitiveTarget | null = targetKey ? JSON.parse(targetKey) as SensitiveTarget : null
    const entry = await keptNow()
    if (signal?.aborted) return
    // A registration still on this device: Health ID holds nothing for it yet.
    if (!where || !('caseId' in where)) {
      holdKept(entry)
      showRead(null, undefined)
      if (went?.unsure.length) setNotice({ text: SENSITIVE_EXPIRED, cleared: true })
      return
    }
    own.current += 1
    let onScreen = again
    try {
      let sent = went ?? unsaid.current
      if (sent && sent.unsure.length + sent.named.length > 0) unsaid.current = sent
      // Kept here, and there may be signal: sent first, so what is read is what Health ID holds now.
      const send = async (entry: PendingSensitiveTests) => {
        const outcome = await sendSensitiveNow(entry.entryId)
        const left = await keptNow()
        if (signal?.aborted) return
        if (outcome.kind === 'sent') sent = wentFrom(entry, left)
        holdKept(left)
      }
      holdKept(entry)
      if (entry?.state === 'waiting') await send(entry)
      for (let freed = false; !signal?.aborted; freed = true) {
        const since = sentCount.current
        const answer = await staffApi.outreachSensitiveTests(facilityId, where.caseId, signal)
        if (signal?.aborted) return
        // Saved, or sent by the phone, while this was on its way: what is kept is looked up again, not taken from before it.
        const now = await keptNow()
        if (signal?.aborted) return
        holdKept(now)
        const held = answer?.sensitiveTests ?? null
        showRead(held, answer?.offers, false, since)
        onScreen = true
        // Stopped because its test was switched off, and it is on again: sent now, once.
        const offers: readonly unknown[] = Array.isArray(answer?.offers?.sensitiveTests) ? answer.offers.sensitiveTests : []
        const free = freed || !now ? [] : now.tests.map(({ test }) => test).filter(test => {
          const why = stopOf(now, test)
          return why && why !== 'clash' && why.refusal === SENSITIVE_TEST_OFF && offers.includes(test)
        })
        if (now && free.length && accountId) {
          await changeSensitive(await outreachSensitiveStore(), { accountId, facilityId, target: where, tests: [], base: null, baseVersion: 'unknown', again: new Set(free) })
          await send(now)
          continue
        }
        unsaid.current = undefined
        setUnheard(false)
        const only = added.current
        added.current = []
        const passed = otherwise(only.map(({ row }) => row), held)
        if (sent && lostFrom(sent, held)) { setNotice({ text: SENSITIVE_EXPIRED, cleared: true }); return }
        const text = [sent && !now ? wentText({ ...sent, count: sent.count + sent.unsure.length }, held) : '', passed.length ? namesPassedText(labelsOf(passed)) : ''].filter(Boolean).join(' ')
        if (text) setNotice({ text, bySelf: true })
        if (passed.length) nameBack(only.filter(({ row }) => passed.includes(row.test)))
        return
      }
    } catch (caught) {
      if (signal?.aborted) return
      if (added.current.length) setUnheard(true)
      const refused = isHidApiError(caught) && caught.status === 403
      const notServed = isHidApiError(caught) && caught.status === 404 && ROUTE_NOT_SERVED.has(caught.code)
      // Something typed is on screen: it stays, to be saved or asked about, whatever this read came to.
      const stays = onScreen && (typedNow.current || !(refused || notServed))
      if (stays) { const now = await keptNow(); if (!signal?.aborted) holdKept(now) }
      else if (notServed) setRead({ kind: 'hidden' })
      // With no signal on Health ID Outreach's own site: results can still be saved, on this phone.
      else if (keeps && (noSignal(caught) || healthIdUnavailable(caught))) showRead(null, undefined, healthIdUnavailable(caught) ? 'unavailable' : 'connection')
      else {
        const text = refusalText(caught)
        setRead({ kind: 'failed', text: text === SENSITIVE_FAILED ? SENSITIVE_NOT_LOADED : text === SENSITIVE_NOT_ALLOWED ? SENSITIVE_NOT_OPENED : text })
      }
    } finally {
      done(signal?.aborted)
    }
  }, [facilityId, targetKey, keeps, accountId, showRead, holdKept, keptNow, nameBack, done])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // Kept results the page's queue sent, or stopped, meanwhile: said, and read again once any is gone. What was typed stays.
  useEffect(() => {
    if (!keeps || !accountId || !targetKey) return undefined
    let open = true
    const look = async () => {
      if (own.current > 0) { missed.current = true; return }
      if (!keptRef.current) return
      const entry = await keptNow()
      if (!open) return
      if (own.current > 0) { missed.current = true; return }
      const before = keptRef.current
      if (!before) return
      holdKept(entry)
      // One of them no longer waits: they are never still all said to be sent by themselves.
      setNotice(current => (current?.waiting && (!entry || current.waiting.some(code => !toSend(entry).some(({ test }) => test === code))) ? null : current))
      const cleared = clearedFrom(before, entry).length > 0
      if (cleared) setNotice({ text: SENSITIVE_EXPIRED, cleared: true })
      const went = wentFrom(before, entry)
      if (went.count + went.unsure.length === 0) return
      // One put back may have been left as someone else has it now, and one past its 14 days cleared: said once that is read.
      const later = went.unsure.length > 0 || (went.undone.length + went.named.length > 0 && !entry && !cleared)
      if (!later && !entry && !cleared) setNotice({ text: SENSITIVE_SENT, bySelf: true })
      void load(undefined, true, later ? went : undefined)
    }
    recheck.current = () => { void look() }
    const stop = onSensitiveChange(() => { void look() })
    return () => { open = false; recheck.current = () => undefined; stop() }
  }, [keeps, accountId, targetKey, load, holdKept, keptNow])

  // Opened with no signal, or it went before what became of a name was read, and it comes back: read then, with what was typed as it is.
  const offlineRead = read.kind === 'ready' && read.offline === true && Boolean(onCase)
  useEffect(() => {
    if (!offlineRead && !unheard) return undefined
    const online = () => { void load(undefined, true) }
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [offlineRead, unheard, load])

  const typedAside = [...asideRows, ...asidePage]
  // A pregnancy test not taken counts for what a syphilis result asks for, as one on the form does.
  const pregnancies = [form.tests.pregnancy.result, ...typedAside.filter(({ test }) => test === 'pregnancy').map(({ result }) => result)]
  const pregnant = pregnancies.includes('positive')
  const about = { ...person, pregnant, pregnancyResult: pregnant || pregnancies.includes('negative') }
  // Typed and not saved yet: leaving, signing out and closing the page ask first (HealthChecks.tsx leaveHealthChecks).
  // So are results only this page has: nothing is left of them once it is closed.
  const pageOnly = (keeps && !lasting && kept !== null) || asidePage.length > 0
  // A result put back as it was still counts while another one, sent from this page with no answer, may be on record: only
  // Save puts that right. A copy on the phone counts by itself.
  const typedHere = SENSITIVE_TEST_CODES.filter(code => {
    const typed = draft.tests[code]
    return typed !== undefined && (!sameTestForm(typed.form, settledForm(code))
      || (!copyOf(code) && Boolean(typed.unanswered?.some(row => !sameTestForm(typed.form, testFormOf(row))))))
  })
  // A guardian's name counts while its box is there.
  const unsaved = pageOnly || read.kind === 'ready' && ([...draft.edited].some(field => shared[field] !== settledShared[field] && (field !== 'guardianName' || shared.consentMethod === 'guardian')) || typedHere.length > 0)
  useEffect(() => { typedNow.current = unsaved }, [unsaved])
  useEffect(() => {
    unsavedSensitiveTests.current = unsaved
    onUnsaved?.(unsaved)
    if (!unsaved) return undefined
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => { window.removeEventListener('beforeunload', warn); unsavedSensitiveTests.current = false; onUnsaved?.(false) }
  }, [unsaved, onUnsaved])

  const keptNowAs: ResultsKept = !kept ? 'none' : clashHere.length > 0 || kept.tests.some(({ test }) => stopOf(kept, test)) ? 'stuck' : 'waiting'
  useEffect(() => { onKept?.(keptNowAs) }, [keptNowAs, onKept])

  // Refused while this page was away, or by the phone's own sending: the page around is told the campaign has ended.
  const saidEnded = asideRows.some(({ test }) => stopOf(kept, test) !== 'clash')
  const tellEnded = useRef(onEnded)
  useEffect(() => { tellEnded.current = onEnded })
  useEffect(() => { if (saidEnded) tellEnded.current?.() }, [saidEnded])

  // Each test is a closed row, one open at a time, apart from the health checks' own.
  const row = useOpenRow()
  // The tests chosen or changed here since the page was opened.
  const touched = useRef(new Set<OutreachSensitiveTestCode>())
  const openRow = (field: string) => { const code = SENSITIVE_TEST_CODES.find(test => field.startsWith(`${test}-`)); if (code) row.open(code) }
  useEffect(() => {
    if (!handleRef) return undefined
    handleRef.current = {
      save: async (during, later) => (typedHere.length + draft.edited.size === 0 ? 'ask' : save(during, later)),
      refusedHere: () => asidePage.length > 0,
      kept: async () => {
        const entry = await keptNow()
        return !entry ? 'none' : entry.tests.some(({ test }) => stopOf(entry, test)) ? 'stuck' : 'waiting'
      },
      toActOn: recorded => {
        const now = !recorded ? [] : shown.flatMap(code => {
          const { result, repeatedAfterInvalid } = form.tests[code]
          // A pregnancy test chosen now changes what a syphilis result from before asks for.
          return touched.current.has(code) || (code === 'syphilis' && touched.current.has('pregnancy')) ? [{ test: code, result, repeatedAfterInvalid }] : []
        })
        // One line for a test whose result here and the one not taken ask for the same.
        const all = [...now, ...typedAside].filter(({ result }) => TO_ACT_ON.has(result))
          .map(({ test, result, repeatedAfterInvalid }) => {
            const lines = sensitiveHints(test, result, repeatedAfterInvalid === true, about)
            return { title: SENSITIVE_TESTS[test].label, lines, ...(lines.some(line => TODAY.has(line)) ? { refer: true as const } : {}) }
          })
        return all.filter(({ title, lines }, index) => all.findIndex(other => other.title === title && other.lines.join() === lines.join()) === index)
      },
    }
    return () => { handleRef.current = null }
  })
  const typedWhileSaving = useTypedWhileSaving(!canWrite || busy || lockedByPage, names => {
    if (names.length) setProblems(previous => ({ errors: { ...previous.errors, ...Object.fromEntries(names.map(name => [name, TYPE_AGAIN])) }, alert: names.at(-1) as SensitiveField, seq: previous.seq + 1 }))
  })

  if (read.kind === 'hidden' || !target) return null
  // Every test switched off here: nothing to draw, but for a result kept on this device that wasn't sent.
  if (shown.length === 0 && notSentOff.length === 0) return null

  function clearError(field: SensitiveField) {
    setNotice(null)
    setProblems(previous => {
      if (!previous.errors[field]) return previous
      const errors = { ...previous.errors }
      delete errors[field]
      return { errors, seq: previous.seq }
    })
  }
  function updateShared<K extends SharedField>(field: K, value: Shared[K]) {
    onTyped?.()
    const beside = PAIRED.has(field) ? { consentMethod: shared.consentMethod, guardianName: shared.guardianName } : {}
    setDraft(current => ({ ...current, shared: { ...beside, ...current.shared, [field]: value }, edited: new Set([...current.edited, field]),
      was: { ...beside, [field]: shared[field], ...current.was }, ...(current.back ? { back: new Set([...current.back].filter(other => other !== field && !(PAIRED.has(field) && PAIRED.has(other)))) } : {}) }))
    clearError(field)
  }
  /** The result a name, tick or referral of this phone's has just gone on, while it is still the one on screen: another is someone else's. */
  function addedTo(code: OutreachSensitiveTestCode) {
    return added.current.find(({ row }) => row.test === code && row.result === heldRow(saved, code)?.result)?.row
  }
  function updateTest<K extends keyof TestForm>(code: OutreachSensitiveTestCode, field: K, value: TestForm[K]) {
    touched.current.add(code)
    onTyped?.()
    const before = settledForm(code)
    const row = heldRow(saved, code)
    // Its own copy on screen, or nothing read: what that was typed on is kept with it, or isn't known.
    // Sent by the phone just now, and not read since: this corrects that one, or puts it back, as one typed before it went.
    const sent = !copyOf(code) && (justSent.some(({ test }) => test === code) || addedTo(code)) ? sentHere.current.get(code) : undefined
    const seen = sent ? sent.row : copyOf(code) || read.kind !== 'ready' || read.offline ? undefined : row ? sensitiveInputOf(row) : null
    const on = copyOf(code) ?? heldOf(code) ?? null
    setDraft(current => ({
      ...current, shared: { ...settledShared, ...current.shared },
      tests: { ...current.tests, [code]: { ...(current.tests[code] ?? { seen, on, ...(sent ? { from: sent.from } : {}) }), form: { ...(current.tests[code]?.form ?? before), [field]: value } } },
    }))
    clearError(`${code}-${field}`)
  }

  async function showTheirs() {
    if (!onCase || !target) return
    setBusy(true)
    const during = saveBegins()
    setFormError('')
    setNotice(null)
    own.current += 1
    let freed = false
    try {
      const answer = await staffApi.outreachSensitiveTests(facilityId, onCase)
      const held = answer?.sensitiveTests ?? null
      setConflict(false)
      const store = keeps ? await outreachSensitiveStore() : pageStore.current
      // Kept results someone else's beat: what they hold is shown, and this device's copy goes (entered again if it
      // differs). Any other kept result stays, and is still sent by itself; so does one not drawn here (its test is
      // switched off): nobody has seen it beside theirs.
      const entry = await keptNow()
      const beaten = new Set<string>(entry ? clashingTests(held, entry) : [])
      // Typed here, and recorded by someone else since: theirs is shown in its place. Anything else typed stays.
      const typedOver = (code: OutreachSensitiveTestCode) => {
        const typed = draft.tests[code]
        const now = heldRow(held, code)
        return Boolean(typed && now) && !(typed?.seen && sameTestResult(now, typed.seen)) && !ours.current.some(row => row.test === code && sameTestResult(now, row))
      }
      const theirs = shown.filter(code => beaten.has(code) || (!copyOf(code) && typedOver(code)))
      const removed = store && theirs.length ? await removeSensitiveTests(store, accountId ?? '', facilityId, target, new Set(theirs)) : entry
      let left = removed === 'unreadable' ? entry : removed
      // This phone couldn't take its copy off just now: that copy is still what is on screen, not theirs.
      if (left?.tests.some(row => theirs.includes(row.test))) throw new Error('still on this phone')
      // Said to be someone else's, though nobody holds another result: it waits again.
      const free = shown.filter(code => stopOf(left, code) === 'clash')
      if (store && left && free.length) {
        left = (await changeSensitive(store, { accountId: accountId ?? '', facilityId, target, tests: [], base: null, baseVersion: 'unknown', again: new Set(free) })).entry
        freed = true
      }
      holdOwn(keeps ? left : null)
      showRead(held, answer?.offers)
      // What the page put back in its box goes with the next new result; so does what was typed since, where theirs beat a kept one.
      setDraft(current => settled(current, new Set(theirs), theirs.some(code => current.tests[code]), [...(current.back ?? [])]))
      setNotice({ text: shownNowText(labelsOf(theirs)) })
      row.open(...theirs)
      if (!goneOn(during)) focus([...theirs.map(code => id(`${code}-result`)), errorId])
    } catch (caught) {
      setFormError(noSignal(caught) ? SENSITIVE_THEIRS_NEEDS_SIGNAL : isHidApiError(caught) && caught.status === 403 ? refusalText(caught) : SENSITIVE_THEIRS_NOT_SHOWN)
      if (!goneOn(during)) focus(errorId)
    } finally {
      setBusy(false)
      saveEnds(during)
      done()
    }
    if (freed) void load(undefined, true)
  }

  /**
   * Results typed here before (`but` those in this save) that showed a name or an agreement corrected since: those kept
   * here, and those the phone sent while this page was open. Another's never. `first`: one that said nothing takes a first
   * answer too, with no result typed for it to go with.
   */
  function renamed(but: Codes, first: boolean): { readonly rows: OutreachSensitiveTestInput[]; readonly used: ReadonlySet<SharedField> } {
    const edited = new Set([...draft.edited].filter(field => !draft.back?.has(field) && (first || Boolean(draft.was[field]))))
    const used = new Set<SharedField>()
    const rows = shown.filter(code => !but.has(code) && !offHere(code) && (aside(code) || stopOf(kept, code) !== 'clash')).flatMap(code => {
      const [copy, held] = [copyOf(code), heldOf(code)]
      const row = copy ?? held
      const sent = sentHere.current.get(code)
      // The names go with the result they were typed for: another one there now is someone else's.
      const has = copy ? typedShared(copy, kept?.base?.[code]) : sent && sent.row.result === held?.result ? saidThere(typedShared(sent.row, sent.from ?? undefined), held) : undefined
      // Sent just now, and not read since: someone else's name may be on it, so only one that was shown is put right.
      const unknown = !copy && justSent.some(({ test }) => test === code)
      const stays = lockedTo(code)
      const mine = has ? new Set([...correcting(edited, draft.was, has)].filter(field => (!unknown || Boolean(draft.was[field])) && !(stays && saidAlready(stays, field)))) : null
      if (!row || !mine?.size) return []
      const next = checkSensitiveTests([{ code, typed: testFormOf(row), copy, held }], shared, person, { edited: mine })
      if (sameTestResult(next.tests[0], row)) return []
      for (const field of next.used) used.add(field)
      return next.tests
    })
    return { rows, used }
  }

  /** What this save changes: the results typed, those put back, and with nothing typed, what is kept here and wasn't sent. */
  function changesHere() {
    const drawn = shown.filter(code => !offHere(code))
    const mayBeThere = (code: OutreachSensitiveTestCode) => Boolean(copyOf(code)) || (!aside(code) && ours.current.some(row => row.test === code))
    const back: { test: OutreachSensitiveTestCode; to: OutreachSensitiveTestInput | null }[] = []
    const results: TypedResult[] = []
    // Touched, and as it was: nothing to save.
    const same: OutreachSensitiveTestCode[] = []
    for (const code of drawn) {
      const typed = draft.tests[code]
      if (!typed) continue
      const [copy, row] = [copyOf(code), heldRow(saved, code)]
      // As Health ID held it when it was typed (its own copy here says what that was), or holds it now: but for one someone
      // else recorded since, which is this result with their names, not this one put back.
      const seen = typed.from === undefined ? typed.seen ?? kept?.base?.[code] : typed.seen
      const arrived = row && seen?.result !== row.result && !ours.current.some(mine => mine.test === code && sameTestResult(row, mine))
      const before = [arrived ? undefined : row, seen, typed.from].find(one => one && sameTestForm(typed.form, testFormOf(one)))
      if (copy && sameTestForm(typed.form, testFormOf(copy))) same.push(code)
      else if (before) { if (mayBeThere(code)) back.push({ test: code, to: sensitiveInputOf(before) }); else same.push(code) }
      else if (typed.form.result) results.push(typedResult(code, typed, copy))
      else if (mayBeThere(code)) back.push({ test: code, to: null })
    }
    // A new result, one for a test switched off here too: what is entered for who tested, counselled or agreed is that one's.
    const isNew = ({ typed, copy, held }: TypedResult) => typed.result !== copy?.result && !held
    const anyNew = results.some(isNew) || shown.some(code => { const typed = draft.tests[code]; return offHere(code) && typed?.form.result && isNew(typedResult(code, typed, copyOf(code))) })
    const { tests, errors, used } = checkSensitiveTests(results, shared, person, { edited: draft.edited, anyNew })
    const names = anyNew ? { rows: [], used: NO_FIELDS } : renamed(new Set([...tests, ...back].map(({ test }) => test)), tests.length === 0)
    const again = tests.length || back.length || names.rows.length ? [] : drawn.filter(code => { const why = stopOf(kept, code); return why && why !== 'clash' && !aside(code) })
    const entered = [...draft.edited].filter(field => shared[field])
    // A tick, a referral or a name on the result Health ID was shown to hold (or on such a follow-up kept here): no result of its own.
    const addedTo = results.filter(({ code, typed }) => draft.tests[code]?.on?.result === typed.result)
    const alone = ({ code, copy }: TypedResult) => copy !== undefined && kept?.base?.[code]?.result !== copy.result
    const followUp = new Set<string>(addedTo.filter(one => !alone(one)).map(({ code }) => code))
    // The same on a result kept here that Health ID was never shown to hold: this volunteer's own, chosen in an earlier save.
    const earlier = new Set<string>(addedTo.filter(alone).map(({ code }) => code))
    // On a result Health ID was shown to hold: one this phone alone had, or put right after a send with no answer, is this volunteer's own.
    const adds = new Set<string>(results.filter(({ code, typed, copy }) => followUp.has(code) && (copy || draft.tests[code]?.seen?.result === typed.result) && !draft.tests[code]?.unanswered?.some(row => row.result !== typed.result)).map(({ code }) => code))
    const went: ReadonlySet<SharedField> = new Set([...used, ...names.used])
    return { tests: [...tests, ...names.rows], went, nameOnly: new Set<string>(names.rows.map(({ test }) => test)), followUp, earlier, adds, errors, back, same, again, unused: entered.length > 0 && !entered.some(field => went.has(field)) }
  }
  /** One result as typed, with what it is a follow-up of: the very result on screen when it was first touched, and no other. */
  function typedResult(code: OutreachSensitiveTestCode, { form, on, seen, from }: Typed, copy: OutreachSensitiveTestInput | undefined): TypedResult {
    const now = heldOf(code)
    // Once the campaign has ended, a saved referral can be put right, never emptied.
    const stays = lockedTo(code)
    const typed = stays?.referredTo && stays.result === form.result && !squeeze(form.referredTo) ? { ...form, referredTo: stays.referredTo } : form
    const held = on?.result !== typed.result ? undefined : now?.result === typed.result ? now : on
    const has = copy?.result === typed.result ? typedShared(copy, kept?.base?.[code]) : held ? sharedIn(held) : undefined
    // An answer goes on what was touched, but one that corrects another result kept here only where it showed.
    const mine = has && correcting(draft.edited, draft.was, has)
    return { code, typed, ...(copy ? { copy } : {}), ...(held ? { held } : {}),
      ...(mine ? { edited: new Set([...draft.edited].filter(field => !draft.back?.has(field) && (!draft.was[field] || mine.has(field)) && !(stays && stays.result === typed.result && saidAlready(stays, field)))) } : {}),
      ...(copy ? { own: { ...NO_NAMES, ...typedShared(copy, kept?.base?.[code]) } } : from !== undefined && seen ? { own: { ...NO_NAMES, ...typedShared(seen, from) }, sent: seen } : {}) }
  }

  /** Save, with the section's own button. */
  async function saveHere() {
    if (busy || lockedByPage) return
    const during = saveBegins()
    try {
      await save(during)
    } finally {
      saveEnds(during)
    }
  }

  async function save(during: Meanwhile, later = false): Promise<SensitiveSaid> {
    if (busy || read.kind !== 'ready' || !canWrite || !target) return 'stay'
    setFormError('')
    setNotice(null)
    setConflict(false)
    const changes = changesHere()
    const { nameOnly, followUp, earlier, adds, errors, same, again, unused, went: used } = changes
    // Beside a result kept here that the campaign's end keeps off the record: sent from this page alone, so that one stays on
    // the phone to be read. Any other that this phone keeps too waits for the next save.
    const alone = [...changes.tests, ...changes.back].some(({ test }) => aside(test))
    const putOff = alone ? [...changes.tests, ...changes.back].map(({ test }) => test).filter(test => copyOf(test)) : []
    const [body, back] = [changes.tests.filter(({ test }) => !putOff.includes(test)), changes.back.filter(({ test }) => !putOff.includes(test))]
    const first = fieldOrder(shown).find(field => errors[field])
    if (first) {
      const here = document.activeElement?.id === id(first)
      setProblems(previous => ({ errors, alert: here ? first : undefined, seq: previous.seq + 1 }))
      for (const field of Object.keys(errors)) openRow(field)
      if (!here && !goneOn(during)) focus(id(first))
      return 'stay'
    }
    setProblems(previous => (Object.keys(previous.errors).length ? { errors: {}, seq: previous.seq } : previous))
    // Typed for a test switched off here: said once, and never sent.
    const offTyped = typedHere.filter(code => offHere(code) && draft.tests[code]?.form.result)
    const offNew = offTyped.filter(code => !offSaid.current.has(code))
    offSaid.current = new Set([...offSaid.current, ...offTyped])
    // Counselling ticked for a test with no result chosen: nothing of it can be saved, so it isn't passed as saved with the rest. Said once, as above.
    const noResult = typedHere.filter(code => !draft.tests[code]?.form.result && !same.includes(code) && !back.some(({ test }) => test === code))
    const noResultNew = noResult.some(code => !noResultSaid.current.has(code))
    noResultSaid.current = new Set(noResult)
    // Only what can't be saved is typed, and it was said before: the way on asks, whatever became of a result kept here already.
    const saidBefore = body.length + back.length === 0 && offTyped.length + noResult.length > 0 && !offNew.length && !noResultNew
    if (body.length === 0 && back.length === 0 && again.length === 0 && waitingHere.length === 0) {
      setDraft(current => settled(current, new Set(same), false))
      // Kept results someone else's beat are said under the form already.
      if (clashHere.length === 0) {
        const refused = shown.filter(code => offHere(code) && draft.tests[code]?.form.result)
        setFormError(refused.length ? testOffText(...labelsOf(refused)) : !rows.length || noResult.length ? SENSITIVE_NOTHING : unused ? SENSITIVE_NAMES_ALONE : SENSITIVE_UNCHANGED)
      }
      if (!goneOn(during)) focus(errorId)
      return saidBefore ? 'off' : 'stay'
    }
    setBusy(true)
    own.current += 1
    const asSent = givenUp.current
    let came: SensitiveSaid = 'stay'
    let reread = false
    let undone: Went | undefined
    try {
      // Sent by the phone just now, before this page heard: at Health ID, not on this phone.
      const before = keptRef.current
      if (keeps) holdKept(await keptNow())
      const gone = before?.tests.some(row => !keptRef.current?.tests.some(({ test }) => test === row.test)) ?? false
      const concerned = new Set<string>([...body.map(({ test }) => test), ...back.map(({ test }) => test)])
      const seen = body.flatMap(({ test }) => {
        const typed = draft.tests[test]
        if (typed) return typed.seen !== undefined ? [[test, typed.seen] as const] : []
        // Only its names corrected, once the phone has sent it: on what Health ID holds.
        const row = copyOf(test) || justSent.some(one => one.test === test) ? undefined : addedTo(test) ?? heldRow(saved, test)
        return row ? [[test, sensitiveInputOf(row)] as const] : []
      })
      // Typed on the very version Health ID was last read to hold: sent on it at once. Anything else is read and judged first.
      const current = !read.offline && seen.length === body.length && seen.every(([test, row]) => sameTestResult(row, heldRow(saved, test)))
      const change: SensitiveSave = {
        accountId: accountId ?? '', membershipId, facilityId, target, tests: body, nameOnly, followUp, earlier, adds, base: seen.length ? Object.fromEntries(seen) as SensitiveChange['base'] : null,
        copies: Object.fromEntries([...concerned].flatMap(code => { const copy = copyOf(code as OutreachSensitiveTestCode) ?? draft.tests[code as OutreachSensitiveTestCode]?.seen; return copy ? [[code, copy] as const] : [] })),
        baseVersion: current ? saved?.version ?? null : 'unknown', back, again: new Set(again), own: ours.current.filter(row => concerned.has(row.test)), ours: ours.current,
        // Health ID wasn't available when this was opened: asked again. With no signal, the phone sends it once there is.
        send: !later && Boolean(onCase) && (!read.offline || read.offlineWhy === 'unavailable'), givenUp: () => asSent !== givenUp.current, known: read.offline ? undefined : saved,
      }
      const page = pageStore.current ??= memorySensitiveStore()
      let store = keeps && !alone ? await outreachSensitiveStore() : page
      const said = [...body, ...back].map(({ test }) => test)
      const onWrite = (where: SensitiveStore): SensitiveChange['onWrite'] => (entry, before) => {
        written.current.push({ off: async all => {
          const mine = said.filter(test => all || !before?.tests.some(row => row.test === test))
          return mine.length ? removeSensitiveTests(where, accountId ?? '', facilityId, target, new Set(mine), entry) : undefined
        } })
      }
      // This phone can't keep it just now (its storage is full, say): held by this page alone, and sent all the same.
      let stuck: readonly OutreachSensitiveTestCode[] = []
      let old: readonly OutreachSensitiveTestCode[] = []
      const here = () => {
        // What the phone still has of these was typed on what it says, and hasn't gone.
        const on = Object.entries(keptRef.current?.base ?? {}).filter(([code]) => old.some(test => test === code))
        return saveSensitive(page, { ...change, onWrite: onWrite(page), base: on.length ? { ...change.base, ...Object.fromEntries(on) } : change.base,
          copies: Object.fromEntries(Object.entries(change.copies ?? {}).filter(([code]) => !old.some(test => test === code))),
          back: back.filter(({ test }) => !stuck.includes(test)), here: true })
      }
      // Nothing was changed or sent where it couldn't be written: tried once more, as a phone's storage can fail for a moment.
      const phone = store
      const result = store === page ? await here() : await saveSensitive(phone, { ...change, onWrite: onWrite(phone) }).catch(() => saveSensitive(phone, { ...change, onWrite: onWrite(phone) })).catch(() => {
        store = page
        // What was to come off this phone, or to be changed on it, is still on it as it was.
        const there = (test: OutreachSensitiveTestCode) => Boolean(keptRef.current?.tests.some(row => row.test === test))
        stuck = back.map(({ test }) => test).filter(there)
        old = body.map(({ test }) => test).filter(there)
        return here()
      })
      for (const one of written.current) one.at ??= Date.now()
      // Given up while it was on its way: what isn't at Health ID was taken off, and is still typed here.
      if (asSent !== givenUp.current && (result.outcome.kind === 'waiting' || result.outcome.kind === 'none') && body.some(typed => !result.kept?.tests.some(row => row.test === typed.test && sameTestResult(row, typed)))) {
        setFormError(SENSITIVE_FAILED)
        return 'stay'
      }
      setBehind(new Set(old))
      // Sent by the phone while this save waited for its turn: at Health ID, though nothing has been read since.
      const tookBack = new Set<string>([...result.taken, ...result.recalled.map(({ test }) => test)])
      const waited = keptRef.current && { ...keptRef.current, tests: keptRef.current.tests.filter(({ test }) => !tookBack.has(test)) }
      // A name saved before this, and not added now: back in its box.
      const names = result.passed.filter(test => !body.some(row => row.test === test)).flatMap(test => keptRef.current?.tests.filter(row => row.test === test) ?? [])
        .map(row => ({ row, on: keptRef.current?.base?.[row.test] ?? null }))
      const went = waited && store !== page && result.held === undefined ? wentFrom(waited, result.kept) : { count: 0, undone: [], named: [], unsure: [] }
      if (went.count) { holdOwn(waited); holdKept(result.kept) }
      const allSent = went.count > 0 && !went.undone.length && !went.named.length && result.outcome.kind === 'none'
      came = sayResult(during, result, change, same, used, store === page ? null : store, old, [
        allSent ? SENSITIVE_SENT : '', stuck.length ? notTakenOffText(labelsOf(stuck)) : '', old.length ? notReplacedText(labelsOf(old)) : '', unused ? SENSITIVE_NAMES_NOT_USED : '',
        offNew.length ? testOffText(...labelsOf(offNew)) : '', putOff.length + noResult.length ? notSavedYetText(labelsOf([...putOff, ...noResult])) : ''])
      if ((came === 'saved' || came === 'device' || (saidBefore && came === 'stay')) && offTyped.length + noResult.length) came = 'off'
      nameBack(names)
      if (went.undone.length || went.named.length) undone = went
      reread = ((gone || went.count > 0) && result.held === undefined) || result.refused.some(({ caught }) => endedTest(caught) !== null)
    } catch {
      setFormError(SENSITIVE_FAILED)
      if (!goneOn(during)) focus(errorId)
    } finally {
      setBusy(false)
      done()
    }
    if (reread && !later) void load(undefined, true, undone)
    return came
  }

  /**
   * Says what a save came to, and shows what Health ID and this phone hold now. `phone`: where it is kept; null for this
   * page alone. `used`: who tested, counselled or agreed, where it went with any of these. `old`: those this phone still has as they were before; what was typed for them stays, to be saved again.
   */
  function sayResult(during: Meanwhile, { outcome, refused, over, passed, newer, together, kept: left, held, taken, recalled, own: mine }: SensitiveSaved, { tests: body, back = [], again = new Set() }: SensitiveSave,
    same: readonly OutreachSensitiveTestCode[], used: ReadonlySet<SharedField>, phone: SensitiveStore | null, old: readonly OutreachSensitiveTestCode[], more: readonly string[]): SensitiveSaid {
    const waiting = outcome.kind === 'waiting'
    const stored = !waiting || phone !== null
    const refusedHere = new Set<string>(refused.map(({ test }) => test))
    const fromHere = [...mine, ...ours.current, ...body]
    // Health ID answered: whatever was sent before is settled there. Until then it may still hold any of it.
    const answered = new Set<string>([...(outcome.kind === 'sent' ? [...body.map(({ test }) => test), ...back.map(({ test }) => test).filter(test => !refusedHere.has(test))] : []), ...recalled.filter(({ at }) => at !== 'unknown').map(({ test }) => test)])
    ours.current = [...[...ours.current, ...mine, ...(left ? ownRows(left) : [])].filter(row => !answered.has(row.test)), ...body.filter(({ test }) => old.includes(test))]
    // Said and shown below, or gone with what was saved over them.
    added.current = added.current.filter(({ row }) => !answered.has(row.test))
    if (keeps && phone) holdOwn(left)
    if (held !== undefined) showRead(held, undefined)
    // Someone else's came in with this save: never left in a closed row.
    if (together) row.open(...heldRows(held).filter(theirs => !sameTestResult(theirs, heldRow(saved, theirs.test))
      && !fromHere.some(one => one.test === theirs.test && sameTestResult(one, theirs))).map(({ test }) => test))
    const notAdded = [...passed, ...newer]
    const settledHere = body.filter(({ test }) => stored && !refusedHere.has(test) && !notAdded.includes(test))
    // What couldn't be added goes from the form, where theirs is shown now; a name stays in its box. Who agreed and the
    // guardian's name are one answer: they stay, or have gone, together.
    const agreed = [...PAIRED].filter(field => field === 'consentMethod' || draft.shared.consentMethod === 'guardian')
    const wentOn = (field: SharedField) => used.has(field) && settledHere.some(row => (PAIRED.has(field) ? agreed : [field]).every(one => (row[one] ?? '') === squeeze(draft.shared[one] ?? '')))
    const typed = [...(notAdded.length ? draft.edited : draft.back ?? [])]
    const stay = [...new Set(typed.flatMap(field => (PAIRED.has(field) ? agreed : [field])))].filter(field => draft.shared[field] && !wentOn(field))
    // Refused because the campaign has ended: what is saved is shown in its place, and what was typed beside it (on the phone, or here).
    const ended = refused.filter(({ refusal }) => refusal === CAMPAIGN_ENDED_REFUSED || refusal === CAMPAIGN_ENDED_REFUSED_PAGE).map(({ test }) => test)
    if (ended.length) {
      ours.current = ours.current.filter(row => !ended.includes(row.test))
      if (!phone) setAsidePage(current => [...current.filter(row => !ended.includes(row.test)), ...body.filter(({ test }) => ended.includes(test)).map(row => refusedIn(row, heldRow(held, row.test)))])
      onEnded?.()
    }
    // Sent by this page alone, and no answer: what stays typed remembers it.
    if (waiting && !stored) setDraft(current => ({ ...current, tests: Object.fromEntries(Object.entries(current.tests).map(([code, typed]) => {
      const row = body.find(({ test }) => test === code) ?? back.find(({ test }) => test === code)?.to
      return [code, row && typed ? { ...typed, unanswered: [...(typed.unanswered ?? []), row] } : typed]
    })) }))
    setDraft(current => settled(current, new Set<string>([...same, ...notAdded, ...ended, ...settledHere.map(({ test }) => test).filter(test => !old.includes(test)), ...back.filter(({ test, to }) => !to || (stored && !refusedHere.has(test))).map(({ test }) => test)]), settledHere.length + ended.length > 0, stay, new Set(back.map(({ test }) => test))))

    const at = (where: Recalled) => labelsOf(recalled.filter(one => one.at === where).map(({ test }) => test))
    const removed = keeps ? [...labelsOf(taken), ...at('none'), ...at('theirs')] : []
    const also = [
      removed.length ? keptRemovedText(removed) : '', !keeps && at('none').length ? notSavedText(at('none')) : '', at('own').length ? alreadySentText(at('own')) : '',
      at('theirs').length ? theirsStaysText(at('theirs')) : '', at('unknown').length ? maybeSentText(at('unknown')) : '', passed.length ? namesPassedText(labelsOf(passed)) : '', newer.length ? newerHereText(labelsOf(newer)) : '', ...more,
    ].filter(Boolean).join(' ')
    let said = ''
    if (outcome.kind === 'sent') {
      const keptWent = !passed.length || [...waitingHere, ...again].some(test => !passed.some(code => code === test))
      const mineSent = settledHere.length > 0 || (body.length === 0 && back.filter(({ to }) => to).length === 0 && keptWent) || back.some(({ test, to }) => to && !outcome.left.includes(test) && !refusedHere.has(test))
      said = [mineSent ? together || over.length ? sensitiveSavedOverText(labelsOf(over)) : SENSITIVE_SAVED : '', outcome.left.length ? theirsStaysText(labelsOf(outcome.left)) : ''].filter(Boolean).join(' ')
    } else if (outcome.kind === 'waiting' && phone && settledHere.length + (body.length === 0 ? 1 : 0) > 0) {
      const { why } = outcome
      said = [why === 'crowded' ? SENSITIVE_KEPT_CROWDED : why === 'sending' ? SENSITIVE_WAITING
        : sensitiveKeptText(why !== 'later' ? why : left && 'localCommandId' in left.target ? 'after-registration' : (read.kind === 'ready' && read.offlineWhy) || 'connection', phone.durable),
      over.length ? overKeptText(labelsOf(over)) : ''].filter(Boolean).join(' ')
    }

    // Someone else's is on record against it, as last read: the phone won't send it, and the line under the form says so.
    const beat = waiting && phone && left && !over.length && readHere ? clashingTests(held === undefined ? saved : held, left) : []
    if (body.some(({ test }) => beat.includes(test))) said = ''

    const switchedOff = refused.filter(({ test, caught }) => testSwitchedOff(caught) === test).map(({ test }) => test)
    const others = refused.filter(({ test }) => !switchedOff.includes(test))
    const named = others.map(({ caught }) => incompleteField(caught, shown)).find(Boolean) ?? null
    // On the hospital EHR's site nothing is kept: what didn't go isn't saved, and is named beside any Health ID refused.
    const unsent = waiting && !phone && outcome.why !== 'crowded' ? body.filter(({ test }) => !refusedHere.has(test) && !notAdded.includes(test)).map(({ test }) => test) : null
    const error = [
      switchedOff.length ? testOffText(...labelsOf(switchedOff)) : '',
      ...new Set(others.filter(({ caught }) => !incompleteField(caught, shown)).map(({ refusal, caught }) => refusal ?? refusalText(caught))),
      // Nothing typed here was refused, and what is kept isn't said to be: the answer is said all the same.
      outcome.kind === 'refused' && !refused.length && sensitiveRefusal(outcome.caught) === null ? refusalText(outcome.caught) : '',
      !unsent || !waiting ? '' : refused.length ? (unsent.length ? alsoNotSavedText(labelsOf(unsent), outcome.why !== 'connection') : '')
        : outcome.why === 'connection' ? SENSITIVE_NEEDS_SIGNAL : outcome.why === 'paused' ? SENSITIVE_GROUP_PAUSED : SENSITIVE_FAILED,
    ].filter(Boolean).join(' ')
    // Left out from now on, so it never stops the others being saved; what was typed for it stays on screen to copy.
    for (const code of switchedOff) offSaid.current = new Set([...offSaid.current, code])
    if (switchedOff.length) setOff(current => new Set([...current, ...switchedOff]))
    if (named) {
      // Outreach named what is missing (422 OUTREACH_SENSITIVE_TEST_INCOMPLETE): said on that field, which takes focus.
      const here = document.activeElement?.id === id(named.field)
      setProblems(previous => ({ errors: { [named.field]: named.text }, alert: here ? named.field : undefined, seq: previous.seq + 1 }))
      openRow(named.field)
      if (!here && !goneOn(during)) focus(id(named.field))
    }
    if (waiting && !phone && outcome.why === 'crowded') setConflict(true)
    if (error) setFormError([error, also].filter(Boolean).join(' '))
    const text = [said, error ? '' : also].filter(Boolean).join(' ')
    if (text) setNotice({ text, ...(waiting && phone ? { waiting: left ? toSend(left).map(({ test }) => test) : [] } : {}) })
    if ((error || (!named && !text)) && !goneOn(during)) focus(errorId)
    // Refused for that alone: said beside Save in those words, whatever else is to be read here.
    if (ended.length && ended.length === refused.length && !named) return phone?.durable ? 'ended' : 'ended-page'
    // Anything but the plain answer (someone else's results, one left out, a name not used) is for the volunteer to read first.
    if (error || named || also || refused.length || over.length || notAdded.length || together || beat.length) return 'stay'
    return outcome.kind === 'sent' ? (outcome.left.length ? 'stay' : 'saved') : waiting && phone?.durable && said ? (outcome.why === 'membership' ? 'membership' : 'device') : 'stay'
  }

  const readOnly = !canWrite || busy || lockedByPage
  // Health ID holds this registration, and what it holds couldn't be read.
  const earlierUnknown = read.kind === 'ready' && read.offline === true && Boolean(onCase)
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
    label: string) => checkbox(`${code}-${key}`, form.tests[code][key], checked => updateTest(code, key, checked), label,
    readOnly || offHere(code) || (form.tests[code][key] && lockedTo(code)?.[key] === true))
  const hintsFor = (code: OutreachSensitiveTestCode, result: string, repeated: boolean) => {
    const hints = sensitiveHints(code, result, repeated, about)
    return hints.length ? (
      <div aria-live="polite"><Alert intent={FOLLOW_UP_RESULTS.has(result) || code === 'anti_hav_igm' ? 'warning' : 'info'} live={false}>
        <ul className="m-0 pl-5">{hints.map(hint => <li key={hint}>{hint}</li>)}</ul>
      </Alert></div>
    ) : null
  }

  const testBlock = (code: OutreachSensitiveTestCode) => {
    const test = SENSITIVE_TESTS[code]
    const typed = form.tests[code]
    const resultKey = `${code}-result` as SensitiveField
    const wasSaved = heldOf(code) !== undefined
    const followUp = FOLLOW_UP_RESULTS.has(typed.result)
    const locked = readOnly || offHere(code)
    // Saved, and the campaign has ended: only another result typed before that was known can still be put back.
    const stays = lockedTo(code)
    const heldInvalid = savedLocked && !stays && heldOf(code)?.result === 'invalid'
    const open = row.shown.has(code)
    const hints = typed.result ? hintsFor(code, typed.result, typed.repeatedAfterInvalid) : null
    // Never the result on a closed row: only whether there is one. What the volunteer has to do about it stays in sight, as
    // it does in the health checks.
    const typedNow = typedHere.includes(code)
    const notSent = clashHere.includes(code) || refusedHere.some(one => one.code === code)
    const recorded = typedNow ? SENSITIVE_ROW_TYPED : notSent ? SENSITIVE_ROW_NOT_SENT : typed.result === 'not_done' ? NOT_DONE : copyOf(code) || wasSaved ? SENSITIVE_ROW_RECORDED : earlierUnknown ? SENSITIVE_NOT_SHOWN : SENSITIVE_ROW_NONE
    const toDo = TO_ACT_ON.has(typed.result)
    return (
      <CheckRow key={code} id={id(`${code}-legend`)} title={test.label} summary={recorded} done={typedNow || recorded === SENSITIVE_ROW_RECORDED} open={open}
        onToggle={button => row.toggle(code, button, new Set(SENSITIVE_TEST_CODES.filter(other => Object.keys(problems.errors).some(key => key.startsWith(`${other}-`)))))} needsChecking={(notSent && !typedNow) || Object.keys(problems.errors).some(key => key.startsWith(`${code}-`))}
        foot={<>
          {offHere(code) && draft.tests[code]?.form.result ? <Alert intent="warning" live={false}>{SENSITIVE_OFF_HERE}</Alert> : null}
          {toDo ? hints : null}
        </>}>
        {code === 'hiv' ? tick(code, 'hivPretestCounselled', 'Pre-test counselling given') : null}
        <OutreachField id={id(resultKey)} label="Result" hint={test.hint} {...field(resultKey)}>
          <EhrSelect name={resultKey} value={typed.result} disabled={locked || stays?.result === typed.result} aria-label={`${test.label} result`}
            onChange={event => updateTest(code, 'result', event.target.value as TestForm['result'])} {...control(resultKey, Boolean(test.hint))}>
            {/* A result Health ID holds can't be removed: it can be changed, or made Not done. Said still while it is what was chosen. */}
            {wasSaved && typed.result ? null : <option value="">{earlierUnknown ? SENSITIVE_NOT_SHOWN : 'Not recorded'}</option>}
            {resultChoices(code).filter(({ value }) => !heldInvalid || value !== 'not_done' || typed.result === value).map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </EhrSelect>
        </OutreachField>
        {typed.result === 'invalid' ? tick(code, 'repeatedAfterInvalid', 'Repeated with a new kit, invalid again') : null}
        {toDo ? null : hints}
        {followUp ? <>
          {tick(code, 'resultGivenInPerson', 'Result given to them in person')}
          {tick(code, 'posttestCounselled', 'Post-test counselling given')}
          <OutreachField id={id(`${code}-referredTo`)} label="Referred to" hint="The clinic or service. Kept with this result only." {...field(`${code}-referredTo`)}>
            <EhrInput name={`${code}-referredTo`} value={typed.referredTo} readOnly={locked} maxLength={200} autoComplete="off"
              onBlur={() => { if (stays?.referredTo && !typed.referredTo.trim()) updateTest(code, 'referredTo', stays.referredTo) }}
              onChange={event => updateTest(code, 'referredTo', event.target.value)} {...control(`${code}-referredTo`, true)} />
          </OutreachField>
        </> : null}
      </CheckRow>
    )
  }

  /** A saved result, read only: for a membership that may not write, and for a test no longer offered here. */
  const savedLine = (row: OutreachSensitiveTest) => (
    <li key={row.test} className="flex flex-col gap-1">
      <span><strong>{SENSITIVE_TESTS[row.test].label}:</strong> {resultWords(row.test, row.result)}.{row.testerName ? ` Tested by ${row.testerName}.` : ''}
        {row.counsellorName ? ` ${SENSITIVE_COUNSELLOR_LABEL} ${row.counsellorName}.` : ''}
        {row.referredTo ? ` Referred to ${row.referredTo}.` : ''}</span>
      {hintsFor(row.test, row.result, row.repeatedAfterInvalid === true)}
    </li>
  )

  // Kept results Health ID refused: which, where others kept with them were sent or still wait.
  const refusals = [...new Set(refusedHere.map(({ refusal }) => refusal))]
  const refusedText = refusals.map(refusal => {
    const labels = labelsOf(refusedHere.filter(one => one.refusal === refusal).map(({ code }) => code))
    return refusal === SENSITIVE_TEST_OFF ? testOffText(...labels) : refusedHere.length === kept?.tests.length && refusals.length === 1 ? refusal : keptRefusedText(labels, refusal)
  }).join(' ')

  /** Takes the results refused as the campaign has ended off this phone, once they were written down or told. */
  async function removeAside() {
    if (!askedRemove) { setAskedRemove(true); return }
    setAskedRemove(false)
    setAsidePage([])
    if (!asideRows.length || !target) return
    own.current += 1
    try {
      const left = await removeSensitiveTests(await outreachSensitiveStore(), accountId ?? '', facilityId, target, new Set(asideRows.map(({ test }) => test)))
      if (left !== 'unreadable') holdOwn(left)
      setFormError('')
    } catch {
      setFormError(SENSITIVE_FAILED)
    } finally {
      done()
    }
  }

  let body: ReactNode
  if (read.kind === 'loading') body = <p role="status" className="m-0 text-body text-ink-3">Loading results…</p>
  else if (read.kind === 'failed') {
    body = <div className="flex flex-col items-start gap-3"><ErrorBox message={read.text} />
      <Button onClick={() => { setRead({ kind: 'loading' }); void load() }}>Try again</Button></div>
  } else if (!canWrite) {
    body = rows.length ? <ul className="m-0 flex list-none flex-col gap-3 p-0 text-body text-ink">{rows.map(savedLine)}</ul>
      : <p className="m-0 text-body text-ink-2">No results recorded.</p>
  } else {
    const elsewhere = rows.filter(row => !shown.includes(row.test))
    const minor = underAge(ageYears, SENSITIVE_TEST_CONSENT_AGE)
    // Who tested and counselled: asked wherever an HIV, syphilis, hepatitis B or C test is drawn (an answer, never needed).
    const counselling = shown.some(code => COUNSELLED_TESTS.has(code))
    // Under the age of consent only a parent or legal guardian can agree, so only they are offered.
    const methods = minor ? SENSITIVE_CONSENT_METHODS.filter(option => option.value === 'guardian') : SENSITIVE_CONSENT_METHODS
    body = (
      <form className="flex flex-col gap-4" noValidate aria-labelledby={headingId} style={{ overflowAnchor: 'none' }} onKeyDownCapture={typedWhileSaving} onSubmit={event => { event.preventDefault(); onSave?.(); void saveHere() }}>
        {earlierUnknown ? <Alert intent="info" live={false}>{SENSITIVE_EARLIER_UNKNOWN}</Alert> : null}
        {savedLocked && !keptSaid && rows.length > 0 ? <Alert intent="info" live={false}>{CAMPAIGN_ENDED_READ_ONLY}</Alert> : null}
        {/* No test to do here now: only the results already saved are drawn. */}
        {shown.length === 0 ? null : <>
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
            <option value="">{earlierUnknown ? SENSITIVE_NOT_SHOWN : 'Not recorded'}</option>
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
        <div id={errorId} tabIndex={-1} data-refused className="flex flex-col items-start gap-3 outline-none">
          <ErrorBox message={conflict ? SENSITIVE_CLASH : formError || (clashHere.length === 0 ? refusedText
            // Said of what was read since the phone stopped it: before that, this volunteer's own earlier result is what is known here.
            : readHere && clashHere.every(code => ownRecorded(heldRow(saved, code), membershipId)) ? clashHere.every(code => beaten.includes(code)) ? SENSITIVE_KEPT_CLASH_OWN : SENSITIVE_KEPT_CLASH_UNREAD
            : clashHere.length === kept?.tests.length ? readHere ? SENSITIVE_KEPT_CLASH : SENSITIVE_KEPT_CLASH_UNREAD : keptClashText(labelsOf(clashHere), readHere))} />
          {(conflict || clashHere.length > 0) && onCase ? <Button aria-busy={busy || undefined} onClick={() => { if (!busy) void showTheirs() }}>Show their results</Button> : null}
          {typedAside.length ? <div className="flex w-full flex-col items-start gap-2">
            {asideRows.length ? null : <p className="m-0 text-body text-ink">{CAMPAIGN_ENDED_REFUSED_PAGE}</p>}
            <p className="m-0 text-body font-semibold text-ink">{TYPED_NOT_SAVED}</p>
            <KeptResults rows={typedAside} label={TYPED_NOT_SAVED} />
            {typedAside.filter(({ result }) => TO_ACT_ON.has(result)).map(({ test, result, repeatedAfterInvalid }) => <div key={test} className="w-full">{hintsFor(test, result, repeatedAfterInvalid === true)}</div>)}
            {askedRemove ? <p role="status" className="m-0 text-body text-ink">{REMOVE_TYPED_ASK}</p> : null}
            <Button onClick={() => void removeAside()}>{askedRemove ? 'Yes, remove it' : asideRows.length ? 'Remove from this phone' : 'Remove'}</Button>
          </div> : null}
        </div>
        {shown.length > 0 ? (
          <FormActions sticky={false}>
            <Button type="submit" variant="primary" size="lg" aria-busy={busy || undefined} aria-disabled={busy || undefined}>
              {busy ? 'Saving…' : 'Save results'}</Button>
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
        <div role="status">{notice ? <Alert intent={notice.waiting || notice.cleared ? 'warning' : 'success'} live={false}
          title={notice.bySelf && typedHere.length ? `${notice.text} ${notSavedYetText(labelsOf(typedHere))}` : notice.text}>{null}</Alert> : null}
          {!notice?.waiting && waitingHere.some(code => !behind.has(code)) ? <Alert intent={lasting ? 'info' : 'warning'} live={false} title={lasting ? SENSITIVE_WAITING : SENSITIVE_KEPT_PAGE}>{null}</Alert> : null}</div>
        {earlierSent.length > 0 ? <Alert intent="warning" live={false}>{earlierSentText(labelsOf(earlierSent))}</Alert> : null}
        {unread ? <Alert intent="warning" live={false}>{SENSITIVE_UNREADABLE}</Alert> : null}
        {notSentOff.length > 0 ? <Alert intent="warning" live={false}>{notSentOff.map(test => keptOffText(test.test, test.result)).join(' ')}</Alert> : null}
        {body}
      </div>
    </Card>
  )
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MutableRefObject, type ReactNode } from 'react'
import { isHidApiError, isStoppedRequest } from '@hid/http'
import { sameLagosDay } from '@hid/ui/display'
import { EhrInput, EhrSelect, EhrTextarea } from '@hid/ui/ehr'
import { HeartPulse, Plus, Trash2 } from 'lucide-react'
import { FormActions } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, cx } from '../../../kasuwa/ui'
import { staffApi, type OutreachCampaign, type OutreachScreening, type OutreachScreeningInput } from '../../../staff/api'
import { useStaff } from '../../../staff/App'
import { useFocusById } from '../../../staff/focus'
import { OUTREACH_ACCESS_ENDED } from '../../../staff/outreachAccess'
import { useDeptAccess } from '../parts/access'
import { DeptPage } from '../parts/DeptPage'
import { errorText } from '../parts/errors'
import { dateText } from '../parts/format'
import { CheckRow, NOT_DONE, SAME_AS_LAST, useOpenRow } from './CheckRow'
import { checksSaved, forgetCarriedChecks, savedPerson, takeCarriedChecks, type LeftAs, type SavedPerson } from './nextPerson'
import { controlProps, ErrorBox, OutreachField, type FieldErrors } from './outreachParts'
import { AtFoot, personAbout, PersonPage } from './PersonPage'
import {
  bmiOf, BLOOD_GROUPS, bothChanged, checkScreening, CHOLESTEROL_UNITS, FIELD_LABELS, knownOffers, METER_LIMITS, offersOf, sameInput, screeningFindings, SENSITIVE_NOT_HERE, URINE_DIPSTICK, type ScreeningOffers, GLUCOSE_TIMINGS, HEARING, MALARIA, skippedFields, withRowKeys, withUnfinishedLeftOut, implausibleBmi, FIELD_ORDER, fieldNamedIn, MEDICINES_LIMIT, medicineRow, mergeMedicines, NOTHING_RECORDED, sameField, sameForm, screeningForm,
  CHECKS_BADGE, changedGroups, groupOfField, groupSummary, medicineText, type ChecksGroup, formFromKept, formOfInput, keptForm, mergeOnto, outOfRangeText, readingsOf, screeningInputOf, SCREENING_INCOMPLETE, SCREENING_INVALID, SCREENING_NOT_FOUND, SCREENING_OUT_OF_RANGE, SCREENING_REDACTED,
  CAMPAIGN_ENDED_CODE, CAMPAIGN_ENDED_READ_ONLY, CAMPAIGN_ENDED_REFUSED, CAMPAIGN_ENDED_REFUSED_PAGE, addedToOutcome, allowedOnForm, formOnceEnded, lockedOnceEnded, notHeldOf, OUTCOME_ADD_HINT, OUTCOME_MAX, readingsNotSaved, TYPED_NOT_SAVED, unfinishedOf, withAddedOutcome, savedAsShown,
  type MedicineRow, type ScreeningField, type NotTaken, type ScreeningForm,
} from './screening'
import {
  checksKeptDurably, checksTargetKey, claimChecks, healthChecksEntry, healthChecksKeptFor, healthIdUnavailable, keepHealthChecks, moveHealthChecks, onSendingChange, outreachChecksStore,
  goesOnceEnded, leaveOnlyTold, medicinesClashOnceEnded, refusedAsEnded, removeHealthChecksFor, undoHealthChecks, saveWhatIsAllowed, sendHealthChecksNow, sendingChecksHere, checksSentHere, sessionWaitOf, type HealthChecksTarget, type PendingHealthChecks, type PendingRegistration, type SessionWait, type WaitReason, waitsForSignIn,
} from './offlineQueue'
import { caseMadeFor } from './sentRegistrations'
import { checksClashText } from './outreachGroup'
import { FINDING_TEXT, type CheckFinding } from './clinicalLines'
import { giveUpWork, onForgetOutreachTab, onGiveUpWork, readTab, unsavedHealthChecks, unsavedSensitiveTests, writeTab } from './tabMemory'
import { campaignHasEnded, knownEndedCampaign, noteCampaignEnded, noteScreeningOffers, noteServerTimes, outreachServed } from './outreachServed'
import { SensitiveTests, SENSITIVE_NOT_SHOWN, SENSITIVE_SAVED, SENSITIVE_TEST_CODES, useSensitiveKept, type ResultsKept, type SensitiveHandle } from './SensitiveTests'
import { sensitiveKeptFor, stopOf } from './sensitiveQueue'
import { focusFree, goneOn, inAnotherField, saveBegins, saveEnds, TYPE_AGAIN, useTypedWhileSaving, type Meanwhile } from './typedWhileSaving'
import { offlineShellSite } from '../../../productHostname'

/*
 * "Health checks" on a registration (outreach-api 0118, proposed): vital signs, blood sugar, a malaria rapid test,
 * hearing, the consultation, medicines given and a referral, saved as one screening. An Outreach without the route
 * answers 404 NOT_FOUND or API_ROUTE_NOT_FOUND, and the section is not shown. What is typed and not saved yet is kept for
 * this tab (sessionStorage, tabMemory.ts), so a reload brings it back on top of the checks as last saved; it goes once
 * saved, when the tab closes, or on sign-out. Never in localStorage.
 *
 * At an outreach group, and at a hospital's outreach team (`keepOffline`, set wherever the Outreach page runs the device's
 * queue), health checks work with no signal (owner, 14 Dec 2026: "outreach. suppose to work 100% offline"): a save that can't reach Health ID, or that Health ID can't take just now (a server fault, 408 or
 * 429, as registrations wait for), is kept on this device (offlineQueue.ts) and sent when it can be, with the same key,
 * so it is saved once. Opened with no signal, the section shows the checks last loaded on this
 * device (this page's memory only, never storage), or, with none, an empty form whose save is checked against Health ID
 * before it is sent. Checks can be recorded for a registration still waiting on this device too (`pending`): they are sent
 * straight after it. Health checks someone else saved first are never sent over: they are shown to check, then saved.
 * Without `keepOffline` the section is online-only: a save that can't reach Health ID is said plainly, and everything
 * typed stays on the page to save again with signal.
 */

/** The 404 codes that mean Outreach does not serve the route yet (not that the registration is missing). */
const ROUTE_NOT_SERVED: ReadonlySet<string> = new Set(['NOT_FOUND', 'API_ROUTE_NOT_FOUND'])

/** The save never reached Health ID: no network, or no answer in time. */
function noSignal(error: unknown): boolean {
  if (!isHidApiError(error)) return error instanceof TypeError
  return error.code === 'NETWORK_ERROR' || error.code === 'REQUEST_TIMEOUT' || (error.status === 0 && error.code !== 'REQUEST_CANCELLED')
}

/** Whether the sign-in ran out before a save was answered: refused for it, or stopped with the session as another request was. */
function signInOver(error: unknown): boolean {
  return waitsForSignIn(error) || isStoppedRequest(error)
}

export const SCREENING_SAVED = 'Health checks saved.'
/** "blood sugar", "blood sugar and pulse", "blood sugar, pulse and weight". */
function listed(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}
/**
 * How many parts a save left out, in words (phone round 2, M4). "Parts", not "checks": the clinician, outcome or advice,
 * medicines given and referral can be left out too, and they are not checks.
 */
function leftOutCount(count: number): string {
  return count === 1 ? '1 part was left out' : `${count} parts were left out`
}
const FINISH_OR_EMPTY = 'Finish what is marked in red, or empty it, then save again.'
/**
 * What a save that left unfinished parts out says (owner, 14 Nov 2026: the volunteer can always continue), with how many
 * (phone round 2, M4: said beside Save, and focus goes to the first one left out).
 */
export function savedExceptText(parts: readonly string[]): string {
  return `Health checks saved, except ${listed(parts)}. ${leftOutCount(parts.length)}. ${FINISH_OR_EMPTY}`
}
/** The same, for health checks kept on this device: said after what keeping them says. */
export function keptExceptText(parts: readonly string[]): string {
  return `${leftOutCount(parts.length)}: ${listed(parts)}. ${FINISH_OR_EMPTY}`
}
/** Beside Save on a phone while there is typing not saved yet (phone round 2, M6). */
export const UNSAVED_CHANGES = 'Unsaved changes'
const PART_WORDS: Readonly<Record<string, string>> = {
  bpSystolic: 'blood pressure', bpDiastolic: 'blood pressure', glucoseValue: 'blood sugar', glucoseUnit: 'blood sugar', glucoseTiming: 'blood sugar',
  pulseBpm: 'pulse', respiratoryRate: 'breathing rate', spo2Percent: 'oxygen level', haemoglobinGDl: 'haemoglobin', pcvPercent: 'PCV',
  urineProtein: 'urine protein', urineGlucose: 'urine glucose', cholesterolValue: 'cholesterol', cholesterolUnit: 'cholesterol',
  cholesterolMeterLimit: 'cholesterol', haemoglobinMeterLimit: 'haemoglobin', glucoseMeterLimit: 'blood sugar',
  temperatureC: 'temperature', weightKg: 'weight', heightCm: 'height', mainComplaint: 'main complaint',
  seenByClinician: 'clinician', clinicianName: 'clinician', outcome: 'outcome or advice', medicinesGiven: 'medicines given',
  referred: 'referral', referredTo: 'referral', bloodGroup: 'blood group', hearingLeft: 'left ear', hearingRight: 'right ear',
  malariaRdt: 'malaria test',
}
/** The parts a save left out, in words, each once. */
function partsOf(left: readonly string[]): string[] {
  return [...new Set(left.map(part => PART_WORDS[part] ?? part))]
}

/** How many times a save is put on top of someone else's and sent again, before it is left for the volunteer to check. */
const REBASE_ROUNDS = 2
export const SCREENING_RELOADED = 'Someone else saved checks for this person while you were typing. Press Show their checks: your typing stays.'
/**
 * Someone else saved this person's checks while these were typed (owner, 17 Dec 2026: several people save the same
 * registration, at once or in turn, and none may lose a save): their checks were read again and only what this volunteer
 * changed was saved on top. `both`: the checks they changed too, to something else, where this volunteer's were kept.
 */
export function savedOverText(both: readonly string[]): string {
  const said = 'Someone else saved health checks for this person too. Your changes are saved on top of theirs.'
  return both.length ? `${said} You both changed ${both.join(', ')}: yours replaced theirs.` : said
}
export const SCREENING_RELOAD_OFFLINE = 'No signal: their checks couldn’t be loaded. Your typing is still here. Press Show their checks again when you have signal.'
export const SCREENING_MERGED = 'Their checks are shown, with your changes put back in. Nothing is saved yet: check them, then press Save health checks.'
/** Health checks without `keepOffline` (online only), with no signal. */
export const SCREENING_OFFLINE = 'No signal, so we can’t tell if the health checks were saved. Your typing is still here while this page stays open. Write the readings on paper before you move on. Press Save again when you have signal. Nothing is saved twice.'
export const SCREENING_NO_SIGNAL = 'Health checks can’t be opened without signal. Write the readings on paper and add them here when you have signal.'
/** With `keepOffline` (an outreach group, or a hospital's outreach team), a save with no signal: kept on this device. */
export const SCREENING_QUEUED = 'No signal. These health checks are saved on this device and are sent when you have signal. Nothing is saved twice.'
/** The same, in a browser that can't keep them after a reload. */
export const SCREENING_QUEUED_PAGE = 'No signal. These health checks are saved on this page only: this browser can’t keep them after a reload. Stay on this page until they are sent.'
/** With `keepOffline`, a save Health ID couldn't take just now (a server fault, too many requests): kept on this device. */
export const SCREENING_QUEUED_UNAVAILABLE = 'Health ID isn’t available right now. These health checks are saved on this device and are sent automatically. Nothing is saved twice.'
/** The same, in a browser that can't keep them after a reload. */
export const SCREENING_QUEUED_UNAVAILABLE_PAGE = 'Health ID isn’t available right now. These health checks are saved on this page only: this browser can’t keep them after a reload. Stay on this page until they are sent.'
/** The sign-in had run out: kept as with no signal, for the same account once it is signed in again. */
export const SCREENING_QUEUED_SESSION = 'These health checks are saved on this device. Press Save health checks again to send them, or sign in again if you are asked to. Nothing is saved twice.'
/** The same, in a browser that can't keep them once the page is gone. */
export const SCREENING_QUEUED_SESSION_PAGE = 'Your sign-in has ended, and this browser can’t keep these health checks. Write them on paper before you sign in again.'
/** The same, where their access to the group has ended. */
export const SCREENING_QUEUED_MEMBERSHIP_PAGE = 'Your access to this group has ended, and this browser can’t keep these health checks. Write them on paper now and give the paper to your organiser.'
/** A save while a sender had what is kept here for longer than the page waits. */
export const SCREENING_BUSY = 'These health checks are being sent just now. Your typing is still here. Wait a moment, then press Save health checks again.'
/** What is kept on this device could not be read just now: nothing is said about it until it can be. */
export const CHECKS_UNREADABLE = 'The health checks saved on this device can’t be read just now. They are still saved there. Open this page again in a moment.'
/** What was kept on this device went, not by a send this page saw: sent from another tab, or removed. */
export const CHECKS_GONE = 'These health checks are no longer saved on this device. They were sent from another tab, or removed from this device.'
/** Health checks for a registration still waiting on this device. */
export function queuedAfterText(name: string): string {
  return `Saved on this device. They are sent after ${name}’s registration, when you have signal.`
}
/** Opened with no signal (or with Health ID unavailable just now), showing the checks this page last read. */
export function lastLoadedText(time: string, why: WaitReason = 'connection'): string {
  return why === 'unavailable'
    ? `Health ID isn’t available right now. These are the health checks last loaded on this device, at ${time}. Anything you save is kept on this device and sent automatically.`
    : `No signal. These are the health checks last loaded on this device, at ${time}. Anything you save is kept on this device and sent when you have signal.`
}
export const SCREENING_EARLIER_UNKNOWN = 'No signal, so earlier health checks for this person can’t be shown. Record today’s checks: they are kept on this device and sent when you have signal. Earlier checks show here once you have signal.'
export const SCREENING_EARLIER_UNAVAILABLE = 'Health ID isn’t available right now, so earlier health checks for this person can’t be shown. Record today’s checks: they are kept on this device and sent automatically. Earlier checks show here once Health ID is back.'
export { checksClashText }
/** The same, with no signal to read theirs. */
export const CLASH_NEEDS_SIGNAL = 'Checking them needs signal. Your typing stays on this device.'
export const SCREENING_KEEP_FAILED = 'These health checks couldn’t be saved on this device. Your typing is still here. Press Save health checks again.'
export { SCREENING_REDACTED, SCREENING_NOT_FOUND, SCREENING_INCOMPLETE, SCREENING_INVALID }
export const SCREENING_CLASH = 'This save clashed with an earlier one. Check the health checks, then press Save again.'
export const SCREENING_FAILED = 'The health checks could not be saved. Please retry.'
export const SCREENING_NOT_LOADED = 'Health checks could not be loaded.'
export const SCREENING_TAKEN_OFF = 'What was saved on this device for them was taken off. It won’t be sent.'
export const SCREENING_CLEAR_HOW = 'To remove these checks, write why in Outcome or advice (for example, entered on the wrong person), then save.'
export const GLUCOSE_HINT = 'Like 5.6 mmol/L or 101 mg/dL. Choose the unit shown on the meter. If it shows HI or LO, leave the reading empty, write HI or LO in Outcome or advice and tell a clinician.'
export const MALARIA_HINT = 'If the test was invalid (no control line), do it again with a new test. If you can’t, choose Not done.'
/** Where Outreach takes the meter's LO or HI for blood sugar (0170): choose it instead of writing it in Outcome or advice. */
export const GLUCOSE_METER_HINT = 'Like 5.6 mmol/L or 101 mg/dL. Choose the unit shown on the meter. If it shows LO or HI, leave the reading empty and choose LO or HI below.'
/*
 * The two prompts (clinicalLines.ts; the clinical lead's review, 17 Dec 2026): FLAG, a clinician should see the person
 * before they leave; REFER TODAY, a same-day referral. Each lists the checks that prompt it, in fixed words.
 */
export const SEE_CLINICIAN = 'This reading is outside the usual range. Make sure a clinician sees this person before they leave.'
export const REFER_TODAY = 'Refer today. Make sure a clinician sees this person now and arrange a same-day referral.'
export const BREATHING_HINT = 'Breaths a minute, counted for a full 60 seconds, whole numbers.'
export const SPO2_HINT = 'At rest, on room air, warm finger, no nail polish. Pulse oximeters can read high on darker skin: 94 or 95 % in someone breathless counts as low.'
export const CHOLESTEROL_HINT = 'Total cholesterol, no fasting needed. Like 5.2 mmol/L or 200 mg/dL. Choose the unit shown on the meter.'
export const BLOOD_COUNT_HINT = 'Record the one that was measured. Never work one out from the other.'
export const METER_LIMIT_HINT = 'Only when the meter showed LO or HI instead of a number.'
export const CHECK_WEIGHT_HEIGHT = 'Check weight and height: they give a BMI no one has.'
/** Above Save, while what the last person had is still on this person's form as it came (owner, 29 Dec 2026). */
export const ALSO_SAVED = 'Also saved for this person:'
/** After a carried medicine whose dose did not come (nextPerson.ts: from adult to adult only). */
export const DOSE_LEFT_EMPTY = '(dose left empty)'
/** Enter in a box, or "Next person" at the top, while they are on the form: only a button beside them saves them. */
export const CHECK_CARRIED = 'Check what came from the last person. If this person has the same, press Save or Save and next person. If not, press Remove.'
/** Said before the next person, where something kept on this device can't be sent as it is. */
export const NOT_ALL_SENT = 'Not everything recorded for this person is in Health ID.'
export const RESULTS_NOT_SENT = 'Some results saved on this phone can’t be sent as they are. See why under Sensitive tests.'
/** What the words said again before the next person are, to a screen reader. */
export const BEFORE_NEXT = 'Before the next person'
/** The same words after a save where there is no "Next person". */
export const TO_DO_TODAY = 'To do for this person today'
/** Someone else saved this person's checks first: nothing of another person is put on them. */
export const CARRIED_LEFT_OUT = 'What came from the last person was left out, as this person already has health checks. Check them, and add what this person was given.'
/** Beside Save, after a save of the health checks and the test results: what became of the ones the words before it don't tell of. */
export const CHECKS_NOT_SAVED = 'The health checks aren’t saved.'
export const RESULTS_NOT_SAVED = 'The test results aren’t saved. See why under Sensitive tests.'
export const RESULTS_KEPT = 'The test results are saved on this phone, to be sent.'
export const RESULTS_TO_READ = 'Read what is said about the test results under Sensitive tests.'
/** What a save of the test results met: their access to the group has ended, or the campaign has (what was typed on the phone, or on this page only). */
const ENDED_WORDS = { membership: OUTREACH_ACCESS_ENDED, ended: CAMPAIGN_ENDED_REFUSED, 'ended-page': CAMPAIGN_ENDED_REFUSED_PAGE } as const
type AccessOrCampaignEnded = keyof typeof ENDED_WORDS
const endedIn = (outcome: string): outcome is AccessOrCampaignEnded => outcome in ENDED_WORDS
/** On the way out while their health checks are still being read, with typing of theirs kept in this tab. */
export const TYPED_STILL_LOADING = 'What you typed for this person isn’t saved yet. Wait until their health checks have loaded.'
/** Their hour, or the day they were saved on, passed while the page was open. */
export const CARRIED_PAST_TIME = 'What came from the last person was too long ago, so it was taken off. Check this person’s medicines, then save.'
export const SCREENING_KEPT = 'Your health checks that weren’t saved are back. Check them, then save.'

export { CHECKS_BADGE }

/** What the section says, and where: at its top, or beside Save for what a press of Save came to (phone round 2, M4). */
interface Said {
  readonly text: string
  readonly bySave: boolean
  /** The medicines the save held, named after the text where some had come from the last person. */
  readonly medicines?: string
}
const top = (text: string): Said => ({ text, bySave: false })
const bySave = (text: string, medicines = ''): Said => ({ text, bySave: true, ...(medicines ? { medicines } : {}) })

/**
 * Where each prompt (clinicalLines.ts) sits on the form (phone round 2, M5): in the group of the reading that gave it,
 * described to the fields it is about, which get a warning border. A meter's LO or HI is the meter's choice, not the reading.
 */
const PROMPT_PLACE: Readonly<Record<string, {
  readonly group: string
  readonly fields: (form: ScreeningForm, finding: CheckFinding) => readonly ScreeningField[]
}>> = {
  bloodPressure: { group: 'vitals', fields: () => ['bpSystolic', 'bpDiastolic'] },
  pulse: { group: 'vitals', fields: () => ['pulseBpm'] },
  breathing: { group: 'vitals', fields: () => ['respiratoryRate'] },
  oxygen: { group: 'vitals', fields: () => ['spo2Percent'] },
  temperature: { group: 'vitals', fields: () => ['temperatureC'] },
  glucose: { group: 'glucose', fields: form => [form.glucoseMeterLimit ? 'glucoseMeterLimit' : 'glucoseValue'] },
  cholesterol: { group: 'cholesterol', fields: form => [form.cholesterolMeterLimit ? 'cholesterolMeterLimit' : 'cholesterolValue'] },
  haemoglobin: { group: 'blood-count', fields: form => [form.haemoglobinMeterLimit ? 'haemoglobinMeterLimit' : 'haemoglobinGDl'] },
  pcv: { group: 'blood-count', fields: () => ['pcvPercent'] },
  // Possible pre-eclampsia names the blood pressure too: both its boxes are described by it, as by the blood pressure's own.
  urineProtein: { group: 'urine', fields: (_form, finding) => finding.text === FINDING_TEXT.preEclampsia ? ['urineProtein', 'bpSystolic', 'bpDiastolic'] : ['urineProtein'] },
  urineGlucose: { group: 'urine', fields: () => ['urineGlucose'] },
}

/** The groups these errors are in: each opens by itself. */
const groupsIn = (errors: Partial<Record<ScreeningField, string>>) => [...new Set(Object.keys(errors).map(groupOfField))]

/** The order fields are refused in, medicine rows after Outcome or advice: focus goes to the first. */
function firstRefused(errors: Partial<Record<ScreeningField, string>>, medicines: readonly MedicineRow[]): ScreeningField | undefined {
  const order: string[] = [...FIELD_ORDER.slice(0, FIELD_ORDER.indexOf('outcome') + 1),
    ...medicines.flatMap(row => [`medicine-${row.key}-name`, `medicine-${row.key}-dose`]), 'referred', 'referredTo']
  return order.find(field => errors[field as ScreeningField]) as ScreeningField | undefined
}

/** What a reload needs to bring back: the fields changed and not saved, and a save whose answer was lost, with its key. */
interface Draft {
  readonly changes: Partial<ScreeningForm>
  /** The medicines as read when the medicines in `changes` were typed: what was added and removed is worked out from them. */
  readonly baseMedicines?: ReadonlyArray<{ readonly name: string; readonly dose: string }>
  /** What this device kept of them to send: once sent, it is no longer this volunteer's to save again. */
  readonly kept?: OutreachScreeningInput
  /** Kept by this page alone, under this entry id: a reload loses it, so it is taken for sent only where this page saw it sent. */
  readonly keptBy?: string
  readonly unsure: Unsure | null
  readonly attempt: { readonly signature: string; readonly key: string } | null
  /** The fields added since 0118 that were offered as these were typed (offersKnown). */
  readonly fields?: ScreeningOffers
}

/** A save whose answer never arrived: it may have been stored. */
interface Unsure { readonly input: OutreachScreeningInput; readonly version: number | undefined; readonly key?: string }

/** The fields of `form` that differ from `base`. */
function changesFrom(form: ScreeningForm, base: ScreeningForm): Partial<ScreeningForm> {
  const changes: Record<string, unknown> = {}
  for (const key of Object.keys(form) as (keyof ScreeningForm)[]) {
    if (!sameField(key, form[key], base[key])) changes[key] = form[key]
  }
  return changes as Partial<ScreeningForm>
}

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'failed'; readonly text: string }
  /** `offline`: not read just now (no signal, or a registration still on this device): a save is kept on this device. */
  | { readonly kind: 'ready'; readonly screening: OutreachScreening | null; readonly offline?: true }

/** What Outreach offered with a read: the health check fields added since 0118, and the sensitive tests switched on. */
interface Offered {
  readonly fields: ScreeningOffers
  /** Undefined when it isn't known: nothing read since the page was opened. */
  readonly sensitiveTests: readonly string[] | undefined
}
/** What an Outreach answer offers, of what this page knows; none when it says nothing (an older Outreach). */
function offeredIn(answer: { readonly screening: OutreachScreening | null; readonly offers?: { readonly fields?: unknown; readonly sensitiveTests?: unknown } } | null | undefined): Offered {
  const fields = knownOffers(Array.isArray(answer?.offers?.fields) ? answer.offers.fields as unknown[] : [])
  // A saved screening carrying a field means Outreach holds it.
  for (const field of offersOf(answer?.screening)) if (!fields.includes(field)) fields.push(field)
  const tests = Array.isArray(answer?.offers?.sensitiveTests) ? answer.offers.sensitiveTests as unknown[] : []
  return { fields: knownOffers(fields), sensitiveTests: SENSITIVE_TEST_CODES.filter(code => tests.includes(code)) }
}

/**
 * What was typed over a saved result and refused, as the campaign has ended: shown read only beside the form, to tell the
 * organiser, never put back in it. `form`: only what was refused, on what was held once the rest was saved (`before`);
 * `page`: held by this page alone, not kept on the phone.
 */
interface Aside {
  readonly form: ScreeningForm
  readonly before: ScreeningForm
  readonly page: boolean
}
const asideOf = ({ form, base }: NotTaken, page: boolean): Aside => ({ form: formFromKept(form), before: formOfInput(base), page })
/** The unfinished parts of what was just typed on `before`, on what is saved now: still there to finish. */
const stillTyped = (saved: ScreeningForm, typed: ScreeningForm, before: ScreeningForm) => formOnceEnded(saved, { ...saved, ...unfinishedOf(typed, saved, before) })
/** It, put on what is saved now. */
const asideOn = (saved: ScreeningForm, { form, before }: Aside): ScreeningForm => mergeOnto(saved, form, before).form
/** What of it is still to tell: not what someone has saved since. */
const asideRows = (saved: ScreeningForm, aside: Aside | null) => (aside ? readingsNotSaved(asideOn(saved, aside), saved) : [])

/** The prompts of `form` that are not among `shown` already, word for word. */
const findingsNotIn = (shown: readonly CheckFinding[], form: ScreeningForm, person: Parameters<typeof screeningFindings>[1]): CheckFinding[] =>
  screeningFindings(form, person).filter(({ text, level }) => !shown.some(other => other.text === text && other.level === level))
/** The reading a prompt is about, as typed on `form`: "200/125 mmHg". A meter's HI or LO as the meter showed it, never as a number. */
function readingOf(form: ScreeningForm, finding: CheckFinding): string {
  const fields = PROMPT_PLACE[finding.check]?.fields(form, finding) ?? []
  const only = Object.fromEntries(fields.map(field => [field, form[field as keyof ScreeningForm]]))
  return readingsOf(keptForm({ ...screeningForm(null), glucoseUnit: form.glucoseUnit, cholesterolUnit: form.cholesterolUnit, ...only })).map(({ value }) => value.replace(/^(HI|LO) \(.*\)$/, '$1')).join(', ')
}
/** Where a saved reading and one typed and not taken both have a prompt, each names its own. */
const eachNamed = (findings: readonly CheckFinding[], others: readonly CheckFinding[], form: ScreeningForm, before: string): CheckFinding[] =>
  findings.map(finding => (others.some(other => other.check === finding.check) ? { ...finding, text: `${before}, ${readingOf(form, finding)}: ${finding.text}` } : finding))
/** Prompts as they are drawn, "Refer today" before "a clinician should see". */
const findingAlerts = (findings: readonly CheckFinding[], idOf: (check: string) => string) =>
  [...findings].sort((a, b) => Number(b.level === 'refer') - Number(a.level === 'refer')).map(finding => (
    <Alert key={finding.check} id={idOf(finding.check)} intent={finding.level === 'refer' ? 'error' : 'warning'} live={false}
      title={finding.level === 'refer' ? REFER_TODAY : SEE_CLINICIAN}>{finding.text}</Alert>
  ))

/** The health checks kept on this device for the registration on screen. */
interface Kept {
  readonly entryId: string
  readonly durable: boolean
  readonly state: PendingHealthChecks['state']
  readonly refusal?: string
  /** Waiting on a registration still on this device. */
  readonly afterRegistration: boolean
}

/*
 * The checks this page last read for each registration, with when: shown when it is opened again with no signal. In
 * this page's memory only, never in storage, and forgotten on sign-out or when another account signs in.
 */
const lastRead = new Map<string, { readonly screening: OutreachScreening | null; readonly readAt: string; readonly offers?: Offered }>()
const readKey = (accountId: string, facilityId: string, caseId: string) => `${accountId}\u0000${facilityId}\u0000${caseId}`
// Counted each time this tab's outreach work is given up: signed out, or left with "Leave anyway?" answered yes. A save still
// waiting then never keeps anything.
let forgotten = 0
/*
 * The sensitive tests Outreach last offered this account at each facility (codes only, never a result): with no signal on
 * Health ID Outreach's own site the section is still drawn, and its results kept on the phone until sent. In this page's
 * memory only, forgotten on sign-out.
 */
const sensitiveOffered = new Map<string, readonly string[]>()
const offeredKey = (accountId: string, facilityId: string) => `${accountId}\u0000${facilityId}`
onForgetOutreachTab(() => { lastRead.clear(); sensitiveOffered.clear(); forgotten += 1 })

/** The sensitive tests Outreach last offered this account at a facility this session (codes only), for "No signal" mode's facts. */
export function sensitiveOfferedFor(accountId: string, facilityId: string): readonly string[] | undefined {
  return sensitiveOffered.get(offeredKey(accountId, facilityId))
}

/** Whether sensitive results saved with no signal are kept on this device: on Health ID Outreach's own site only (the phones). */
export function sensitiveKeptOnThisSite(hostname = typeof window === 'undefined' ? '' : window.location.hostname): boolean {
  return offlineShellSite(hostname) === 'outreach'
}

/**
 * What a save came to, for "Save and next person": saved at Health ID, kept on this device to be sent, or anything the
 * volunteer has to see first (nothing saved, a part left out, someone else's checks), which stays on the person.
 */
export type SaveOutcome = 'saved' | 'device' | 'stay'

/** The way to the next person (owner, 29 Dec 2026), where the page around offers one. */
export interface NextPerson {
  /** Set here: what "Next person" at the top of the page does. */
  readonly ref: MutableRefObject<(() => void) | null>
  /** The page holds its ways out just now (a Health ID being made, a claim code not noted). */
  readonly held: boolean
  /** Something else on the page to see to for them, said once before going on. */
  readonly first?: Hold
  /** Everything typed is saved, or nothing was typed: goes to a new registration, unless the page holds (then it shows what for). */
  readonly go: (left: LeftAs, said?: Pick<SavedPerson, 'medicines' | 'noChecks' | 'campaignEnded'>) => void
}

/** What the volunteer has to do for this person today, said again before the next one: a title, and its lines in full. */
export interface Hold { readonly title: string; readonly lines: readonly string[]; readonly refer?: true }

/** What this phone keeps for them that can't be sent as it is, as words before the next person. */
const notAllSent = (stuck: readonly string[] = []): Hold[] => (stuck.length ? [{ title: NOT_ALL_SENT, lines: stuck }] : [])

/** How long the button that has just become "Next person" takes no tap, so the second of two quick ones is none. */
export const NEXT_TAP_AFTER_MS = 700
/** How long a person's page takes no tap once it opens: one tap too many on "Save registration" lands on the button in its place. */
export const FIRST_TAP_AFTER_MS = 1000
/** Less than `ms` ago; not where the clock was put back since. */
const justNow = (at: number, ms: number) => Date.now() >= at && Date.now() - at < ms

/**
 * Whether this device keeps no health checks for the registration: false where that can't be read, which is never taken for
 * none. (healthChecksKeptFor answers null for both.)
 */
async function nothingKeptFor(accountId: string, facilityId: string, target: HealthChecksTarget): Promise<boolean> {
  try {
    const all = await (await outreachChecksStore()).list()
    return !all.some(entry => entry.accountId === accountId && entry.facilityId === facilityId && checksTargetKey(entry.target) === checksTargetKey(target))
  } catch {
    return false
  }
}

/** What the form started with from the last person, as it came: the main complaint, and the medicines by their rows. */
interface Carried {
  readonly mainComplaint: string
  readonly medicines: readonly MedicineRow[]
  readonly until: number
  /** A save with it was sent and its answer lost: it is this person's to save again now, and asked about before leaving. */
  readonly tried?: true
}
type CarriedLeft = Pick<Carried, 'mainComplaint' | 'medicines'>
/** What of it is still on the form untouched; null for none. */
function untouchedOf(carried: Carried | null, form: ScreeningForm): CarriedLeft | null {
  if (!carried) return null
  const mainComplaint = carried.mainComplaint && form.mainComplaint === carried.mainComplaint ? carried.mainComplaint : ''
  const medicines = carried.medicines.filter(row => form.medicines.some(other => other.key === row.key && sameMedicine(other.name, row.name) && other.dose === row.dose))
  return mainComplaint || medicines.length ? { mainComplaint, medicines } : null
}
/** A space or a capital doesn't make it another medicine. */
const sameMedicine = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase()
/** The medicine's row with `name` typed: another medicine never keeps the dose that came with the one it replaces. */
function renamed(row: MedicineRow, name: string, carried: Carried | null, ownDose: boolean): MedicineRow {
  const came = carried?.medicines.find(other => other.key === row.key)
  if (!came) return { ...row, name }
  // A space, or a letter off and on again, is the same medicine: its dose stays, or comes back, unless it was typed or emptied by hand.
  const same = (one: string) => sameMedicine(one, came.name)
  if (same(row.name) && !same(name) && row.dose === came.dose) return { ...row, name, dose: '' }
  return { ...row, name, dose: !same(row.name) && same(name) && !row.dose && !ownDose ? came.dose : row.dose }
}
/** A save with it was sent, its answer lost. */
const triedNow = (carried: Carried | null): Carried | null => carried && { ...carried, tried: true }
/** The form without it: what this volunteer typed for this person. */
function withoutCarried(form: ScreeningForm, untouched: CarriedLeft | null): ScreeningForm {
  if (!untouched) return form
  const rows = new Set(untouched.medicines.map(row => row.key))
  return { ...form, mainComplaint: untouched.mainComplaint ? '' : form.mainComplaint, medicines: form.medicines.filter(row => !rows.has(row.key)) }
}
/** "Paracetamol, 500 mg twice a day; Vitamin C (dose left empty). Main complaint: headache." Every one, never "and 3 more". */
function carriedText({ mainComplaint, medicines }: CarriedLeft): string {
  return [medicines.map(row => (row.dose.trim() ? medicineText(row) : `${row.name.trim()} ${DOSE_LEFT_EMPTY}`)).join('; '),
    mainComplaint ? `Main complaint: ${mainComplaint}` : ''].filter(Boolean).join('. ')
}
/** The medicines a save held, for what is said after it; '' for none. */
const medicinesIn = (input: OutreachScreeningInput) => (input.medicinesGiven ?? []).map(medicineText).join('; ')
/** What a save says, with the medicines it held. */
export const withMedicines = (text: string, medicines: string | undefined) => (medicines ? `${text} Medicines saved: ${medicines}.` : text)

/** How long a save waits, a second at a time, while another sender has what is kept here, before it says so. */
export const KEEP_WAIT_TRIES = 30

/** Forgets what this page last read (the tests start each case afresh with it). */
export function forgetLastReadChecks(): void {
  lastRead.clear()
}

const GLUCOSE_UNITS = [{ value: 'mmol/L', label: 'mmol/L' }, { value: 'mg/dL', label: 'mg/dL' }] as const
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] as const
const BLOOD_GROUP_CHOICES = BLOOD_GROUPS.map(value => ({ value, label: value }))

/**
 * One group of the form, as a row that opens (CheckRow.tsx), headed for a screen reader and a quick glance. `warnings`: the
 * prompts its readings give (M5), at its foot, said as they come and shown while the row is closed too; the place for them
 * takes no room while there are none. `note`: said under the row beside them.
 */
function Group({ children, warnings, note, ...row }: Omit<Parameters<typeof CheckRow>[0], 'foot'> & { readonly warnings?: ReactNode; readonly note?: ReactNode }) {
  return (
    <CheckRow {...row} foot={<>
      {note}
      {warnings === undefined ? null : <div aria-live="polite" className="flex flex-col gap-3 empty:-mt-3">{warnings}</div>}
    </>}>{children}</CheckRow>
  )
}

// Whether a Health checks section on screen has typing not saved yet: kept in tabMemory.ts, so the sign-out question
// (staff/App.tsx) reads it too, and still exported from here for the case view's Back.
export { unsavedHealthChecks }

/** What has to be put right here, in the health checks or the test results: never a field in red in another form on the page. */
const TO_PUT_RIGHT = ['outreach-screening-', 'outreach-sensitive-'].map(form => `[id^="${form}"][aria-invalid="true"]`)

/** Asks before leaving health checks or sensitive results that aren't saved; true when it is fine to leave. */
export function leaveHealthChecks(checks = unsavedHealthChecks.current, results = unsavedSensitiveTests.current): boolean {
  if (!checks && !results) return true
  const leaving = window.confirm(`You have ${checks && results ? 'health checks and test results' : checks ? 'health checks' : 'results'} that aren’t saved. Leave anyway?`)
  // Theirs to give up, a wrong person's say: a save under way that comes to nothing isn't kept and sent after all.
  if (leaving) void giveUpWork()
  return leaving
}

/** A registration still waiting on this device, whose health checks are recorded before it is sent. */
export interface PendingRegistrationRef {
  readonly localCommandId: string
  readonly temporaryPatientId: string
}

export function HealthChecks({ facilityId, caseId, pending, canWrite, ageYears, sex, onSaved, onServed, accountId, keepOffline = false, personName = '', knownFields,
  knownSensitiveTests, keepSensitive = sensitiveKeptOnThisSite(), campaignId, campaign, next }: {
  readonly facilityId: string
  /** The registration Health ID holds; or `pending`, one still waiting on this device. */
  readonly caseId?: string
  readonly pending?: PendingRegistrationRef
  /** Whether this membership may write registrations (outreach.registration.write); otherwise the checks are read only. */
  readonly canWrite: boolean
  /** The person's age, when known: the weight-and-height check is for adults (a newborn's BMI can be under 10). */
  readonly ageYears?: number
  /** The person's sex as registered: a pregnancy test is offered unless they are registered as male (a sex not known is offered one), at 10 to 55. */
  readonly sex?: string
  /** Told once checks are saved, so the registration is read again (its "Health checks recorded", and the slip's line). */
  readonly onSaved?: () => void
  /** Told whether health checks are served here: with none, nothing of this section shows. */
  readonly onServed?: (served: boolean) => void
  /** The account, where the page has no session to read it from ("No signal" mode). */
  readonly accountId?: string
  /**
   * At an outreach group or a hospital's outreach team (wherever the page runs the device's queue): health checks saved
   * with no signal, or while Health ID is unavailable, are kept on this device and sent when there is signal.
   */
  readonly keepOffline?: boolean
  /** The person's name, kept with checks saved on this device (for the list there, and the sign-out question). */
  readonly personName?: string
  /**
   * The health check fields added since 0118 that Outreach offered, where the page knows them without a read ("No signal"
   * mode's facts); otherwise what this session last read (outreachServed.ts).
   */
  readonly knownFields?: readonly string[]
  /**
   * The sensitive tests Outreach offered this account when last read, where the page has no session ("No signal" mode's
   * facts, kept only on Health ID Outreach's own site and only for an account that could record them).
   */
  readonly knownSensitiveTests?: readonly string[]
  /** Sensitive results saved with no signal are kept on this device (Health ID Outreach's own site; never the hospital EHR's). */
  readonly keepSensitive?: boolean
  /** The campaign the person was registered in: what they had goes to the next one of the same campaign only. */
  readonly campaignId?: string | null
  /** That campaign, where the page knows it: once it has ended, saved results are read only for who may not correct them. */
  readonly campaign?: Pick<OutreachCampaign, 'id' | 'status' | 'endsAt'>
  /** "Next person", for a membership that may register one. */
  readonly next?: NextPerson
}) {
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [form, setForm] = useState<ScreeningForm>(() => screeningForm(null))
  const [problems, setProblems] = useState<FieldErrors<ScreeningField>>({ errors: {}, seq: 0 })
  const [formError, setFormError] = useState('')
  // What the section says: at its top, or beside Save for what a press of Save came to (M4).
  const [said, setSaid] = useState<Said>(() => top(''))
  // Said while the checks are read, it goes with the reading.
  const notice = said.text === TYPED_STILL_LOADING && read.kind !== 'loading' ? '' : said.text
  const noticeText = withMedicines(notice, said.medicines)
  const [busy, setBusy] = useState(false)
  const [redacted, setRedacted] = useState(false)
  // Someone else saved this person's checks since they were read: said with "Show their checks", the typing kept until
  // then. If reading their checks fails, the typing and this state stay, with why.
  const [conflict, setConflict] = useState(false)
  const [reloadError, setReloadError] = useState('')
  // The health checks kept on this device for this registration, and whether a sender has them just now.
  const [kept, setKept] = useState<Kept | null>(null)
  const [sending, setSending] = useState(false)
  // What Outreach offers (0170 on): read with the checks; with no read (no signal, a registration still on this device),
  // what this session last saw (outreachServed.ts, kept for "No signal" mode in offlineStart.ts). An older Outreach offers
  // none, and the fields it does not take are not on the page.
  const [offered, setOffered] = useState<Offered>(() => ({ fields: knownOffers(knownFields ?? outreachServed().screeningFields ?? []), sensitiveTests: [] }))
  const offeredRef = useRef(offered)
  offeredRef.current = offered
  // The latest fields known without a read, for load (which must not change with them).
  const knownFieldsRef = useRef(knownFields)
  knownFieldsRef.current = knownFields
  const knownSensitiveRef = useRef(knownSensitiveTests)
  knownSensitiveRef.current = knownSensitiveTests
  // The save last sent, and its key: the same screening sent again (after a lost answer or no signal) reuses the key; any
  // other save gets a new one. Cleared once saved.
  const attempt = useRef<{ signature: string; key: string } | null>(null)
  /** What was sent before it was put on someone else's save, and what it was typed on (saveOnTheirs). */
  const asTyped = useRef<{ readonly sent: OutreachScreeningInput; readonly version: number | undefined; readonly typed: ScreeningForm; readonly base: ScreeningForm; readonly baseInput: OutreachScreeningInput | null } | null>(null)
  // A save that left unfinished parts out: what was typed in them, put back after the save, with their red notes.
  const leftOut = useRef<{ readonly form: ScreeningForm; readonly left: readonly string[]; readonly errors: Partial<Record<ScreeningField, string>> } | null>(null)
  // A save whose answer never arrived: it may have been stored. Checked against Outreach before the next save.
  const unsure = useRef<Unsure | null>(null)
  // The form as last read or saved: the volunteer's own changes are the fields that differ from it.
  const base = useRef<ScreeningForm>(screeningForm(null))
  // What was read, as a body (null for none, or not known), and its version: what checks kept on this device are typed on.
  const baseInput = useRef<OutreachScreeningInput | null>(null)
  const baseVersion = useRef<number | null | 'unknown'>(null)
  // The form as kept on this device: unchanged since, nothing is left to save here. And the body kept, as it is sent.
  const keptAs = useRef<ScreeningForm | null>(null)
  const keptInput = useRef<OutreachScreeningInput | null>(null)
  // Why the checks were not read just now (no signal, or Health ID unavailable): what a save kept on this device says.
  const offlineWhy = useRef<WaitReason>('connection')
  // Whether the section is still on the page: a save waiting for a sender stops once it is not.
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  // Whether the save under way found the sign-in run out, or their access to the group ended: the page goes by itself then, not by the volunteer's choice.
  const signInRanOut = useRef(false)
  // Health checks kept on this device that someone else's beat, or Health ID refused, opened here: saving takes them off.
  const fromKept = useRef(false)
  // Refused as the campaign has ended: what was typed, beside what is saved; and whether Health ID has said so here.
  const [aside, setAsideNow] = useState<Aside | null>(null)
  const asideRef = useRef<Aside | null>(null)
  const setAside = useCallback((next: Aside | null) => { asideRef.current = next; setAsideNow(next) }, [])
  const [endedHere, setEndedHere] = useState(false)
  const ended = useCallback(() => { noteCampaignEnded(campaignId); setEndedHere(true) }, [campaignId])
  // This section's own send of what is kept (a send by the page's queue is heard through onSendingChange).
  const ownSend = useRef(false)
  // The latest of what the page passes, and of the form, for the callbacks below (which must not change as they do, or
  // the checks would be read again on every render).
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved
  // How often what is typed here was given up while this page was open ("Leave anyway?" answered yes, a sign-out that deletes
  // it): a save sent before it sends and keeps nothing more (`tab`, compared with now()).
  const givenUp = useRef(0)
  /**
   * What this page put on this device, and what was there before each: a sign-out can be to delete it. The one still being
   * written has no time yet, and is taken off as soon as it is given up: opened again, this person never shows it as kept.
   */
  const written = useRef<{ at?: number; readonly entry: PendingHealthChecks; readonly before: PendingHealthChecks | null }[]>([])
  useEffect(() => onGiveUpWork(since => {
    givenUp.current += 1
    const off = written.current.filter(({ at }) => at === undefined || (since !== undefined && at >= since))
    written.current = written.current.filter(one => !off.includes(one))
    return off[0] ? undoHealthChecks(off.map(({ entry }) => entry), off[0].before) : undefined
  }), [])
  const now = () => forgotten + givenUp.current
  const personNameRef = useRef(personName)
  personNameRef.current = personName
  const formRef = useRef(form)
  formRef.current = form
  /** What was read or saved, in place of what is on the form: the same medicines stay the same rows, in what is saved too. */
  const show = useCallback((next: ScreeningForm) => setForm(now => {
    const shown = withRowKeys(next, now)
    base.current = savedAsShown(base.current, shown)
    return shown
  }), [])
  // What this person's empty form started with from the last person (nextPerson.ts): theirs only once it is saved. Until then
  // it is no typing of this volunteer's (nothing asks about it, and no draft keeps it), and it is named above Save.
  const [carried, setCarried] = useState<Carried | null>(null)
  const untouched = untouchedOf(carried, form)
  const ownForm = withoutCarried(form, untouched)
  const toSave = carried?.tried ? form : ownForm
  const carriedRef = useRef(carried)
  carriedRef.current = carried
  // Something came from the last person, kept as it was or changed: what is said after a save names the medicines it saved.
  const cameAlong = useRef(false)
  // Rows whose dose was typed or emptied by hand: the last person's never comes back into them.
  const ownDose = useRef(new Set<MedicineRow['key']>())
  const medicinesSaved = useRef('')
  const nameSaved = (input: OutreachScreeningInput) => { medicinesSaved.current = cameAlong.current ? medicinesIn(input) : '' }
  // What was on their record as this page first read it, and since when: from another day, it is not the next person's.
  const onRecord = useRef<ReadonlyArray<{ readonly at: string; readonly input: OutreachScreeningInput }>>([])
  // The groups are closed rows, one open at a time; one with a value in it that can't be saved as it is opens by itself.
  const row = useOpenRow()
  const openRow = row.open
  useEffect(() => {
    if (read.kind === 'ready' && canWrite) openRow(...groupsIn(checkScreening(formRef.current, offeredRef.current.fields).errors))
  }, [read, canWrite, openRow])
  // "Save and next person" with any warning, or a sensitive result to act on: saved, and this page stays, with those words
  // and "Next person" beside them, until they are tapped away. `heldFor`: the words already shown so.
  const [hold, setHold] = useState<{ readonly words: readonly Hold[]; readonly at: number } | null>(null)
  const heldFor = useRef('')
  // A save has ended, and what they need today is still to be said for it (below).
  // `results`: the test results typed when Save was pressed were part of it.
  // `stuck`: said before it, and still so: what this phone keeps for them that can't be sent as it is.
  const [sayNow, setSayNow] = useState<{ readonly saved: boolean; readonly results?: boolean; readonly stuck?: readonly string[] } | null>(null)
  // Test results typed in the section below and not saved, which the buttons here save too; and what the last press came to for them.
  const [resultsUnsaved, setResultsUnsaved] = useState(false)
  const [resultsSaid, setResultsSaid] = useState<'' | 'saved' | 'device' | 'stay' | AccessOrCampaignEnded>('')
  // What this phone still holds of their results, as it is sent or refused by itself.
  const [resultsKept, setResultsKept] = useState<ResultsKept>('none')
  // Anything typed or chosen for them since the page was opened: what was recorded another day never holds the volunteer.
  const touched = useRef(false)
  const typedAgain = useCallback(() => {
    touched.current = true
    heldFor.current = ''
    setHold(null)
    setSayNow(null)
    // What the last save came to no longer holds for what is typed now.
    setSaid(current => (current.bySave && current.text !== CARRIED_PAST_TIME ? top('') : current))
    setResultsSaid('')
  }, [])
  // Saved with the section's own button: said there, and nothing older beside Save here.
  const resultsSaidBelow = useCallback(() => setResultsSaid(''), [])
  const focus = useFocusById()
  // The words just shown (`hold`) take the focus. The bar they are in is pinned, so the page stays where it is: moved, it puts
  // the volunteer's next tap in another box. Where the bar is at the end of the page, PersonPage.tsx brings them into view.
  const { lock } = useStaff()
  const [toHold, setToHold] = useState(false)
  useLayoutEffect(() => {
    if (!toHold || lock != null) return
    setToHold(false)
    document.getElementById(id('hold'))?.focus({ preventScroll: Boolean(next) })
  })
  // A part left out by a save, just focused (M4): brought to the middle of the screen, clear of Save pinned at a phone's
  // foot with what the save came to above it (taller than the room index.css keeps for it).
  const [centre, setCentre] = useState<string | null>(null)
  useEffect(() => {
    if (!centre) return
    document.getElementById(centre)?.scrollIntoView?.({ block: 'center' })
    setCentre(null)
  }, [centre])
  // Kept for this tab, by account, facility and registration: what was typed and not saved survives a reload.
  const { actorId, membershipId, permissions, facility } = useDeptAccess()
  const account = accountId ?? actorId
  const keeps = keepOffline && Boolean(account) && canWrite
  // The campaign has ended, as Health ID has said, for someone who may not correct saved results (contract 48.9).
  const corrects = permissions.includes('outreach.campaign.write')
  const savedLocked = canWrite && !pending && (endedHere || campaignHasEnded(campaign)) && !corrects
  const savedLockedNow = useRef(savedLocked)
  savedLockedNow.current = savedLocked
  // Their campaign has ended, whoever they are here: nobody else is registered in it.
  const campaignOver = endedHere || campaignHasEnded(campaign) || Boolean(campaignId && knownEndedCampaign(campaignId))
  const campaignOverNow = useRef(campaignOver)
  campaignOverNow.current = campaignOver
  /** The sensitive tests known without a read: "No signal" mode's facts, else this session's last read here (Outreach's own site only); undefined for neither. */
  const sensitiveKnown = (): readonly string[] | undefined => {
    if (!keepSensitive || !keeps || !account) return []
    const known = knownSensitiveRef.current ?? sensitiveOffered.get(offeredKey(account, facilityId))
    return known && SENSITIVE_TEST_CODES.filter(code => known.includes(code))
  }
  const subject = pending ? `pending-${pending.localCommandId}` : caseId ?? ''
  const target: HealthChecksTarget = pending ? { localCommandId: pending.localCommandId, temporaryPatientId: pending.temporaryPatientId } : { caseId: subject }
  const targetKey = JSON.stringify(target)
  const onDevice = Boolean(pending)
  const draftKey = account && canWrite ? `health-checks:${account}:${facilityId}:${subject}` : null
  const id = (field: string) => `outreach-screening-${subject}-${field}`
  const headingId = id('heading')
  const errorId = id('error')

  /** What a reload kept of the typing, on top of the checks as now read; null when nothing was. Restores a lost save's key. */
  const restoreDraft = useCallback((sent = false): ScreeningForm | null => {
    // Typed before a reload and not saved: back on top of the checks as saved, as Reload keeps them after a clash.
    const draft = draftKey ? readTab<Draft>(draftKey) : null
    const changes = draft?.changes && typeof draft.changes === 'object' ? draft.changes : {}
    const kept = Object.keys(changes).filter(key => key in base.current
      && !sameField(key as keyof ScreeningForm, changes[key as keyof ScreeningForm] as never, base.current[key as keyof ScreeningForm] as never))
    if (draft) {
      unsure.current = draft.unsure ?? null
      attempt.current = draft.attempt ?? null
    }
    if (!kept.length) return null
    if (sent && draft?.kept && (!draft.keptBy || checksSentHere(draft.keptBy))) {
      // Sent since: only what was typed beyond it goes on top of what Health ID holds now.
      const before = formOfInput(draft.kept)
      const { form: merged } = mergeOnto(base.current, { ...before, ...changes, ...(Array.isArray(changes.medicines) ? { medicines: changes.medicines.map(({ name, dose }) => medicineRow(String(name ?? ''), String(dose ?? ''))) } : {}) }, before)
      return sameForm(merged, base.current) ? null : merged
    }
    let restored = { ...base.current, ...Object.fromEntries(kept.map(key => [key, changes[key as keyof ScreeningForm]])) } as ScreeningForm
    if (kept.includes('medicines')) {
      // New keys for the rows brought back (the row counter starts again on a reload), and merged with the medicines
      // read now, as after a clash: someone else's medicines saved meanwhile stay.
      const rows = (list: unknown) => (Array.isArray(list) ? list : [])
        .map(row => medicineRow(String((row as MedicineRow).name ?? ''), String((row as MedicineRow).dose ?? '')))
      const typed = rows(changes.medicines)
      restored = { ...restored, medicines: Array.isArray(draft?.baseMedicines)
        ? mergeMedicines(base.current.medicines, typed, rows(draft.baseMedicines)) : typed }
    }
    return restored
  }, [draftKey])

  // What the last person had, taken once, as this person's health checks are opened: opened again, they start with nothing.
  const offer = useRef<{ readonly key: string; readonly tab: number; left: ReturnType<typeof takeCarriedChecks> } | null>(null)
  const offerKey = account && canWrite ? JSON.stringify([account, facilityId, subject]) : ''
  const ageRef = useRef(ageYears)
  ageRef.current = ageYears
  useEffect(() => {
    if (offer.current?.key === offerKey) return
    offer.current = { key: offerKey, tab: forgotten, left: offerKey && account ? takeCarriedChecks(account, facilityId, subject, ageRef.current) : null }
  }, [offerKey, account, facilityId, subject])

  /**
   * Shows what this tab kept of the typing, else the form as read; onto one that is empty and known never to have been saved
   * (`theirs`: 'none'), for the person registered here last, goes what the last person had. Never on top of typing, a lost
   * save, anyone's checks, or once the campaign has ended. Returns what to say of it.
   */
  const startForm = useCallback((theirs: 'none' | 'some' | 'unknown'): string => {
    const left = untouchedOf(carriedRef.current, formRef.current)
    // Read again while they work: the form stays as they left it, with what is left of it, unless checks were recorded meanwhile.
    if (left && theirs !== 'some') return ''
    const restored = restoreDraft(theirs === 'some')
    const held = offer.current
    const from = theirs === 'none' && !campaignOverNow.current && !restored && !unsure.current && held?.key === offerKey && held.tab === forgotten && held.left && held.left.until > Date.now() ? held.left : null
    if (held && from) held.left = null
    const put = from && { mainComplaint: from.value.mainComplaint, medicines: from.value.medicines.map(({ name, dose }) => medicineRow(name, dose)), until: from.until }
    if (put) cameAlong.current = true
    setCarried(put)
    show(put ? { ...base.current, mainComplaint: put.mainComplaint, medicines: put.medicines } : restored ?? base.current)
    return [restored ? SCREENING_KEPT : '', left && !carriedRef.current?.tried ? CARRIED_LEFT_OUT : ''].filter(Boolean).join(' ')
  }, [offerKey, restoreDraft, show])

  /** The notice for health checks kept on this device. */
  const keptNotice = useCallback((entry: Pick<PendingHealthChecks, 'state' | 'refusal' | 'target' | 'personName'>, durable: boolean,
    why: WaitReason | SessionWait = 'connection') => {
    const name = entry.personName || personNameRef.current
    if (entry.state === 'clash') return `${checksClashText(name)} ${CLASH_NEEDS_SIGNAL}`
    if (entry.state === 'refused') return ''
    if ('localCommandId' in entry.target) return durable ? queuedAfterText(name) : SCREENING_QUEUED_PAGE
    if (why === 'membership') return durable ? OUTREACH_ACCESS_ENDED : SCREENING_QUEUED_MEMBERSHIP_PAGE
    if (why === 'session') return durable ? SCREENING_QUEUED_SESSION : SCREENING_QUEUED_SESSION_PAGE
    if (why === 'unavailable') return durable ? SCREENING_QUEUED_UNAVAILABLE : SCREENING_QUEUED_UNAVAILABLE_PAGE
    return durable ? SCREENING_QUEUED : SCREENING_QUEUED_PAGE
  }, [])

  /**
   * Refused, as the campaign has ended: what is saved is shown (`base`), with only what was typed since on it (`typed`), and
   * beside it what was refused (`part`). `kept`: on the phone, where it stays until it is removed there. Answers whether
   * anything is left to tell.
   */
  const showEnded = useCallback((part: Aside, typed: ScreeningForm | null, kept: Pick<Kept, 'entryId' | 'durable'> | null): boolean => {
    const last = asideRef.current
    const now = part.page && last?.page ? { form: mergeOnto(asideOn(base.current, last), part.form, part.before).form, before: base.current, page: true } : part
    const left = asideRows(base.current, now).length > 0
    ended()
    keptAs.current = null
    setCarried(null)
    show(typed ?? base.current)
    setAside(left ? now : null)
    if (kept && left) { fromKept.current = true; setKept({ ...kept, state: 'refused', refusal: CAMPAIGN_ENDED_REFUSED, afterRegistration: false }) }
    else if (kept) {
      // Nothing of it is left to tell: what was typed is what is saved.
      setKept(null)
      if (account) void removeHealthChecksFor(account, facilityId, JSON.parse(targetKey) as HealthChecksTarget)
    }
    return left
  }, [account, facilityId, targetKey, setAside, ended, show])
  /** Shows health checks kept on this device: what was typed, on top of the checks they were typed on. */
  const showKept = useCallback((entry: PendingHealthChecks, durable: boolean, why: WaitReason = 'connection') => {
    const typed = formFromKept(entry.form)
    if (refusedAsEnded(entry)) {
      setSaid(top(''))
      setFormError(showEnded(asideOf(entry, !durable), restoreDraft(), { entryId: entry.entryId, durable }) ? durable ? CAMPAIGN_ENDED_REFUSED : CAMPAIGN_ENDED_REFUSED_PAGE : '')
      return
    }
    if (entry.notTaken) { ended(); setAside(asideOf(entry.notTaken, !durable)) }
    keptAs.current = typed
    keptInput.current = entry.input
    setKept({ entryId: entry.entryId, durable, state: entry.state, refusal: entry.refusal, afterRegistration: 'localCommandId' in entry.target })
    setCarried(null)
    show(restoreDraft() ?? typed)
    setSaid(top(keptNotice(entry, durable, why)))
    setFormError(entry.state === 'refused' ? entry.refusal ?? '' : '')
  }, [keptNotice, restoreDraft, showEnded, ended, setAside, show])

  // Each read is numbered as it starts, and so is what this page hears of the checks otherwise (a save that landed): an
  // answer from before what is shown is dropped, never put over it.
  const readsAsked = useRef(0)
  const readShown = useRef(0)
  const heardSince = useCallback(() => { readShown.current = readsAsked.current += 1 }, [])

  /** What was kept as `sent` went: all of it, or but for the parts left out of it as unfinished that are still on the form (`now`), marked there. */
  const savedNow = useCallback((sent: ScreeningForm | null, now: ScreeningForm): string => {
    const errorsOf = (one: ScreeningForm) => checkScreening(one, offeredRef.current.fields).errors
    const before: Partial<Record<string, string>> = sent ? errorsOf(sent) : {}
    const errors = Object.fromEntries(Object.entries(errorsOf(now)).filter(([field]) => before[field])) as Partial<Record<ScreeningField, string>>
    if (!Object.keys(errors).length) return SCREENING_SAVED
    setProblems(previous => ({ errors, seq: previous.seq }))
    return savedExceptText(partsOf(withUnfinishedLeftOut(checkScreening(now, offeredRef.current.fields).input, errors, null).left))
  }, [])

  /** After a send of what is kept: shows what came of it, beside Save where it was pressed (`pressed`). */
  const afterSend = useCallback((outcome: Awaited<ReturnType<typeof sendHealthChecksNow>>, entry: PendingHealthChecks, durable: boolean, pressed = false) => {
    const say = pressed ? (text: string) => bySave(text) : top
    const mine = keptAs.current ?? formFromKept(entry.form)
    const before = entry.base ? formOfInput(entry.base) : screeningForm(null)
    if (outcome.kind === 'sent' || outcome.kind === 'clash') {
      const theirs = outcome.screening
      heardSince()
      setRead({ kind: 'ready', screening: theirs })
      if (account && caseId) lastRead.set(readKey(account, facilityId, caseId), { screening: theirs, readAt: new Date().toISOString(), offers: offeredRef.current })
      base.current = screeningForm(theirs)
      baseInput.current = theirs ? screeningInputOf(theirs) : null
      baseVersion.current = theirs?.version ?? null
      const merged = mergeOnto(base.current, mine, before)
      show(merged.form)
      // What someone else changed meanwhile is never left in a closed row.
      openRow(...changedGroups(outcome.kind === 'sent' ? formOfInput(entry.input) : before, base.current))
      if (outcome.kind === 'sent') {
        keptAs.current = null
        setKept(null)
        if (!asideRef.current?.page) setAside(null)
        setSaid(say(savedNow(mine, merged.form)))
        onSavedRef.current?.()
      } else {
        // Someone else's first: theirs, with this volunteer's typing put back in, to check and save.
        fromKept.current = true
        setKept({ entryId: entry.entryId, durable, state: 'clash', afterRegistration: false })
        setSaid(say(merged.kept ? SCREENING_MERGED : ''))
      }
    } else if (outcome.kind === 'refused' && outcome.refusal === CAMPAIGN_ENDED_REFUSED) {
      // What could still be saved is; the rest stays on the phone, to be told.
      const now = outcome.screening
      if (now !== undefined) {
        const changed = now?.version !== baseVersion.current
        heardSince()
        setRead({ kind: 'ready', screening: now })
        noteServerTimes([now?.updatedAt])
        if (account && caseId) lastRead.set(readKey(account, facilityId, caseId), { screening: now, readAt: new Date().toISOString(), offers: offeredRef.current })
        base.current = screeningForm(now)
        baseInput.current = now ? screeningInputOf(now) : null
        baseVersion.current = now?.version ?? null
        if (changed) onSavedRef.current?.()
      }
      const words = showEnded(asideOf(outcome.left ?? entry, !durable), stillTyped(base.current, mine, before), { entryId: entry.entryId, durable }) && durable ? CAMPAIGN_ENDED_REFUSED : CAMPAIGN_ENDED_REFUSED_PAGE
      setSaid(say(pressed ? words : ''))
      setFormError(pressed ? '' : words)
    } else if (outcome.kind === 'refused') {
      fromKept.current = true
      setKept({ entryId: entry.entryId, durable, state: 'refused', refusal: outcome.refusal, afterRegistration: false })
      setSaid(top(''))
      setFormError(outcome.refusal)
    } else if (outcome.kind === 'unsent' && outcome.reason === 'unavailable') setSaid(say(keptNotice(entry, durable, 'unavailable')))
    else if (outcome.kind === 'unsent' && outcome.reason === 'membership') setSaid(say(keptNotice(entry, durable, 'membership')))
  }, [account, caseId, facilityId, keptNotice, openRow, showEnded, setAside, savedNow, heardSince, show])

  /** Notes what is recorded for them already: on Health ID, and in what is kept on this device (typed on `base`, its day not known). */
  const noteRecord = useCallback((screening: OutreachScreening | null | undefined, entry: PendingHealthChecks | null) => {
    if (onRecord.current.length) return
    onRecord.current = [...(screening ? [{ at: screening.recordedAt, input: screeningInputOf(screening) }] : []),
      ...(entry ? [{ at: entry.savedAt, input: entry.input }] : []), ...(entry?.base && !screening ? [{ at: '', input: entry.base }] : [])]
  }, [])

  /**
   * The fields added since 0118 with no read: as last seen, and those that were offered as the checks kept here, or those
   * typed before a reload, were typed. After a reload nothing is remembered of what was last seen (outreachServed.ts), and a
   * field not offered is left out of a save: an oxygen level kept on this phone would go from it without a word.
   */
  const offersKnown = useCallback((entry: PendingHealthChecks | null): ScreeningOffers => {
    const draft = draftKey ? readTab<Draft>(draftKey) : null
    return knownOffers([...(knownFieldsRef.current ?? outreachServed().screeningFields ?? []), ...(Array.isArray(draft?.fields) ? draft.fields : []),
      ...[entry?.input, entry?.base, draft?.kept, draft?.changes].flatMap(held => (held && typeof held === 'object' ? Object.keys(held) : []))])
  }, [draftKey])

  /** Reads the screening; null when it could not be read (said on the section). */
  const load = useCallback(async (signal?: AbortSignal, keepForm = false): Promise<OutreachScreening | null | undefined> => {
    if (onDevice) {
      // Not on Health ID yet: nothing to read. A first save, kept on this device and sent after the registration.
      base.current = screeningForm(null)
      baseInput.current = null
      baseVersion.current = null
      const [entry, durable] = keeps && account ? await Promise.all([healthChecksKeptFor(account, facilityId, target), checksKeptDurably()]) : [null, true]
      const nothingKept = !keeps || !account || (!entry && await nothingKeptFor(account, facilityId, target))
      if (signal?.aborted) return undefined
      setOffered({ fields: offersKnown(entry), sensitiveTests: sensitiveKnown() })
      setRead({ kind: 'ready', screening: null, offline: true })
      noteRecord(null, entry)
      if (entry) showKept(entry, durable)
      else if (!keepForm) {
        const say = startForm(nothingKept ? 'none' : 'unknown')
        if (say) setSaid(top(say))
      }
      return null
    }
    const asked = readsAsked.current += 1
    const old = () => signal?.aborted || asked < readShown.current
    try {
      const answer = await staffApi.outreachScreening(facilityId, subject, signal)
      if (old()) return undefined
      const screening = answer?.screening ?? null
      const offers = offeredIn(answer)
      noteServerTimes([screening?.updatedAt, screening?.recordedAt])
      // Only the health check fields are remembered for the session (and for "No signal" mode): never the sensitive tests.
      if (answer?.offers) noteScreeningOffers(offers.fields)
      // The sensitive tests offered: codes only, in this page's memory (drawn with no signal on Health ID Outreach's site).
      if (answer?.offers && account) sensitiveOffered.set(offeredKey(account, facilityId), offers.sensitiveTests ?? [])
      if (account) lastRead.set(readKey(account, facilityId, subject), { screening, readAt: new Date().toISOString(), offers })
      const [entry, durable] = keeps && account && !keepForm ? await Promise.all([healthChecksKeptFor(account, facilityId, target), checksKeptDurably()]) : [null, true]
      const nothingKept = !keeps || !account || (!entry && await nothingKeptFor(account, facilityId, target))
      if (old()) return undefined
      readShown.current = asked
      setOffered(offers)
      setRead({ kind: 'ready', screening })
      noteRecord(screening, entry)
      base.current = screeningForm(screening)
      baseInput.current = screening ? screeningInputOf(screening) : null
      baseVersion.current = screening?.version ?? null
      if (!keepForm && entry && refusedAsEnded(entry)) showKept(entry, durable)
      else if (!keepForm && entry) {
        // Kept on this device: shown on top of the checks as read now, and, with signal, sent at once.
        const mine = formFromKept(entry.form)
        keptAs.current = mine
        keptInput.current = entry.input
        const before = entry.base ? formOfInput(entry.base) : screeningForm(null)
        const merged = mergeOnto(base.current, mine, before)
        // Once the campaign has ended, only what may still be saved goes on the form, and the rest beside it: never over what is
        // saved. What never went by itself goes too then, and only what isn't taken stays.
        const over = !corrects && (savedLockedNow.current || entry.notTaken !== undefined)
        const shown = over ? allowedOnForm(base.current, mine, before) : merged.form
        const again = over && goesOnceEnded(entry)
        const earlier = entry.notTaken ? asideOf(entry.notTaken, !durable) : null
        if (over) {
          keptAs.current = shown
          const beside = { form: mergeOnto(earlier ? asideOn(base.current, earlier) : base.current, merged.form, shown).form, before: base.current, page: !durable }
          ended()
          setAside(asideRows(base.current, beside).length ? beside : null)
        } else if (earlier) setAside(earlier)
        setCarried(null)
        show(shown)
        setKept({ entryId: entry.entryId, durable, state: entry.state, refusal: entry.refusal, afterRegistration: false })
        if (entry.state === 'waiting' || again) {
          setSaid(top(again ? '' : keptNotice(entry, durable)))
          ownSend.current = true
          setSending(true)
          const outcome = await sendHealthChecksNow(entry.entryId, { ended: over })
          ownSend.current = false
          setSending(false)
          if (signal?.aborted) return undefined
          if (outcome.kind === 'busy') setSending(true)
          else if (outcome.kind === 'gone') void load(signal)
          else afterSend(outcome, entry, durable)
        } else {
          // Someone else's first, or refused: theirs with this volunteer's typing put back in, to check and save.
          fromKept.current = true
          if (entry.state === 'clash') openRow(...changedGroups(before, base.current))
          setSaid(top(entry.state === 'clash' && merged.kept ? SCREENING_MERGED : ''))
          setFormError(entry.state === 'refused' ? entry.refusal ?? '' : '')
        }
      } else if (!keepForm) {
        const say = startForm(screening ? 'some' : nothingKept ? 'none' : 'unknown')
        if (say) setSaid(top(say))
      }
      return screening
    } catch (caught) {
      if (old()) return undefined
      if (isHidApiError(caught) && caught.status === 404 && ROUTE_NOT_SERVED.has(caught.code)) setRead({ kind: 'hidden' })
      else if (isHidApiError(caught) && caught.code === 'OUTREACH_REGISTRATION_NOT_FOUND') setRead({ kind: 'failed', text: SCREENING_NOT_FOUND })
      else if (isHidApiError(caught) && caught.code === 'OUTREACH_REGISTRATION_REDACTED') { setRedacted(true); setRead({ kind: 'failed', text: SCREENING_REDACTED }) }
      else if ((noSignal(caught) || healthIdUnavailable(caught)) && keeps && account && !keepForm) {
        // No signal with keepOffline (or Health ID unavailable just now): what is kept on this device, else the checks
        // last read here, else an empty form.
        const why: WaitReason = noSignal(caught) ? 'connection' : 'unavailable'
        offlineWhy.current = why
        const cached = lastRead.get(readKey(account, facilityId, subject))
        const [entry, durable] = await Promise.all([healthChecksKeptFor(account, facilityId, target), checksKeptDurably()])
        if (old()) return undefined
        setOffered(cached?.offers ?? { fields: offersKnown(entry), sensitiveTests: sensitiveKnown() })
        setRead({ kind: 'ready', screening: cached?.screening ?? null, offline: true })
        noteRecord(cached?.screening, entry)
        if (entry) {
          // Refused as the campaign has ended: shown beside what was last read here, where anything was.
          const read = refusedAsEnded(entry) ? cached?.screening : undefined
          base.current = read ? screeningForm(read) : entry.base ? formOfInput(entry.base) : screeningForm(null)
          baseInput.current = read ? screeningInputOf(read) : entry.base
          baseVersion.current = read ? read.version : entry.baseVersion
          showKept(entry, durable, why)
        } else {
          base.current = screeningForm(cached?.screening ?? null)
          baseInput.current = cached?.screening ? screeningInputOf(cached.screening) : null
          baseVersion.current = cached ? cached.screening?.version ?? null : 'unknown'
          // Their earlier checks could not be read just now: nothing of another person's goes on this form.
          startForm(cached?.screening ? 'some' : 'unknown')
          setSaid(top(cached ? lastLoadedText(dateText(cached.readAt), why) : why === 'unavailable' ? SCREENING_EARLIER_UNAVAILABLE : SCREENING_EARLIER_UNKNOWN))
        }
      } else if (noSignal(caught)) setRead({ kind: 'failed', text: SCREENING_NO_SIGNAL })
      else setRead({ kind: 'failed', text: errorText(caught, SCREENING_NOT_LOADED) })
      return undefined
    }
    // `target` is `targetKey`'s: a new object each render, as `pending` can be (`onDevice` stands for it), the same registration.
  }, [facilityId, subject, onDevice, keeps, account, targetKey, corrects, startForm, noteRecord, offersKnown, showKept, keptNotice, afterSend, openRow, ended, setAside, show])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // What is kept on this device, sent by another sender (the page's queue, or another tab): read only, "Sending…", until
  // it lets go, then read again.
  const keptId = kept?.entryId
  const keptDurable = useRef(true)
  keptDurable.current = kept?.durable ?? true
  const recheck = useCallback(async (entryId: string) => {
    const found = await healthChecksEntry(entryId)
    // Not readable just now: nothing is said of what is kept, which stays as shown.
    if (found.kind === 'unreadable') { setSaid(top(CHECKS_UNREADABLE)); return }
    if (found.kind === 'gone') {
      // Gone from this device: the checks are read again; or, for a registration that was on this device (not read here),
      // what was kept is now on Health ID at a version this page did not hear, or was removed. Either way the next save
      // is read against Health ID first, its own earlier save there taken as what it was typed on.
      heardSince()
      if (!onDevice) {
        // Beside Save it still says they wait for a signal: sent since, all of them.
        if (found.sent && !Object.keys(checkScreening(formRef.current, offeredRef.current.fields).errors).length) setSaid(current => (current.bySave ? bySave(SCREENING_SAVED) : current))
        void load()
        return
      }
      const sentAs = keptAs.current
      const sentInput = keptInput.current
      keptAs.current = null
      setKept(null)
      baseInput.current = keptInput.current
      baseVersion.current = 'unknown'
      keptInput.current = null
      if (found.sent) {
        // What was sent: anything typed since, and a part left out of it, is still to save.
        const whole = !sentAs || !Object.keys(checkScreening(sentAs, offeredRef.current.fields).errors).length
        base.current = whole || !sentInput ? sentAs ?? formRef.current : formOfInput(sentInput)
        setSaid(top(savedNow(sentAs, formRef.current)))
        onSavedRef.current?.()
      } else {
        setSaid(top(CHECKS_GONE))
      }
      return
    }
    const { entry } = found
    // Some of it may have been saved: read again, and what was refused shown beside it.
    if (refusedAsEnded(entry) && !pending) { void load(); return }
    setKept(previous => previous && { ...previous, state: entry.state, refusal: entry.refusal, afterRegistration: 'localCommandId' in entry.target })
    setSaid(top(keptNotice(entry, keptDurable.current)))
    if (entry.state === 'refused') setFormError(entry.refusal ?? '')
  }, [onDevice, load, keptNotice, heardSince, savedNow])
  useEffect(() => {
    if (!keptId) return undefined
    let was = sendingChecksHere(keptId)
    if (was && !ownSend.current) setSending(true)
    return onSendingChange(() => {
      const now = sendingChecksHere(keptId)
      if (now === was || ownSend.current) return
      was = now
      setSending(now)
      if (!now) void recheck(keptId)
    })
  }, [keptId, recheck])
  // Another tab sends it: asked again every second until it lets go.
  useEffect(() => {
    if (!sending || !keptId || ownSend.current) return undefined
    if (sendingChecksHere(keptId)) return undefined
    const timer = window.setInterval(() => {
      void claimChecks(keptId).then(release => {
        if (!release) return
        release()
        setSending(false)
        void recheck(keptId)
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [sending, keptId, recheck])

  // Checks typed but not saved are kept for this tab as they change (and a save whose answer was lost, so it is checked
  // after a reload too), and dropped once nothing is left to save. Kept on this device (IndexedDB) and unchanged since,
  // nothing is left to save here: no draft, and no question before leaving. Kept for this page only, the question stays.
  // A part left out as unfinished or wrong is on this page only: it is still to save.
  const keptHere = kept !== null && kept.durable && keptAs.current !== null && sameForm(form, keptAs.current) && !Object.keys(checkScreening(form, offered.fields).errors).length
  // Kept on this device and since taken off the form: it would still be sent, so it is still to save.
  const keptOff = kept !== null && kept.state === 'waiting' && keptAs.current !== null && !sameForm(form, keptAs.current) && sameForm(toSave, base.current)
  const unsaved = read.kind === 'ready' && !keptHere && (keptOff || !sameForm(toSave, base.current))
  const typedAside = asideRows(base.current, aside)
  const asideHere = aside?.page === true && typedAside.length > 0
  /** `form` as this tab keeps it, with what is kept on this device of it (`sending`), and by which entry where this page alone has it (`by`). */
  const draftOf = (form: ScreeningForm, sending: OutreachScreeningInput | null, by?: string): Draft | null => {
    const changes = changesFrom(form, base.current)
    return Object.keys(changes).length || unsure.current
      ? { changes, unsure: unsure.current, attempt: attempt.current, ...(offeredRef.current.fields.length ? { fields: offeredRef.current.fields } : {}), ...(sending ? { kept: sending, ...(by ? { keptBy: by } : {}) } : {}),
        ...('medicines' in changes ? { baseMedicines: base.current.medicines.map(({ name, dose }) => ({ name, dose })) } : {}) } : null
  }
  useEffect(() => {
    if (!draftKey || read.kind !== 'ready' || busy) return
    writeTab(draftKey, keptHere ? null : draftOf(toSave, kept ? keptInput.current : null, kept?.durable ? undefined : kept?.entryId))
  }, [draftKey, read, form, carried, busy, keptHere])
  // Back asks before leaving checks not saved, and so does closing or reloading the page: what this tab keeps is lost
  // when the tab is closed, and the browser can't tell a reload from a close.
  // What came from the last person counts while it is being saved for this one.
  // Not read (still loading, or it couldn't be): what was typed for them before is in this tab only, and not on screen.
  const waiting = read.kind !== 'ready' && !redacted && draftKey ? readTab<Draft>(draftKey) : null
  const typedBefore = Boolean(waiting && (waiting.unsure || Object.keys(waiting.changes ?? {}).length))
  const asks = unsaved || typedBefore || asideHere || (busy && untouched !== null)
  useEffect(() => {
    unsavedHealthChecks.current = asks
    if (!asks) return undefined
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => { window.removeEventListener('beforeunload', warn); unsavedHealthChecks.current = false }
  }, [asks])
  // Taken off since the last tap here, and when that was stayed for (goOn), as New registration does.
  const tookOffUnseen = useRef(false)
  const tookOffShown = useRef(0)
  // What the last person had is offered for its hour only: past it, what of it is still untouched goes.
  const removeCarried = useCallback(() => {
    setCarried(null)
    setForm(current => withoutCarried(current, untouchedOf(carried, current)))
  }, [carried])
  useEffect(() => {
    // Not under a save of it, which says itself what it came to.
    if (!carried || carried.tried || busy) return undefined
    const timer = window.setTimeout(() => {
      if (untouchedOf(carried, formRef.current)) { setSaid(bySave(CARRIED_PAST_TIME)); tookOffUnseen.current = true }
      removeCarried()
    }, Math.max(0, carried.until - Date.now()))
    return () => window.clearTimeout(timer)
  }, [carried, removeCarried, busy])
  // Opened with no signal, nothing typed yet: read again as the signal comes back.
  const offlineRead = read.kind === 'ready' && read.offline === true && !pending
  useEffect(() => {
    if (!offlineRead || unsaved || kept) return undefined
    const online = () => { void load() }
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [offlineRead, unsaved, kept, load])

  // Sensitive results kept on this phone for them: said below even with every test switched off here since.
  const sensitiveKept = useSensitiveKept(keepSensitive && keeps ? account : undefined, facilityId, subject ? target : null)

  // "Next person", at the top of the page and beside Save, with what it waits for.
  const goingOn = useRef(false)
  // The volunteer's hands while the save under way, or the last one, ran.
  const meanwhile = useRef<Meanwhile>({ from: null, wentOn: false, keysLost: false })
  // All of it is being saved, or gone on from: the test results are read only too, as what was typed now would be left behind.
  const [leaving, setLeaving] = useState(false)
  const typedWhileSaving = useTypedWhileSaving(!canWrite || busy || sending || leaving, names => {
    const lost = names.filter(name => name in form || name.startsWith('medicine-')) as ScreeningField[]
    // A row still empty as it was saved is gone with what was typed in it: there again, to type it in.
    const rows = [...new Set(lost.map(name => /^medicine-(.+)-(?:name|dose)$/.exec(name)?.[1]).filter(key => key !== undefined))]
    if (rows.length) setForm(now => ({ ...now, medicines: [...now.medicines, ...rows.filter(key => !now.medicines.some(row => row.key === key)).map(key => ({ key, name: '', dose: '' }))] }))
    if (lost.length) setProblems(previous => ({ errors: { ...previous.errors, ...Object.fromEntries(lost.map(name => [name, TYPE_AGAIN])) }, alert: lost.at(-1), seq: previous.seq + 1 }))
  })
  const sensitive = useRef<SensitiveHandle | null>(null)
  useEffect(() => {
    const ref = next?.ref
    if (!ref) return undefined
    ref.current = () => { void goOn(false) }
    return () => { ref.current = null }
  })

  // Since when the way on can be tapped: the page opened, or its form was drawn, or a tap came too early.
  const formDrawn = read.kind === 'ready'
  const tapsFrom = useRef(0)
  useEffect(() => { tapsFrom.current = Date.now() }, [formDrawn])
  // What came from the last person can be put in later too, as the signal comes back: named above the buttons, it moves them under the thumb.
  const lineShown = Boolean(untouched)
  useEffect(() => { if (lineShown) tapsFrom.current = Date.now() }, [lineShown])
  /** A tap in the first second was meant for the page before: it does nothing, and the second starts again. */
  function tooEarly(): boolean {
    if (!next || !justNow(tapsFrom.current, FIRST_TAP_AFTER_MS)) return false
    tapsFrom.current = Date.now()
    return true
  }

  // A list to choose from can't take the focus while the page is read only. Once all is saved but what is in red, that takes
  // it, unless the volunteer, or the reason of a refused save, has it elsewhere.
  useLayoutEffect(() => {
    if (!sayNow || sayNow.saved || !focusFree(meanwhile.current)) return
    document.querySelector<HTMLElement>(TO_PUT_RIGHT.map(field => `select${field}:not(:disabled)`).join())?.focus()
  }, [sayNow])

  /**
   * After a plain Save, the same words beside it as "Next person" stays for: on a small phone the warning in its row can be
   * out of sight (Lane D, 30 Dec 2026). Shown so, the next tap on "Next person" goes on. Said when the save was refused too:
   * what they need today doesn't wait for it. The reason keeps the focus then, and as the words can be further down the page
   * than it, "Next person" still stays for them once. Not over a field that has to be put right, which has the focus: once it
   * is, the next save says it. Here, once the page shows what was saved: someone else's values can have been put in with it.
   * Not of a result chosen since Save was pressed: it isn't saved. Whoever went on to another box meanwhile keeps the focus
   * there, and "Next person" stays for the words once, as they can be behind the keyboard.
   */
  useEffect(() => {
    if (!sayNow) return
    setSayNow(null)
    // Nor words from an earlier save, over it.
    if (document.activeElement?.matches(TO_PUT_RIGHT.join())) { setHold(null); return }
    const words = [...toDoToday(touched.current, Boolean(sayNow.results) || !unsavedSensitiveTests.current), ...notAllSent(sayNow.stuck)]
    // Nor words of a reading that is no longer on the page: someone else's has taken its place.
    if (!words.length) { setHold(null); return }
    setHold({ words, at: Date.now() })
    if (!sayNow.saved || goneOn(meanwhile.current)) return
    heldFor.current = JSON.stringify(words)
    setToHold(true)
  })

  // What the page around said to put right first (`next.first`) was put right since: its words go from beside Save. Any other stays said.
  const first = next?.first
  const saidFirst = useRef(first)
  if (first) saidFirst.current = first
  useEffect(() => {
    if (first || !hold?.words.some(word => word === saidFirst.current)) return
    const words = hold.words.filter(word => word !== saidFirst.current)
    if (heldFor.current === JSON.stringify(hold.words)) heldFor.current = JSON.stringify(words)
    setHold(words.length ? { words, at: hold.at } : null)
  }, [first, hold])

  const served = read.kind !== 'hidden'
  useEffect(() => { onServed?.(served) }, [served, onServed])
  if (!served) return null

  /**
   * Save, at the foot of a person's page all the way down it: everything typed on the page, sensitive results too, so none
   * is thought saved that is not. With results alone typed, they are all it saves.
   */
  async function saveAll() {
    if (busy || goingOn.current || tooEarly()) return
    goingOn.current = true
    const during = meanwhile.current = saveBegins()
    setResultsSaid('')
    try {
      const results = unsavedSensitiveTests.current
      // With results to save, both sections are read only until all of it is saved: a name half typed isn't saved with them,
      // and the words for today are of what was saved, never of what is typed since. With none, a name can be typed meanwhile.
      if (results) setLeaving(true)
      const section = sensitive.current
      const tab = now()
      signInRanOut.current = false
      const checks = unsaved || untouched || !results ? await save() : null
      if (!alive.current) { if (results) await keepResults(section, during, tab); return }
      // Signed out meanwhile, on purpose: what wasn't saved goes, as was said.
      if (tab !== now()) return
      const tests = results ? await saveResults() : null
      const stuck = hold?.words.some(({ title }) => title === NOT_ALL_SENT) ? (await stillHere(checks === 'saved')).stuck : []
      if (alive.current) setSayNow({ saved: checks !== 'stay' && (tests === null || tests === 'saved' || tests === 'device'), results, stuck })
    } finally {
      goingOn.current = false
      setLeaving(false)
      saveEnds(during)
    }
  }

  /** Save where there is no "Next person": the health checks alone, as the test results have their own there. */
  async function saveChecks() {
    if (busy || sending) return
    const during = meanwhile.current = saveBegins()
    try {
      const outcome = await save()
      if (alive.current) setSayNow({ saved: outcome !== 'stay' })
    } finally {
      saveEnds(during)
    }
  }

  /** Saves the results typed, whatever became of the health checks, and says it beside Save too. */
  async function saveResults() {
    const outcome = await sensitive.current?.save(meanwhile.current) ?? 'ask'
    // Nothing new to save, and one refused as the campaign has ended is still on this page only: why is said again.
    if (alive.current) setResultsSaid(outcome === 'off' ? 'stay' : outcome !== 'ask' ? outcome : sensitive.current?.refusedHere() ? 'ended-page' : '')
    return outcome
  }

  /**
   * The page went with the sign-in, or with their access to the group, while the health checks were being saved: the results
   * typed with them are written on this phone too, by the section as it was (`section`), to be sent once this account is back. Not once signed out (`tab`).
   */
  async function keepResults(section: SensitiveHandle | null, during: Meanwhile, tab: number) {
    if (keeps && signInRanOut.current && tab === now()) await section?.save(during, true)
  }

  /**
   * The prompts of what was typed and not taken, as the campaign has ended, on what the form holds.
   */
  function findingsNotTaken(): CheckFinding[] {
    const last = asideRef.current
    if (!canWrite || !last || !asideRows(base.current, last).length) return []
    const on = asideOn(form, last)
    return screeningFindings(on, { ageYears, sex }).filter(finding => (PROMPT_PLACE[finding.check]?.fields(on, finding) ?? []).some(field => on[field as keyof ScreeningForm] !== form[field as keyof ScreeningForm]))
  }

  /**
   * What this volunteer has to do for them today, by what they recorded here (`recorded`: today) and by what they typed that
   * was not taken, whenever that was: every warning of both levels, "Refer today" first, a test result that asks for it today
   * too, then the other results to act on (SensitiveTests.tsx TO_ACT_ON).
   */
  function toDoToday(recorded: boolean, withResults = true): Hold[] {
    if (read.kind === 'hidden') return []
    const saved = recorded ? findings : []
    const last = asideRef.current
    const refused = findingsNotTaken()
    const all = [...eachNamed(saved, refused, form, 'Saved'), ...(last ? eachNamed(refused, saved, asideOn(form, last), 'Typed, not saved') : refused)]
    const refer = all.filter(finding => finding.level === 'refer').map(finding => finding.text)
    const see = all.filter(finding => finding.level !== 'refer').map(finding => finding.text)
    // Without "Next person" the test results have their own Save, and say it there.
    const results = next && withResults ? sensitive.current?.toActOn(recorded) ?? [] : []
    return [...(refer.length ? [{ title: REFER_TODAY, lines: refer, refer: true as const }] : []), ...results.filter(result => result.refer), ...(see.length ? [{ title: SEE_CLINICIAN, lines: see }] : []),
      ...results.filter(result => !result.refer)]
  }

  /** What came from the last person is saved only by a press of a button beside it: brings it into view, to check. */
  function checkCarried() {
    setSaid(bySave(CHECK_CARRIED))
    focus(id('carried'))
  }

  /** What is kept on this device for them now, by this page or another tab, and why any of it can't be sent as it is. `sent`: these checks were just saved at Health ID. */
  async function stillHere(sent: boolean): Promise<{ readonly any: boolean; readonly stuck: readonly string[] }> {
    if (!keeps || !account) return { any: false, stuck: [] }
    // Their registration may have been sent while this page was open: what is kept is for the registration it made since.
    const madeAs = 'localCommandId' in target ? caseMadeFor(target.localCommandId) : undefined
    const at: HealthChecksTarget = madeAs ? { caseId: madeAs } : target
    const entry = await healthChecksKeptFor(account, facilityId, at) ?? (madeAs ? await healthChecksKeptFor(account, facilityId, target) : null)
    let results = await sensitive.current?.kept()
    if (!results) {
      // The section isn't drawn (it couldn't be read just now): looked for all the same.
      const other = sensitiveKept ? await sensitiveKeptFor(account, facilityId, target) : null
      results = !other ? 'none' : other !== 'unreadable' && other.tests.some(({ test }) => stopOf(other, test)) ? 'stuck' : 'waiting'
    }
    const why = !entry || entry.state === 'waiting' ? '' : entry.state === 'clash' ? checksClashText(entry.personName || personName) : entry.refusal || SCREENING_INVALID
    // Kept here, and can't be read just now: not taken for sent.
    const unread = !sent && !entry && kept !== null && !await nothingKeptFor(account, facilityId, at)
    return { any: entry !== null || unread || results !== 'none', stuck: [why, results === 'stuck' ? RESULTS_NOT_SENT : ''].filter(Boolean) }
  }

  /**
   * To the next person: only once everything typed for this one is saved (at Health ID, or kept on this device), sensitive
   * results too. Anything else stays here, saying why. With any warning, a sensitive result to act on or something that can't
   * be sent as it is, it is saved at once all the same, and stays once with those words (`hold`): the next tap goes.
   * `withCarried`: pressed on "Save and next person", which saves what is named above it from the last person also with
   * nothing else typed; with nothing at all to save it just goes. Left meanwhile, by Back, it does nothing more: another
   * person's page may be open.
   */
  async function goOn(withCarried: boolean) {
    if (!next || goingOn.current || busy) return
    if (tooEarly()) return
    if (next.held) { next.go('saved'); return }
    const over = campaignOver ? { campaignEnded: true as const } : {}
    // The second of two quick taps, on the button that has just become "Next person": it is still the first one's.
    if ((hold && justNow(hold.at, NEXT_TAP_AFTER_MS)) || justNow(tookOffShown.current, NEXT_TAP_AFTER_MS)) return
    // The medicines just named were taken off, as their hour is over: read before going on.
    if (tookOffUnseen.current) {
      tookOffUnseen.current = false
      tookOffShown.current = Date.now()
      setSaid(bySave(CARRIED_PAST_TIME))
      focus(id('result'))
      return
    }
    // Typed before, and not on screen: never said to be saved, nor left without being asked.
    if (typedBefore && read.kind === 'loading') { setSaid(top(TYPED_STILL_LOADING)); return }
    if (typedBefore) {
      if (leaveHealthChecks()) next.go('stuck', over)
      return
    }
    if (!withCarried && untouched && (unsaved || unsavedSensitiveTests.current)) { checkCarried(); return }
    goingOn.current = true
    const during = meanwhile.current = saveBegins()
    // Typed in a box meanwhile, or gone back to one: this page isn't left behind their back.
    const goneBack = () => during.keysLost || inAnotherField(during)
    setLeaving(true)
    setResultsSaid('')
    try {
      let left: LeftAs = pending ? 'device' : 'saved'
      let sent = false
      let savedNow = false
      // Left with nothing typed, from the button at the top: what came from the last person was never this one's, and is said so.
      let noChecks = Boolean(untouched)
      // Kept for this page only, and said so: going on is the volunteer's to decide, as any other way out.
      let checksHere = false
      let resultsHere = false
      // Not taken as the campaign has ended, and on this page only: gone once they go on, so they are asked.
      let lost = false
      let resultsOff = false
      let stays = false
      const section = unsavedSensitiveTests.current ? sensitive.current : null
      const tab = now()
      signInRanOut.current = false
      if (unsaved || (withCarried && untouched)) {
        if (kept && !kept.durable && keptAs.current && sameForm(form, keptAs.current)) checksHere = true
        else {
          const outcome = await save()
          if (!alive.current) { await keepResults(section, during, tab); return }
          if (tab !== now()) return
          stays = outcome === 'stay'
          sent = outcome === 'saved'
          if (outcome === 'device') left = 'device'
          savedNow = true
        }
        noChecks = false
      }
      if (asideHere) checksHere = lost = true
      // Whatever became of the health checks: the results are saved by themselves.
      if (unsavedSensitiveTests.current) {
        const outcome = await saveResults()
        if (!alive.current) return
        if (outcome === 'stay' || endedIn(outcome)) stays = true
        else if (outcome === 'ask') { resultsHere = true; lost ||= Boolean(sensitive.current?.refusedHere()) }
        else if (outcome === 'off') resultsOff = true
        else if (outcome === 'device' && left === 'saved') left = 'device'
        savedNow = true
      }
      if (stays || goneBack()) { setSayNow({ saved: false, results: true }); return }
      if (!leaveHealthChecks(checksHere, resultsHere || resultsOff)) return
      if (resultsOff || lost) left = 'stuck'
      else if (checksHere || resultsHere) left = 'page'
      const waits = await stillHere(sent)
      if (!alive.current) return
      if (goneBack()) { setSayNow({ saved: false, results: true }); return }
      if (waits.any && left === 'saved') left = 'device'
      const words = [...toDoToday(savedNow || touched.current), ...(next.first ? [next.first] : []), ...notAllSent(waits.stuck)]
      // With no health checks served here the section isn't drawn: nowhere to say it, but on the new form.
      if (read.kind !== 'hidden' && words.length && heldFor.current !== JSON.stringify(words)) {
        setHold({ words, at: Date.now() })
        if (goneOn(during)) return
        heldFor.current = JSON.stringify(words)
        setToHold(true)
        return
      }
      next.go(waits.stuck.length ? 'stuck' : left, { ...(noChecks ? { noChecks } : medicinesSaved.current ? { medicines: medicinesSaved.current } : {}), ...over })
    } finally {
      goingOn.current = false
      setLeaving(false)
      saveEnds(during)
    }
  }

  /**
   * After someone else saved: reads their checks and keeps what this volunteer changed on top, marked, to save again.
   * Nothing typed is lost.
   */
  async function reloadKeeping() {
    const own = ownForm
    const before = base.current
    setReloadError('')
    setBusy(true)
    const during = saveBegins()
    let theirs: OutreachScreening | null
    let offers: Offered
    try {
      const answer = await staffApi.outreachScreening(facilityId, subject)
      theirs = answer?.screening ?? null
      offers = offeredIn(answer)
    } catch (caught) {
      // Nothing is replaced: the typing, and the way to try again, stay on the page.
      setReloadError(noSignal(caught) ? SCREENING_RELOAD_OFFLINE : errorText(caught, SCREENING_NOT_LOADED))
      if (!goneOn(during)) focus(errorId)
      return
    } finally {
      setBusy(false)
      saveEnds(during)
    }
    heardSince()
    setConflict(false)
    setOffered(offers)
    setRead({ kind: 'ready', screening: theirs })
    if (account) lastRead.set(readKey(account, facilityId, subject), { screening: theirs, readAt: new Date().toISOString(), offers })
    base.current = screeningForm(theirs)
    baseInput.current = theirs ? screeningInputOf(theirs) : null
    baseVersion.current = theirs?.version ?? null
    const merged = mergeOnto(base.current, own, before)
    openRow(...changedGroups(before, base.current))
    setCarried(null)
    show(merged.form)
    setSaid(top([merged.kept ? SCREENING_MERGED : '', untouched ? CARRIED_LEFT_OUT : ''].filter(Boolean).join(' ')))
  }

  function update<K extends keyof ScreeningForm>(field: K, value: ScreeningForm[K]) {
    setForm(current => ({ ...current, [field]: value }))
    // Medicines taken off by the clock are still said as typing goes on, until the next save.
    setSaid(current => (current.text === CARRIED_PAST_TIME ? current : top('')))
    typedAgain()
    // A red note goes as soon as its field (or a field saved with it, like a blood sugar's unit) is changed.
    const group = new Set<string>(field === 'medicines' ? [] : skippedFields(field))
    // "Type it again" is about its own box alone.
    const before = field === 'medicines' ? form.medicines : []
    const now = field === 'medicines' ? value as ScreeningForm['medicines'] : []
    const changed = (key: string) => {
      const [, at, box] = /^medicine-(.+)-(name|dose)$/.exec(key) ?? []
      if (!at) return key.startsWith('medicine-')
      const [was, is] = [before, now].map(rows => rows.find(row => row.key === at))
      return !was || !is || was[box as 'name' | 'dose'] !== is[box as 'name' | 'dose']
    }
    setProblems(previous => {
      const again = (key: string) => previous.errors[key as ScreeningField] === TYPE_AGAIN
      const stale = Object.keys(previous.errors).filter(key => key === field || (group.has(key) && !again(key))
        || (field === 'medicines' && key.startsWith('medicine-') && (!again(key) || changed(key))))
      if (!stale.length) return previous
      const errors = { ...previous.errors }
      for (const key of stale) delete errors[key as ScreeningField]
      return { errors, seq: previous.seq }
    })
  }

  function refuse(errors: Partial<Record<ScreeningField, string>>) {
    const first = firstRefused(errors, form.medicines)
    if (!first) return
    openRow(...groupsIn(errors))
    const here = document.activeElement?.id === id(first)
    setProblems(previous => ({ errors, alert: here ? first : undefined, seq: previous.seq + 1 }))
    if (!here && !goneOn(meanwhile.current)) focus(id(first))
  }

  /** Why a save was refused takes the focus, but never from a volunteer who went on: it is said, and shown, all the same. */
  function focusReason() {
    if (!goneOn(meanwhile.current)) focus(errorId)
  }

  async function save(): Promise<SaveOutcome> {
    if (busy || sending || read.kind !== 'ready') return 'stay'
    // Given up from here on, it is sent and kept no more: also while this phone is read first.
    const tab = now()
    tookOffUnseen.current = false
    setFormError('')
    setConflict(false)
    setReloadError('')
    setSaid(top(''))
    // Typed before the page reloaded, too: what is saved now was recorded here today, and its warnings hold "Next person".
    if (unsaved) touched.current = true
    // A phone asleep past the hour, say: nothing from the last person is saved that late.
    if (untouched && carried && !carried.tried && carried.until <= Date.now()) {
      removeCarried()
      setFormError(CARRIED_PAST_TIME)
      focusReason()
      return 'stay'
    }
    const { input: whole, errors, empty: nothing } = checkScreening(form, offered.fields)
    let input = whole
    let empty = nothing
    leftOut.current = null
    if (Object.keys(errors).length) {
      // Unfinished or wrong parts never stop the rest being saved: they are left out (what was saved before stays) and
      // stay on the page, marked, to finish and save again.
      const saved = baseInput.current
      const partial = withUnfinishedLeftOut(whole, errors, saved)
      const recorded = Object.values(partial.input).some(value => value !== null && value !== false)
      if (!recorded || (saved && sameInput(partial.input, saved))) { refuse(errors); return 'stay' }
      input = partial.input
      empty = false
      leftOut.current = { form, left: partial.left, errors }
    }
    setProblems(previous => (Object.keys(previous.errors).length ? { errors: {}, seq: previous.seq } : previous))
    // Saved checks can't be cleared here (Outreach keeps a screening once recorded): say how to mark them instead.
    if (empty && kept && !baseInput.current) return takeOffKept(kept.entryId)
    if (empty) { setFormError(baseInput.current ? SCREENING_CLEAR_HOW : NOTHING_RECORDED); focusReason(); return 'stay' }
    // Not read just now (no signal, or a registration still on this device): kept on this device, to send with signal.
    if (read.offline && keeps) {
      const lost = unsure.current
      return keep(input, { attempted: false, version: baseVersion.current, why: offlineWhy.current,
        previous: lost ? { input: lost.input, idempotencyKey: lost.key ?? '', version: lost.version ?? null } : undefined })
    }
    if (kept?.state === 'waiting' && !unsure.current) {
      // Kept on this device after a send with no answer: that one may have landed, and is looked for first (send), as this
      // volunteer's own and not someone else's. The very same again needs no look: it goes with its own key, once.
      setBusy(true)
      const found = await healthChecksEntry(kept.entryId)
      const lost = found.kind !== 'kept' ? undefined : !found.entry.attempted ? found.entry.previous : sameInput(found.entry.input, input) ? undefined
        : { input: found.entry.input, idempotencyKey: found.entry.idempotencyKey, version: typeof found.entry.baseVersion === 'number' ? found.entry.baseVersion : null }
      if (lost) unsure.current = { input: lost.input, version: lost.version ?? undefined, key: lost.idempotencyKey }
    }
    return send(input, read.screening?.version, undefined, 0, [], tab)
  }

  /**
   * What was just saved for this person is what the next one starts with, but only what was recorded today: never what an old
   * record held already. Not once signed out meanwhile (`tab`).
   */
  function carryOn(saved: OutreachScreeningInput, tab: number) {
    if (!account || tab !== now()) return
    const old = onRecord.current.filter(({ at }) => !sameLagosDay(at, Date.now())).map(({ input }) => formOfInput(input))
    const { mainComplaint, medicines } = formOfInput(saved)
    checksSaved(account, facilityId, { mainComplaint: old.some(one => one.mainComplaint === mainComplaint) ? '' : mainComplaint,
      medicines: old.reduce<readonly MedicineRow[]>((rows, one) => mergeMedicines([], rows, one.medicines), medicines) }, { ageYears, campaignId, subject })
  }

  /**
   * Everything kept on this device for them was taken off the form again: never sent, it goes. Sent once already (no
   * answer came), it may be on Health ID, where it can only be marked: said, and it stays to save.
   */
  async function takeOffKept(entryId: string): Promise<SaveOutcome> {
    if (!account) return 'stay'
    setBusy(true)
    ownSend.current = true
    let release: (() => void) | null = null
    let gone = false
    try {
      release = await claimChecks(entryId)
      if (!release) { setFormError(SCREENING_BUSY); focusReason(); return 'stay' }
      const found = await healthChecksEntry(entryId)
      gone = found.kind === 'gone'
      if (found.kind !== 'kept' || found.entry.attempted || found.entry.previous) {
        setFormError(found.kind === 'unreadable' ? CHECKS_UNREADABLE : SCREENING_CLEAR_HOW)
        focusReason()
        return 'stay'
      }
      // For the registration it was sent as, when that went while this page was open.
      await removeHealthChecksFor(account, facilityId, found.entry.target)
      if ((await healthChecksEntry(entryId)).kind !== 'gone') { setFormError(SCREENING_KEEP_FAILED); focusReason(); return 'stay' }
      // Taken off this person, it isn't offered to the next one either: what came from anyone else is.
      forgetCarriedChecks(account, facilityId, subject)
      attempt.current = null
      keptAs.current = null
      keptInput.current = null
      fromKept.current = false
      setKept(null)
      medicinesSaved.current = ''
      setFormError('')
      setSaid(bySave(SCREENING_TAKEN_OFF))
      return 'stay'
    } finally {
      release?.()
      ownSend.current = false
      setBusy(false)
      if (gone) void recheck(entryId)
    }
  }

  /**
   * Keeps a save on this device (with `keepOffline`), to send with signal: what to send, its key, the version it was
   * typed on, and an earlier send that may have landed. Waits while a sender has what is kept here already.
   */
  async function keep(input: OutreachScreeningInput, how: { attempted: boolean; version: number | null | 'unknown'; why?: WaitReason | SessionWait; tab?: number
    previous?: PendingHealthChecks['previous']; ended?: true }, typed: ScreeningForm = form): Promise<SaveOutcome> {
    if (!account) return 'stay'
    // Refused before, as the campaign has ended: kept beside these, to be told, and never sent with them.
    const beside = asideRef.current && asideRows(base.current, asideRef.current).length ? asideOn(base.current, asideRef.current) : null
    const signature = JSON.stringify([input, how.version])
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    const key = attempt.current.key
    // Signed out meanwhile, or the section left: nothing is kept for an account no longer here. A sign-in that ran out, or
    // their access to the group, takes the page away by itself, and what was typed must not go with it: kept, for that account only. Counted from when the
    // save was sent (`how.tab`): a sign-out while its answer was awaited is one too.
    const tab = how.tab ?? now()
    const up = givenUp.current
    const shut = how.why === 'session' || how.why === 'membership'
    signInRanOut.current = shut
    const gone = () => (!alive.current && !shut) || tab !== now()
    setBusy(true)
    let release: (() => void) | null = null
    try {
      if (kept) {
        release = await claimChecks(kept.entryId)
        if (!release) setSending(true)
        // A sender has them: waited for, a second at a time, for a while, and never once the section or the account went.
        for (let tries = 0; !release; tries += 1) {
          if (gone()) return 'stay'
          if (tries >= KEEP_WAIT_TRIES) {
            setSending(false)
            setFormError(SCREENING_BUSY)
            focusReason()
            return 'stay'
          }
          await new Promise(resolve => window.setTimeout(resolve, 1000))
          release = await claimChecks(kept.entryId)
        }
        setSending(false)
      }
      if (gone()) return 'stay'
      const { entry, durable } = await keepHealthChecks({ accountId: account, facilityId, target, personName, input, idempotencyKey: key,
        baseVersion: how.version, base: baseInput.current, form: keptForm(typed), previous: how.previous, attempted: how.attempted, ...(how.ended ? { ended: true } : {}),
        ...(campaignId ? { campaignId } : {}), ...(facility ? { corrects } : {}), ...(beside ? { notTaken: { form: keptForm(beside), base: baseInput.current } } : {}),
        wanted: () => up === givenUp.current, onWrite: (entry, before) => { written.current.push({ entry, before }) } })
      // Without a time still while the rest of it is sent, as the campaign has ended: given up meanwhile, it is taken off at once.
      const isWritten = () => { for (const one of written.current) one.at ??= Date.now() }
      if (!how.ended) isWritten()
      // Given up before it was written, or while it was: the phone has what it had before. Signed out: this tab keeps nothing of it.
      if (!entry || tab !== now()) return 'stay'
      unsure.current = null
      if (how.ended) {
        await sendOnceEnded(entry, durable, () => { release?.(); release = null }, tab)
        isWritten()
        return 'stay'
      }
      keptAs.current = typed
      keptInput.current = entry.input
      // What another page of this phone was refused for them is told here too.
      if (entry.notTaken && !asideRef.current?.page) setAside(asideOf(entry.notTaken, !durable))
      setCarried(null)
      if (entry.state === 'waiting') { nameSaved(entry.input); carryOn(entry.input, tab) }
      setKept({ entryId: entry.entryId, durable, state: entry.state, refusal: entry.refusal, afterRegistration: 'localCommandId' in entry.target })
      const unfinished = leftOut.current
      leftOut.current = null
      // What isn't kept to be sent stays in this tab, to come back. Here too: the page can go with the sign-in before it writes this.
      if (draftKey) writeTab(draftKey, unfinished || !durable ? draftOf(typed, entry.input, durable ? undefined : entry.entryId) : null)
      if (unfinished) setProblems(previous => ({ errors: unfinished.errors, seq: previous.seq + 1 }))
      setFormError('')
      const keptText = keptNotice(entry, durable, how.why)
      setSaid(bySave(unfinished ? `${keptText} ${keptExceptText(partsOf(unfinished.left))}` : keptText, entry.state === 'waiting' ? medicinesSaved.current : ''))
      // Some parts left out: focus on the first, its red note beside it.
      const first = unfinished ? firstRefused(unfinished.errors, unfinished.form.medicines) : undefined
      if (first) { openRow(...groupsIn(unfinished!.errors)); if (!goneOn(meanwhile.current)) { focus(id(first)); setCentre(id(first)) } }
      // Their access to the group has ended: read before going on, as it is not sent by itself until they are back.
      return unfinished || !durable || entry.state !== 'waiting' || how.why === 'membership' ? 'stay' : 'device'
    } catch {
      setFormError(SCREENING_KEEP_FAILED)
      focusReason()
      return 'stay'
    } finally {
      release?.()
      setBusy(false)
    }
  }

  /** Sends what Health ID refused as the campaign has ended without what changes a saved result, now that the phone has it all. Given up meanwhile (`tab`), nothing more goes. */
  async function sendOnceEnded(entry: PendingHealthChecks, durable: boolean, letGo: () => void, tab: number): Promise<void> {
    attempt.current = null
    leftOut.current = null
    if (draftKey) writeTab(draftKey, null)
    ownSend.current = true
    letGo()
    const outcome = await sendHealthChecksNow(entry.entryId, { wanted: () => tab === now() })
    ownSend.current = false
    // The phone has what it had before. Where the page stays all the same (a sign-out that failed), what was typed isn't saved.
    if (tab !== now()) return
    keptAs.current = formFromKept(entry.form)
    keptInput.current = entry.input
    signInRanOut.current = outcome.kind === 'unsent' && (outcome.reason === 'session' || outcome.reason === 'membership')
    if (!alive.current) return
    setKept({ entryId: entry.entryId, durable, state: 'waiting', afterRegistration: false })
    if (outcome.kind === 'gone') void load()
    else if (outcome.kind === 'busy') setSending(true)
    else {
      if (outcome.kind === 'unsent' || outcome.kind === 'waiting') setSaid(bySave(keptNotice(entry, durable, outcome.kind === 'unsent' ? outcome.reason : 'unavailable')))
      afterSend(outcome, entry, durable, true)
    }
    focusReason()
  }

  /** The same with nothing kept on this device (the hospital EHR's site): what was typed and refused stays on this page. */
  async function saveOnceEnded(input: OutreachScreeningInput, caught: unknown, typed: ScreeningForm, tab: number): Promise<SaveOutcome> {
    const before = base.current
    const beforeInput = baseInput.current
    const version = baseVersion.current
    attempt.current = null
    leftOut.current = null
    setBusy(true)
    try {
      const held = await saveWhatIsAllowed(facilityId, subject, input, baseInput.current, caught, () => tab === now())
      if (tab !== now()) return 'stay'
      if (!held) { setConflict(true); return 'stay' }
      heardSince()
      setRead({ kind: 'ready', screening: held.screening })
      noteServerTimes([held.screening?.updatedAt])
      if (account) lastRead.set(readKey(account, facilityId, subject), { screening: held.screening, readAt: new Date().toISOString(), offers: offeredRef.current })
      base.current = screeningForm(held.screening)
      baseInput.current = held.screening ? screeningInputOf(held.screening) : null
      baseVersion.current = held.screening?.version ?? null
      showEnded(asideOf(notHeldOf(held.screening, { input, base: beforeInput, form: keptForm(typed) }), true), stillTyped(base.current, typed, before), null)
      setSaid(bySave(CAMPAIGN_ENDED_REFUSED_PAGE))
      if (baseVersion.current !== version) onSaved?.()
    } catch (again) {
      // Not known what became of it: all of it stays typed here, and the next save is read against what Health ID holds.
      setFormError(noSignal(again) ? SCREENING_OFFLINE : errorText(again, SCREENING_FAILED))
    } finally {
      setBusy(false)
      focusReason()
    }
    return 'stay'
  }

  /**
   * Sends the checks. `typed`: the form they were checked from (for putting them on top of someone else's after a
   * clash); `round`: how many times they were put on top of someone else's already; `both`: the checks both changed.
   */
  async function send(input: OutreachScreeningInput, version: number | undefined, typed: ScreeningForm = ownForm, round = 0, both: readonly string[] = [], tab = now()): Promise<SaveOutcome> {
    if (unsure.current) {
      // The last save's answer was lost. Read what Outreach holds: if that save landed, carry on from its version
      // (or stop, when nothing changed since); if not, send this one on the version it was read at.
      const previous = unsure.current
      setBusy(true)
      let current: OutreachScreening | null | undefined
      try {
        current = (await staffApi.outreachScreening(facilityId, subject))?.screening ?? null
      } catch (caught) {
        setBusy(false)
        if ((noSignal(caught) || healthIdUnavailable(caught) || signInOver(caught)) && keeps) {
          // Kept on this device, with the lost save to look for before it is sent.
          return keep(input, { attempted: false, tab, version: version ?? null, why: sessionWaitOf(caught, facilityId) ?? (noSignal(caught) ? 'connection' : 'unavailable'),
            previous: { input: previous.input, idempotencyKey: previous.key ?? '', version: previous.version ?? null } }, round ? typed : form)
        }
        setFormError(noSignal(caught) ? SCREENING_OFFLINE : errorText(caught, SCREENING_FAILED))
        focusReason()
        return 'stay'
      }
      setBusy(false)
      unsure.current = null
      const held = current ? screeningInputOf(current) : null
      if (current && (current.version ?? 0) !== (previous.version ?? 0) && sameInput(held, previous.input)) {
        heardSince()
        setRead({ kind: 'ready', screening: current })
        base.current = screeningForm(current)
        baseInput.current = held
        baseVersion.current = current.version
        // A part left unfinished since stays as that save has it, not as it was before.
        if (leftOut.current) input = withUnfinishedLeftOut(input, leftOut.current.errors, held).input
        // With something kept on this device still, it goes on below, which takes that off.
        if (!kept && !leftOut.current && sameInput(held, input)) { setCarried(null); nameSaved(input); carryOn(input, tab); show(base.current); setSaid(bySave(SCREENING_SAVED, medicinesSaved.current)); onSaved?.(); return 'saved' }
        version = current.version
      }
    }
    // Given up while the lost one was looked for, or this phone was read: this one doesn't go.
    if (tab !== now()) { setBusy(false); return 'stay' }
    const signature = JSON.stringify([input, version ?? null])
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    setBusy(true)
    let keepNow: WaitReason | SessionWait | null = null
    // Whether it may have been stored all the same: not when it was refused for the sign-in, before it was looked at.
    let stored = true
    let rebaseNow = false
    let endedNow: unknown = null
    // What this tab kept of the typing as it was sent, and for whom: put right below where the page was left meanwhile.
    const [signedIn, wasKept, setOff] = [forgotten, draftKey ? JSON.stringify(readTab(draftKey)) : '', new Date().toISOString()]
    // Those kept here as it sets off, by their own key: the device's clock may be put right between the two saves.
    const had = keeps && account && (kept || fromKept.current) ? healthChecksKeptFor(account, facilityId, target) : null
    try {
      const answer = await staffApi.saveOutreachScreening(facilityId, subject, input, { idempotencyKey: attempt.current.key, version })
      heardSince()
      attempt.current = null
      unsure.current = null
      setRead({ kind: 'ready', screening: answer.screening })
      noteServerTimes([answer.screening.updatedAt])
      if (account) lastRead.set(readKey(account, facilityId, subject), { screening: answer.screening, readAt: new Date().toISOString(), offers: offeredRef.current })
      base.current = screeningForm(answer.screening)
      baseInput.current = screeningInputOf(answer.screening)
      baseVersion.current = answer.screening.version
      // Checks kept on this device for this registration (someone else's first, or refused, opened here): saved now.
      // But for what was refused as the campaign has ended: it stays there, to be told.
      if (keeps && account && (kept || fromKept.current)) {
        const last = asideRef.current
        const told = last && !last.page && asideRows(base.current, last).length ? { form: keptForm(asideOn(base.current, last)), base: baseInput.current } : null
        keptAs.current = null
        const stays = await leaveOnlyTold(account, facilityId, target, told, answer.screening, setOff, (await had)?.idempotencyKey)
        if (stays) {
          setKept(previous => previous && { ...previous, state: 'refused', refusal: CAMPAIGN_ENDED_REFUSED })
          if (!last?.page) setAside(asideOf(stays, false))
        } else {
          fromKept.current = false
          setKept(null)
          if (!last?.page) setAside(null)
        }
      }
      const unfinished = leftOut.current
      leftOut.current = null
      // Left meanwhile: opened again, what was saved now doesn't come back as typing that wasn't.
      const leaveInTab = (left: ScreeningForm) => { if (draftKey && !alive.current && signedIn === forgotten && JSON.stringify(readTab(draftKey)) === wasKept) writeTab(draftKey, draftOf(left, null)) }
      setCarried(null)
      nameSaved(baseInput.current)
      carryOn(baseInput.current, tab)
      if (unfinished) {
        const back: Record<string, unknown> = { ...base.current }
        for (const part of unfinished.left) {
          const key = part === 'medicinesGiven' ? 'medicines' : part
          back[key] = (unfinished.form as unknown as Record<string, unknown>)[key]
        }
        show(back as unknown as ScreeningForm)
        leaveInTab(back as unknown as ScreeningForm)
        setProblems(previous => ({ errors: unfinished.errors, seq: previous.seq + 1 }))
        const except = savedExceptText(partsOf(unfinished.left))
        setSaid(bySave(round ? `${savedOverText(both)} ${except}` : except, medicinesSaved.current))
        // Focus on the first part left out (M4), its red note beside it: the rest is saved.
        const first = firstRefused(unfinished.errors, unfinished.form.medicines)
        if (first) { openRow(...groupsIn(unfinished!.errors)); if (!goneOn(meanwhile.current)) { focus(id(first)); setCentre(id(first)) } }
      } else {
        show(base.current)
        leaveInTab(base.current)
        setSaid(bySave(round ? savedOverText(both) : SCREENING_SAVED, medicinesSaved.current))
      }
      onSaved?.()
      // Put on top of someone else's: said here, so the volunteer sees it before going on.
      return unfinished || round ? 'stay' : 'saved'
    } catch (caught) {
      // Not saved: the unfinished parts keep their red notes beside the reason.
      const unfinished = leftOut.current
      if (!(keeps && (noSignal(caught) || healthIdUnavailable(caught) || signInOver(caught)))) leftOut.current = null
      if (unfinished) setProblems(previous => ({ errors: unfinished.errors, seq: previous.seq + 1 }))
      const code = isHidApiError(caught) ? caught.code : ''
      if (code === CAMPAIGN_ENDED_CODE) endedNow = caught
      else if (code === 'OUTREACH_SCREENING_EXISTS' || code === 'VERSION_CONFLICT' || code === 'IF_MATCH_REQUIRED') {
        // Saved by someone else since this was read (409 first save, 412 a newer version, 428 a version that is not one):
        // their checks are read again and only this volunteer's changes are sent on top (below). After REBASE_ROUNDS,
        // what was typed stays on the page until the volunteer reloads.
        attempt.current = null
        // The unfinished parts go with it, to be named and kept if theirs can't be read as the sign-in ended (saveOnTheirs).
        if (round < REBASE_ROUNDS) { rebaseNow = true; leftOut.current = unfinished }
        else setConflict(true)
      } else if (code === 'OUTREACH_SCREENING_OUT_OF_RANGE') {
        const field = fieldNamedIn(isHidApiError(caught) ? caught.detail : null)
        if (field) refuse({ [field]: outOfRangeText(field) })
        else setFormError(SCREENING_OUT_OF_RANGE)
      } else if (code === 'OUTREACH_SCREENING_INCOMPLETE') setFormError(SCREENING_INCOMPLETE)
      else if (code === 'VALIDATION_FAILED') setFormError(SCREENING_INVALID)
      else if (code === 'IDEMPOTENCY_CONFLICT') { attempt.current = null; setFormError(SCREENING_CLASH) }
      else if (code === 'OUTREACH_REGISTRATION_REDACTED') setRedacted(true)
      else if (code === 'OUTREACH_REGISTRATION_NOT_FOUND') setFormError(SCREENING_NOT_FOUND)
      // With keepOffline, kept on this device (it may have landed: sent again with the same key, saved once), with no
      // signal and when Health ID can't take it just now alike, as registrations are.
      else if (noSignal(caught) && keeps) keepNow = 'connection'
      else if (healthIdUnavailable(caught) && keeps) keepNow = 'unavailable'
      else if (signInOver(caught) && keeps) { keepNow = sessionWaitOf(caught, facilityId); stored = !waitsForSignIn(caught) }
      else if (noSignal(caught)) { unsure.current = { input, version, key: attempt.current?.key }; setCarried(triedNow); setFormError(SCREENING_OFFLINE) }
      else {
        // A timeout, too many requests or a server fault may come after Outreach stored the save: checked before the next.
        if (isHidApiError(caught) && (caught.status === 408 || caught.status === 429 || caught.status >= 500)) { unsure.current = { input, version, key: attempt.current?.key }; setCarried(triedNow) }
        setFormError(errorText(caught, SCREENING_FAILED))
      }
      if (!keepNow && !rebaseNow && !endedNow && (code !== 'OUTREACH_SCREENING_OUT_OF_RANGE' || !fieldNamedIn(isHidApiError(caught) ? caught.detail : null))) focusReason()
    } finally {
      setBusy(false)
    }
    if (keepNow) return keep(input, { attempted: stored, tab, version: version ?? null, why: keepNow }, round ? typed : form)
    if (rebaseNow) return saveOnTheirs(input, version, typed, round, both, tab)
    if (endedNow) {
      const first = round ? asTyped.current : null
      if (!first) return keepOrSaveEnded(input, version, endedNow, round ? typed : form, tab)
      // Put on someone else's already: judged from what was typed and what it was typed on.
      base.current = first.base
      baseInput.current = first.baseInput
      return keepOrSaveEnded(first.sent, first.version, endedNow, first.typed, tab)
    }
    return 'stay'
  }

  /** The campaign has ended: what may still be saved goes, by way of the phone where these can be kept there, and the rest is told. Not once signed out, or left (`tab`). */
  const keepOrSaveEnded = async (input: OutreachScreeningInput, version: number | undefined, caught: unknown, typed: ScreeningForm, tab: number): Promise<SaveOutcome> =>
    (tab !== now() ? 'stay' : keeps ? keep(input, { attempted: false, tab, version: version ?? null, ended: true }, typed) : saveOnceEnded(input, caught, typed, tab))

  /**
   * After a clash: reads what Health ID holds now, puts this volunteer's changes on top (mergeOnto: each group of fields
   * saved together that they changed since their checks were read, taken whole; medicines merged), and sends that with a
   * new key on the version read. A part left unfinished is left out as on any save. The groups both changed differently
   * keep this volunteer's values, and are said (bothChanged). `typed` is without what came from the last person: they have
   * health checks already, so nothing of another's goes on them.
   */
  async function saveOnTheirs(sent: OutreachScreeningInput, version: number | undefined, typed: ScreeningForm, round: number, both: readonly string[], tab: number): Promise<SaveOutcome> {
    // Given up, or signed out, while it was on its way: what someone else saved stays as it is.
    if (tab !== now()) return 'stay'
    const before = base.current
    setBusy(true)
    let theirs: OutreachScreening | null
    let offers: Offered
    let apart: boolean
    try {
      const answer = await staffApi.outreachScreening(facilityId, subject)
      theirs = answer?.screening ?? null
      offers = offeredIn(answer)
      apart = await medicinesClashOnceEnded({ campaignId: campaignId ?? undefined, corrects, facilityId }, theirs, sent, baseInput.current)
    } catch (caught) {
      // What was typed is kept, to be put on theirs as it is sent; not once it was given up (`tab`).
      const why = keeps ? sessionWaitOf(caught, facilityId) : null
      if (why) return keep(sent, { attempted: false, tab, version: version ?? null, why }, typed)
      signInRanOut.current = signInOver(caught)
      // Not read: nothing is replaced, and the way to read theirs and try again stays on the page.
      setConflict(true)
      setReloadError(noSignal(caught) ? SCREENING_RELOAD_OFFLINE : errorText(caught, SCREENING_NOT_LOADED))
      leftOut.current = null
      focusReason()
      return 'stay'
    } finally {
      setBusy(false)
    }
    if (tab !== now()) return 'stay'
    // The campaign has ended, and a medicine corrected here was changed by them too: theirs stays, and the correction is told.
    if (apart) return keepOrSaveEnded(sent, version, null, typed, tab)
    if (round === 0) asTyped.current = { sent, version, typed, base: before, baseInput: baseInput.current }
    heardSince()
    setOffered(offers)
    setRead({ kind: 'ready', screening: theirs })
    if (account) lastRead.set(readKey(account, facilityId, subject), { screening: theirs, readAt: new Date().toISOString(), offers })
    base.current = screeningForm(theirs)
    baseInput.current = theirs ? screeningInputOf(theirs) : null
    baseVersion.current = theirs?.version ?? null
    const merged = mergeOnto(base.current, typed, before).form
    const words = [...new Set([...both, ...bothChanged(base.current, typed, before).map(key => PART_WORDS[key] ?? FIELD_LABELS[key as keyof typeof FIELD_LABELS] ?? key)])]
    setCarried(null)
    // What they changed is never left in a closed row.
    openRow(...changedGroups(before, base.current))
    show(merged)
    const { input: whole, errors } = checkScreening(merged, offers.fields)
    let input = whole
    leftOut.current = null
    if (Object.keys(errors).length) {
      const partial = withUnfinishedLeftOut(whole, errors, baseInput.current)
      input = partial.input
      leftOut.current = { form: merged, left: partial.left, errors }
    }
    if (theirs && sameInput(input, baseInput.current)) {
      // Their save holds everything this volunteer changed already: nothing more to send.
      const unfinished = leftOut.current
      leftOut.current = null
      if (unfinished) setProblems(previous => ({ errors: unfinished.errors, seq: previous.seq + 1 }))
      setSaid(bySave(untouched && sameForm(typed, before) ? '' : savedOverText(words)))
      if (untouched) setSaid(current => bySave([current.text, CARRIED_LEFT_OUT].filter(Boolean).join(' ')))
      onSaved?.()
      return 'stay'
    }
    await send(input, theirs?.version, merged, round + 1, words, tab)
    if (untouched) setSaid(current => ({ ...current, text: [current.text, CARRIED_LEFT_OUT].filter(Boolean).join(' ') }))
    return 'stay'
  }

  // The prompts for what is typed (never saved), judged by the person's age and sex as registered: each in the group of
  // the reading that gave it, and described to its fields (M5).
  const findings = canWrite ? screeningFindings(form, { ageYears, sex }) : []
  // The same for what was typed and not taken, as the campaign has ended: it is off the form, and the person still needs it.
  const notTakenFindings = findingsNotTaken()
  const warningId = (check: string) => id(`warning-${check}`)
  const warned = new Map<string, { readonly id: string; readonly level: string }>()
  for (const finding of findings) {
    for (const key of PROMPT_PLACE[finding.check]?.fields(form, finding) ?? []) {
      const before = warned.get(key)
      warned.set(key, { id: before ? `${before.id} ${warningId(finding.check)}` : warningId(finding.check),
        level: before?.level === 'refer' ? 'refer' : finding.level })
    }
  }
  /** The prompts of one group, each naming its reading. */
  const warningsIn = (group: string) => findingAlerts(findings.filter(finding => (PROMPT_PLACE[finding.check]?.group ?? 'vitals') === group), warningId)
  const field = (key: ScreeningField) => ({ error: problems.errors[key], alert: problems.alert === key, seq: problems.seq })
  const control = (key: ScreeningField, hint = false) => {
    const props = controlProps(id(key), problems.errors[key], hint)
    const warning = warned.get(key)
    if (!warning) return props
    // A reading outside the usual range: described by its prompt too, with a warning border (departments.css).
    return { ...props, 'aria-describedby': [props['aria-describedby'], warning.id].filter(Boolean).join(' '), 'data-warning': warning.level }
  }
  /** One group's closed row: what is filled in, and what in it needs looking at. */
  const unfinishedNow = new Set<string>(canWrite ? groupsIn(checkScreening(form, offered.fields).errors) : [])
  // No signal, and nothing of them read on this phone before: an empty row is never said to be "Not done".
  const emptyRow = read.kind === 'ready' && read.offline && !onDevice && baseVersion.current === 'unknown' ? SENSITIVE_NOT_SHOWN : NOT_DONE
  const rowOf = (group: ChecksGroup, title: string) => {
    const summary = groupSummary(group, form)
    return { id: id(group), title, summary: summary || emptyRow, done: summary !== '', open: row.shown.has(group),
      onToggle: (button: HTMLElement) => row.toggle(group, button, unfinishedNow), long: group === 'consultation' || group === 'medicines' || group === 'referral',
      needsChecking: unfinishedNow.has(group) || Object.keys(problems.errors).some(key => groupOfField(key) === group),
      tag: (group === 'consultation' && untouched?.mainComplaint) || (group === 'medicines' && untouched?.medicines.length) ? SAME_AS_LAST : undefined }
  }
  const working = busy || sending || leaving
  const readOnly = !canWrite || working
  // Once the campaign has ended: a saved value still on the form as saved. One changed before that was known can be put back.
  const keptFields = savedLocked ? lockedOnceEnded(base.current, form) : null
  const locked = (key: Exclude<keyof ScreeningForm, 'medicines'>) => readOnly || (keptFields?.has(key) === true && sameField(key, form[key], base.current[key]))
  /** What was added after a saved "Outcome or advice", which stays as it is; null where the box holds the whole text. */
  const added = savedLocked && base.current.outcome ? addedToOutcome(base.current.outcome, form.outcome) : null
  const outcomeControl = control('outcome', true)
  /** Saved, so never left empty again. */
  const stays = (key: Exclude<keyof ScreeningForm, 'medicines'>) => savedLocked && Boolean(base.current[key]) && Boolean(form[key])
  const putBack = (key: 'clinicianName' | 'referredTo') => { if (savedLocked && base.current[key] && !form[key].trim()) update(key, base.current[key]) }
  const savedMedicine = (row: MedicineRow) => (savedLocked ? base.current.medicines.find(({ key }) => key === row.key) : undefined)
  const numberInput = (key: 'bpSystolic' | 'bpDiastolic' | 'pulseBpm' | 'respiratoryRate' | 'spo2Percent' | 'temperatureC' | 'weightKg' | 'heightCm' | 'glucoseValue'
    | 'cholesterolValue' | 'haemoglobinGDl' | 'pcvPercent', decimals: boolean, hint = false) => (
    <EhrInput name={key} value={form[key]} readOnly={locked(key)} inputMode={decimals ? 'decimal' : 'numeric'} autoComplete="off" maxLength={7}
      onChange={event => update(key, event.target.value)} {...control(key, hint)}
      onBlur={key === 'heightCm' ? event => {
        // Whole centimetres only (Outreach takes an integer): a decimal typed is rounded as the field is left, but only
        // when the rounded height is one Outreach takes. A height in metres ("1.65") stays as typed, to be refused with
        // how to write it in centimetres, instead of becoming "2".
        const typed = event.target.value.trim().replace(',', '.')
        const rounded = Math.round(Number(typed))
        if (/^\d{1,4}\.\d+$/.test(typed) && rounded >= 30 && rounded <= 250) update('heightCm', String(rounded))
      } : undefined} />
  )
  const choice = <K extends 'glucoseUnit' | 'glucoseTiming' | 'glucoseMeterLimit' | 'cholesterolUnit' | 'cholesterolMeterLimit' | 'haemoglobinMeterLimit' | 'urineProtein'
    | 'urineGlucose' | 'malariaRdt' | 'bloodGroup' | 'hearingLeft' | 'hearingRight' | 'seenByClinician' | 'referred'>(
    key: K, options: ReadonlyArray<{ readonly value: string; readonly label: string }>, empty = true) => (
    <EhrSelect name={key} value={form[key]} disabled={locked(key)} onChange={event => update(key, event.target.value as ScreeningForm[K])} {...control(key)}>
      {/* The cholesterol unit has no "Not recorded": mmol/L is chosen until another is, so a reading never lacks its unit
          (no mg/dL cholesterol falls in the mmol/L range). A unit kept empty by an earlier build still shows as not chosen.
          The blood sugar unit starts at "Not recorded": a mg/dL meter's severe low falls in the mmol/L range, so it is
          never preselected (the clinical lead, hid-system#258, 17 Dec 2026). */}
      {(empty && !stays(key)) || !form[key] ? <option value="">Not recorded</option> : null}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </EhrSelect>
  )
  const bmi = bmiOf(form)
  const bmiImplausible = (ageYears === undefined || ageYears >= 18) && implausibleBmi(form)
  const saved = read.kind === 'ready' ? read.screening : null
  const offers = new Set<string>(offered.fields)
  const has = (key: string) => offers.has(key)

  const noticeIntent = notice === SCREENING_SAVED || notice === SCREENING_MERGED ? 'success' : notice === SCREENING_KEPT || notice === CHECK_CARRIED || notice === CARRIED_PAST_TIME ? 'warning'
    : keeps && read.kind === 'ready' && (read.offline || kept) ? 'info' : 'warning'
  // Beside Save: what the last press came to for the health checks, then for the test results typed.
  // Kept to be sent, and sent or refused since: never still said to wait.
  const resultsNow = (resultsSaid !== 'device' && resultsSaid !== 'membership') || resultsKept === 'waiting' ? resultsSaid : resultsKept === 'stuck' ? 'stay' : ''
  const checksSaid = said.bySave && notice ? noticeText : resultsNow && (unsaved || untouched) ? CHECKS_NOT_SAVED : ''
  // The campaign, or their access to the group, has ended: in the clinical lead's words, once for both sections.
  const endedWords = endedIn(resultsNow) ? ENDED_WORDS[resultsNow] : ''
  const footText = [checksSaid, resultsNow === 'saved' ? SENSITIVE_SAVED : resultsNow === 'device' ? RESULTS_KEPT
    : endedWords ? checksSaid.includes(endedWords) ? '' : endedWords : resultsNow ? resultsUnsaved ? RESULTS_NOT_SAVED : RESULTS_TO_READ : ''].filter(Boolean).join(' ')
  const endedSaid = Object.values(ENDED_WORDS).some(words => footText.includes(words))
  const footIntent = resultsNow === 'stay' || endedSaid || checksSaid === CHECKS_NOT_SAVED ? 'warning' : resultsNow === 'saved' && !checksSaid ? 'success'
    : resultsNow === 'device' && noticeIntent === 'success' ? 'info' : noticeIntent
  // Shown on a phone only, where Save is pinned (departments.css); Save is described by it everywhere.
  const unsavedNow = (unsaved || (Boolean(next) && resultsUnsaved)) && !working
  const unsavedNote = <span id={id('unsaved')} className="hid-ehr-dept-outreach-unsaved shrink-0 text-[13px] font-medium text-ink-2">{UNSAVED_CHANGES}</span>
  // Until the test results are saved too: every box is still locked.
  const saveText = sending ? 'Sending…' : working ? 'Saving…' : 'Save health checks'
  const saveNotes = [unsavedNow ? id('unsaved') : '', untouched ? id('from-last') : ''].filter(Boolean).join(' ')

  // Saved, and something has to be done for them today: said again beside the buttons before the next person (goOn).
  const holdNote = hold ? (
    <div id={id('hold')} tabIndex={-1} role="group" aria-label={next ? BEFORE_NEXT : TO_DO_TODAY} data-before-next className="flex max-h-[60vh] w-full flex-col gap-2 overflow-y-auto outline-none">
      {hold.words.map(({ title, lines, refer }) => (
        <Alert key={title} size="sm" intent={refer ? 'error' : 'warning'} title={title}>
          {lines.length === 1 ? lines[0] : <ul className="m-0 pl-5">{lines.map(line => <li key={line}>{line}</li>)}</ul>}</Alert>
      ))}
    </div>
  ) : null
  // The bar at the foot, with this in it, is drawn with the form only.
  // First what is for the person today, then what the save came to; but what isn't saved comes before both.
  const holdFirst = hold !== null && footIntent !== 'warning' && !(kept && !kept.durable) && !Object.keys(problems.errors).length
  const footDrawn = read.kind === 'ready' && !redacted && canWrite

  let body: ReactNode
  if (read.kind === 'loading') body = <p role="status" className="m-0 text-body text-ink-3">Loading health checks…</p>
  else if (redacted) body = <Alert intent="info" title="Details deleted">{SCREENING_REDACTED}</Alert>
  else if (read.kind === 'failed') {
    body = <div className="flex flex-col items-start gap-3"><ErrorBox message={read.text} />
      <Button onClick={() => { setRead({ kind: 'loading' }); void load() }}>Try again</Button></div>
  } else {
    body = (
      <form id={id('form')} className="flex flex-col gap-4" noValidate aria-labelledby={headingId} style={{ overflowAnchor: 'none' }} onSubmit={event => { event.preventDefault(); void (next ? saveAll() : saveChecks()) }}
        onKeyDownCapture={typedWhileSaving}
        onKeyDown={event => {
          // Enter in a box saves as ever, but never what came from the last person: that line may be out of sight, under a phone's
          // keyboard. Also while the keyboard is still suggesting a word: a phone's own Enter key can say so and still save.
          if (event.key !== 'Enter' || !untouched || !(event.target instanceof HTMLInputElement)) return
          event.preventDefault()
          if (!working) checkCarried()
        }}>
        {kept ? <span className="self-start"><Badge size="sm" tone={CHECKS_BADGE[kept.state].tone}>{CHECKS_BADGE[kept.state].label}</Badge></span> : null}
        {savedLocked && saved ? <Alert intent="info" live={false}>{CAMPAIGN_ENDED_READ_ONLY}</Alert> : null}
        {!canWrite && !saved ? <p className="m-0 text-body text-ink-2">No health checks recorded.</p> : null}
        <Group {...rowOf('vitals', 'Vital signs')} warnings={warningsIn('vitals')} note={bmiImplausible ? <p id={id('bmi')} className="m-0 text-body text-ink-1" aria-live="polite">{CHECK_WEIGHT_HEIGHT}</p> : null}>
          <div className="grid grid-cols-2 gap-3">
            <OutreachField id={id('bpSystolic')} label="Blood pressure, top number" hint="mmHg, like 120." {...field('bpSystolic')}>{numberInput('bpSystolic', false, true)}</OutreachField>
            <OutreachField id={id('bpDiastolic')} label="Blood pressure, bottom number" hint="mmHg, like 80." {...field('bpDiastolic')}>{numberInput('bpDiastolic', false, true)}</OutreachField>
            <OutreachField id={id('pulseBpm')} label="Pulse" hint="Beats a minute." {...field('pulseBpm')}>{numberInput('pulseBpm', false, true)}</OutreachField>
            {has('respiratoryRate') ? <OutreachField id={id('respiratoryRate')} label="Breathing rate" hint={BREATHING_HINT} {...field('respiratoryRate')}>
              {numberInput('respiratoryRate', false, true)}</OutreachField> : null}
            {has('spo2Percent') ? <OutreachField id={id('spo2Percent')} label="Oxygen level (SpO2 %)" hint={SPO2_HINT} {...field('spo2Percent')}>
              {numberInput('spo2Percent', false, true)}</OutreachField> : null}
            <OutreachField id={id('temperatureC')} label="Temperature" hint="°C, like 36.8." {...field('temperatureC')}>{numberInput('temperatureC', true, true)}</OutreachField>
            <OutreachField id={id('weightKg')} label="Weight" hint="kg, like 64.5." {...field('weightKg')}>{numberInput('weightKg', true, true)}</OutreachField>
            <OutreachField id={id('heightCm')} label="Height" hint="Whole centimetres, like 165." {...field('heightCm')}>{numberInput('heightCm', false, true)}</OutreachField>
          </div>
          {bmi && !bmiImplausible ? <p id={id('bmi')} className="m-0 text-body text-ink-2" aria-live="polite">BMI about <strong>{bmi}</strong> (worked out from weight and height; not saved).</p> : null}
        </Group>
        <Group {...rowOf('glucose', 'Blood sugar')} warnings={warningsIn('glucose')}>
          <div className="grid gap-3 @md:grid-cols-3">
            <OutreachField id={id('glucoseValue')} label="Reading" hint={has('glucoseMeterLimit') ? GLUCOSE_METER_HINT : GLUCOSE_HINT} {...field('glucoseValue')}>
              {numberInput('glucoseValue', true, true)}</OutreachField>
            <OutreachField id={id('glucoseUnit')} label="Unit" {...field('glucoseUnit')}>{choice('glucoseUnit', GLUCOSE_UNITS)}</OutreachField>
            <OutreachField id={id('glucoseTiming')} label="Fasting or random" {...field('glucoseTiming')}>{choice('glucoseTiming', GLUCOSE_TIMINGS)}</OutreachField>
          </div>
          {has('glucoseMeterLimit') ? <OutreachField id={id('glucoseMeterLimit')} label="Blood sugar meter showed LO or HI" hint={METER_LIMIT_HINT} {...field('glucoseMeterLimit')}>
            {choice('glucoseMeterLimit', METER_LIMITS)}</OutreachField> : null}
        </Group>
        {has('cholesterolValue') ? (
          <Group {...rowOf('cholesterol', 'Cholesterol')} warnings={warningsIn('cholesterol')}>
            <div className="grid gap-3 @md:grid-cols-2">
              <OutreachField id={id('cholesterolValue')} label="Cholesterol reading" hint={CHOLESTEROL_HINT} {...field('cholesterolValue')}>{numberInput('cholesterolValue', true, true)}</OutreachField>
              <OutreachField id={id('cholesterolUnit')} label="Cholesterol unit" {...field('cholesterolUnit')}>{choice('cholesterolUnit', CHOLESTEROL_UNITS, false)}</OutreachField>
            </div>
            {has('cholesterolMeterLimit') ? <OutreachField id={id('cholesterolMeterLimit')} label="Cholesterol meter showed LO or HI" hint={METER_LIMIT_HINT}
              {...field('cholesterolMeterLimit')}>{choice('cholesterolMeterLimit', METER_LIMITS)}</OutreachField> : null}
          </Group>
        ) : null}
        {has('haemoglobinGDl') || has('pcvPercent') ? (
          <Group {...rowOf('blood-count', 'Haemoglobin or PCV')} warnings={warningsIn('blood-count')}>
            <p className="m-0 text-body text-ink-2">{BLOOD_COUNT_HINT}</p>
            <div className="grid grid-cols-2 gap-3">
              {has('haemoglobinGDl') ? <OutreachField id={id('haemoglobinGDl')} label="Haemoglobin (g/dL)" hint="Like 12.5." {...field('haemoglobinGDl')}>
                {numberInput('haemoglobinGDl', true, true)}</OutreachField> : null}
              {has('pcvPercent') ? <OutreachField id={id('pcvPercent')} label="PCV (%)" hint="Whole numbers, like 36." {...field('pcvPercent')}>
                {numberInput('pcvPercent', false, true)}</OutreachField> : null}
            </div>
            {has('haemoglobinMeterLimit') ? <OutreachField id={id('haemoglobinMeterLimit')} label="Haemoglobin meter showed LO or HI" hint={METER_LIMIT_HINT}
              {...field('haemoglobinMeterLimit')}>{choice('haemoglobinMeterLimit', METER_LIMITS)}</OutreachField> : null}
          </Group>
        ) : null}
        {has('urineProtein') || has('urineGlucose') ? (
          <Group {...rowOf('urine', 'Urine test (dipstick)')} warnings={warningsIn('urine')}>
            <div className="grid grid-cols-2 gap-3">
              {has('urineProtein') ? <OutreachField id={id('urineProtein')} label="Urine protein" {...field('urineProtein')}>{choice('urineProtein', URINE_DIPSTICK)}</OutreachField> : null}
              {has('urineGlucose') ? <OutreachField id={id('urineGlucose')} label="Urine glucose" {...field('urineGlucose')}>{choice('urineGlucose', URINE_DIPSTICK)}</OutreachField> : null}
            </div>
          </Group>
        ) : null}
        <Group {...rowOf('malaria', 'Malaria test')}>
          <OutreachField id={id('malariaRdt')} label="Malaria rapid test (RDT)" hint={MALARIA_HINT} {...field('malariaRdt')}>{choice('malariaRdt', MALARIA)}</OutreachField>
        </Group>
        {/* Genotype is a sensitive test of its own since 0171 (SensitiveTests.tsx): only blood group stays here. */}
        <Group {...rowOf('blood-tests', 'Blood group')}>
          <div className="grid grid-cols-2 gap-3">
            <OutreachField id={id('bloodGroup')} label="Blood group" {...field('bloodGroup')}>{choice('bloodGroup', BLOOD_GROUP_CHOICES)}</OutreachField>
          </div>
        </Group>
        <Group {...rowOf('hearing', 'Hearing')}>
          <div className="grid grid-cols-2 gap-3">
            <OutreachField id={id('hearingLeft')} label="Left ear" {...field('hearingLeft')}>{choice('hearingLeft', HEARING)}</OutreachField>
            <OutreachField id={id('hearingRight')} label="Right ear" {...field('hearingRight')}>{choice('hearingRight', HEARING)}</OutreachField>
          </div>
        </Group>
        <Group {...rowOf('consultation', 'Consultation')}>
          <OutreachField id={id('mainComplaint')} label="Main complaint" hint={`In their words. Up to 200 characters. ${SENSITIVE_NOT_HERE}`} {...field('mainComplaint')}>
            <EhrInput name="mainComplaint" value={form.mainComplaint} readOnly={locked('mainComplaint')} maxLength={200} autoComplete="off"
              onChange={event => update('mainComplaint', event.target.value)} {...control('mainComplaint', true)} />
          </OutreachField>
          <OutreachField id={id('seenByClinician')} label="Seen by a clinician" {...field('seenByClinician')}>{choice('seenByClinician', YES_NO)}</OutreachField>
          {form.seenByClinician === 'yes' ? (
            <OutreachField id={id('clinicianName')} label="Clinician’s name" {...field('clinicianName')}>
              <EhrInput name="clinicianName" value={form.clinicianName} readOnly={readOnly} maxLength={100} autoComplete="off" autoCorrect="off" autoCapitalize="words" spellCheck={false}
                onBlur={() => putBack('clinicianName')} onChange={event => update('clinicianName', event.target.value)} {...control('clinicianName')} />
            </OutreachField>
          ) : null}
          <OutreachField id={id('outcome')} label="Outcome or advice" hint={`${added === null ? 'Up to 500 characters.' : OUTCOME_ADD_HINT} ${SENSITIVE_NOT_HERE}`} {...field('outcome')}>
            {/* Once the campaign has ended: the saved text as it is, and a box for what is added after it. */}
            {added === null ? null : <p id={id('outcome-saved')} className="m-0 mb-2 whitespace-pre-wrap rounded-lg bg-subtle p-3 text-body text-ink">{base.current.outcome}</p>}
            <EhrTextarea name="outcome" value={added ?? form.outcome} readOnly={locked('outcome')} rows={added === null ? 3 : 2} maxLength={added === null ? OUTCOME_MAX : Math.max(0, OUTCOME_MAX - base.current.outcome.length - 1)}
              onChange={event => update('outcome', added === null ? event.target.value : withAddedOutcome(base.current.outcome, event.target.value))}
              {...outcomeControl} aria-describedby={[added === null ? '' : id('outcome-saved'), outcomeControl['aria-describedby']].filter(Boolean).join(' ')} />
          </OutreachField>
        </Group>
        <Group {...rowOf('medicines', 'Medicines given')}>
          {form.medicines.length === 0 ? <p className="m-0 text-body text-ink-3">{emptyRow === NOT_DONE ? 'None recorded.' : `${emptyRow}.`}</p> : null}
          <ol className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Medicines given">
            {form.medicines.map((row, index) => (
              <li key={row.key} className="grid gap-3 rounded-lg bg-subtle p-3 @md:grid-cols-[1fr_1fr_auto] @md:items-end">
                <OutreachField id={id(`medicine-${row.key}-name`)} label={`Medicine ${index + 1}`} hint="Its name as given." {...field(`medicine-${row.key}-name`)}>
                  <EhrInput name={`medicine-${row.key}-name`} value={row.name} readOnly={readOnly || savedMedicine(row)?.name === row.name} maxLength={100} autoComplete="off" autoCorrect="off" autoCapitalize="words" spellCheck={false}
                    onChange={event => update('medicines', form.medicines.map(other => other.key === row.key ? renamed(other, event.target.value, carried, ownDose.current.has(row.key)) : other))}
                    {...control(`medicine-${row.key}-name`, true)} />
                </OutreachField>
                <OutreachField id={id(`medicine-${row.key}-dose`)} label={`Dose of medicine ${index + 1}`} hint="Like 500 mg twice a day for 3 days." {...field(`medicine-${row.key}-dose`)}>
                  <EhrInput name={`medicine-${row.key}-dose`} value={row.dose} readOnly={readOnly || Boolean(row.dose && savedMedicine(row)?.dose === row.dose)} maxLength={200} autoComplete="off"
                    onChange={event => {
                      // Typed as it came, it is as it came: a letter of the name off and on brings it back.
                      if (carried?.medicines.some(came => came.key === row.key && came.dose === event.target.value)) ownDose.current.delete(row.key)
                      else ownDose.current.add(row.key)
                      update('medicines', form.medicines.map(other => other.key === row.key ? { ...other, dose: event.target.value } : other))
                    }}
                    {...control(`medicine-${row.key}-dose`, true)} />
                </OutreachField>
                {canWrite && !savedMedicine(row) ? <Button variant="ghost" icon={Trash2} aria-label={`Remove medicine ${index + 1}`} className="self-start @md:self-end"
                  onClick={() => { if (!working) update('medicines', form.medicines.filter(other => other.key !== row.key)) }}>Remove</Button> : null}
              </li>
            ))}
          </ol>
          {canWrite && form.medicines.length < MEDICINES_LIMIT ? (
            <Button variant="soft" size="lg" block icon={Plus} onClick={() => {
              if (working) return
              const row = medicineRow()
              update('medicines', [...form.medicines, row])
              focus(id(`medicine-${row.key}-name`))
            }}>Add a medicine</Button>
          ) : null}
          {canWrite && form.medicines.length >= MEDICINES_LIMIT ? <p className="m-0 text-caption text-ink-3">Up to {MEDICINES_LIMIT} medicines.</p> : null}
        </Group>
        <Group {...rowOf('referral', 'Referral')}>
          <OutreachField id={id('referred')} label="Referred" {...field('referred')}>{choice('referred', YES_NO)}</OutreachField>
          {form.referred === 'yes' ? (
            <OutreachField id={id('referredTo')} label="Referred to" hint={`The hospital, clinic or service. ${SENSITIVE_NOT_HERE}`} {...field('referredTo')}>
              <EhrInput name="referredTo" value={form.referredTo} readOnly={readOnly} maxLength={200} autoComplete="off"
                onBlur={() => putBack('referredTo')} onChange={event => update('referredTo', event.target.value)} {...control('referredTo', true)} />
            </OutreachField>
          ) : null}
        </Group>
        <div id={errorId} tabIndex={-1} data-refused className="flex flex-col items-start gap-3 outline-none">
          <ErrorBox message={conflict ? reloadError || SCREENING_RELOADED : formError} />
          {conflict ? <Button aria-busy={busy || undefined} onClick={() => { if (!busy) void reloadKeeping() }}>Show their checks</Button> : null}
          {aside && typedAside.length ? (
            <div data-not-taken className="flex w-full flex-col gap-2 text-body text-ink">
              {formError || conflict || (said.bySave && (said.text === CAMPAIGN_ENDED_REFUSED || said.text === CAMPAIGN_ENDED_REFUSED_PAGE)) ? null : <p className="m-0">{aside.page ? CAMPAIGN_ENDED_REFUSED_PAGE : CAMPAIGN_ENDED_REFUSED}</p>}
              <p id={id('aside')} className="m-0 font-semibold">{TYPED_NOT_SAVED}</p>
              <ul aria-labelledby={id('aside')} className="m-0 flex list-none flex-col gap-1 p-0">{typedAside.map(({ label, value }) => <li key={`${label} ${value}`}><strong>{label}:</strong> {value}</li>)}</ul>
              {findingAlerts(eachNamed(notTakenFindings, findings, asideOn(form, aside), 'Typed, not saved'), check => id(`not-taken-${check}`))}
            </div>
          ) : null}
        </div>
        {canWrite ? (
          /*
           * Save, pinned to the foot of a phone's screen (M6; round 1's bar, index.css), with "Unsaved changes" beside it
           * while there is typing not saved, and what a press of Save came to just above it (M4), where the eye is. One
           * child, so the bottom menu stays (a registration's way back to the list). From 640px, as before: Save on the right.
           * On a person's page with "Next person", at the foot of that page all the way down it (PersonPage.tsx AtFoot).
           */
          <AtFoot atFoot={Boolean(next)}>
            <FormActions>
              <div data-foot-bar className="flex min-w-0 flex-col gap-2 sm:items-end">
                {holdFirst ? holdNote : null}
                <div role="status" id={id('result')} tabIndex={-1} data-save-result className="outline-none empty:-mb-2 sm:not-empty:min-w-72">
                  {footText ? <Alert size="sm" intent={footIntent} live={false} title={footText}>{null}</Alert> : null}
                </div>
                {holdFirst ? null : holdNote}
                {/* What the last person had, still on this form: named in full where it is saved, right above the button. */}
                {untouched ? (
                  <div role="group" id={id('carried')} tabIndex={-1} aria-label={SAME_AS_LAST} aria-describedby={id('from-last')} data-from-last-person className="flex w-full outline-none flex-wrap items-center justify-end gap-x-2 rounded-lg border border-notice-line bg-notice py-1 pr-1 pl-3 sm:w-auto sm:max-w-full">
                    <p id={id('from-last')} className="m-0 max-h-[30vh] min-w-0 flex-[1_1_12rem] overflow-y-auto py-1 text-[13px] leading-snug break-words text-ink"><strong className="font-medium">{ALSO_SAVED}</strong> {carriedText(untouched)}</p>
                    <span className="flex shrink-0 gap-1">
                      <Button aria-describedby={id('from-last')} onClick={() => {
                        if (working || tooEarly()) return
                        const [first] = untouched.medicines
                        openRow(first ? 'medicines' : 'consultation')
                        focus(id(first ? `medicine-${first.key}-name` : 'mainComplaint'))
                      }}>Change</Button>
                      <Button aria-describedby={id('from-last')} onClick={() => {
                        if (working || tooEarly()) return
                        if (account) forgetCarriedChecks(account, facilityId)
                        removeCarried()
                        focus(id('save'))
                      }}>Remove</Button>
                    </span>
                  </div>
                ) : null}
                {unsavedNow && next ? unsavedNote : null}
                <div data-save-buttons className="flex items-center gap-2 sm:gap-3">
                  {unsavedNow && !next ? unsavedNote : null}
                  <Button id={id('save')} type="submit" form={id('form')} variant={next ? 'secondary' : 'primary'} size="lg" className={cx('hid-ehr-dept-outreach-unavailable min-w-0', !next && 'flex-1')} aria-label={next ? saveText : undefined}
                    aria-busy={working || undefined} aria-disabled={working || undefined} aria-describedby={saveNotes || undefined}>
                    {next && !working ? 'Save' : saveText}</Button>
                  {next ? (
                    <Button variant="primary" size="lg" data-next-person className="hid-ehr-dept-outreach-unavailable min-w-0 flex-1" aria-busy={working || undefined}
                      aria-disabled={working || next.held || undefined} aria-describedby={saveNotes || undefined} onClick={() => void goOn(true)}>{hold && !unsaved && !untouched && !resultsUnsaved ? 'Next person' : 'Save and next person'}</Button>
                  ) : null}
                </div>
              </div>
            </FormActions>
          </AtFoot>
        ) : null}
      </form>
    )
  }

  // Sensitive tests (0171): their own section, only for a membership that may read them (or, in "No signal" mode, an
  // account the facts say could record them), and only for the tests Outreach says are switched on. On Health ID
  // Outreach's own site a save with no signal is kept on the phone, and a registration still on this device can have
  // them too; on the hospital EHR's site they need signal (SensitiveTests.tsx).
  const sensitiveOnDevice = keepSensitive && keeps
  const canReadSensitive = permissions.includes('outreach.sensitive-test.read') || (sensitiveOnDevice && knownSensitiveTests !== undefined)
  const canWriteSensitive = permissions.includes('outreach.sensitive-test.write') || (sensitiveOnDevice && knownSensitiveTests !== undefined)
  const sensitiveHere = canReadSensitive && read.kind === 'ready' && !redacted && (caseId && !pending ? true : Boolean(pending) && sensitiveOnDevice)

  return (<>
    <Card aria-labelledby={headingId} className="hid-ehr-dept-outreach-checks">
      <CardHeader as="h2" titleId={headingId} icon={HeartPulse} iconTone="brand" title="Health checks"
        description={saved ? `Last saved ${dateText(saved.updatedAt || saved.recordedAt)}.` : 'Record any checks done today. Leave out what wasn’t done.'} />
      <div className="flex flex-col gap-4 p-5">
        {/* Mounted throughout, so a save is announced. */}
        {footDrawn ? null : holdNote}
        <div role="status">{notice && !said.bySave ? <Alert intent={noticeIntent} live={false} title={noticeText}>{null}</Alert> : null}</div>
        {body}
      </div>
    </Card>
    {sensitiveHere && (Boolean(offered.sensitiveTests?.length) || sensitiveKept) && (caseId || pending) ? (
      <SensitiveTests key={`${facilityId}:${subject}`} facilityId={facilityId} caseId={pending ? undefined : caseId} pending={pending} tests={offered.sensitiveTests}
        sex={sex} ageYears={ageYears} canWrite={canWriteSensitive} accountId={account} membershipId={membershipId} keepOnDevice={sensitiveOnDevice} handleRef={sensitive} onTyped={typedAgain} onUnsaved={setResultsUnsaved} onKept={setResultsKept} onSave={resultsSaidBelow} locked={leaving}
        savedLocked={savedLocked} keptSaid={Boolean(saved)} onEnded={ended} />
    ) : null}
  </>)
}

/**
 * Health checks for a registration still waiting on this device (the queue's "Add health checks"), at an outreach group or a hospital's outreach team,
 * with signal or none: kept on this device and sent straight after the registration. `accountId` where the page has no
 * session ("No signal" mode).
 */
export function PendingHealthChecksPage({ facilityId, accountId, registration, knownFields, knownSensitiveTests, keepSensitive, onBack, onNext }: {
  readonly facilityId: string
  readonly accountId?: string
  /** The health check fields Outreach offered when last read ("No signal" mode's facts). */
  readonly knownFields?: readonly string[]
  /** The sensitive tests Outreach offered when last read ("No signal" mode's facts, Health ID Outreach's own site only). */
  readonly knownSensitiveTests?: readonly string[]
  /** As HealthChecks' (this site's own by default). */
  readonly keepSensitive?: boolean
  readonly registration: PendingRegistrationRef & { readonly name: string; readonly ageYears?: number; readonly sex?: string; readonly campaignId?: string }
  readonly onBack: () => void
  /** "Next person": their work is saved, and a new registration opens. */
  readonly onNext?: (saved: SavedPerson) => void
}) {
  const nextRef = useRef<(() => void) | null>(null)
  const next: NextPerson | undefined = onNext && { ref: nextRef, held: false, go: (left, said) => onNext(savedPerson(registration.name, left, said)) }
  return (
    <PersonPage name={registration.name} about={personAbout(registration)} onBack={() => { if (leaveHealthChecks()) onBack() }} onNext={next && (() => nextRef.current?.())}>
      <p className="hid-ehr-dept-muted m-0 mb-4">Health checks. Their registration is saved on this device, waiting to be sent.</p>
      <HealthChecks key={registration.localCommandId} next={next} campaignId={registration.campaignId} facilityId={facilityId} accountId={accountId} canWrite keepOffline personName={registration.name} ageYears={registration.ageYears} sex={registration.sex}
        knownFields={knownFields} knownSensitiveTests={knownSensitiveTests} {...(keepSensitive === undefined ? {} : { keepSensitive })}
        pending={{ localCommandId: registration.localCommandId, temporaryPatientId: registration.temporaryPatientId }} />
    </PersonPage>
  )
}

/** Why health checks kept on this device can't be sent where they are: their registration was not accepted. */
export const CHECKS_REGISTRATION_REFUSED = 'Health ID did not accept this person’s registration, so these health checks can’t be sent with it.'
/** Health checks that can go with another registration on this device. */
export const CHECKS_MOVE_HOW = 'Registered this person again on this device? Move these health checks to their new registration, and they are sent with it.'
/** The same, with no registration on this device to move them to. */
export const CHECKS_MOVE_LATER = 'To send them, register this person again, then come back here to move these health checks to the new registration. Or write the readings on paper.'
export const CHECKS_MOVE_TAKEN = 'That registration has health checks saved on this device already. Open them from Saved on this device, or choose another registration.'
export const CHECKS_MOVE_FAILED = 'The health checks couldn’t be moved. Please try again.'
export const CHECKS_MOVE_CHOOSE = 'Choose the registration to move them to.'
/** Health checks moved to another registration on this device. */
export function checksMovedText(name: string): string {
  return `Health checks moved to ${name}’s registration. They are sent after it.`
}

/**
 * Health checks kept on this device that can't be sent where they are (their registration was not accepted, or is no
 * longer on this device; or Health ID refused them, or someone else saved first), read only: each reading in the form's
 * words, to write down. Ones never sent (kept for a registration on this device) can be moved to another registration
 * still waiting on this device (the person registered again), and are sent with it. With no signal as with signal.
 */
export function KeptHealthChecksPage({ entry, registrationRefused = false, moveTo, onMoved, onBack }: {
  readonly entry: PendingHealthChecks
  /** Kept for a registration Health ID did not accept. */
  readonly registrationRefused?: boolean
  /** Registrations still waiting on this device with no health checks kept: where these can be moved. */
  readonly moveTo: readonly PendingRegistration[]
  /** They were moved to `to`. */
  readonly onMoved: (to: PendingRegistration) => void
  readonly onBack: () => void
}) {
  const [chosen, setChosen] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const focus = useFocusById()
  const told = refusedAsEnded(entry) ? entry : entry.notTaken
  const readings = [...(refusedAsEnded(entry) ? [] : readingsOf(entry.form)), ...(told ? readingsNotSaved(told.form, formOfInput(told.base)) : [])]
  // Judged without their age and sex, which aren't kept with these (as for anyone whose age isn't known).
  const notTakenFindings = told ? findingsNotIn(screeningFindings(formOfInput(told.base)), formFromKept(told.form), {}) : []
  const movable = 'localCommandId' in entry.target
  const why = registrationRefused ? CHECKS_REGISTRATION_REFUSED : entry.state === 'clash' ? checksClashText(entry.personName) : entry.refusal ?? ''
  const name = entry.personName || 'Someone registered'

  async function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const to = moveTo.find(registration => registration.localCommandId === chosen)
    if (!to) { setError(CHECKS_MOVE_CHOOSE); focus('outreach-kept-checks-move-to'); return }
    setError('')
    setBusy(true)
    try {
      const outcome = await moveHealthChecks(entry.accountId, entry.facilityId, entry.entryId, to)
      if (outcome === 'moved') { onMoved(to); return }
      if (outcome === 'gone') { onBack(); return }
      setError(CHECKS_MOVE_TAKEN)
    } catch {
      setError(CHECKS_MOVE_FAILED)
    } finally {
      setBusy(false)
    }
    focus('outreach-kept-checks-move-error')
  }

  return (
    <DeptPage title={`${name}: health checks`} description={`Saved on this device ${dateText(entry.savedAt)}. Not sent to Health ID.`} onBack={onBack}>
      <div className="flex flex-col gap-4">
        {why ? <Alert intent="warning" title="These health checks can’t be sent as they are">{why}</Alert> : null}
        <Card aria-labelledby="outreach-kept-checks-heading">
          <CardHeader as="h2" titleId="outreach-kept-checks-heading" icon={HeartPulse} iconTone="brand" title="Readings"
            description="As typed on this device, unfinished parts too." />
          <div className="p-5">
            {readings.length === 0 ? <p className="m-0 text-body text-ink-2">No readings were recorded.</p> : (
              <dl className="m-0 grid gap-x-4 gap-y-2 @md:grid-cols-[minmax(0,14rem)_1fr]">
                {readings.map(row => <div key={`${row.label} ${row.value}`} className="contents">
                  <dt className="text-[13px] text-ink-3">{row.label}</dt>
                  <dd className="m-0 text-body text-ink break-words">{row.value}</dd>
                </div>)}
              </dl>
            )}
            {notTakenFindings.length ? <div className="mt-4 flex flex-col gap-2">{findingAlerts(notTakenFindings, check => `outreach-kept-checks-${check}`)}</div> : null}
          </div>
        </Card>
        {movable ? (
          <Card aria-labelledby="outreach-kept-checks-move-heading">
            <CardHeader as="h2" titleId="outreach-kept-checks-move-heading" title="Send them with a new registration"
              description={moveTo.length > 0 ? CHECKS_MOVE_HOW : CHECKS_MOVE_LATER} />
            {moveTo.length > 0 ? (
              <form className="flex flex-col gap-3 p-5" noValidate aria-labelledby="outreach-kept-checks-move-heading" onSubmit={event => void move(event)}>
                <OutreachField id="outreach-kept-checks-move-to" label="Registration saved on this device">
                  <EhrSelect value={chosen} disabled={busy} onChange={event => { setChosen(event.target.value); setError('') }}
                    {...controlProps('outreach-kept-checks-move-to', undefined)}>
                    <option value="">Choose a registration</option>
                    {moveTo.map(registration => <option key={registration.localCommandId} value={registration.localCommandId}>
                      {`${registration.input.fullName}, saved ${dateText(registration.savedAt)}`}</option>)}
                  </EhrSelect>
                </OutreachField>
                <div id="outreach-kept-checks-move-error" tabIndex={-1} className="outline-none"><ErrorBox message={error} /></div>
                <FormActions sticky={false}>
                  <Button type="submit" variant="primary" aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Moving…' : 'Move health checks'}</Button>
                </FormActions>
              </form>
            ) : null}
          </Card>
        ) : null}
      </div>
    </DeptPage>
  )
}

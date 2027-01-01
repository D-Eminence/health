import { formatDateTime } from '@hid/ui/display'
import { isHidApiError } from '@hid/http'
import type { LabAbnormalFlag, LabExecution, LabResult, LabResultRevision, LabSpecimen } from '../../../staff/api'
import type { FlagLevel } from '../../../kasuwa/parts'
import { typedNumber } from '../../../typedNumber'

/*
 * The lab's rules that are not screens: reading a reference range and the flag a value earns against it, the plain words
 * for each flag, whether a refusal leaves read access to results in doubt (then they are hidden), and taking a Health
 * ID or phone number as typed and sending it clean. The range, flag and access rules are the Laboratory page's, unchanged.
 */

/** Who or what one of two ranges is for: "13-17 (M), 12-16 (F)", "3.9-5.5 (fasting) 3.9-7.8 (random)". */
const FOR_WHOM = new RegExp(String.raw`\b(?:${[
  'm|f|(?:fe)?males?|(?:wo)?m[ae]n|boys?|girls?|adults?|child(?:ren)?|infants?|neonates?|newborns?|elderly',
  'years?|yrs?|months?|weeks?|wks?|days?',
  'pregnan(?:t|cy)|trimesters?|follicular|luteal|mid-?cycle|ovulat(?:ion|ory)|(?:pre|post)-?menopaus(?:e|al)|(?:non-?)?smokers?',
  'fasting|fasted|random|post-?prandial|after (?:food|(?:a )?meals?)|morning|evening',
  'negative|positive|reactive|equivocal|indeterminate|borderline',
].join('|')})\b`, 'i')

/**
 * Whether what follows the limits says that they aren't the whole range. It then sets no limit, so no flag: read as 150, a
 * count of 90000 was "Normal" against "> 150 000", and 1000 "High" against "<10^5".
 */
function readsOtherwise(rest: string, limits: readonly string[]): boolean {
  // Thousands with a space. Not the "109" of "109/L", which is 10⁹ with its small figure lost.
  return /^[\s'’](?!10[369]\s*\/)\d{3}(?!\d)/.test(rest)
    // 10^5, 10⁵, 10*5, 1e5; a titre, 1:80 or 1/80 ("0-1/100 WBC" is a range).
    || /^\s*(?:\^|\*\*?\d(?!\d)|[⁰¹²³⁴-⁹]|e[+-]?\d|:\s*\d)/i.test(rest) || (limits.length === 1 && limits[0] === '1' && /^\s*\/\s*\d/.test(rest))
    // Two ranges, one for each sex, age or moment, or side by side.
    || (FOR_WHOM.test(rest) && /[<>≤≥]\s*=?\s*\d|\d\s*(?:-|–|—|to)\s*\d/i.test(rest)) || /^\s*[,;/|]\s*\d+(?:[.,]\d+)*\s*(?:-|–|—|to)\s*\d/i.test(rest)
    // Any other second range or limit, but not the same one again in brackets: "(40-75%)", "(120-160 g/L)".
    || /[<>≤≥]\s*=?\s*\d|\d\s*(?:-|–|—|to)\s*\d|^\s*(?:-|–|—|to)\s*\d/i.test(rest.replace(/\(\s*[<>≤≥]?\s*=?\s*\d[^()]*\)/g, ' '))
    // "<1 x 10^5"
    || (limits.length === 1 && limits[0] === '1' && /^\s*[x×*]\s*10\s*(?:\^\s*[45]|[⁴⁵])/i.test(rest))
}

/**
 * A reference range as a lab writes it ("12-16", "12 – 16", "<5", "≤ 5", ">10"), as its bounds; null when it can't be
 * read as numbers (then no flag is set from it).
 */
export function parseRange(range: string): { low?: number; high?: number } | null {
  const text = range.trim()
  const between = /^(-?\d+(?:[.,]\d+)*)\s*(?:-|–|—|to)\s*(-?\d+(?:[.,]\d+)*)/i.exec(text)
  const below = /^(?:<|≤|<=)\s*(-?\d+(?:[.,]\d+)*)/.exec(text)
  const above = /^(?:>|≥|>=)\s*(-?\d+(?:[.,]\d+)*)/.exec(text)
  const found = between ?? below ?? above
  if (!found) return null
  const limits = found.slice(1)
  if (readsOtherwise(text.slice(found[0].length), limits) || limits.every(limit => /^\d{1,3}\.000$/.test(limit))
    // Thousands with a point, "3.500-11.000"; not "1.005-1.030" or "0.270-4.200".
    || (limits.every(limit => /^[1-9]\d{0,2}\.\d{3}$/.test(limit)) && Number(limits.at(-1)) >= 2)) return null
  const [first, second] = [typedNumber(found[1]!), between ? typedNumber(between[2]!) : null]
  if (first === null || (between && second === null)) return null
  if (second !== null && first > second) return null
  return between ? { low: first, high: second! } : below ? { high: first } : { low: first }
}

/**
 * Counted in thousands or millions, in the range after its limits or in the unit: "x10^3/uL", "x 10⁹/L", "10*9/L", "109/L" (10⁹
 * with its small figure lost), "10(9)/L", "K/µL", "x1000/uL", "million/mm3". Not 10^6/L, also as "10^6 cells/L": that is one cell in
 * a µL, as for the cells of spinal fluid. Nor "G/L", which many write for grams.
 */
const IN_THOUSANDS = /(?:^|[^\d.,])10\s*(?:\^|\*{1,2}|e\+?|\()?\s*(?:0?(?:3|9|12)(?!\d)|³|⁹|¹²|(?:0?6(?!\d)|⁶)(?!\)?\s*(?:(?:cells?|[wr]bcs?|leu[ck]ocytes?)\s*)?(?:\/|per\b)\s*l(?:it(?:re|er)s?)?\b))|[x×*]\s*1,?000\b|\b[km]\s*\/\s*(?:(?:[uµμ]|mc)l|ml|mm|cmm|cu)|\b(?:thou(?:sands?)?|mill(?:ions?)?)\b/i
const IN_MILLIONS = /(?:^|[^\d.,])10\s*(?:\^|\*{1,2}|e\+?|\()?\s*(?:0?(?:6|12)(?!\d)|⁶|¹²)|\bm\s*\/|\bmill(?:ions?)?\b/i
/** Counted one by one: "/uL", "cells/mm3", "per cmm". */
const PER_VOLUME = /(?:\/|\bper\b)\s*(?:(?:[uµμ]|mc)l|mm\s*(?:\^?3|³)|cmm|cu\.?\s*mm)/i
const LIMITS = /^\s*[<>≤≥]?\s*=?\s*-?[\d.,]+(?:\s*(?:-|–|—|to)\s*-?[\d.,]+)?/i

const against = (number: number, { low, high }: { readonly low?: number; readonly high?: number }): 'low' | 'high' | 'normal' =>
  low !== undefined && number < low ? 'low' : high !== undefined && number > high ? 'high' : 'normal'

/**
 * Why a number and its range give no flag, both given: the range can't be read, or the two look counted differently, one in
 * full and one in thousands, and it matters. 250000 was "High" against "150-400 x10^3/uL", and 7.5 "Low" against "4000-11000 /uL".
 * Only for cells counted in a volume: 200 U/L against "5320-12920" is Low. And only where the other way of counting gives
 * another flag: 85000 /mm3 is High against "4-11" either way. A unit in thousands is believed up to what patients have: 60 times
 * the range for white cells of any kind, 5 times for platelets. So 180 x10^9/L against "4-11" is High, and 200 against "0.5-1.5"
 * has no flag. Where both can be true (250 x10^3/uL against "4000-11000"), the laboratory chooses: one is far too high, the
 * other far too low.
 */
export function noFlagBecause(number: number, range: string, unit = ''): 'unread' | 'counted' | null {
  const bounds = parseRange(range)
  if (!bounds) return 'unread'
  const rest = range.replace(LIMITS, '')
  const [unitInThousands, rangeInThousands] = [IN_THOUSANDS.test(unit), IN_THOUSANDS.test(rest)]
  const named = unitInThousands || rangeInThousands
  if (number <= 0 || (!named && !PER_VOLUME.test(`${rest} ${unit}`))) return null
  const { low, high } = bounds
  const written = against(number, bounds), limit = high ?? low ?? 0
  if (low !== undefined && low >= 1000) {
    // The range in full: is the number in thousands, or for red cells and sperm in millions?
    const meant = number * (low >= 1_000_000 ? 1_000_000 : 1000), other = against(meant, bounds)
    if (written !== 'low' || other === 'low') return null
    // "60 cells/uL" against "1500-5500" is as it says, unless it would be normal the other way: 7.5 against "4000-11000".
    const most = low >= 1_000_000 ? 100 * limit : low >= 100_000 ? 2_000_000 : 500_000
    return (named ? meant <= Math.min(most, 100 * limit) : other === 'normal' && number < low / 20 && meant <= 10 * limit) ? 'counted' : null
  }
  // The range in thousands, by its words or its numbers: white cells and red cells, platelets, or part of a cell ("1.0-4.8").
  const looksIt = low !== undefined && ((low >= 2 && limit <= 20) || (low >= 120 && low <= 200 && limit >= 350 && limit <= 500))
    || [low, high].some(one => one !== undefined && !Number.isInteger(one))
  if (!named && !looksIt) return null
  const meant = number / (IN_MILLIONS.test(`${rest} ${unit}`) || (number >= 1_000_000 && limit <= 20) ? 1_000_000 : 1000)
  if (against(meant, bounds) === written) return null
  // The number's own unit says thousands, or it has none and its range does.
  const believed = unitInThousands || (rangeInThousands && !unit.trim())
  const inFull = number >= 1000 && number >= (believed ? 5 : 2) * limit
  const farAbove = number >= 100 && number >= (believed ? 60 : 15) * limit
  // "90 /uL" against "4-11 x10^9/L": the unit itself says that it is counted the other way.
  const unitSaysSo = written !== 'low' && !unitInThousands && PER_VOLUME.test(unit) && number >= 50 && number >= 2 * limit
  return inFull || farAbove || unitSaysSo ? 'counted' : null
}

/** The flag a number earns against its reference range, or null when either is missing or gives none (noFlagBecause). */
export function flagFromRange(value: string, range: string, unit = ''): LabAbnormalFlag | null {
  const number = typedNumber(value)
  const bounds = parseRange(range)
  if (number === null || !bounds || noFlagBecause(number, range, unit)) return null
  return against(number, bounds)
}

export const ABNORMAL_FLAGS: readonly LabAbnormalFlag[] = ['unknown', 'normal', 'high', 'low', 'abnormal', 'critical_candidate']

/** Each flag in plain words. */
export const FLAG_WORDS: Readonly<Record<LabAbnormalFlag, string>> = {
  unknown: 'Not set', normal: 'Normal', high: 'High', low: 'Low', abnormal: 'Abnormal', critical_candidate: 'Possibly critical',
}

/** A Lab flag as the shared Flag part draws it; null for normal and not set (nothing to call out). */
export function flagLevel(flag: LabAbnormalFlag): FlagLevel | null {
  switch (flag) {
    case 'high': return 'high'
    case 'low': return 'low'
    case 'abnormal': return 'abnormal'
    case 'critical_candidate': return 'critical'
    default: return null
  }
}

/** A revision's value as typed: a number, or the text. */
export function revisionText(revision: LabResultRevision): string {
  return revision.resultType === 'numeric' ? String(revision.numericValue ?? '') : revision.textValue ?? ''
}

/**
 * Lab keeps a reason only of 3 to 500 characters: why a sample is registered or rejected, a test started, and a result
 * checked, released or corrected (hid-system 0019, 0020 and 0021). A shorter one is refused there, so it is refused here
 * first, at its field.
 */
export const REASON_MIN = 3
export const REASON_SHORT = 'Write at least 3 characters.'

/** A reason's length as Lab counts it: characters, not UTF-16 units, after trimming. */
export function reasonLength(reason: string): number {
  return [...reason.trim()].length
}

/** What a reason typed for the laboratory says at its field, or '' where Lab takes it: `missing` when nothing was typed. */
export const reasonProblem = (reason: string, missing: string): string =>
  !reason.trim() ? missing : reasonLength(reason) < REASON_MIN ? REASON_SHORT : ''

/**
 * A 409 that says only that the person who entered a result can't check it: nothing changed, so there is nothing to read
 * again. The others about who may check or release (hid-system 0187) come where the facility's One-person lab switch, or
 * who entered the result, isn't as it was read: those are read again.
 */
const WHO_CHECKS = 'LAB_RESULT_VERIFIER_NOT_INDEPENDENT'

/**
 * Whether a refused step may mean that the request moved on since it was read (412, or a 409 that isn't about who may do
 * it): a colleague did the step first, or an earlier press did it and its answer was lost. The page reads it again then,
 * as pressing again fails the same way. A few 409s have another cause (the bill isn't paid, the order from another facility
 * is closed): the request then reads unchanged, and only the step says why.
 */
export const changedMeanwhile = (error: unknown): boolean => isHidApiError(error)
  && (error.status === 412 || (error.status === 409 && error.code !== WHO_CHECKS))

/** A sample, or a test with its result, as it is shown: every step recorded on it changes this. */
export const asShown = (on: LabSpecimen | LabExecution): string => JSON.stringify([on.id, on.status, on.version,
  ...('test' in on ? [on.result?.currentVersion, on.result?.status] : [])])

/** Said where the request, read again after such a refusal, is no longer as it was: this step was not recorded. */
export const CHANGED_FIRST = 'This request was changed somewhere else first, so your step was not saved. Check below what is recorded before you go on.'
/** The same where an earlier press on the same sample or test may be the one recorded, so it says neither. */
export const MOVED_ON = 'This request changed a moment ago. Check below what is recorded before you go on.'
/** Over the words of a result typed before (typedResult), where the request didn't change: nothing else says that they may not be saved. */
export const TYPED_BEFORE = 'What was typed here may not be saved. Check below what is recorded.'

/**
 * What was typed for a result that wasn't saved, once its form is gone, a line each: "You typed: 13.2 g/dL", then the
 * range where it isn't the saved one, the flag where it was chosen by hand, and the reason. '' where nothing was typed.
 */
export function typedResult({ value, unit, range, flag, reason }: {
  readonly value: string; readonly unit: string; readonly range: string; readonly flag: LabAbnormalFlag | null; readonly reason: string
}): string {
  const lines = [range.trim() && `Reference range: ${range.trim()}`, flag && `Flag: ${FLAG_WORDS[flag]}`, reason.trim() && `Reason: ${reason.trim()}`].filter(Boolean)
  const first = value.trim() && ` ${[value.trim(), unit.trim()].filter(Boolean).join(' ')}`
  return first || lines.length > 0 ? [`You typed:${first}`, ...lines].join('\n') : ''
}

/** A correction waiting to be checked: until it is released, everyone outside the lab still sees the earlier result. */
export const correctionWaiting = (result: LabResult | null | undefined) => Boolean(result
  && result.currentReleasedVersion != null && result.currentReleasedVersion !== result.currentVersion)

export type LabResultsHiddenReason = 'denied' | 'unverified' | 'signedOut'

/**
 * Whether an error leaves read access to these results in doubt. A refusal, or a record that is no longer visible, means
 * access ended. No answer at all (outage, network failure, timeout, server error) means it could not be confirmed, and an
 * ended session (401, after the client's own refresh failed) means the person must sign in again. A request answered on
 * its merits (400, 409, 412, 422, 429) means none of these.
 */
export function labResultsReadDoubt(error: unknown): LabResultsHiddenReason | null {
  if (!isHidApiError(error)) return 'unverified'
  if (error.status === 403 || error.status === 404) return 'denied'
  if (error.status === 401) return 'signedOut'
  if (error.status === 0 || error.status === 408 || error.status >= 500) return 'unverified'
  return null
}

export const LAB_RESULTS_HIDDEN: Record<LabResultsHiddenReason, string> = {
  denied: 'You can’t see lab results for this patient right now. They stay hidden until your access is back.',
  unverified: 'Lab results are hidden because access to them could not be checked right now. Refresh to check again.',
  signedOut: 'Lab results are hidden because your session has ended. Sign in again to view them.',
}

/** "hid-ada 2345", "HIDADA2345" → "HID-ADA2345" (Postel: take it messy, send it clean). */
export function normalizeHealthId(text: string): string {
  const compact = text.toUpperCase().replace(/[\s_-]+/g, '')
  return compact.startsWith('HID') ? `HID-${compact.slice(3)}` : compact
}

/** A Nigerian phone number with or without +234, as digits with its country code: "0803 123 4567" → "+2348031234567". */
export function normalizePhone(text: string): string {
  const digits = text.replace(/[^\d+]/g, '')
  if (digits.startsWith('+')) return digits
  if (digits.startsWith('234')) return `+${digits}`
  if (digits.startsWith('0')) return `+234${digits.slice(1)}`
  return digits
}

/** A date and time for a label or slip: "31 Oct 2026, 14:05". */
export function stampText(iso: string | null | undefined): string {
  return formatDateTime(iso || new Date(), iso ?? '')
}

/*
 * The classic Laboratory page's words for each step on a request (staff/routes/Operations.tsx AccessionForm,
 * SpecimenAction, ExecutionCard, ExecutionPanel, ResultEntry and ResultGovernance), word for word: the blue steps send the
 * same requests and say the same thing when they are done or refused (parity rows 10, 12, 12a, 3.3-67, 3.3-68). Only the
 * word classic used for a result not yet verified is said as "not yet verified" (house rule: never that word on screen).
 */

/** Registering the sample (classic: create a specimen accession). The reason starts empty, as on classic. */
export const ACCESSION_WORDS = {
  type: 'Specimen type',
  reason: 'Reason',
  missing: 'Enter a specimen type and clinical reason.',
  button: 'Create accession',
  /** Classic's busy words on Create accession (Operations.tsx AccessionForm, parity 12). */
  creating: 'Creating…',
  failed: 'Accession could not be created.',
} as const

/** What classic says once an accession is created. */
export function accessionCreatedText(accessionNumber: string): string {
  return `Accession ${accessionNumber} created.`
}

/**
 * A specimen's custody steps (classic SpecimenAction): collect or receive it, or reject it. Lab rejects only a sample
 * already taken (hid-system 0019:184-185), so the blue steps offer Reject only once it is collected (labSteps.tsx).
 */
export const SPECIMEN_WORDS = {
  collect: 'Mark collected',
  receive: 'Mark received',
  reject: 'Reject specimen',
  /** Classic's busy words on its "Record step" (Operations.tsx SpecimenTransitionForm, parity 12), on each step's button. */
  saving: 'Saving…',
  notes: 'Notes or condition',
  rejectReason: 'Rejection reason',
  rejectMissing: 'Enter a rejection reason.',
  collected: 'Specimen marked collected.',
  received: 'Specimen marked received.',
  rejected: 'Specimen rejected.',
  failed: 'Specimen could not be updated. Refresh and try again.',
} as const

/** Starting and finishing a test (classic: an analytical execution). */
export const EXECUTION_WORDS = {
  started: 'Analytical execution started.',
  startFailed: 'Execution could not be started. Refresh the specimen first.',
  completed: 'Analytical execution was completed.',
  completeFailed: 'Execution could not be completed. Refresh before retrying.',
} as const

/** Entering or correcting a result. */
export const RESULT_WORDS = {
  entered: 'A result was recorded, not yet verified.',
  corrected: 'A new result revision was recorded, not yet verified.',
  failed: 'Result could not be recorded. Refresh before retrying.',
  /** The save step's button and its confirm (classic's "Record unverified result" and "Record new revision", parity 3.3-68). */
  record: 'Record result, not yet verified',
  correct: 'Record new revision',
} as const

/** Verifying or releasing a result (classic ResultGovernance). */
export const DECISION_WORDS = {
  failed: 'Decision could not be recorded. Refresh before retrying.',
  verified: 'This exact result version was verified.',
  released: 'This exact verified result version was released.',
} as const

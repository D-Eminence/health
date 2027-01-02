import { ageInMonths, ageInYears, lagosClock, lagosDay, type Moment } from '@hid/ui/display'
import type { FlagLevel } from '../../../kasuwa/parts'
import type { VitalMeasurement } from '../../../staff/api'
import type { PatientFacts } from '../parts/PatientHeader'
import { CHILD_RANGES_SIGNED, CHILD_VITAL_RANGES, ESTIMATED_AGE_FROM_MONTHS } from './childRanges'

/*
 * Common adult reference ranges for vital signs, used only to flag a value for a second look. They are adult defaults,
 * not a diagnosis: pregnancy, athletes and many conditions have other normals, and the clinician decides. A child has limits
 * of their own (childRanges.ts): what is marked goes by the age when the reading was taken (vitalsAge).
 * One table and one rule, so every screen that shows a vital flags it the same way, and says in the same words where it
 * doesn't (marksNote).
 *
 * Where the children's limits can't be used (a young child's estimated age), fever, a low temperature and low oxygen are
 * marked by the two numbers below all the same. A healthy child isn't at 38.0 °C either, and Outreach goes by the same two at
 * every age (clinicalLines.ts). For oxygen WHO has the same two for a child (childRanges.ts says where).
 */
export interface VitalRange {
  /** At or above: high. */
  readonly highFrom?: number
  /** Above: high (for ranges whose limit is itself normal). */
  readonly highAbove?: number
  /** Below: low. */
  readonly lowBelow?: number
  /** Below: critical. */
  readonly criticalBelow?: number
}

export const ADULT_VITAL_RANGES: Readonly<Partial<Record<VitalMeasurement, VitalRange>>> = {
  systolicMmhg: { highFrom: 140, lowBelow: 90 },
  diastolicMmhg: { highFrom: 90, lowBelow: 60 },
  pulseBpm: { highAbove: 100, lowBelow: 50 },
  temperatureC: { highFrom: 38.0, lowBelow: 35.5 },
  respiratoryRate: { highAbove: 20, lowBelow: 12 },
  oxygenSaturationPercent: { lowBelow: 94, criticalBelow: 90 },
}

/** The adult ranges, and the BMI, are for people of this age and over. */
export const ADULT_FROM_YEARS = 18

/** Whose ranges one reading goes by. Made by vitalsAge alone. */
export interface VitalsAge {
  /** The patient's age when the reading was taken; 'unknown' where no age can be worked out from the date of birth. */
  readonly group: 'adult' | 'child' | 'unknown'
  /** The patient is an adult today: a reading taken as a child is then an old one, and the sentence says that. */
  readonly adultToday: boolean
  /** The age comes from an estimate, not from a date of birth that someone gave. */
  readonly estimated: boolean
  /** A child's completed months when the reading was taken, for the limits by age; null for anyone else. */
  readonly months: number | null
}

type BirthFacts = Pick<PatientFacts, 'dateOfBirth' | 'dateOfBirthEstimated'>

/**
 * Completed months at a moment, null where they can't be worked out. An estimated date of birth is 1 July of the year the
 * estimate gives (see patientFacts), so its day and month mean nothing: it counts by the calendar year. Someone put down
 * as 18 is 18 all that year, not 17 until July, and keeps an adult's marks.
 */
function monthsAt({ dateOfBirth, dateOfBirthEstimated }: BirthFacts, at: Moment): number | null {
  if (!dateOfBirthEstimated) return ageInMonths(dateOfBirth, at)
  const clock = lagosClock(at)
  const years = clock ? ageInYears(dateOfBirth, `${clock.year}-12-31`) : null
  return years === null ? null : years * 12
}

/**
 * The age one reading goes by: the patient's when it was taken, never today's, so a reading taken at 17 isn't marked by
 * the adult ranges a year later. A reading without a time, or timed before the date of birth, goes by today's age. A date
 * of birth that hasn't come yet is taken for a newborn's: none is registered, so the computer's clock is likely behind.
 */
export function vitalsAge(facts: BirthFacts, takenAt: Moment, today: Moment = Date.now()): VitalsAge {
  const newborn = !!facts.dateOfBirth && lagosDay(facts.dateOfBirth) > lagosDay(today) ? 0 : null
  const now = monthsAt(facts, today) ?? newborn
  const then = (takenAt ? monthsAt(facts, takenAt) : null) ?? newborn
  const months = then ?? now
  const group = months === null ? 'unknown' : months < ADULT_FROM_YEARS * 12 ? 'child' : 'adult'
  return {
    group,
    adultToday: now !== null && now >= ADULT_FROM_YEARS * 12,
    estimated: months !== null && facts.dateOfBirthEstimated === true,
    months: group === 'child' ? months : null,
  }
}

/**
 * Only while the limits for children are switched off (CHILD_RANGES_SIGNED is null): a child's marks go by adults' ranges, and
 * an unmarked value would read as a normal one. Each of the two says what is marked as well: the temperature and oxygen.
 */
export const NO_MARKS_FOR_A_CHILD = 'Only temperature and SpO₂ are marked for a child. High and Low aren’t marked for the other values, and the BMI isn’t worked out: the ranges here are for adults. A value without a mark may still be too high or too low.'
/** The same for an adult's readings from before they were 18. */
export const NO_MARKS_BEFORE_18 = 'In readings taken before the age of 18 only temperature and SpO₂ are marked. High and Low aren’t marked for the other values, and the BMI isn’t worked out: the ranges here are for adults. A value without a mark may still be too high or too low.'
/**
 * Without an age the adult marks stay, so an adult who can't say how old they are keeps them; the page says so. For a child
 * some of them may be wrong, not all: it doesn't tell anyone to set a mark aside. Low oxygen has the same limits at every age;
 * a child's temperature has others (childRanges.ts).
 */
export const MARKS_WITHOUT_AN_AGE = 'This patient’s age isn’t known, so High, Low, Critical and the BMI are worked out as for an adult. For a child the SpO₂ marks still apply; others may be wrong or missing.'
/** Added for a child whose age someone estimated (an unknown patient): they may be older or younger than it says. */
export const AGE_ESTIMATED = 'This patient’s age is an estimate.'
/** The same for an adult, whose marks stay: at any age, as how far off a guess may be isn't for the page to say. */
export const MARKS_BY_AN_ESTIMATED_AGE = `${AGE_ESTIMATED} High, Low, Critical and the BMI are worked out as for an adult.`

/** In place of the two about a child, as the limits for children are signed. They name what childRanges.ts has no limit for. */
export const MARKS_BY_A_CHILDS_AGE = 'High, Low and Critical go by limits for a child’s age, not an adult’s. Low diastolic pressure isn’t marked, nor high blood pressure under 1 year, and the BMI isn’t worked out.'
export const MARKS_BEFORE_18_BY_AGE = 'Readings taken before the age of 18 are marked High, Low or Critical by limits for a child’s age, not an adult’s. In them low diastolic pressure isn’t marked, nor high blood pressure under 1 year, and the BMI isn’t worked out.'
/** A young child's estimated age is too rough for limits by the month. */
export const NO_MARKS_UNDER_2_ESTIMATED = 'Only temperature and SpO₂ are marked for a child under 2 whose age is an estimate, and the BMI isn’t worked out. A value without a mark may still be too high or too low.'
export const ESTIMATED_BEFORE_2 = 'This patient’s age is an estimate, so in readings from before the age of 2 only temperature and SpO₂ are marked, by an adult’s limits.'

/** Marked by the adult table's numbers wherever the children's isn't used, so at every age. */
const AT_EVERY_AGE: readonly VitalMeasurement[] = ['temperatureC', 'oxygenSaturationPercent']

/** An estimated age under 2 years: no mark by the limits for children either. */
const tooYoungToEstimate = (age: VitalsAge) => age.estimated && (age.months ?? 0) < ESTIMATED_AGE_FROM_MONTHS

/**
 * What a page or card says about the marks on one patient's readings, given the age each goes by; null where there is
 * nothing to say: no readings, or those of an adult with a date of birth.
 */
export function marksNote(ages: readonly VitalsAge[]): string | null {
  const asAChild = ages.filter(age => age.group === 'child')
  const [child] = asAChild
  if (child && CHILD_RANGES_SIGNED) {
    if (!child.adultToday && asAChild.every(tooYoungToEstimate)) return NO_MARKS_UNDER_2_ESTIMATED
    const said = child.adultToday ? MARKS_BEFORE_18_BY_AGE : MARKS_BY_A_CHILDS_AGE
    return !child.estimated ? said : `${said} ${asAChild.some(tooYoungToEstimate) ? ESTIMATED_BEFORE_2 : AGE_ESTIMATED}`
  }
  if (child) {
    const said = child.adultToday ? NO_MARKS_BEFORE_18 : NO_MARKS_FOR_A_CHILD
    return child.estimated ? `${said} ${AGE_ESTIMATED}` : said
  }
  if (ages.some(age => age.group === 'unknown')) return MARKS_WITHOUT_AN_AGE
  return ages.some(age => age.estimated) ? MARKS_BY_AN_ESTIMATED_AGE : null
}

/**
 * The range a measurement goes by at an age. An adult's, also without an age, is the adult table's alone. A child's is the
 * table by completed months, as it is signed; none where it has no limit for the age, and under 2 years where
 * the age is an estimate. The temperature and oxygen have a range at every age: where the children's table isn't used, the adult one's.
 */
function rangeFor(name: VitalMeasurement, age: VitalsAge): VitalRange | undefined {
  if (age.group !== 'child') return ADULT_VITAL_RANGES[name]
  const { months } = age
  if (!CHILD_RANGES_SIGNED || months === null || tooYoungToEstimate(age)) return AT_EVERY_AGE.includes(name) ? ADULT_VITAL_RANGES[name] : undefined
  const bands = (CHILD_VITAL_RANGES[name] ?? []).filter(band => months >= band.fromMonths && months <= band.toMonths)
  // A low and a high limit of the same age may stand in two bands.
  return Object.assign({}, ...bands) as VitalRange
}

/**
 * The flag for one measurement against the range for the age, or null when it is in range, not recorded or not a number,
 * and where no range applies (rangeFor). Without an age the adult range is used, and the page says so (marksNote).
 */
export function vitalFlag(name: VitalMeasurement, value: unknown, age: VitalsAge): FlagLevel | null {
  const range = rangeFor(name, age)
  if (!range || value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isFinite(number)) return null
  if (range.criticalBelow !== undefined && number < range.criticalBelow) return 'critical'
  if (range.lowBelow !== undefined && number < range.lowBelow) return 'low'
  if (range.highFrom !== undefined && number >= range.highFrom) return 'high'
  if (range.highAbove !== undefined && number > range.highAbove) return 'high'
  return null
}

const RANK: Readonly<Record<FlagLevel, number>> = { critical: 3, high: 2, low: 2, abnormal: 1 }

/** The more serious of two flags (blood pressure is one reading of two numbers). */
export function worstFlag(...flags: ReadonlyArray<FlagLevel | null>): FlagLevel | null {
  let worst: FlagLevel | null = null
  for (const flag of flags) if (flag && (!worst || RANK[flag] > RANK[worst])) worst = flag
  return worst
}

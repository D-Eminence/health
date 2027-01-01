import { ageInYears, type Moment } from '@hid/ui/display'
import type { FlagLevel } from '../../../kasuwa/parts'
import type { VitalMeasurement } from '../../../staff/api'
import type { PatientFacts } from '../parts/PatientHeader'

/*
 * Common adult reference ranges for vital signs, used only to flag a value for a second look. They are adult defaults,
 * not a diagnosis: pregnancy, athletes and many conditions have other normals, and the clinician decides. They are not
 * used for a child: what is marked goes by the age when the reading was taken (vitalsAge). One table and one rule, so
 * every screen that shows a vital flags it the same way, and says in the same words where it doesn't (marksNote).
 */
interface Range {
  /** At or above: high. */
  readonly highFrom?: number
  /** Above: high (for ranges whose limit is itself normal). */
  readonly highAbove?: number
  /** Below: low. */
  readonly lowBelow?: number
  /** Below: critical. */
  readonly criticalBelow?: number
}

export const ADULT_VITAL_RANGES: Readonly<Partial<Record<VitalMeasurement, Range>>> = {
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
}

/**
 * The age one reading goes by: the patient's when it was taken, never today's, so a reading taken at 17 isn't marked by
 * the adult ranges a year later. A reading without a time, or timed before the date of birth, goes by today's age.
 */
export function vitalsAge(facts: Pick<PatientFacts, 'dateOfBirth' | 'dateOfBirthEstimated'>, takenAt: Moment, today: Moment = Date.now()): VitalsAge {
  const now = ageInYears(facts.dateOfBirth, today)
  const then = (takenAt ? ageInYears(facts.dateOfBirth, takenAt) : null) ?? now
  return {
    group: then === null ? 'unknown' : then < ADULT_FROM_YEARS ? 'child' : 'adult',
    adultToday: now !== null && now >= ADULT_FROM_YEARS,
    estimated: then !== null && facts.dateOfBirthEstimated === true,
  }
}

/** In a child's vitals: the marks and the BMI go by adults' ranges, and an unmarked value would read as a normal one. */
export const NO_MARKS_FOR_A_CHILD = 'High and Low aren’t marked for a child, and the BMI isn’t worked out: the ranges here are for adults.'
/** The same for an adult's readings from before they were 18. */
export const NO_MARKS_BEFORE_18 = 'Readings taken before the age of 18 aren’t marked High or Low, and their BMI isn’t worked out: the ranges here are for adults.'
/** Without an age the adult marks stay, so an adult who can't say how old they are keeps them; the page says so. */
export const MARKS_WITHOUT_AN_AGE = 'This patient’s age isn’t known, so High, Low and the BMI are worked out as for an adult. They don’t apply to a child.'
/** Added for a child whose age someone estimated (an unknown patient): they may be older or younger than it says. */
export const AGE_ESTIMATED = 'This patient’s age is an estimate.'

/**
 * What a page or card says once about the marks on one patient's readings, given the age each goes by; null where there
 * is nothing to say: an adult's readings, or none.
 */
export function marksNote(ages: readonly VitalsAge[]): string | null {
  const child = ages.find(age => age.group === 'child')
  if (child) {
    const said = child.adultToday ? NO_MARKS_BEFORE_18 : NO_MARKS_FOR_A_CHILD
    return child.estimated ? `${said} ${AGE_ESTIMATED}` : said
  }
  return ages.some(age => age.group === 'unknown') ? MARKS_WITHOUT_AN_AGE : null
}

/**
 * The flag for one measurement against the adult range, or null when it is in range, not recorded or not a number, and
 * for a child. Without an age the adult range is used, and the page says so (marksNote).
 */
export function vitalFlag(name: VitalMeasurement, value: unknown, age: VitalsAge): FlagLevel | null {
  if (age.group === 'child') return null
  const range = ADULT_VITAL_RANGES[name]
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

import type { VitalMeasurement } from '../../../staff/api'
import type { VitalRange } from './ranges'

/*
 * Limits for a child's vital signs, by age: SUGGESTED, NOT SIGNED. No clinical lead has agreed to them, and while
 * CHILD_RANGES_SIGNED is null no page reads them: a child's reading has no High or Low. Each block names where its
 * numbers come from; none is there without a source. Where no source was found there is no limit, and so no mark:
 * a low diastolic pressure at any age, a high blood pressure under 1 year.
 *
 * To switch them on, the clinical lead's name, the day and the version go into CHILD_RANGES_SIGNED. Every page then
 * follows, as each already asks the one rule in ranges.ts, and its sentence says that the marks go by a child's age. The
 * BMI stays left out: a child's needs charts by age and sex.
 */

/** Who agreed to the table, when, and to which version of it. */
export interface ChildRangesSigned {
  readonly by: string
  /** The day, as "2027-01-31". */
  readonly on: string
  readonly version: string
}

/** The one switch: null is off. */
export const CHILD_RANGES_SIGNED: ChildRangesSigned | null = null

/** Limits for the completed months `fromMonths` to `toMonths`, both included. */
export interface ChildBand extends VitalRange {
  readonly fromMonths: number
  readonly toMonths: number
}

/**
 * From this age on a child whose age is an estimate goes by the table. Under it a guess of a year moves every limit, so
 * nothing is marked. Suggested with the table, and signed with it.
 */
export const ESTIMATED_AGE_FROM_MONTHS = 24

/** All the ages the table is for: birth to the day before the 18th birthday. */
const ANY_AGE = { fromMonths: 0, toMonths: 215 } as const

export const CHILD_VITAL_RANGES: Readonly<Partial<Record<VitalMeasurement, readonly ChildBand[]>>> = {
  /*
   * From 2 months on, the lines of Outreach's health checks (departments/outreach/clinicalLines.ts, signed for those on
   * 17 December 2026; fast breathing is WHO's). Under 2 months, 60 or more: WHO 2022, page 185, and WHO 2019.
   */
  respiratoryRate: [
    { fromMonths: 0, toMonths: 1, lowBelow: 25, highFrom: 60 },
    { fromMonths: 2, toMonths: 11, lowBelow: 25, highFrom: 50 },
    { fromMonths: 12, toMonths: 71, lowBelow: 20, highFrom: 40 },
    { fromMonths: 72, toMonths: 143, lowBelow: 15, highFrom: 30 },
    { fromMonths: 144, toMonths: 215, lowBelow: 12, highAbove: 20 },
  ],
  pulseBpm: [
    // To 6 years: WHO, Pocket book of hospital care for children, 2013, Table 30, page 261.
    { fromMonths: 0, toMonths: 11, lowBelow: 100, highAbove: 160 },
    { fromMonths: 12, toMonths: 35, lowBelow: 90, highAbove: 150 },
    { fromMonths: 36, toMonths: 71, lowBelow: 80, highAbove: 140 },
    // From 6 years: The Royal Children's Hospital Melbourne, Acceptable ranges for physiological variables, July 2023.
    { fromMonths: 72, toMonths: 95, lowBelow: 75, highAbove: 140 },
    { fromMonths: 96, toMonths: 119, lowBelow: 70, highAbove: 130 },
    { fromMonths: 120, toMonths: 143, lowBelow: 60, highAbove: 130 },
    { fromMonths: 144, toMonths: 167, lowBelow: 65, highAbove: 120 },
    { fromMonths: 168, toMonths: 215, lowBelow: 60, highAbove: 115 },
  ],
  // One list for each side of the pressure: a low and a high band of the same age apply together.
  systolicMmhg: [
    // Low, under 1 year: AHA PALS 2020, as printed in San Francisco EMS Protocol 14.1, effective 1 October 2025.
    { fromMonths: 0, toMonths: 0, lowBelow: 60 },
    { fromMonths: 1, toMonths: 11, lowBelow: 70 },
    // Low, from 1 year: The Royal Children's Hospital Melbourne, as for the pulse.
    { fromMonths: 12, toMonths: 47, lowBelow: 70 },
    { fromMonths: 48, toMonths: 71, lowBelow: 75 },
    { fromMonths: 72, toMonths: 119, lowBelow: 80 },
    { fromMonths: 120, toMonths: 143, lowBelow: 85 },
    { fromMonths: 144, toMonths: 215, lowBelow: 90 },
    // High: American Academy of Pediatrics 2017 (Flynn and others), Tables 4 and 5, the 95th centile at middle height, the
    // lower of boys and girls; from 13 years its fixed 130/80.
    { fromMonths: 12, toMonths: 23, highFrom: 103 },
    { fromMonths: 24, toMonths: 35, highFrom: 106 },
    { fromMonths: 36, toMonths: 47, highFrom: 107 },
    { fromMonths: 48, toMonths: 59, highFrom: 108 },
    { fromMonths: 60, toMonths: 71, highFrom: 109 },
    { fromMonths: 72, toMonths: 83, highFrom: 111 },
    { fromMonths: 84, toMonths: 95, highFrom: 112 },
    { fromMonths: 96, toMonths: 107, highFrom: 113 },
    { fromMonths: 108, toMonths: 119, highFrom: 114 },
    { fromMonths: 120, toMonths: 131, highFrom: 116 },
    { fromMonths: 132, toMonths: 143, highFrom: 118 },
    { fromMonths: 144, toMonths: 155, highFrom: 121 },
    { fromMonths: 156, toMonths: 215, highFrom: 130 },
  ],
  // High: the same tables of the American Academy of Pediatrics. Low: no source was found, so no limit.
  diastolicMmhg: [
    { fromMonths: 12, toMonths: 23, highFrom: 55 },
    { fromMonths: 24, toMonths: 35, highFrom: 59 },
    { fromMonths: 36, toMonths: 47, highFrom: 62 },
    { fromMonths: 48, toMonths: 59, highFrom: 66 },
    { fromMonths: 60, toMonths: 71, highFrom: 69 },
    { fromMonths: 72, toMonths: 83, highFrom: 71 },
    { fromMonths: 84, toMonths: 95, highFrom: 73 },
    { fromMonths: 96, toMonths: 107, highFrom: 74 },
    { fromMonths: 108, toMonths: 119, highFrom: 75 },
    { fromMonths: 120, toMonths: 131, highFrom: 76 },
    { fromMonths: 132, toMonths: 143, highFrom: 77 },
    { fromMonths: 144, toMonths: 155, highFrom: 78 },
    { fromMonths: 156, toMonths: 215, highFrom: 80 },
  ],
  // In the armpit. High: WHO, Integrated Management of Childhood Illness, 2014. Low: NHS England, Paediatric Early Warning
  // System.
  temperatureC: [{ ...ANY_AGE, lowBelow: 36.0, highFrom: 37.5 }],
  // WHO, Paediatric emergency triage, assessment and treatment, 2016, and its Pocket book of 2013, page 315: as an adult's.
  oxygenSaturationPercent: [{ ...ANY_AGE, lowBelow: 94, criticalBelow: 90 }],
}

import type { VitalMeasurement } from '../../../staff/api'
import type { VitalRange } from './ranges'

/*
 * Limits for a child's vital signs, by age, as the clinical lead agreed to them: by these a child's reading is marked High,
 * Low or Critical (ranges.ts). Each block names where its numbers come from and the ages that source is for. "Extended" is a
 * number used at other ages than its source's: no source has the extension, and the clinical lead agreed to it with the rest.
 * Where no source was found at all there is no limit, and so no mark: a low diastolic pressure at any age, a high blood
 * pressure under 1 year.
 *
 * A number here isn't changed without the clinical lead: then the day and the version in CHILD_RANGES_SIGNED change with it.
 * With null there no page reads them: of a child's reading only the temperature and low oxygen are marked then, at an
 * adult's limits, and each page's sentence says so. The BMI stays left out: a child's needs charts by age and sex.
 */

/** Who agreed to the table, when, and to which version of it. */
export interface ChildRangesSigned {
  readonly by: string
  /** The day, as "2027-01-31". */
  readonly on: string
  readonly version: string
}

/** The one switch: null is off. */
export const CHILD_RANGES_SIGNED: ChildRangesSigned | null = { by: 'the clinical lead', on: '2027-01-02', version: 'the chart of 1 January 2027, 05:57 UTC' }

/** Limits for the completed months `fromMonths` to `toMonths`, both included. */
export interface ChildBand extends VitalRange {
  readonly fromMonths: number
  readonly toMonths: number
}

/**
 * From this age on a child whose age is an estimate goes by the table. Under it a guess of a year moves every limit, so
 * only the temperature and oxygen are marked, at an adult's limits. Signed with the table.
 */
export const ESTIMATED_AGE_FROM_MONTHS = 24

/** All the ages the table is for: birth to the day before the 18th birthday. */
const ANY_AGE = { fromMonths: 0, toMonths: 215 } as const

export const CHILD_VITAL_RANGES: Readonly<Partial<Record<VitalMeasurement, readonly ChildBand[]>>> = {
  /*
   * High: to 5 years WHO's fast breathing, for a child with a cough or difficult breathing: 60 under 2 months, 50 from 2 to
   * 11 months, 40 from 1 to 5 years (Pocket book of primary health care for children and adolescents, 2022, page 185; its
   * chart booklets of 2014 and 2019 have the same numbers, 40 up to the 5th birthday). From 6 years they aren't WHO's: 30,
   * and above 20 from 12, are Outreach's lines (departments/outreach/clinicalLines.ts, signed for its health checks on
   * 17 December 2026).
   * Low: Outreach's lines at every age. Under 2 months WHO 2022 has below 25 at 1 month (page 713), as here, and below 30
   * for a newborn (pages 117 and 171), which is not used.
   */
  respiratoryRate: [
    { fromMonths: 0, toMonths: 1, lowBelow: 25, highFrom: 60 },
    { fromMonths: 2, toMonths: 11, lowBelow: 25, highFrom: 50 },
    { fromMonths: 12, toMonths: 71, lowBelow: 20, highFrom: 40 },
    { fromMonths: 72, toMonths: 143, lowBelow: 15, highFrom: 30 },
    { fromMonths: 144, toMonths: 215, lowBelow: 12, highAbove: 20 },
  ],
  pulseBpm: [
    // To 6 years: WHO, Pocket book of hospital care for children, 2013, Table 30, page 261, in the same three bands.
    { fromMonths: 0, toMonths: 11, lowBelow: 100, highAbove: 160 },
    { fromMonths: 12, toMonths: 35, lowBelow: 90, highAbove: 150 },
    { fromMonths: 36, toMonths: 71, lowBelow: 80, highAbove: 140 },
    // From 6 years: The Royal Children's Hospital Melbourne, Acceptable ranges for physiological variables, July 2023, for
    // unwell children. It gives them at 6, 8, 10, 12, 14, 16 and 17 years. Extended: each until the next.
    { fromMonths: 72, toMonths: 95, lowBelow: 75, highAbove: 140 },
    { fromMonths: 96, toMonths: 119, lowBelow: 70, highAbove: 130 },
    { fromMonths: 120, toMonths: 143, lowBelow: 60, highAbove: 130 },
    { fromMonths: 144, toMonths: 167, lowBelow: 65, highAbove: 120 },
    { fromMonths: 168, toMonths: 215, lowBelow: 60, highAbove: 115 },
  ],
  // One list for each side of the pressure: a low and a high band of the same age apply together.
  systolicMmhg: [
    // Low, under 1 year: AHA PALS 2020, as printed in San Francisco EMS Protocol 14.1, effective 1 October 2025 (PALS itself
    // was not read). Its 60 is for a baby of 96 hours. Extended: the whole first month.
    { fromMonths: 0, toMonths: 0, lowBelow: 60 },
    { fromMonths: 1, toMonths: 11, lowBelow: 70 },
    // Low, from 1 year: The Royal Children's Hospital Melbourne, as for the pulse, at 1, 2, 4, 6, 8, 10, 12 years and on.
    // Extended: each until the next.
    { fromMonths: 12, toMonths: 47, lowBelow: 70 },
    { fromMonths: 48, toMonths: 71, lowBelow: 75 },
    { fromMonths: 72, toMonths: 119, lowBelow: 80 },
    { fromMonths: 120, toMonths: 143, lowBelow: 85 },
    { fromMonths: 144, toMonths: 215, lowBelow: 90 },
    // High: American Academy of Pediatrics 2017 (Flynn and others), Tables 4 and 5, one row for each year of age: the 95th
    // centile at middle height, the lower of boys and girls; from 13 years its fixed 130/80.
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
  /*
   * High, in the armpit: WHO, Integrated Management of Childhood Illness, 2014, for 2 months to 5 years. Extended: from
   * birth, and to 18. Under 2 months WHO's newer chart booklet, of 2019, has 38.0 or more in the armpit, which is not used.
   * Low: NHS England, Paediatric Early Warning System, the charts for 0 to 4 years, where it is a line in the box about
   * sepsis, not a limit that is scored, and doesn't say where it is measured. Extended: to 18. WHO's own, below 35.5 in the
   * armpit (2019, under 2 months), is not used.
   */
  temperatureC: [{ ...ANY_AGE, lowBelow: 36.0, highFrom: 37.5 }],
  // WHO, for a child, without an age limit: oxygen is given below 90 (Pocket book of hospital care, 2013, page 315), and
  // below 94 where there is another emergency sign (Paediatric emergency triage, assessment and treatment, 2016, page 2).
  // Extended: below 94 is Low for every child. Both are an adult's limits here too.
  oxygenSaturationPercent: [{ ...ANY_AGE, lowBelow: 94, criticalBelow: 90 }],
}

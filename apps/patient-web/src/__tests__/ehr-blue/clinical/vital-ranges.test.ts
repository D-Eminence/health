import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { patientFacts } from '../../../ehr-blue/clinical/parts/PatientHeader'
import { CHILD_RANGES_SIGNED } from '../../../ehr-blue/clinical/triage/childRanges'
import {
  AGE_ESTIMATED, MARKS_BEFORE_18_BY_AGE, MARKS_BY_AN_ESTIMATED_AGE, MARKS_BY_A_CHILDS_AGE, MARKS_WITHOUT_AN_AGE, NO_MARKS_BEFORE_18, NO_MARKS_FOR_A_CHILD, marksNote, vitalFlag, vitalsAge, type VitalsAge,
} from '../../../ehr-blue/clinical/triage/ranges'
import { bodyMassIndex, readingAge } from '../../../ehr-blue/clinical/triage/vitals'
import type { VitalMeasurement } from '../../../staff/api'
import { activePatient, allowedLookup } from './harness'

/**
 * Vital signs, High and Low go by age: one rule (ranges.ts), by the patient's age when the reading was taken, for every
 * page of the hospital's chart. Everything is fictional.
 */

vi.mock('../../../staff/api', () => ({ staffApi: {} }))

const TODAY = '2027-01-01T12:00:00.000Z'
const ADULT = vitalsAge({ dateOfBirth: '1990-04-12' }, TODAY, TODAY)
const CHILD = vitalsAge({ dateOfBirth: '2020-04-12' }, TODAY, TODAY)
const NO_AGE = vitalsAge({}, TODAY, TODAY)
const AS_A_CHILD = vitalsAge({ dateOfBirth: '2007-06-01' }, '2024-06-01T12:00:00.000Z', TODAY)

describe('the age a reading goes by', () => {
  it('is an adult’s from midnight in Lagos on the 18th birthday, and a child’s the minute before', () => {
    const facts = { dateOfBirth: '2008-11-18' }
    expect(vitalsAge(facts, '2026-11-17T22:59:00.000Z', TODAY).group).toBe('child')
    expect(vitalsAge(facts, '2026-11-17T23:00:00.000Z', TODAY).group).toBe('adult')
  })

  it('is the age when it was taken, not today’s: at 17, looked at at 19', () => {
    expect(AS_A_CHILD).toMatchObject({ group: 'child', adultToday: true })
    expect(CHILD).toMatchObject({ group: 'child', adultToday: false })
  })

  it.each([['no date of birth', undefined], ['an empty one', ''], ['one that is no date', 'about 1990'], ['one of 150 years ago', '1870-01-01']])(
    'is not known with %s', (_what, dateOfBirth) => {
      expect(vitalsAge({ dateOfBirth }, TODAY, TODAY)).toMatchObject({ group: 'unknown', adultToday: false })
    })

  it('is a newborn’s where the date of birth hasn’t come yet, as on a computer whose clock is a day behind', () => {
    for (const dateOfBirth of ['2027-01-02', '2027-01-01T23:00:00.000Z', '2031-01-01']) {
      for (const takenAt of [TODAY, '2026-12-31T08:00:00.000Z', null]) {
        expect(vitalsAge({ dateOfBirth }, takenAt, TODAY)).toMatchObject({ group: 'child', adultToday: false, months: 0 })
      }
      expect(vitalFlag('pulseBpm', 130, vitalsAge({ dateOfBirth }, TODAY, TODAY))).toBeNull()
    }
  })

  it('is today’s where the reading has no time, or one before the date of birth', () => {
    for (const takenAt of [null, undefined, '', 'not a time', '1970-01-01T00:00:00.000Z']) {
      expect(vitalsAge({ dateOfBirth: '2026-12-30' }, takenAt, TODAY).group).toBe('child')
      expect(vitalsAge({ dateOfBirth: '1990-04-12' }, takenAt, TODAY).group).toBe('adult')
    }
  })

  it('reads a saved reading’s time as its form sent it, and when it was saved without one', () => {
    const vital = { id: 'v', patientId: 'p', encounterId: 'e', createdAt: '2026-11-19T08:00:00.000Z' }
    const facts = { name: 'Patient One', hid: '', dateOfBirth: '2008-11-18' }
    expect(readingAge(facts, { ...vital, recordedAt: '2026-11-16T08:00:00.000Z' }).group).toBe('child')
    for (const recordedAt of [undefined, null, '', 'yesterday']) expect(readingAge(facts, { ...vital, recordedAt }).group).toBe('adult')
  })
})

/** Each limit of an adult's table, both sides of it, as it is marked. */
const ADULT_MARKS: readonly (readonly [VitalMeasurement, number, 'high' | 'low' | 'critical' | null])[] = [
  ['systolicMmhg', 140, 'high'], ['systolicMmhg', 139, null], ['systolicMmhg', 90, null], ['systolicMmhg', 89, 'low'],
  ['diastolicMmhg', 90, 'high'], ['diastolicMmhg', 89, null], ['diastolicMmhg', 60, null], ['diastolicMmhg', 59, 'low'],
  ['pulseBpm', 101, 'high'], ['pulseBpm', 100, null], ['pulseBpm', 50, null], ['pulseBpm', 49, 'low'],
  ['temperatureC', 38, 'high'], ['temperatureC', 37.9, null], ['temperatureC', 35.5, null], ['temperatureC', 35.4, 'low'],
  ['respiratoryRate', 21, 'high'], ['respiratoryRate', 20, null], ['respiratoryRate', 12, null], ['respiratoryRate', 11, 'low'],
  ['oxygenSaturationPercent', 94, null], ['oxygenSaturationPercent', 93.9, 'low'], ['oxygenSaturationPercent', 90, 'low'], ['oxygenSaturationPercent', 89.9, 'critical'],
  ['weightKg', 400, null], ['heightCm', 40, null],
]

describe('High, Low and Critical', () => {
  const marks = (age: VitalsAge) => ADULT_MARKS.map(([name, value]) => [name, value, vitalFlag(name, value, age)])

  it('mark an adult’s values at the same limits as before', () => {
    expect(marks(ADULT)).toEqual(ADULT_MARKS)
    expect(vitalFlag('pulseBpm', '130.00', ADULT)).toBe('high')
    for (const nothing of [null, undefined, '', 'fast']) expect(vitalFlag('pulseBpm', nothing, ADULT)).toBeNull()
  })

  it('mark the same where the age isn’t known', () => {
    expect(marks(NO_AGE)).toEqual(ADULT_MARKS)
  })

  it('go by other limits for a child of 6, and for a reading taken at 17', () => {
    const marked = (age: VitalsAge) => marks(age).filter(([, , flag]) => flag !== null)
    const TEMPERATURE = [['temperatureC', 38, 'high'], ['temperatureC', 37.9, 'high'], ['temperatureC', 35.5, 'low'], ['temperatureC', 35.4, 'low']]
    const OXYGEN = [['oxygenSaturationPercent', 93.9, 'low'], ['oxygenSaturationPercent', 90, 'low'], ['oxygenSaturationPercent', 89.9, 'critical']]
    expect(marked(CHILD)).toEqual([
      ['systolicMmhg', 140, 'high'], ['systolicMmhg', 139, 'high'], ['diastolicMmhg', 90, 'high'], ['diastolicMmhg', 89, 'high'],
      ['pulseBpm', 50, 'low'], ['pulseBpm', 49, 'low'], ...TEMPERATURE, ['respiratoryRate', 12, 'low'], ['respiratoryRate', 11, 'low'], ...OXYGEN,
    ])
    expect(marked(AS_A_CHILD)).toEqual([
      ['systolicMmhg', 140, 'high'], ['systolicMmhg', 139, 'high'], ['systolicMmhg', 89, 'low'], ['diastolicMmhg', 90, 'high'], ['diastolicMmhg', 89, 'high'],
      ['pulseBpm', 50, 'low'], ['pulseBpm', 49, 'low'], ...TEMPERATURE, ['respiratoryRate', 21, 'high'], ['respiratoryRate', 11, 'low'], ...OXYGEN,
    ])
  })
})

it('goes by the limits for children as the clinical lead agreed to them, and names no person', () => {
  // vital-ranges-by-age.test.tsx has every limit written out, and what the pages do with them, switched off as well.
  expect(CHILD_RANGES_SIGNED).toEqual({ by: 'the clinical lead', on: '2027-01-02', version: 'the chart of 1 January 2027, 05:57 UTC' })
})

it('works the BMI out as before for an adult or an age not known, and not for a child', () => {
  expect([ADULT, NO_AGE, CHILD, AS_A_CHILD].map(age => bodyMassIndex('70.000', '165.00', age))).toEqual(['25.7', '25.7', null, null])
})

describe('what a page says about the marks', () => {
  it('says what is marked, and doesn’t let a value without a mark pass for a normal one', () => {
    expect([MARKS_BY_A_CHILDS_AGE, MARKS_BEFORE_18_BY_AGE, NO_MARKS_FOR_A_CHILD, NO_MARKS_BEFORE_18, MARKS_WITHOUT_AN_AGE, MARKS_BY_AN_ESTIMATED_AGE]).toEqual([
      'High, Low and Critical go by limits for a child’s age, not an adult’s. Low diastolic pressure isn’t marked, nor high blood pressure under 1 year, and the BMI isn’t worked out.',
      'Readings taken before the age of 18 are marked High, Low or Critical by limits for a child’s age, not an adult’s. In them low diastolic pressure isn’t marked, nor high blood pressure under 1 year, and the BMI isn’t worked out.',
      'Only temperature and SpO₂ are marked for a child. High and Low aren’t marked for the other values, and the BMI isn’t worked out: the ranges here are for adults. A value without a mark may still be too high or too low.',
      'In readings taken before the age of 18 only temperature and SpO₂ are marked. High and Low aren’t marked for the other values, and the BMI isn’t worked out: the ranges here are for adults. A value without a mark may still be too high or too low.',
      'This patient’s age isn’t known, so High, Low, Critical and the BMI are worked out as for an adult. For a child the temperature and SpO₂ marks still apply; others may be wrong or missing.',
      'This patient’s age is an estimate. High, Low, Critical and the BMI are worked out as for an adult.',
    ])
  })

  it('is nothing for an adult, or without a reading', () => {
    expect(marksNote([])).toBeNull()
    expect(marksNote([ADULT, ADULT])).toBeNull()
  })

  it('is one sentence for a child, for readings from before 18 among an adult’s, and for an age not known', () => {
    expect(marksNote([CHILD, CHILD])).toBe(MARKS_BY_A_CHILDS_AGE)
    expect(marksNote([ADULT, AS_A_CHILD])).toBe(MARKS_BEFORE_18_BY_AGE)
    expect(marksNote([NO_AGE, NO_AGE])).toBe(MARKS_WITHOUT_AN_AGE)
  })
})

describe('an estimated age', () => {
  /** The open patient as the lookup answers them; `recordKind` is left out by a server that doesn't send it. */
  const facts = (answer: { readonly recordKind?: string; readonly dateOfBirth?: string }) =>
    patientFacts({ ...activePatient(), lookup: { ...allowedLookup, patient: { ...allowedLookup.patient, ...answer } } })

  it('is said for a child registered as unknown, whose date of birth stands for it', () => {
    const child = (recordKind?: string) => marksNote([vitalsAge(facts({ ...(recordKind ? { recordKind } : {}), dateOfBirth: '2020-07-01' }), TODAY, TODAY)])
    expect(child('unknown')).toBe(`${MARKS_BY_A_CHILDS_AGE} ${AGE_ESTIMATED}`)
    expect(child('standard')).toBe(MARKS_BY_A_CHILDS_AGE)
    expect(child()).toBe(MARKS_BY_A_CHILDS_AGE)
    const before18 = vitalsAge(facts({ recordKind: 'unknown', dateOfBirth: '2007-07-01' }), '2024-06-01T12:00:00.000Z', TODAY)
    expect(marksNote([before18])).toBe(`${MARKS_BEFORE_18_BY_AGE} ${AGE_ESTIMATED}`)
  })

  it('counts by the calendar year, as its date of birth is 1 July of a year: 18 is an adult’s in January too', () => {
    const at = (dateOfBirth: string, takenAt: string, recordKind = 'unknown') => vitalsAge(facts({ recordKind, dateOfBirth }), takenAt, takenAt)
    for (const day of ['2027-01-01', '2027-06-30', '2027-07-01', '2027-12-31']) {
      const eighteen = at('2009-07-01', `${day}T12:00:00.000Z`)
      expect([day, eighteen.group, eighteen.adultToday]).toEqual([day, 'adult', true])
      expect([vitalFlag('oxygenSaturationPercent', 82, eighteen), vitalFlag('systolicMmhg', 70, eighteen)]).toEqual(['critical', 'low'])
      expect([day, at('2010-07-01', `${day}T12:00:00.000Z`).group]).toEqual([day, 'child'])
      // A date of birth someone gave still counts to the day.
      expect([day, at('2009-07-01', `${day}T12:00:00.000Z`, 'standard').group]).toEqual([day, day < '2027-07-01' ? 'child' : 'adult'])
    }
    // The year changes at midnight in Lagos.
    expect(at('2009-07-01', '2026-12-31T22:59:00.000Z').group).toBe('child')
    expect(at('2009-07-01', '2026-12-31T23:00:00.000Z').group).toBe('adult')
  })

  it('is said for an adult too, whose marks stay; without one the age isn’t known', () => {
    const adult = vitalsAge(facts({ recordKind: 'unknown', dateOfBirth: '1990-07-01' }), TODAY, TODAY)
    expect(vitalFlag('pulseBpm', 130, adult)).toBe('high')
    expect(marksNote([adult])).toBe(MARKS_BY_AN_ESTIMATED_AGE)
    expect(marksNote([vitalsAge(facts({ recordKind: 'unknown', dateOfBirth: undefined }), TODAY, TODAY)])).toBe(MARKS_WITHOUT_AN_AGE)
  })
})

describe('one rule', () => {
  const src = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
  const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
    entry.name === '__tests__' ? [] : entry.isDirectory() ? files(join(folder, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(folder, entry.name)] : [])
  const naming = (word: RegExp) => files(src).filter(file => word.test(readFileSync(file, 'utf8'))).map(file => relative(src, file).split(sep).join('/')).sort()
  const chart = (...names: string[]) => names.map(name => `ehr-blue/clinical/${name}`)

  it('is the only way to a mark or a BMI: a new page goes through vitalParts or measurementItems, which ask for the age', () => {
    expect(naming(/\bvitalFlag\b/)).toEqual(chart('patients/ChartSummary.tsx', 'triage/VitalsForm.tsx', 'triage/ranges.ts', 'triage/vitals.ts'))
    expect(naming(/\bbodyMassIndex\b/)).toEqual(chart('patients/ChartSummary.tsx', 'triage/VitalsForm.tsx', 'triage/vitals.ts'))
    expect(naming(/\bADULT_VITAL_RANGES\b/)).toEqual(chart('triage/ranges.ts'))
    expect(naming(/\bCHILD_VITAL_RANGES\b/)).toEqual(chart('triage/childRanges.ts', 'triage/ranges.ts'))
  })

  it('makes the age itself: no page writes one by hand', () => {
    expect(naming(/\badultToday\b/)).toEqual(chart('triage/ranges.ts'))
  })
})

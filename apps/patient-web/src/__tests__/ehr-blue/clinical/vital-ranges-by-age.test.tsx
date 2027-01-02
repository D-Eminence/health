import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConsultWorkspace } from '../../../ehr-blue/clinical/consult/ConsultWorkspace'
import { PatientsWorkspace } from '../../../ehr-blue/clinical/patients/PatientsWorkspace'
import type * as ChildRanges from '../../../ehr-blue/clinical/triage/childRanges'
import { CHILD_VITAL_RANGES } from '../../../ehr-blue/clinical/triage/childRanges'
import {
  AGE_ESTIMATED, ESTIMATED_BEFORE_2, MARKS_BEFORE_18_BY_AGE, MARKS_BY_AN_ESTIMATED_AGE, MARKS_BY_A_CHILDS_AGE, MARKS_WITHOUT_AN_AGE, NO_MARKS_BEFORE_18, NO_MARKS_FOR_A_CHILD,
  NO_MARKS_UNDER_2_ESTIMATED, marksNote, vitalFlag, vitalsAge,
} from '../../../ehr-blue/clinical/triage/ranges'
import { TriageWorkspace } from '../../../ehr-blue/clinical/triage/TriageWorkspace'
import { bodyMassIndex, vitalName } from '../../../ehr-blue/clinical/triage/vitals'
import { CLINICAL_LINES } from '../../../ehr-blue/departments/outreach/clinicalLines'
import type { VitalMeasurement } from '../../../staff/api'
import { ENCOUNTER_ID, FACILITY_ID, PATIENT_ID, activePatient, allowedLookup, labelled, renderPage } from './harness'

/**
 * The limits for children by age (triage/childRanges.ts): what every page does with them. The signature here is made up like
 * everything else, so that the last test of each part can take it away: then only temperature and low oxygen are marked.
 */

const child = vi.hoisted(() => ({
  signed: null as { by: string; on: string; version: string } | null,
  /** A table made up for a test; the real one where there is none. */
  table: null as Partial<Record<string, unknown>> | null,
}))
vi.mock('../../../ehr-blue/clinical/triage/childRanges', async importOriginal => {
  const actual = await importOriginal<typeof ChildRanges>()
  return { ...actual, get CHILD_RANGES_SIGNED() { return child.signed }, get CHILD_VITAL_RANGES() { return child.table ?? actual.CHILD_VITAL_RANGES } }
})

const api = vi.hoisted(() => ({
  lookupPatient: vi.fn(), consentStatus: vi.fn(), closeGrant: vi.fn(), encounters: vi.fn(), encounter: vi.fn(), records: vi.fn(), createRecord: vi.fn(),
  vitalCorrections: vi.fn(), correctVital: vi.fn(), noteRevisions: vi.fn(), documents: vi.fn(), chartSummary: vi.fn(), reportedHealthProfile: vi.fn(),
  allergies: vi.fn(), sharedWithMe: vi.fn(), staffShareInvitations: vi.fn(),
}))
const staff = vi.hoisted(() => ({ permissions: [] as string[], activePatient: null as unknown, setActivePatient: vi.fn((_value: unknown) => true), facilityId: undefined as string | undefined }))
vi.mock('../../../staff/api', async () => ({
  staffApi: api, isAllowedPatientLookup: (await import('./harness')).isAllowedPatientLookup,
  ACCESS_REQUEST_STATUSES: ['pending', 'approved', 'denied', 'revoked', 'expired'], ACCESS_OUTCOME_FILTERS: ['active', 'closed'],
}))
vi.mock('../../../staff/App', async () => {
  const harness = await import('./harness')
  return { useStaff: () => harness.staffValue(staff as never) }
})
vi.mock('../../../staff/session', () => ({ staffSessionGeneration: () => 1, untilStaffSessionReady: async () => {}, staffSessionSignal: () => new AbortController().signal }))
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ name: 'test' }) }))
vi.mock('../../../ehr-blue/clinical/consult/orders', () => ({
  EncounterOrders: () => <p>Connected orders</p>, EncounterOrderPages: () => <p>Order pages part</p>,
  orderPath: (encounterId: string, kind: string, orderId: string) => `${encounterId}/orders/${kind}/${orderId}`,
}))

const SIGNED = { by: 'A made-up clinical lead', on: '2027-01-01', version: 'test' }
const TODAY = '2027-01-01T12:00:00.000Z'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(TODAY) })
  vi.clearAllMocks()
  child.signed = SIGNED
  child.table = null
})
afterEach(() => { cleanup(); vi.useRealTimers() })

/** The age of someone `months` old on 1 January 2027. */
function aged(months: number) {
  const born = new Date(Date.UTC(2027, -months, 1)).toISOString().slice(0, 10)
  return vitalsAge({ dateOfBirth: born }, TODAY, TODAY)
}
/** The age someone was put down as, in January 2027: stored as 1 July of the year it gives, and today for a baby. */
function guessed(years: number) {
  return vitalsAge({ dateOfBirth: years === 0 ? '2027-01-01' : `${2027 - years}-07-01`, dateOfBirthEstimated: true }, TODAY, TODAY)
}
const everyMonth = Array.from({ length: 216 }, (_, month) => month)

describe('with a table made up for the test, once it is signed', () => {
  /** Two bands with a gap between them; a low and a high list; nothing for the other measures. */
  const TABLE: Partial<Record<VitalMeasurement, readonly ChildRanges.ChildBand[]>> = {
    pulseBpm: [{ fromMonths: 0, toMonths: 11, lowBelow: 10, highAbove: 20 }, { fromMonths: 24, toMonths: 35, lowBelow: 30, highFrom: 40 }],
    systolicMmhg: [{ fromMonths: 0, toMonths: 215, lowBelow: 5 }, { fromMonths: 12, toMonths: 23, highFrom: 7 }],
    oxygenSaturationPercent: [{ fromMonths: 0, toMonths: 215, lowBelow: 3, criticalBelow: 2 }],
  }
  const pulse = (months: number) => [9, 10, 20, 21, 29, 30, 39, 40].map(value => vitalFlag('pulseBpm', value, aged(months)))
  const INFANT = ['low', null, null, 'high', 'high', 'high', 'high', 'high']
  const TWO = ['low', 'low', 'low', 'low', 'low', null, null, 'high']
  const NONE = [null, null, null, null, null, null, null, null]

  beforeEach(() => { child.table = TABLE })

  it('marks from the first to the last month of a band, and nothing in the months between two bands', () => {
    expect([0, 11, 12, 23, 24, 35, 36, 215].map(pulse)).toEqual([INFANT, INFANT, NONE, NONE, TWO, TWO, NONE, NONE])
  })

  it('changes band at midnight in Lagos on the day a month is complete', () => {
    const at = (takenAt: string) => vitalFlag('pulseBpm', 25, vitalsAge({ dateOfBirth: '2024-11-18' }, takenAt, TODAY))
    expect([at('2025-11-17T22:59:00.000Z'), at('2025-11-17T23:00:00.000Z'), at('2026-11-17T22:59:00.000Z'), at('2026-11-17T23:00:00.000Z')]).toEqual(['high', null, null, 'low'])
  })

  it('takes a low and a high limit from two lists, and marks no measure without a limit', () => {
    expect([4, 5, 6, 7].map(value => vitalFlag('systolicMmhg', value, aged(12)))).toEqual(['low', null, null, 'high'])
    expect([4, 7, 400].map(value => vitalFlag('systolicMmhg', value, aged(24)))).toEqual(['low', null, null])
    expect([1.9, 2, 3].map(value => vitalFlag('oxygenSaturationPercent', value, aged(100)))).toEqual(['critical', 'low', null])
    for (const value of [0, 20, 45, 400]) expect(vitalFlag('temperatureC', value, aged(30))).toBeNull()
  })

  it('goes by the age when the reading was taken, for someone who is an adult now too', () => {
    const facts = { dateOfBirth: '2008-06-01' }
    expect(vitalFlag('pulseBpm', 29, vitalsAge(facts, '2010-06-01T12:00:00.000Z', TODAY))).toBe('low')
    expect(vitalFlag('pulseBpm', 29, vitalsAge(facts, '2011-06-01T12:00:00.000Z', TODAY))).toBeNull()
  })

  it('goes by today’s age for a reading timed before the date of birth, as from a computer whose clock is behind', () => {
    const reading = (dateOfBirth: string, takenAt: string) => {
      const age = vitalsAge({ dateOfBirth }, takenAt, TODAY)
      return [age.group, age.months, vitalFlag('pulseBpm', 25, age), marksNote([age])]
    }
    expect(reading('2027-01-01', '2026-12-31T12:00:00.000Z')).toEqual(['child', 0, 'high', MARKS_BY_A_CHILDS_AGE])
    expect(reading('2024-12-20', '2024-12-19T12:00:00.000Z')).toEqual(['child', 24, 'low', MARKS_BY_A_CHILDS_AGE])
    expect(reading('1990-06-01', '1990-05-31T12:00:00.000Z')).toEqual(['adult', null, 'low', null])
  })

  it('marks nothing under 2 years where the age is an estimate, and goes by the table from then on', () => {
    for (const years of [0, 1]) for (const value of [1, 400]) {
      expect(vitalFlag('pulseBpm', value, guessed(years))).toBeNull()
      expect(vitalFlag('systolicMmhg', value, guessed(years))).toBeNull()
    }
    expect([1, 400].map(value => vitalFlag('pulseBpm', value, guessed(2)))).toEqual(['low', 'high'])
  })

  it('is not read for an adult, nor where the age isn’t known: their marks are the adult table’s', () => {
    for (const age of [aged(216), guessed(18), aged(500), vitalsAge({}, TODAY, TODAY)]) {
      expect([49, 50, 100, 101].map(value => vitalFlag('pulseBpm', value, age))).toEqual(['low', null, null, 'high'])
      expect([35.4, 35.5, 37.9, 38].map(value => vitalFlag('temperatureC', value, age))).toEqual(['low', null, null, 'high'])
      expect(bodyMassIndex(70, 165, age)).toBe('25.7')
    }
    expect(vitalFlag('pulseBpm', 101, aged(215))).toBeNull()
  })

  it('works out no child’s BMI', () => {
    for (const months of [0, 24, 215]) expect(bodyMassIndex(20, 110, aged(months))).toBeNull()
  })

  it('marks nothing while it isn’t signed', () => {
    child.signed = null
    for (const months of [0, 11, 24, 35]) expect(pulse(months)).toEqual(NONE)
  })
})

/**
 * The table once more, in its own words and by completed months, as the clinical lead agreed to it: a number that
 * changes in childRanges.ts alone fails here. Every month from birth to 18 is in one line of each list; "-" is no limit.
 */
const AS_WRITTEN: Readonly<Partial<Record<VitalMeasurement, readonly string[]>>> = {
  respiratoryRate: [
    '0-1: low below 25, high 60 or more', '2-11: low below 25, high 50 or more', '12-71: low below 20, high 40 or more', '72-143: low below 15, high 30 or more',
    '144-215: low below 12, high above 20',
  ],
  pulseBpm: [
    '0-11: low below 100, high above 160', '12-35: low below 90, high above 150', '36-71: low below 80, high above 140', '72-95: low below 75, high above 140',
    '96-119: low below 70, high above 130', '120-143: low below 60, high above 130', '144-167: low below 65, high above 120', '168-215: low below 60, high above 115',
  ],
  systolicMmhg: [
    '0-0: low below 60, high -', '1-11: low below 70, high -', '12-23: low below 70, high 103 or more', '24-35: low below 70, high 106 or more',
    '36-47: low below 70, high 107 or more', '48-59: low below 75, high 108 or more', '60-71: low below 75, high 109 or more', '72-83: low below 80, high 111 or more',
    '84-95: low below 80, high 112 or more', '96-107: low below 80, high 113 or more', '108-119: low below 80, high 114 or more', '120-131: low below 85, high 116 or more',
    '132-143: low below 85, high 118 or more', '144-155: low below 90, high 121 or more', '156-215: low below 90, high 130 or more',
  ],
  diastolicMmhg: [
    '0-11: low -, high -', '12-23: low -, high 55 or more', '24-35: low -, high 59 or more', '36-47: low -, high 62 or more', '48-59: low -, high 66 or more',
    '60-71: low -, high 69 or more', '72-83: low -, high 71 or more', '84-95: low -, high 73 or more', '96-107: low -, high 74 or more', '108-119: low -, high 75 or more',
    '120-131: low -, high 76 or more', '132-143: low -, high 77 or more', '144-155: low -, high 78 or more', '156-215: low -, high 80 or more',
  ],
  temperatureC: ['0-215: low below 36, high 37.5 or more'],
  oxygenSaturationPercent: ['0-215: critical below 90, low below 94, high -'],
}

describe('the table', () => {
  it.each(Object.entries(AS_WRITTEN) as [VitalMeasurement, readonly string[]][])('has each limit as written, both sides of it, in every month: %s', (name, lines) => {
    const step = name === 'temperatureC' || name === 'oxygenSaturationPercent' ? 0.1 : 1
    const near = (value: number, steps: number) => Math.round((value + steps * step) * 10) / 10
    const bands = lines.map(line => {
      const [, from, to, critical, low, high, sense] = /^(\d+)-(\d+): (?:critical below ([\d.]+), )?low (?:-|below ([\d.]+)), high (?:-|(?:above )?([\d.]+)( or more)?)$/.exec(line)!
      const number = (text: string | undefined) => text === undefined ? null : Number(text)
      // The lowest value that is High: the limit itself, or the next one above it.
      const highest = number(high)
      return { from: Number(from), to: Number(to), critical: number(critical), low: number(low), high: highest === null || sense ? highest : near(highest, 1) }
    })
    for (const months of everyMonth) {
      const [band, ...others] = bands.filter(({ from, to }) => months >= from && months <= to)
      expect([months, others.length, band !== undefined]).toEqual([months, 0, true])
      const { critical, low, high } = band!
      const wanted: [number, string | null][] = []
      if (critical !== null) wanted.push([0, 'critical'], [near(critical, -1), 'critical'], [critical, 'low'])
      if (low !== null) wanted.push([near(low, -1), 'low'], [low, null])
      else wanted.push([0, null], [1, null])
      if (high !== null) wanted.push([near(high, -1), null], [high, 'high'], [1000, 'high'])
      else wanted.push([1000, null])
      const age = aged(months)
      expect([months, wanted.map(([value]) => [value, vitalFlag(name, value, age)])]).toEqual([months, wanted])
    }
  })

  it('is written out above for every measure it has', () => {
    expect(Object.keys(AS_WRITTEN).sort()).toEqual(Object.keys(CHILD_VITAL_RANGES).sort())
  })

  /** The lowest and highest value with no mark at an age, looking in steps of `step`; null where that side has no limit. */
  function unmarked(name: VitalMeasurement, months: number, from: number, to: number, step = 1) {
    const age = aged(months)
    const values = Array.from({ length: Math.round((to - from) / step) + 1 }, (_, index) => Math.round((from + index * step) * 10) / 10)
    const free = values.filter(value => vitalFlag(name, value, age) === null)
    return [free[0] === from ? null : free[0], free[free.length - 1] === to ? null : free[free.length - 1]]
  }

  it('has limits for every month to 18 where it has any, with room between low and high', () => {
    for (const [name, from, to] of [['respiratoryRate', 0, 150], ['pulseBpm', 0, 300], ['systolicMmhg', 0, 300], ['temperatureC', 30, 45]] as const) {
      for (const months of everyMonth) {
        const [low, high] = unmarked(name, months, from, to)
        expect([name, months, typeof low]).toEqual([name, months, 'number'])
        // No high blood pressure is marked under 1 year: no source was found.
        if (name === 'systolicMmhg' && months < 12) expect(high).toBeNull()
        else expect([name, months, high! > low!]).toEqual([name, months, true])
      }
    }
    expect([0, 11, 12, 215].map(months => unmarked('diastolicMmhg', months, 0, 200))).toEqual([[null, null], [null, null], [null, 54], [null, 79]])
    for (const months of [0, 215]) expect([89.9, 90, 93.9, 94].map(value => vitalFlag('oxygenSaturationPercent', value, aged(months)))).toEqual(['critical', 'low', 'low', null])
  })

  it('has Outreach’s lines for breathing, apart from fast breathing under 2 months (60, not 50)', () => {
    const outreach = (months: number) => {
      const band = CLINICAL_LINES.respiratoryRate.find(row => Math.floor(months / 12) >= row.fromAge)!
      return [band.flagBelow, band.flagAtOrAbove === undefined ? band.flagAbove : band.flagAtOrAbove - 1]
    }
    const different = everyMonth.filter(months => String(unmarked('respiratoryRate', months, 0, 150)) !== String(outreach(months)))
    expect(different).toEqual([0, 1])
    expect([unmarked('respiratoryRate', 1, 0, 150), outreach(1)]).toEqual([[25, 59], [25, 49]])
  })

  it('is read by nothing once it is switched off again: then a child has a fever, a low temperature and low oxygen marked at every age, and nothing else', () => {
    child.signed = null
    const others = (['systolicMmhg', 'diastolicMmhg', 'pulseBpm', 'respiratoryRate'] as const)
    for (const months of everyMonth) {
      for (const name of others) for (const value of [0, 1000]) expect([months, name, value, vitalFlag(name, value, aged(months))]).toEqual([months, name, value, null])
      expect([months, ...[35.4, 35.5, 37.9, 38, 40].map(value => vitalFlag('temperatureC', value, aged(months)))]).toEqual([months, 'low', null, null, 'high', 'high'])
      expect([months, ...[89.9, 90, 93.9, 94].map(value => vitalFlag('oxygenSaturationPercent', value, aged(months)))]).toEqual([months, 'critical', 'low', 'low', null])
    }
  })
})

describe('what a page says once it is signed', () => {
  const ADULT = aged(300)
  /** A reading of someone who is an adult today, taken at `years`. */
  const before = (years: number, more = {}) => vitalsAge({ dateOfBirth: '2007-07-01', ...more }, `${2007 + years}-08-01T12:00:00.000Z`, TODAY)
  const estimated = { dateOfBirthEstimated: true }

  it('names Critical beside High and Low, and the two measures without a limit, which are the table’s', () => {
    expect([MARKS_BY_A_CHILDS_AGE, MARKS_BEFORE_18_BY_AGE, NO_MARKS_UNDER_2_ESTIMATED, ESTIMATED_BEFORE_2]).toEqual([
      'High, Low and Critical go by limits for a child’s age, not an adult’s. Low diastolic pressure isn’t marked, nor high blood pressure under 1 year, and the BMI isn’t worked out.',
      'Readings taken before the age of 18 are marked High, Low or Critical by limits for a child’s age, not an adult’s. In them low diastolic pressure isn’t marked, nor high blood pressure under 1 year, and the BMI isn’t worked out.',
      'Only temperature and SpO₂ are marked for a child under 2 whose age is an estimate, and the BMI isn’t worked out. A value without a mark may still be too high or too low.',
      'This patient’s age is an estimate, so in readings from before the age of 2 only temperature and SpO₂ are marked, by an adult’s limits.',
    ])
    const unlimited = everyMonth.flatMap(months => (['systolicMmhg', 'diastolicMmhg', 'pulseBpm', 'temperatureC', 'respiratoryRate'] as const).flatMap(name =>
      [vitalFlag(name, 0, aged(months)) ? '' : `low ${name}`, vitalFlag(name, 1000, aged(months)) ? '' : `high ${name}${months < 12 ? ' under 1 year' : ''}`]))
    expect([...new Set(unlimited)].filter(Boolean).sort()).toEqual(['high diastolicMmhg under 1 year', 'high systolicMmhg under 1 year', 'low diastolicMmhg'])
  })

  it('is that the marks go by a child’s age, and nothing for an adult', () => {
    expect(marksNote([aged(80), aged(70)])).toBe(MARKS_BY_A_CHILDS_AGE)
    expect(marksNote([ADULT, before(15)])).toBe(MARKS_BEFORE_18_BY_AGE)
    expect(marksNote([ADULT])).toBeNull()
    expect(marksNote([vitalsAge({}, TODAY, TODAY)])).toBe(MARKS_WITHOUT_AN_AGE)
  })

  it('is that an estimated age is one, and that only the temperature and oxygen are marked by it under 2 years', () => {
    expect(marksNote([guessed(6)])).toBe(`${MARKS_BY_A_CHILDS_AGE} ${AGE_ESTIMATED}`)
    expect(marksNote([guessed(1), guessed(0)])).toBe(NO_MARKS_UNDER_2_ESTIMATED)
    expect(marksNote([guessed(2), guessed(1)])).toBe(`${MARKS_BY_A_CHILDS_AGE} ${ESTIMATED_BEFORE_2}`)
    expect(marksNote([ADULT, before(15, estimated)])).toBe(`${MARKS_BEFORE_18_BY_AGE} ${AGE_ESTIMATED}`)
    expect(marksNote([ADULT, before(1, estimated)])).toBe(`${MARKS_BEFORE_18_BY_AGE} ${ESTIMATED_BEFORE_2}`)
    expect(marksNote([guessed(25)])).toBe(MARKS_BY_AN_ESTIMATED_AGE)
    for (const signed of [SIGNED, null]) {
      child.signed = signed
      expect([94, 93.9, 89.9].map(value => vitalFlag('oxygenSaturationPercent', value, guessed(1)))).toEqual([null, 'low', 'critical'])
      expect([35.4, 35.5, 37.9, 38].map(value => vitalFlag('temperatureC', value, guessed(1)))).toEqual(['low', null, null, 'high'])
      expect([vitalFlag('pulseBpm', 250, guessed(1)), vitalFlag('systolicMmhg', 250, guessed(1))]).toEqual([null, null])
    }
  })

  it.each([[null, true], [SIGNED, false]] as const)('is the same in Help and in the page’s guide (signed: %o)', async (signed, adultsOnly) => {
    child.signed = signed
    vi.resetModules()
    const { PAGE_GUIDES } = await import('../../../ehr-blue/frame/pageGuides')
    const { GUIDES } = await import('../../../ehr-blue/frame/HelpPage')
    for (const steps of [PAGE_GUIDES.triage!.steps, GUIDES.find(guide => guide.id === 'vitals')!.steps]) {
      expect(steps.some(step => step.includes('For a child only temperature and SpO₂ are marked.'))).toBe(adultsOnly)
      expect(steps.some(step => step.includes('Values outside the range for the patient’s age are flagged High, Low or Critical as you type.'))).toBe(!adultsOnly)
      expect(steps.some(step => step.endsWith('If the age isn’t known, readings are marked as for an adult.'))).toBe(true)
    }
  })
})

describe('every page follows, for a child of 6', () => {
  const VITAL_ID = 'f0000000-0000-4000-8000-000000000001'
  const ENCOUNTER = {
    id: ENCOUNTER_ID, patientId: PATIENT_ID, facilityId: FACILITY_ID, encounterType: 'ambulatory', status: 'in_progress',
    startedAt: '2026-10-30T08:00:00.000Z', chiefComplaint: 'Fever', rowVersion: 1,
  }
  /** At 6 years and 6 months. By an adult's limits the pulse is High too and there is a BMI of 16.5. */
  const VITAL = {
    id: VITAL_ID, patientId: PATIENT_ID, encounterId: ENCOUNTER_ID, facilityId: FACILITY_ID, createdAt: '2026-10-30T08:05:00.000Z',
    recordedAt: '2026-10-30T08:05:00.000Z', systolicMmhg: 111, diastolicMmhg: 65, pulseBpm: 130, temperatureC: '37.50', respiratoryRate: 31,
    oxygenSaturationPercent: '88.00', weightKg: '20.000', heightCm: '110.00', source: 'manual', currentCorrectionNo: 0, rowVersion: '1', status: 'final',
  }
  const MARKS = ['BP 111 High', 'Pulse 130', 'Temperature 37.5 High', 'Breathing 31 High', 'SpO₂ 88 Critical']
  const latest = (value: unknown) => ({ value, recordedAt: VITAL.recordedAt, vitalId: VITAL_ID, encounterId: ENCOUNTER_ID, corrected: false })

  beforeEach(() => {
    const patient = activePatient()
    staff.facilityId = undefined
    staff.permissions = ['identity.patient.read', 'ehr.encounter.read', 'ehr.encounter.write', 'ehr.vital.read', 'ehr.vital.write']
    staff.activePatient = { ...patient, lookup: { ...patient.lookup, patient: { ...patient.lookup.patient, dateOfBirth: '2020-04-12' } } }
    staff.setActivePatient.mockImplementation(value => { staff.activePatient = value; return true })
    const none = new HidApiError(404, 'Cannot GET', { code: 'NOT_FOUND' })
    api.lookupPatient.mockResolvedValue(allowedLookup)
    api.consentStatus.mockResolvedValue({ patientId: PATIENT_ID, facilityId: FACILITY_ID, purpose: 'direct-care', readAllowed: true, writeAllowed: true })
    api.encounters.mockResolvedValue({ items: [ENCOUNTER], nextCursor: null })
    api.encounter.mockResolvedValue(ENCOUNTER)
    api.records.mockImplementation(async (_f: string, _p: string, _e: string, kind: string) => ({ items: kind === 'vitals' ? [VITAL] : [], nextCursor: null }))
    api.vitalCorrections.mockResolvedValue([])
    api.noteRevisions.mockResolvedValue([])
    api.documents.mockResolvedValue({ items: [], nextCursor: null })
    api.reportedHealthProfile.mockResolvedValue(null)
    for (const call of [api.allergies, api.sharedWithMe, api.staffShareInvitations]) call.mockRejectedValue(none)
    api.chartSummary.mockResolvedValue({
      patientId: PATIENT_ID, facilityId: FACILITY_ID, purposeOfUse: 'direct-care', leftOut: [],
      limits: { recentVisits: 10, problems: 50, medications: 50, openLabRequests: 50, allergies: 200, recentResults: 10 },
      sections: { latestVitals: { facilityId: FACILITY_ID, measures: {
        bloodPressure: latest({ systolicMmhg: 111, diastolicMmhg: 65 }), pulseBpm: latest(130), temperatureC: latest(37.5), respiratoryRate: latest(31),
        oxygenSaturationPercent: latest(88), weightKg: latest(20), heightCm: latest(110),
      } } },
    })
  })

  /** What is marked in `scope`, in one order for every page, whatever its own: each value with its mark, if it has one. */
  function marked(scope: HTMLElement) {
    const text = (scope.textContent ?? '').replace(/\s+/g, ' ')
    const mark = (name: string, value: string, unit: string) => {
      const found = new RegExp(`(?:^|[^\\d/])${value}(?:\\.0+)?(?:/65)? ?(?:${unit})? ?(High|Low|Critical)?`).exec(text)
      return found ? `${name} ${value}${found[1] ? ` ${found[1]}` : ''}` : `${name} not there`
    }
    return [mark('BP', '111', 'mmHg'), mark('Pulse', '130', 'bpm'), mark('Temperature', '37.5', '°C'), mark('Breathing', '31', 'breaths/min|/min'), mark('SpO₂', '88', '%')]
  }
  const NOTES = [MARKS_BY_A_CHILDS_AGE, MARKS_BEFORE_18_BY_AGE, NO_MARKS_FOR_A_CHILD, NO_MARKS_BEFORE_18, MARKS_WITHOUT_AN_AGE, NO_MARKS_UNDER_2_ESTIMATED]
  const said = () => NOTES.flatMap(note => screen.queryAllByText(note).map(() => note))

  const triage = <TriageWorkspace />
  /** Each page, and what it marks. Record vitals says the sentence in its form as well. */
  const PAGES: readonly (readonly [string, ReactElement, string, string, () => Promise<HTMLElement>])[] = [
    ['the Triage & Vitals list', triage, 'triage', '', () => screen.findByRole('table', { name: 'Triage & Vitals' })],
    ['the reading’s page', triage, 'triage', `/${ENCOUNTER_ID}~${VITAL_ID}`, async () => (await screen.findByRole('heading', { level: 2, name: 'Saved record' })).closest('section')!],
    ['the earlier vitals on Record vitals', triage, 'triage', '/new', async () => {
      const region = screen.getByRole('region', { name: 'Allergies and earlier vitals' })
      await within(region).findByText(/^Vitals · Final · /)
      return region
    }],
    ['the Vitals card of a consultation', <ConsultWorkspace />, 'consult', `/${ENCOUNTER_ID}`, async () => (await screen.findByText(/^BP 111\/65 mmHg/)).closest('section')!],
    ['the chart summary', <PatientsWorkspace />, 'patients', '/open', () => screen.findByRole('region', { name: 'Latest vitals' })],
  ]

  it.each(PAGES)('%s', async (_page, element, path, rest, scope) => {
    renderPage(element, path, rest)
    const shown = await scope()
    expect(marked(shown)).toEqual(MARKS)
    expect(shown.textContent).not.toMatch(/BMI ?:? ?\d/)
    expect(said()).toEqual(rest === '/new' ? [MARKS_BY_A_CHILDS_AGE, MARKS_BY_A_CHILDS_AGE] : [MARKS_BY_A_CHILDS_AGE])
  })

  it('the quick view', async () => {
    renderPage(triage, 'triage')
    fireEvent.click(await screen.findByRole('button', { name: `Quick view ${vitalName(VITAL)}` }))
    const drawer = await screen.findByRole('dialog', { name: 'Record quick view' })
    expect(marked(drawer)).toEqual(MARKS)
    expect(within(drawer).getAllByText(MARKS_BY_A_CHILDS_AGE)).toHaveLength(1)
  })

  it('the form, as the values are typed', async () => {
    renderPage(triage, 'triage', '/new')
    const form = (await screen.findByRole('button', { name: 'Save record' })).closest('form')!
    const beside = (label: string, value: string) => {
      const input = within(form).getByLabelText(labelled(label))
      fireEvent.change(input, { target: { value } })
      return input.parentElement!.textContent
    }
    await waitFor(() => expect(within(form).getAllByText(MARKS_BY_A_CHILDS_AGE)).toHaveLength(1))
    expect([beside('Systolic BP (mmHg)', '111'), beside('Diastolic BP (mmHg)', '71'), beside('Pulse (bpm)', '130'), beside('Temperature (°C)', '37.5'),
      beside('Respirations / min', '29'), beside('SpO₂ (%)', '88')]).toEqual(['High', 'High', '', 'High', '', 'Critical'])
  })

  it('and while it isn’t signed, each of them marks the low oxygen alone: a temperature of 37.5 is no fever by an adult’s limits', async () => {
    child.signed = null
    for (const [, element, path, rest, scope] of PAGES) {
      renderPage(element, path, rest)
      expect(marked(await scope())).toEqual(MARKS.map(mark => mark.replace(/ High$/, '')))
      expect(said()).toEqual(rest === '/new' ? [NO_MARKS_FOR_A_CHILD, NO_MARKS_FOR_A_CHILD] : [NO_MARKS_FOR_A_CHILD])
      cleanup()
    }
  })
})

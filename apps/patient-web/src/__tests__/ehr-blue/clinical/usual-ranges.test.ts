import { HidApiError } from '@hid/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CHECK_ENTRY, bandDirection, bandOf, parseUsualRanges, tableBloodPressureFlag, tableFlag, type RangeMeasure,
} from '../../../ehr-blue/clinical/triage/usualRanges'
import {
  CHILD_NOTE, NEWBORN_NOTE, ageNote, askUsualRanges, flaggedAtAge, forgetUsualRanges, usualRangesRead, vitalFlags,
} from '../../../ehr-blue/clinical/triage/vitalFlags'
import { USUAL_RANGES_ANSWER } from './usualRangesFixture'

/**
 * SpO2 A (owner decision, 4 Dec 2026): every vitals screen flags from the backend's usual-ranges table (VIT-1), read
 * once a page life; the website's own table only until the backend serves it. Under 18, only SpO₂ is flagged, and not
 * in the first 28 days. Everything is fictional.
 */

const api = vi.hoisted(() => ({ vitalUsualRanges: vi.fn() }))
const reports = vi.hoisted(() => ({ reportProbeFailure: vi.fn() }))
vi.mock('../../../staff/api', () => ({ staffApi: api }))
vi.mock('../../../probeFailure', () => reports)

const TABLE = parseUsualRanges(USUAL_RANGES_ANSWER)!
const TODAY = new Date('2026-12-04T12:00:00Z')
const ADULT = '1990-04-12'

/** The backend's private USUAL (usual-ranges.ts): its message says low below `low`, high above `high`. */
const USUAL: Record<RangeMeasure, { low: number; high: number }> = {
  pulseBpm: { low: 51, high: 110 },
  respiratoryRate: { low: 12, high: 20 },
  oxygenSaturationPercent: { low: 96, high: 100 },
  systolicMmhg: { low: 101, high: 179 },
  diastolicMmhg: { low: 41, high: 109 },
  temperatureC: { low: 35.1, high: 38 },
}

async function settle() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

beforeEach(() => {
  vi.clearAllMocks()
  forgetUsualRanges()
})

describe('reading the backend table', () => {
  it('reads 2026-11-adult-1 as served: every band, not yet approved', () => {
    expect(TABLE.version).toBe('2026-11-adult-1')
    expect(TABLE.approvedBy).toBeNull()
    expect(TABLE.appliesTo).toBe('adults (18 and over)')
    expect(TABLE.ranges).toHaveLength(USUAL_RANGES_ANSWER.ranges.length)
  })

  it('refuses the whole table for any band it cannot read: never part of a table', () => {
    const withBand = (band: unknown) => ({ ...USUAL_RANGES_ANSWER, ranges: [...USUAL_RANGES_ANSWER.ranges, band] })
    expect(parseUsualRanges(withBand({ measure: 'heartRate', level: 'outside_usual', above: 1 }))).toBeNull()
    expect(parseUsualRanges(withBand({ measure: 'pulseBpm', level: 'abnormal', above: 1 }))).toBeNull()
    expect(parseUsualRanges(withBand({ measure: 'pulseBpm', level: 'outside_usual' }))).toBeNull()
    expect(parseUsualRanges(withBand({ measure: 'pulseBpm', level: 'outside_usual', above: '100' }))).toBeNull()
    expect(parseUsualRanges(withBand({ measure: 'pulseBpm', level: 'outside_usual', above: 100, direction: 'up' }))).toBeNull()
    // A key it does not know could narrow who the band is for (an age): not read.
    expect(parseUsualRanges(withBand({ measure: 'pulseBpm', level: 'outside_usual', above: 160, appliesToAgeDays: 365 }))).toBeNull()
    expect(parseUsualRanges({ ...USUAL_RANGES_ANSWER, ranges: [] })).toBeNull()
    expect(parseUsualRanges({ ...USUAL_RANGES_ANSWER, version: '' })).toBeNull()
    expect(parseUsualRanges({ ...USUAL_RANGES_ANSWER, approvedBy: 7 })).toBeNull()
    expect(parseUsualRanges({ ...USUAL_RANGES_ANSWER, usual: { pulseBpm: { low: 51 } } })).toBeNull()
    expect(parseUsualRanges(null)).toBeNull()
    expect(parseUsualRanges('<html>')).toBeNull()
  })

  it('reads a direction or the usual ranges once the backend sends them', () => {
    const table = parseUsualRanges({
      ...USUAL_RANGES_ANSWER, approvedBy: 'Dr A. Example',
      ranges: [{ measure: 'pulseBpm', level: 'outside_usual', from: 41, to: 50, direction: 'low' }],
      usual: { pulseBpm: { low: 51, high: 110 } },
    })!
    expect(table.approvedBy).toBe('Dr A. Example')
    expect(table.ranges[0]?.direction).toBe('low')
    expect(table.usual?.pulseBpm).toEqual({ low: 51, high: 110 })
  })
})

describe('a value’s band, as the backend’s measureWarning', () => {
  const words = (measure: RangeMeasure, value: unknown) => tableFlag(TABLE, measure, value)?.text ?? null
  const cases: Array<[RangeMeasure, number | string, string | null]> = [
    // SpO₂ (NEWS2): 95 and below Low, 91 and below Very low, below 50 a likely typing mistake. Stored to 2 decimals.
    ['oxygenSaturationPercent', 100, null], ['oxygenSaturationPercent', 96, null], ['oxygenSaturationPercent', '96.00', null],
    ['oxygenSaturationPercent', 95.99, 'Low'], ['oxygenSaturationPercent', 92, 'Low'], ['oxygenSaturationPercent', 91.99, 'Very low'],
    ['oxygenSaturationPercent', 50, 'Very low'], ['oxygenSaturationPercent', 49.99, CHECK_ENTRY],
    ['temperatureC', 38.0, null], ['temperatureC', '38.0', null], ['temperatureC', 38.1, 'High'], ['temperatureC', 39, 'High'],
    ['temperatureC', 39.1, 'Very high'], ['temperatureC', 44, 'Very high'], ['temperatureC', 44.1, CHECK_ENTRY],
    ['temperatureC', 35.1, null], ['temperatureC', 35, 'Very low'], ['temperatureC', 30, 'Very low'], ['temperatureC', 29.9, CHECK_ENTRY],
    ['systolicMmhg', 101, null], ['systolicMmhg', 100, 'Low'], ['systolicMmhg', 91, 'Low'], ['systolicMmhg', 90, 'Very low'],
    ['systolicMmhg', 179, null], ['systolicMmhg', 180, 'High'], ['systolicMmhg', 219, 'High'], ['systolicMmhg', 220, 'Very high'],
    ['systolicMmhg', 300, 'Very high'], ['systolicMmhg', 301, CHECK_ENTRY],
    ['diastolicMmhg', 41, null], ['diastolicMmhg', 40, 'Low'], ['diastolicMmhg', 109, null], ['diastolicMmhg', 110, 'High'],
    ['diastolicMmhg', 200, 'High'], ['diastolicMmhg', 201, CHECK_ENTRY],
    ['pulseBpm', 51, null], ['pulseBpm', 50, 'Low'], ['pulseBpm', 41, 'Low'], ['pulseBpm', 40, 'Very low'], ['pulseBpm', 110, null],
    ['pulseBpm', 111, 'High'], ['pulseBpm', 130, 'High'], ['pulseBpm', 131, 'Very high'], ['pulseBpm', 250, 'Very high'],
    ['pulseBpm', 251, CHECK_ENTRY],
    ['respiratoryRate', 12, null], ['respiratoryRate', 11, 'Low'], ['respiratoryRate', 9, 'Low'], ['respiratoryRate', 8, 'Very low'],
    ['respiratoryRate', 20, null], ['respiratoryRate', 21, 'High'], ['respiratoryRate', 24, 'High'], ['respiratoryRate', 25, 'Very high'],
    ['respiratoryRate', 60, 'Very high'], ['respiratoryRate', 61, CHECK_ENTRY],
  ]
  it.each(cases)('%s %s: %s', (measure, value, expected) => {
    expect(words(measure, value)).toBe(expected)
  })

  it('shows Low and High in the warning tone, the far bands in the danger tone, and a likely typing mistake as such', () => {
    expect(tableFlag(TABLE, 'oxygenSaturationPercent', 93)).toEqual({ level: 'low', text: 'Low' })
    expect(tableFlag(TABLE, 'pulseBpm', 120)).toEqual({ level: 'high', text: 'High' })
    expect(tableFlag(TABLE, 'oxygenSaturationPercent', 88)).toEqual({ level: 'critical', text: 'Very low' })
    expect(tableFlag(TABLE, 'pulseBpm', 140)).toEqual({ level: 'critical', text: 'Very high' })
    expect(tableFlag(TABLE, 'pulseBpm', 300)).toEqual({ level: 'abnormal', text: CHECK_ENTRY })
  })

  it('flags nothing not recorded, not a number, or not in the table (weight, height)', () => {
    expect(tableFlag(TABLE, 'pulseBpm', null)).toBeNull()
    expect(tableFlag(TABLE, 'pulseBpm', '')).toBeNull()
    expect(tableFlag(TABLE, 'pulseBpm', '  ')).toBeNull()
    expect(tableFlag(TABLE, 'pulseBpm', 'abc')).toBeNull()
    expect(tableFlag(TABLE, 'weightKg', 400)).toBeNull()
    expect(tableFlag(TABLE, 'heightCm', 20)).toBeNull()
  })

  it('works out Low or High for every row of 2026-11-adult-1 as the backend’s message does (below its usual low is low)', () => {
    for (const band of TABLE.ranges) {
      const value = band.from ?? band.atOrAbove ?? (band.above !== undefined ? band.above + 1 : undefined)
        ?? band.to ?? band.atOrBelow ?? band.below! - 1
      expect(bandOf(TABLE, band.measure, value)?.measure).toBe(band.measure)
      const usual = USUAL[band.measure]
      expect(bandDirection(TABLE, band, value), JSON.stringify(band)).toBe(value < usual.low ? 'low' : 'high')
    }
  })

  it('takes blood pressure’s more serious number, systolic first on a tie', () => {
    expect(tableBloodPressureFlag(TABLE, 120, 80)).toBeNull()
    expect(tableBloodPressureFlag(TABLE, 185, 80)).toEqual({ level: 'high', text: 'High' })
    expect(tableBloodPressureFlag(TABLE, 120, 115)).toEqual({ level: 'high', text: 'High' })
    expect(tableBloodPressureFlag(TABLE, 95, 115)).toEqual({ level: 'low', text: 'Low' })
    expect(tableBloodPressureFlag(TABLE, 85, 115)).toEqual({ level: 'critical', text: 'Very low' })
    expect(tableBloodPressureFlag(TABLE, 150, 205)).toEqual({ level: 'abnormal', text: CHECK_ENTRY })
    // The old table's High from 140/90 is not the backend's.
    expect(tableBloodPressureFlag(TABLE, '150.00', '95.00')).toBeNull()
  })
})

describe('which table, and the patient’s age', () => {
  it('uses the backend’s table when served, and the website’s own until then', () => {
    const served = vitalFlags(TABLE, ADULT, TODAY)
    const website = vitalFlags(null, ADULT, TODAY)
    expect(served.source).toBe('backend')
    expect(website.source).toBe('website')
    expect(served.measure('oxygenSaturationPercent', 95)).toEqual({ level: 'low', text: 'Low' })
    expect(website.measure('oxygenSaturationPercent', 95)).toBeNull()
    expect(served.measure('oxygenSaturationPercent', 89)).toEqual({ level: 'critical', text: 'Very low' })
    expect(website.measure('oxygenSaturationPercent', 89)).toEqual({ level: 'critical' })
    expect(served.bloodPressure(150, 95)).toBeNull()
    expect(website.bloodPressure(150, 95)).toEqual({ level: 'high' })
  })

  it('under 18 leaves pulse, breathing rate, blood pressure and temperature unflagged, whichever table', () => {
    const seventeen = '2009-06-01'
    for (const table of [TABLE, null]) {
      const flags = vitalFlags(table, seventeen, TODAY)
      expect(flags.measure('pulseBpm', 135)).toBeNull()
      expect(flags.measure('respiratoryRate', 30)).toBeNull()
      expect(flags.measure('systolicMmhg', 230)).toBeNull()
      expect(flags.measure('diastolicMmhg', 120)).toBeNull()
      expect(flags.bloodPressure(230, 120)).toBeNull()
      expect(flags.measure('temperatureC', 39.5)).toBeNull()
      expect(flags.ageNote).toBe(CHILD_NOTE)
    }
  })

  it('flags SpO₂ for a child beyond the newborn weeks (28 days), and nothing before', () => {
    expect(vitalFlags(TABLE, '2016-03-01', TODAY).measure('oxygenSaturationPercent', 93)).toEqual({ level: 'low', text: 'Low' })
    expect(vitalFlags(TABLE, '2026-11-06', TODAY).measure('oxygenSaturationPercent', 93)).toEqual({ level: 'low', text: 'Low' })
    const twentyDays = vitalFlags(TABLE, '2026-11-14', TODAY)
    expect(twentyDays.measure('oxygenSaturationPercent', 85)).toBeNull()
    expect(twentyDays.ageNote).toBe(NEWBORN_NOTE)
    expect(flaggedAtAge('oxygenSaturationPercent', '2026-11-07', TODAY)).toBe(false)
    expect(flaggedAtAge('oxygenSaturationPercent', '2026-11-06', TODAY)).toBe(true)
  })

  it('flags an adult, and a patient whose date of birth is unknown, as an adult', () => {
    for (const dateOfBirth of [ADULT, '2008-12-04', undefined, null, 'not a date']) {
      const flags = vitalFlags(TABLE, dateOfBirth, TODAY)
      expect(flags.measure('pulseBpm', 135)).toEqual({ level: 'critical', text: 'Very high' })
      expect(flags.ageNote).toBeNull()
    }
    expect(ageNote('2008-12-05', TODAY)).toBe(CHILD_NOTE)
  })
})

describe('asking the backend once a page life', () => {
  it('learns a served table and asks no more', async () => {
    api.vitalUsualRanges.mockResolvedValue(USUAL_RANGES_ANSWER)
    askUsualRanges('facility-1')
    askUsualRanges('facility-1')
    await settle()
    const read = usualRangesRead()
    expect(read.state).toBe('served')
    expect(read.state === 'served' && read.table.version).toBe('2026-11-adult-1')
    askUsualRanges('facility-1')
    expect(api.vitalUsualRanges).toHaveBeenCalledTimes(1)
    expect(api.vitalUsualRanges).toHaveBeenCalledWith('facility-1')
  })

  it('learns not served from a 404, for the page’s life, and reports nothing', async () => {
    api.vitalUsualRanges.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'NOT_FOUND' }))
    askUsualRanges('facility-1')
    await settle()
    expect(usualRangesRead()).toEqual({ state: 'not-served' })
    askUsualRanges('facility-1')
    expect(api.vitalUsualRanges).toHaveBeenCalledTimes(1)
    expect(reports.reportProbeFailure).not.toHaveBeenCalled()
  })

  it('asks again after a failure (no answer, 5xx), which goes through the probe report', async () => {
    const lost = new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' })
    api.vitalUsualRanges.mockRejectedValueOnce(lost).mockResolvedValueOnce(USUAL_RANGES_ANSWER)
    askUsualRanges('facility-1')
    await settle()
    expect(usualRangesRead()).toEqual({ state: 'failed' })
    expect(reports.reportProbeFailure).toHaveBeenCalledWith('VITAL_RANGES_PROBE_FAILED', lost)
    askUsualRanges('facility-1')
    await settle()
    expect(usualRangesRead().state).toBe('served')
    expect(api.vitalUsualRanges).toHaveBeenCalledTimes(2)
  })

  it('does not use an answer it cannot read, reports it, and asks no more', async () => {
    api.vitalUsualRanges.mockResolvedValue({ version: '2026-11-adult-1', ranges: [{ measure: 'pulseBpm' }] })
    askUsualRanges('facility-1')
    await settle()
    expect(usualRangesRead()).toEqual({ state: 'unreadable' })
    expect(reports.reportProbeFailure).toHaveBeenCalledWith('VITAL_RANGES_PROBE_FAILED', expect.any(Error))
    askUsualRanges('facility-1')
    expect(api.vitalUsualRanges).toHaveBeenCalledTimes(1)
  })

  it('treats a call that throws as a failure, never an error on the screen', async () => {
    api.vitalUsualRanges.mockImplementation(() => { throw new TypeError('not a function') })
    expect(() => askUsualRanges('facility-1')).not.toThrow()
    await settle()
    expect(usualRangesRead()).toEqual({ state: 'failed' })
  })
})

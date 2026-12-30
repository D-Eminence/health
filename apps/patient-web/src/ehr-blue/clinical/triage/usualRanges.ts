import type { FlagLevel } from '../../../kasuwa/parts'
import type { VitalMeasurement } from '../../../staff/api'

/*
 * SpO2 A (owner decision, 4 Dec 2026, hid-system#258, from Ola's recommendation of 3 Dec): the backend's usual-ranges
 * table drives every screen that flags a vital, and the website's own table (ranges.ts) goes. The table is VIT-1's
 * (hid-system c381cab2, services/ehr-api/src/ehr/vitals/usual-ranges.ts), published at GET /api/v1/ehr/vitals/usual-ranges
 * (ehr.vital.read) as { version, appliesTo, approvedBy, ranges: band[] }. Its oxygen bands follow NEWS2: 95% and below is
 * outside the usual range ("Low"), 91% and below far outside it ("Very low").
 *
 * This module is pure: reading the answer, finding a value's band as the backend's measureWarning does, and the words a
 * band is shown with. vitalFlags.ts reads the table once a page life and decides which table a screen uses.
 *
 * The rows are a draft until Health ID's named clinical lead signs them off (Q124 A): `approvedBy` is null until then.
 */

/** The measures the table can name, as the backend's WarnedMeasure. Weight, height and BMI are never flagged. */
export const RANGE_MEASURES = ['pulseBpm', 'respiratoryRate', 'oxygenSaturationPercent', 'systolicMmhg', 'diastolicMmhg', 'temperatureC'] as const
export type RangeMeasure = typeof RANGE_MEASURES[number]

/** A band's level, least serious first, as the backend's LEVEL_ORDER. */
export const RANGE_LEVELS = ['outside_usual', 'far_outside_usual', 'check_entry'] as const
export type RangeLevel = typeof RANGE_LEVELS[number]

export type Direction = 'low' | 'high'

/** A band's bounds: inclusive (from, to, atOrBelow, atOrAbove) or exclusive (below, above). */
const BOUNDS = ['from', 'to', 'atOrBelow', 'atOrAbove', 'below', 'above'] as const
type Bound = typeof BOUNDS[number]

export interface UsualRangeBand {
  readonly measure: RangeMeasure
  readonly level: RangeLevel
  readonly from?: number
  readonly to?: number
  readonly atOrBelow?: number
  readonly atOrAbove?: number
  readonly below?: number
  readonly above?: number
  /** Not sent by 2026-11-adult-1: read when the backend adds it (see bandDirection). */
  readonly direction?: Direction
}

export interface UsualRanges {
  readonly version: string
  readonly appliesTo: string | null
  readonly approvedBy: string | null
  readonly ranges: readonly UsualRangeBand[]
  /** Not sent by 2026-11-adult-1: each measure's usual low and high, read when the backend adds it (see bandDirection). */
  readonly usual?: Readonly<Partial<Record<RangeMeasure, { readonly low: number; readonly high: number }>>>
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const BAND_KEYS: ReadonlySet<string> = new Set(['measure', 'level', 'direction', ...BOUNDS])
/** The answer's own keys. Any other (an age, a children's table) could change who the rows are for: not read. */
const TABLE_KEYS: ReadonlySet<string> = new Set(['version', 'appliesTo', 'approvedBy', 'ranges', 'usual'])

function parseBand(value: unknown): UsualRangeBand | null {
  if (!isRecord(value)) return null
  // A key this screen does not know (an age, a condition) could narrow who the band is for: the table is not read.
  if (Object.keys(value).some(key => !BAND_KEYS.has(key))) return null
  const { measure, level, direction } = value
  if (!(RANGE_MEASURES as readonly unknown[]).includes(measure) || !(RANGE_LEVELS as readonly unknown[]).includes(level)) return null
  if (direction !== undefined && direction !== 'low' && direction !== 'high') return null
  const band: Partial<Record<Bound, number>> = {}
  for (const bound of BOUNDS) {
    const given = value[bound]
    if (given === undefined) continue
    if (!isNumber(given)) return null
    band[bound] = given
  }
  if (Object.keys(band).length === 0) return null
  return { measure: measure as RangeMeasure, level: level as RangeLevel, ...band, ...(direction ? { direction } : {}) }
}

function parseUsual(value: unknown): UsualRanges['usual'] | null {
  if (value === undefined) return undefined
  if (!isRecord(value)) return null
  const usual: Partial<Record<RangeMeasure, { low: number; high: number }>> = {}
  for (const [measure, range] of Object.entries(value)) {
    if (!(RANGE_MEASURES as readonly string[]).includes(measure) || !isRecord(range) || !isNumber(range.low) || !isNumber(range.high)) return null
    usual[measure as RangeMeasure] = { low: range.low, high: range.high }
  }
  return usual
}

/**
 * The usual-ranges answer, read strictly: a version, approvedBy (a name or null), and at least one band, every band
 * with a measure and level this screen knows and at least one numeric bound. A key this screen does not know, on the
 * answer or on a band, makes the whole table unreadable (null), as anything else it cannot read: part of a table is
 * never used. So a backend that adds such a key (an age on a band, appliesFromAgeDays) needs this reader taught first,
 * or every screen falls back to the website's own table (reported as VITAL_RANGES_PROBE_FAILED). appliesTo is kept as
 * sent and not checked: the age rule is vitalFlags.ts's.
 */
export function parseUsualRanges(answer: unknown): UsualRanges | null {
  if (!isRecord(answer)) return null
  if (Object.keys(answer).some(key => !TABLE_KEYS.has(key))) return null
  const { version, appliesTo, approvedBy, ranges } = answer
  if (typeof version !== 'string' || !version.trim()) return null
  if (appliesTo !== undefined && appliesTo !== null && typeof appliesTo !== 'string') return null
  if (approvedBy !== undefined && approvedBy !== null && typeof approvedBy !== 'string') return null
  if (!Array.isArray(ranges) || ranges.length === 0) return null
  const bands: UsualRangeBand[] = []
  for (const item of ranges) {
    const band = parseBand(item)
    if (!band) return null
    bands.push(band)
  }
  const usual = parseUsual(answer.usual)
  if (usual === null) return null
  return { version, appliesTo: appliesTo ?? null, approvedBy: approvedBy || null, ranges: bands, ...(usual ? { usual } : {}) }
}

/** Whether a value is in a band: every bound it names holds (the backend's inBand). */
export function inBand(value: number, band: UsualRangeBand): boolean {
  return (band.from === undefined || value >= band.from) && (band.to === undefined || value <= band.to)
    && (band.atOrBelow === undefined || value <= band.atOrBelow) && (band.atOrAbove === undefined || value >= band.atOrAbove)
    && (band.below === undefined || value < band.below) && (band.above === undefined || value > band.above)
}

const ORDER: Readonly<Record<RangeLevel, number>> = { outside_usual: 1, far_outside_usual: 2, check_entry: 3 }

/** The more serious of two bands, the first on a tie (the backend's moreSerious): blood pressure is two numbers. */
export function moreSerious(first: UsualRangeBand | null, second: UsualRangeBand | null): UsualRangeBand | null {
  if (!first) return second
  if (!second) return first
  return ORDER[second.level] > ORDER[first.level] ? second : first
}

/** A recorded or typed value as a number: a number, or text such as "94.00"; null when empty or not a number. */
export function vitalValue(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const text = typeof value === 'string' ? value.trim() : value
  if (text === '') return null
  const number = Number(text)
  return Number.isFinite(number) ? number : null
}

/** The most serious band a measure's value falls in, the first on a tie (the backend's measureWarning), or null. */
export function bandOf(table: UsualRanges, measure: VitalMeasurement, value: unknown): UsualRangeBand | null {
  const number = vitalValue(value)
  if (number === null) return null
  let found: UsualRangeBand | null = null
  for (const band of table.ranges) {
    if (band.measure === measure && inBand(number, band)) found = moreSerious(found, band)
  }
  return found
}

const upper = (band: UsualRangeBand) => band.to ?? band.atOrBelow ?? band.below
const lower = (band: UsualRangeBand) => band.from ?? band.atOrAbove ?? band.above

/** Whether a band is open at one end: only upper bounds is low, only lower bounds is high; null when it has both. */
function openSide(band: UsualRangeBand): Direction | null {
  const hasUpper = upper(band) !== undefined
  const hasLower = lower(band) !== undefined
  return hasUpper && !hasLower ? 'low' : hasLower && !hasUpper ? 'high' : null
}

/**
 * Whether a value in a band is low or high, for its words. In order: the band's own direction, the table's usual low
 * (below it is low, the backend's message rule), and, as 2026-11-adult-1 sends neither, the band's shape. A band open
 * at one end says which way it goes (atOrBelow 40 is low, atOrAbove 131 high); a band closed at both ends (from 92,
 * below 96) goes the way of the nearest open band of the same measure (below 92: low). Null when nothing says, which
 * no row of 2026-11-adult-1 is (usual-ranges.test.ts pins it). Asked of the backend: a direction on each band.
 */
export function bandDirection(table: UsualRanges, band: UsualRangeBand, value: number): Direction | null {
  if (band.direction) return band.direction
  const usual = table.usual?.[band.measure]
  if (usual) return value < usual.low ? 'low' : value > usual.high ? 'high' : null
  const own = openSide(band)
  if (own) return own
  const bottom = lower(band)!
  const top = upper(band)!
  let toLow = Infinity
  let toHigh = Infinity
  for (const other of table.ranges) {
    if (other.measure !== band.measure) continue
    const side = openSide(other)
    if (side === 'low') toLow = Math.min(toLow, bottom - upper(other)!)
    if (side === 'high') toHigh = Math.min(toHigh, lower(other)! - top)
  }
  if (toLow === toHigh) return null
  return toLow < toHigh ? 'low' : 'high'
}

/** A flag as a screen shows it: its tone and icon (FlagLevel) and, where they differ from the level's own, its words. */
export interface ShownFlag {
  readonly level: FlagLevel
  readonly text?: string
}

/**
 * The words of each band, in plain English. The far bands take the danger tone; a likely typing mistake says so, also in
 * the danger tone: it is the backend's most serious level, and the value may be real (SpO₂ 45%, which today's table
 * shows as Critical), so it is never shown as less serious than Very low. For the clinical lead to confirm.
 */
export const CHECK_ENTRY = 'Check this entry'
export function bandWords(level: RangeLevel, direction: Direction | null): ShownFlag {
  if (level === 'check_entry') return { level: 'critical', text: CHECK_ENTRY }
  if (level === 'far_outside_usual') {
    return { level: 'critical', text: direction === 'low' ? 'Very low' : direction === 'high' ? 'Very high' : 'Far outside the usual range' }
  }
  return direction ? { level: direction, text: direction === 'low' ? 'Low' : 'High' } : { level: 'abnormal', text: 'Outside the usual range' }
}

/** A measure's flag from the table, or null when its value is in the usual range, not recorded or not a number. */
export function tableFlag(table: UsualRanges, measure: VitalMeasurement, value: unknown): ShownFlag | null {
  const band = bandOf(table, measure, value)
  return band ? bandWords(band.level, bandDirection(table, band, vitalValue(value)!)) : null
}

/** Blood pressure's flag from the table: the more serious of its two numbers' bands. */
export function tableBloodPressureFlag(table: UsualRanges, systolic: unknown, diastolic: unknown): ShownFlag | null {
  const first = bandOf(table, 'systolicMmhg', systolic)
  const second = bandOf(table, 'diastolicMmhg', diastolic)
  const band = moreSerious(first, second)
  if (!band) return null
  const value = vitalValue(band === first ? systolic : diastolic)!
  return bandWords(band.level, bandDirection(table, band, value))
}

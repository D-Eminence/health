import { isHidApiError } from '@hid/http'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { reportProbeFailure } from '../../../probeFailure'
import { staffApi, type VitalMeasurement } from '../../../staff/api'
import type { Chart } from '../parts/chart'
import { ageInDays, ageInYears } from '../parts/format'
import { vitalFlag, worstFlag } from './ranges'
import { parseUsualRanges, tableBloodPressureFlag, tableFlag, type ShownFlag, type UsualRanges } from './usualRanges'

/*
 * Which table flags the vitals on every screen (SpO2 A, owner decision 4 Dec 2026): the backend's (usualRanges.ts),
 * once GET /api/v1/ehr/vitals/usual-ranges has answered it. It is read once a page life (the answer may be kept an hour:
 * Cache-Control private, max-age=3600), never kept in the browser beyond that. Until it has answered, and wherever it is
 * not served (hid-system main and backends before VIT-1 answer 404) or its answer cannot be read, the screens keep
 * today's behaviour exactly: the website's own table (ranges.ts), with no age rule, which goes once every backend serves
 * the route. The age rule (flaggedAtAge) comes with the backend's table only: it never changes today's flags.
 *
 * Learned from HTTP status only, never from an error code: 200 with a readable table is served; 404 is not served, for
 * the page's life; an unreadable 200 is not used, for the page's life, and reported; anything else (no answer, a
 * timeout, 5xx, 403) is asked again the next time a vitals screen opens, and a failure only the browser sees is reported.
 */

export type UsualRangesRead =
  | { readonly state: 'checking' }
  | { readonly state: 'served'; readonly table: UsualRanges }
  | { readonly state: 'not-served' }
  | { readonly state: 'unreadable' }
  | { readonly state: 'failed' }

let read: UsualRangesRead = { state: 'checking' }
let asking = false
const listeners = new Set<() => void>()

function learn(next: UsualRangesRead): void {
  read = next
  for (const listener of listeners) listener()
}

/** What was learned of the backend's table so far. */
export function usualRangesRead(): UsualRangesRead { return read }

/** Hears each change of what was learned (as useSyncExternalStore's subscribe). */
export function subscribeUsualRanges(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Asks for the backend's table, unless it is being asked or its answer is already known for the page's life. */
export function askUsualRanges(facilityId: string): void {
  if (asking || read.state === 'served' || read.state === 'not-served' || read.state === 'unreadable') return
  asking = true
  // Through a promise, so a missing or throwing call is a failure like any other, never an error on the screen.
  void Promise.resolve().then(() => staffApi.vitalUsualRanges(facilityId)).then(answer => {
    const table = parseUsualRanges(answer)
    if (table) learn({ state: 'served', table })
    else {
      reportProbeFailure('VITAL_RANGES_PROBE_FAILED', new Error('The usual-ranges answer could not be read.'))
      learn({ state: 'unreadable' })
    }
  }, (caught: unknown) => {
    if (isHidApiError(caught) && caught.status === 404) { learn({ state: 'not-served' }); return }
    reportProbeFailure('VITAL_RANGES_PROBE_FAILED', caught)
    learn({ state: 'failed' })
  }).finally(() => { asking = false })
}

/** For tests: forget what was learned, as a new page would. */
export function forgetUsualRanges(): void {
  asking = false
  learn({ state: 'checking' })
}

/** The backend's table once served; null while it is not (checking, not served, unreadable or failed). */
export function useUsualRanges(facilityId: string, allowed: boolean): UsualRanges | null {
  const current = useSyncExternalStore(subscribeUsualRanges, usualRangesRead, usualRangesRead)
  useEffect(() => { if (allowed) askUsualRanges(facilityId) }, [facilityId, allowed])
  return current.state === 'served' ? current.table : null
}

// ---- Age ---------------------------------------------------------------------------------------------------------

/**
 * A newborn's weeks, in days: no SpO₂ flag before the 28th day (for the clinical lead to confirm). Owner decision of 4
 * Dec 2026: the SpO₂ bands hold for children beyond the newborn weeks.
 */
export const NEWBORN_DAYS = 28
const ADULT_YEARS = 18

/** Owner decision of 4 Dec 2026: under 18 these stay unflagged until children's ranges are signed off. */
const ADULT_ONLY: ReadonlySet<VitalMeasurement> = new Set<VitalMeasurement>(['pulseBpm', 'respiratoryRate', 'systolicMmhg', 'diastolicMmhg'])

/**
 * Whether a measure is flagged from the backend's table at the patient's age. Owner decision of 4 Dec 2026: under 18,
 * pulse, breathing rate and blood pressure stay unflagged until children's ranges are signed off; SpO₂ is flagged
 * beyond the newborn weeks. Temperature is flagged at every age, as today, until the owner or the clinical lead says
 * otherwise (the decision does not name it; the contract's older "show nothing for younger patients" is an open
 * question). An unknown date of birth is flagged as an adult, as before (also open). Never applied to the website's own
 * table, which keeps today's flags (vitalFlags).
 */
export function flaggedAtAge(measure: VitalMeasurement, dateOfBirth: string | null | undefined, today: Date = new Date()): boolean {
  const years = ageInYears(dateOfBirth, today)
  if (years === null || years >= ADULT_YEARS) return true
  if (measure === 'oxygenSaturationPercent') return (ageInDays(dateOfBirth, today) ?? 0) >= NEWBORN_DAYS
  return !ADULT_ONLY.has(measure)
}

export const NEWBORN_NOTE = 'In a baby’s first 28 days, SpO₂, pulse, breathing rate and blood pressure are not flagged: their usual ranges are for older patients.'
export const CHILD_NOTE = 'For patients under 18, pulse, breathing rate and blood pressure are not flagged until children’s ranges are agreed.'

/** Said with the vitals form where the patient's age leaves measures unflagged; null for an adult or an unknown age. */
export function ageNote(dateOfBirth: string | null | undefined, today: Date = new Date()): string | null {
  const years = ageInYears(dateOfBirth, today)
  if (years === null || years >= ADULT_YEARS) return null
  return (ageInDays(dateOfBirth, today) ?? 0) < NEWBORN_DAYS ? NEWBORN_NOTE : CHILD_NOTE
}

// ---- Flags -------------------------------------------------------------------------------------------------------

/** How every vitals screen flags a value: one measure, or blood pressure by its more serious number. */
export interface VitalFlags {
  readonly measure: (name: VitalMeasurement, value: unknown) => ShownFlag | null
  readonly bloodPressure: (systolic: unknown, diastolic: unknown) => ShownFlag | null
  /** Said with the vitals form when the patient's age leaves measures unflagged (ageNote): the backend's table only. */
  readonly ageNote: string | null
  /** Which table the flags come from: the backend's, or the website's own until the backend's is served. */
  readonly source: 'backend' | 'website'
}

const level = (flag: ShownFlag['level'] | null): ShownFlag | null => flag ? { level: flag } : null

/**
 * The flags from the backend's table when there is one, at the patient's age; else the website's own (ranges.ts) exactly
 * as today, for every age and with no age note: the age rule comes with the backend's table only.
 */
export function vitalFlags(table: UsualRanges | null, dateOfBirth: string | null | undefined, today: Date = new Date()): VitalFlags {
  if (!table) {
    return {
      measure: (name, value) => level(vitalFlag(name, value)),
      bloodPressure: (systolic, diastolic) => level(worstFlag(vitalFlag('systolicMmhg', systolic), vitalFlag('diastolicMmhg', diastolic))),
      ageNote: null,
      source: 'website',
    }
  }
  const shown = (name: VitalMeasurement) => flaggedAtAge(name, dateOfBirth, today)
  return {
    measure: (name, value) => shown(name) ? tableFlag(table, name, value) : null,
    bloodPressure: (systolic, diastolic) => shown('systolicMmhg') ? tableBloodPressureFlag(table, systolic, diastolic) : null,
    ageNote: ageNote(dateOfBirth, today),
    source: 'backend',
  }
}

/** The open patient's vitals flags (vitalFlags), from the backend's table once it is read. */
export function useVitalFlags(chart: Pick<Chart, 'facilityId' | 'facts' | 'can'>): VitalFlags {
  const table = useUsualRanges(chart.facilityId, chart.can('ehr.vital.read'))
  const dateOfBirth = chart.facts.dateOfBirth
  return useMemo(() => vitalFlags(table, dateOfBirth), [table, dateOfBirth])
}

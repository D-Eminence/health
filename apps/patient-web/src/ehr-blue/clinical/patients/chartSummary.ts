import { assertEndpointAllowed } from '@hid/contracts'
import { lagosDay } from '@hid/ui/display'

/**
 * The chart summary (EHR-C4, GET /ehr/patients/:patientId/chart-summary, live at hid-system 4c843270): one call for
 * what a doctor's chart opens with. Each section is answered only when the caller holds the permission of the route
 * that reads it today; a section not answered is listed in `leftOut` with a reason and a sentence to show. Pure; nothing
 * here reads or writes the network or the browser's storage.
 *
 * The parser keeps what the patient page shows and nothing else (no code, no id is ever shown). An answer that is not a
 * chart summary for this patient throws, and the card then says that it could not be loaded. A section whose items can't
 * all be read is not shown in part (a dropped line could be the one that matters): it is said as could not be loaded, in
 * the contract's words. The visits it carries are not read: the page reads them on their own ("Visits here").
 *
 * PROPOSED to the backend, not answered at hid-system 43832dd5. Each is read here once it is sent; without it nothing changes.
 * - `recentResults.items[].underCorrection: true`: the laboratory is correcting this released result. Sent with its `id`,
 *   `title` and `recordedAt` (when the earlier version was released) and no value. A value sent with it is dropped here.
 * - `recentResults.items[].labRequestId` and `.encounterId`: the EHR's lab request the result answers, and its visit (Lab's
 *   sourceEhrOrderId and sourceEncounterId), so that the row opens it. Today's answer carries only Lab's own result id.
 * - `medications.items[].durationValue`, `.durationUnit` ('day', 'week' or 'month') and `.refillsAllowed` (0 for none), as the
 *   prescription's own read names them: `ehr.prescriptions` stores all three, and the summary leaves them out. With refills the
 *   length is one fill's, not the course's, so it counts only where `refillsAllowed` is 0.
 * - `medications.items[].orderRoute`: as `openLabRequests.items[]` carries it, for a medicine sent to another pharmacy.
 * - `medications`: those still running first within its 50, so that finished courses never push a current medicine off it.
 */

/**
 * Whether the staff site may make the call at all (packages/contracts/src/boundaries.ts). While 'ehr.chartSummary' is not
 * there, the client refuses it before it is sent: the page then has no card, rather than one that says it failed.
 */
export function chartSummaryAllowed(): boolean {
  try { assertEndpointAllowed('staff-web', 'ehr.chartSummary'); return true } catch { return false }
}

/** The sections in the order the contract lists them (chart-summary.service.ts CHART_SECTIONS). */
export const CHART_SECTIONS = ['demographics', 'problems', 'medications', 'allergies', 'latestVitals',
  'recentVisits', 'openLabRequests', 'recentResults'] as const
export type ChartSection = typeof CHART_SECTIONS[number]

/**
 * The route is open to a role holding at least one of these (EHR-C4); each section then needs its own. A role with none
 * is never asked, and sees what it sees today.
 */
export const CHART_SUMMARY_PERMISSIONS = ['ehr.encounter.read', 'ehr.diagnosis.read', 'ehr.prescription.read',
  'ehr.lab-request.read', 'ehr.vital.read', 'ehr.note.read'] as const

/**
 * The sentences for a section left out (EHR-C4, "Sections left out"). The contract's own, word for word, except its
 * `permission` sentence: staff screens never say "permission" (the owner's rule), so the role is named instead.
 */
export const LEFT_OUT_PERMISSION = 'Your role does not show this part of the chart.'
/** The EHR's `permission` sentence as it answers it: never shown, said as LEFT_OUT_PERMISSION. */
const EHR_PERMISSION_SENTENCE = 'You do not have permission to see this part of the chart.'
export const LEFT_OUT_EMERGENCY = 'Emergency access shows allergies and past visits only. This part of the chart is not shown.'
export const LEFT_OUT_UNAVAILABLE = 'This part of the chart could not be loaded just now. Try again in a moment.'
export const PHARMACY_PROGRESS_UNAVAILABLE = 'Pharmacy progress could not be loaded just now. The medicines are shown without it.'
export const LAB_PROGRESS_UNAVAILABLE = 'Laboratory progress could not be loaded just now. The lab requests are shown without it.'
const CONTRACT_SENTENCES: readonly string[] = [LEFT_OUT_EMERGENCY, LEFT_OUT_UNAVAILABLE]

export interface PharmacyProgress {
  /**
   * ORD-3: not_received, received, dispensed, dispensing_reversed, or unknown (any value not known here too). The live
   * EHR also answers withdrawn (sent, then held, cancelled, edited or resumed before it was dispensed) and sent_elsewhere
   * (sent on to another facility's pharmacy before it was dispensed): hid-system 4c843270 work-item-progress.service.ts.
   * Release B (ORD-4, hid-system 926b1c58) adds accepted: a pharmacist at this hospital's pharmacy accepted it at
   * `acceptedAt`, not dispensed yet.
   */
  readonly status: 'not_received' | 'received' | 'accepted' | 'dispensed' | 'dispensing_reversed' | 'withdrawn' | 'sent_elsewhere' | 'unknown'
  readonly receivedAt: string | null
  /** ORD-4: when a pharmacist accepted it; null when none, or from an EHR before ORD-4. */
  readonly acceptedAt: string | null
  readonly dispensedAt: string | null
  readonly reversedAt: string | null
}

export interface LabProgress {
  readonly status: 'not_received' | 'received' | 'sample_collected' | 'some_results_ready' | 'results_ready' | 'unknown'
  readonly receivedAt: string | null
  readonly collectedAt: string | null
  readonly lastResultAt: string | null
}

export interface Problem {
  readonly id: string
  readonly encounterId: string
  readonly display: string
  readonly clinicalStatus: string
  /** unconfirmed (the form's own default), provisional, differential or confirmed: said beside the status, so that a guess is never read as a diagnosis. */
  readonly verificationStatus: string
  readonly createdAt: string | null
}

export interface Medication {
  readonly id: string
  readonly encounterId: string
  readonly medicationDisplay: string
  readonly doseQuantity: string | null
  readonly doseUnit: string | null
  readonly routeCode: string | null
  readonly frequency: string | null
  readonly status: string
  readonly startsOn: string | null
  readonly endsOn: string | null
  readonly createdAt: string | null
  /** Absent on an answer without ORD-3: nothing is said then. */
  readonly ownProgress: PharmacyProgress | null
  /** Proposed: how long the whole course is, null where the answer does not say, or says it for one fill of several. */
  readonly length: CourseLength | null
  /** Proposed: its latest route to another pharmacy, as a lab request's. */
  readonly orderRoute?: unknown
}

const UNIT_DAYS = { day: 1, week: 7, month: 30 } as const
export interface CourseLength { readonly durationValue: number; readonly durationUnit: keyof typeof UNIT_DAYS }

export interface LabRequest {
  readonly id: string
  readonly encounterId: string
  readonly testDisplay: string
  readonly priority: string | null
  readonly status: string
  readonly ownProgress: LabProgress | null
  /** Its latest route to another laboratory, null for none; undefined while the summary does not send it (hid-system 085797f8). */
  readonly orderRoute?: unknown
}

/** EHR-C3's measures, as the summary carries them: blood pressure is one pair from one reading. */
export const VITAL_MEASURES = ['bloodPressure', 'pulseBpm', 'temperatureC', 'respiratoryRate', 'oxygenSaturationPercent',
  'weightKg', 'heightCm'] as const
export type VitalMeasure = typeof VITAL_MEASURES[number]

export interface LatestVital {
  readonly measure: VitalMeasure
  /** A number, or for blood pressure the systolic and diastolic pair. */
  readonly value: number | { readonly systolicMmhg: number; readonly diastolicMmhg: number }
  readonly recordedAt: string | null
  readonly vitalId: string
  readonly encounterId: string
  readonly corrected: boolean
}

export interface ReleasedResult {
  readonly id: string
  readonly title: string
  readonly recordedAt: string | null
  /** Proposed: the laboratory is correcting it, so it has no value here. */
  readonly underCorrection: boolean
  /** The number or text as the laboratory entered it; null for none. */
  readonly value: string | null
  /** The value is a number, which means little without its unit. */
  readonly numeric: boolean
  readonly unit: string | null
  readonly referenceRange: string | null
  /** The laboratory's own flag (staff/api.ts LabAbnormalFlag), null for none: never worked out here. */
  readonly flag: string | null
  /** Why it was corrected, '' where no reason was given; null for one that was not. */
  readonly corrected: string | null
  /** Proposed: the lab request it answers. */
  readonly request: { readonly id: string; readonly encounterId: string } | null
}

export interface ChartList<Item> {
  readonly items: readonly Item[]
  /** There were more than the summary's limit. */
  readonly more: boolean
}

/** A section as the page shows it: its content, or the sentence to show where it would be. */
export type Shown<Value> = { readonly shown: true; readonly value: Value } | { readonly shown: false; readonly message: string }

export interface ChartSummary {
  readonly problems: Shown<ChartList<Problem>>
  readonly medications: Shown<ChartList<Medication>>
  /** Shown on the patient page by the Allergies card (its own read, which its changes need): only whether it was answered. */
  readonly allergies: Shown<true>
  readonly latestVitals: Shown<readonly LatestVital[]>
  readonly openLabRequests: Shown<ChartList<LabRequest>>
  /** `complete` false: Lab had more released results than the summary reads, so the newest may not be among these. */
  readonly recentResults: Shown<ChartList<ReleasedResult> & { readonly complete: boolean }>
  /** The contract's sentence when the pharmacy or laboratory progress could not be read (ORD-3 `unknown` items). */
  readonly progressNotes: { readonly medications: string | null; readonly openLabRequests: string | null }
  /** The summary's own limits, where the answer gives them, so "the newest 10" says the number the EHR used. */
  readonly limits: Readonly<Partial<Record<'problems' | 'medications' | 'openLabRequests' | 'recentResults', number>>>
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const id = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const time = (value: unknown): string | null => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null
/** A dose as the EHR answers it: text ("1.0000") or a number; anything else is none. */
const amount = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : null
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Unreadable: the section is said as could not be loaded. */
class Unreadable extends Error {}
const unreadable = (): never => { throw new Unreadable('This part of the chart could not be read.') }

function list<Item>(value: unknown, item: (row: unknown) => Item): ChartList<Item> {
  if (!record(value) || !Array.isArray(value.items) || typeof value.more !== 'boolean') unreadable()
  const section = value as { items: unknown[]; more: boolean }
  return { items: section.items.map(item), more: section.more }
}

const PHARMACY_STATES: readonly PharmacyProgress['status'][] = ['not_received', 'received', 'accepted', 'dispensed',
  'dispensing_reversed', 'withdrawn', 'sent_elsewhere', 'unknown']
const LAB_STATES: readonly LabProgress['status'][] = ['not_received', 'received', 'sample_collected', 'some_results_ready', 'results_ready', 'unknown']

/** ORD-3's progress; a status not known here is said as not available, never guessed. Absent: null (an EHR before ORD-3). */
function pharmacyProgress(value: unknown): PharmacyProgress | null {
  if (value === undefined || value === null) return null
  if (!record(value)) return { status: 'unknown', receivedAt: null, acceptedAt: null, dispensedAt: null, reversedAt: null }
  const status = PHARMACY_STATES.find(state => state === value.status) ?? 'unknown'
  return { status, receivedAt: time(value.receivedAt), acceptedAt: time(value.acceptedAt), dispensedAt: time(value.dispensedAt),
    reversedAt: time(value.reversedAt) }
}

function labProgress(value: unknown): LabProgress | null {
  if (value === undefined || value === null) return null
  if (!record(value)) return { status: 'unknown', receivedAt: null, collectedAt: null, lastResultAt: null }
  const status = LAB_STATES.find(state => state === value.status) ?? 'unknown'
  return { status, receivedAt: time(value.receivedAt), collectedAt: time(value.collectedAt), lastResultAt: time(value.lastResultAt) }
}

function problem(row: unknown): Problem {
  if (!record(row) || !id(row.id) || !id(row.encounterId)) return unreadable()
  // A diagnosis saved by name only may carry no code (planned contract, ICD-11); the name is what is shown.
  const display = text(row.display) ?? unreadable()
  return { id: row.id, encounterId: row.encounterId, display, clinicalStatus: text(row.clinicalStatus) ?? '',
    verificationStatus: text(row.verificationStatus) ?? '', createdAt: time(row.createdAt) }
}

function medication(row: unknown): Medication {
  if (!record(row) || !id(row.id) || !id(row.encounterId)) return unreadable()
  const medicationDisplay = text(row.medicationDisplay) ?? unreadable()
  return {
    id: row.id, encounterId: row.encounterId, medicationDisplay,
    doseQuantity: amount(row.doseQuantity), doseUnit: text(row.doseUnit), routeCode: text(row.routeCode), frequency: text(row.frequency),
    status: text(row.status) ?? '', startsOn: time(row.startsOn), endsOn: time(row.endsOn), createdAt: time(row.createdAt),
    ownProgress: pharmacyProgress(row.ownProgress), length: courseLength(row), orderRoute: row.orderRoute,
  }
}

function courseLength({ durationValue, durationUnit, refillsAllowed }: Record<string, unknown>): CourseLength | null {
  const unit = (Object.keys(UNIT_DAYS) as (keyof typeof UNIT_DAYS)[]).find(known => known === durationUnit)
  return unit && refillsAllowed === 0 && finite(durationValue) && Number.isInteger(durationValue) && durationValue > 0 ? { durationValue, durationUnit: unit } : null
}

/**
 * Where a medicine's course stands on a Lagos day (YYYY-MM-DD): one that starts later is not taken yet, and one whose last
 * day or stated length has passed should have ended. One with neither an end nor a length is current until someone ends it.
 */
export function courseState({ startsOn, endsOn, createdAt, length }: Pick<Medication, 'startsOn' | 'endsOn' | 'createdAt' | 'length'>, today = lagosDay()): 'current' | 'later' | 'ended' {
  if (startsOn && lagosDay(startsOn) > today) return 'later'
  if (endsOn && lagosDay(endsOn) < today) return 'ended'
  const from = startsOn ?? createdAt
  if (!length || !from) return 'current'
  // The day after its last: seven days from 1 March are over on 8 March.
  const over = Date.parse(lagosDay(from)) + length.durationValue * UNIT_DAYS[length.durationUnit] * 86_400_000
  return Date.parse(today) >= over ? 'ended' : 'current'
}

function labRequest(row: unknown): LabRequest {
  if (!record(row) || !id(row.id) || !id(row.encounterId)) return unreadable()
  const testDisplay = text(row.testDisplay) ?? unreadable()
  return { id: row.id, encounterId: row.encounterId, testDisplay, priority: text(row.priority), status: text(row.status) ?? '', ownProgress: labProgress(row.ownProgress),
    orderRoute: row.orderRoute }
}

function result(row: unknown): ReleasedResult {
  if (!record(row) || !id(row.id)) return unreadable()
  const base = { id: row.id, title: text(row.title) ?? unreadable(), recordedAt: time(row.recordedAt),
    request: id(row.labRequestId) && id(row.encounterId) ? { id: row.labRequestId, encounterId: row.encounterId } : null }
  if (row.underCorrection === true) return { ...base, underCorrection: true, value: null, numeric: false, unit: null, referenceRange: null, flag: null, corrected: null }
  if (!record(row.fields)) return unreadable()
  const { numericValue, textValue, unit, referenceRange, recordedFlag, revisionKind, correctionReason } = row.fields
  const kind = text(revisionKind)
  const number = amount(numericValue)
  return { ...base, underCorrection: false, value: number ?? text(textValue), numeric: number !== null, unit: text(unit), referenceRange: text(referenceRange),
    flag: text(recordedFlag), corrected: kind && kind !== 'original' ? text(correctionReason) ?? '' : null }
}

const TEXT_LINES = 3
const TEXT_LENGTH = 160

/**
 * The start of a result written as text, for its row: at most three lines and 160 characters, never cut inside a word or a
 * number, with an ellipsis. `cut` says that there is more, which the row must say too: what follows may change its meaning.
 */
export function shortText(value: string): { readonly text: string; readonly cut: boolean } {
  const lines = value.split(/\r?\n/)
  let start = lines.slice(0, TEXT_LINES).join('\n').trimEnd()
  if ([...start].length > TEXT_LENGTH) {
    const whole = [...start].slice(0, TEXT_LENGTH + 1).join('')
    start = /\s/.test(whole) ? whole.replace(/\s+\S*$/, '') : [...start].slice(0, TEXT_LENGTH).join('')
  } else if (lines.length <= TEXT_LINES) return { text: value, cut: false }
  return { text: `${start} …`, cut: true }
}

/** EHR-C3's measures in the order the page lists them; a measure not known here is left out, never shown raw. */
function latestVitals(value: unknown): LatestVital[] {
  if (!record(value) || !record(value.measures)) return unreadable()
  const measures = value.measures
  const rows: LatestVital[] = []
  for (const measure of VITAL_MEASURES) {
    const entry = measures[measure]
    if (entry === undefined) continue
    if (!record(entry) || !id(entry.vitalId) || !id(entry.encounterId)) return unreadable()
    let reading: LatestVital['value']
    if (measure === 'bloodPressure') {
      const pair = entry.value
      if (!record(pair) || !finite(pair.systolicMmhg) || !finite(pair.diastolicMmhg)) return unreadable()
      reading = { systolicMmhg: pair.systolicMmhg, diastolicMmhg: pair.diastolicMmhg }
    } else {
      if (!finite(entry.value)) return unreadable()
      reading = entry.value
    }
    rows.push({ measure, value: reading, recordedAt: time(entry.recordedAt), vitalId: entry.vitalId, encounterId: entry.encounterId, corrected: entry.corrected === true })
  }
  return rows
}

function allergies(value: unknown): true {
  return record(value) && Array.isArray(value.recorded) && record(value.patientReported) ? true : unreadable()
}

function recentResults(value: unknown): ChartList<ReleasedResult> & { complete: boolean } {
  const page = list(value, result)
  return { ...page, complete: record(value) && value.complete === false ? false : true }
}

const READERS = {
  problems: (value: unknown) => list(value, problem),
  medications: (value: unknown) => list(value, medication),
  allergies,
  latestVitals,
  openLabRequests: (value: unknown) => list(value, labRequest),
  recentResults,
} as const
type Read = typeof READERS

/** The sentence for a section left out: the contract's own, as the answer gives it, or the contract's by reason. */
function leftOutMessage(entry: Record<string, unknown> | undefined): string {
  if (!entry) return LEFT_OUT_UNAVAILABLE
  if (typeof entry.message === 'string' && CONTRACT_SENTENCES.includes(entry.message)) return entry.message
  if (entry.message === EHR_PERMISSION_SENTENCE) return LEFT_OUT_PERMISSION
  return entry.reason === 'permission' ? LEFT_OUT_PERMISSION : LEFT_OUT_UNAVAILABLE
}

/**
 * The answer for this patient, read as the page shows it. Throws when it is not a chart summary for this patient: the
 * card then says that it could not be loaded.
 */
export function parseChartSummary(answer: unknown, patientId: string): ChartSummary {
  if (!record(answer) || !record(answer.sections) || answer.patientId !== patientId) {
    throw new Error('The chart summary could not be read.')
  }
  const sections = answer.sections
  const leftOut = Array.isArray(answer.leftOut) ? answer.leftOut.filter(record) : []
  const entry = (section: string) => leftOut.find(item => item.section === section)

  function section<Key extends keyof Read>(key: Key): Shown<ReturnType<Read[Key]>> {
    if (Object.hasOwn(sections, key)) {
      try {
        return { shown: true, value: READERS[key](sections[key]) as ReturnType<Read[Key]> }
      } catch (caught) {
        if (!(caught instanceof Unreadable)) throw caught
        return { shown: false, message: LEFT_OUT_UNAVAILABLE }
      }
    }
    // Neither answered nor listed as left out (an answer this page does not know): said as could not be loaded.
    return { shown: false, message: leftOutMessage(entry(key)) }
  }

  const limits: Record<string, number> = {}
  if (record(answer.limits)) {
    for (const key of ['problems', 'medications', 'openLabRequests', 'recentResults']) {
      const value = answer.limits[key]
      if (typeof value === 'number' && Number.isInteger(value) && value > 0) limits[key] = value
    }
  }

  return {
    problems: section('problems'),
    medications: section('medications'),
    allergies: section('allergies'),
    latestVitals: section('latestVitals'),
    openLabRequests: section('openLabRequests'),
    recentResults: section('recentResults'),
    progressNotes: {
      medications: entry('medications.ownProgress') ? PHARMACY_PROGRESS_UNAVAILABLE : null,
      openLabRequests: entry('openLabRequests.ownProgress') ? LAB_PROGRESS_UNAVAILABLE : null,
    },
    limits,
  }
}

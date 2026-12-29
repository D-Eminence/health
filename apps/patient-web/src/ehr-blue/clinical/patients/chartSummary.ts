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
 * the contract's words. A list inside a section that stands apart from its rows (`beingCorrected`, `finished`, `paperVisits`)
 * is read on its own: one that can't be read is said to be missing, and the rest of the section stays. The visits it carries
 * are not read: the page reads them on their own ("Visits here").
 *
 * Lane D's fields of 29 Dec 2026 (hid-system#258, 8179158655, 8179209732 and 8179943389) are not in the EHR's answer yet, so
 * each may be missing, which means "not known" and never "none": `recentResults.beingCorrected`, a result's `labRequestId`
 * with `encounterId`, a medicine's length, `prescribedTimePassed` and `orderRoute`, a request's `correctionPending`
 * and `resultPending`, `openLabRequests.finished`, `finishedKnown` and `allRead`, `importedRecords`, and its `paperVisits`.
 * So may the marks of a row: a result's `requestInError` and `fromMergedRecord`. Not a medicine's `routeDispensingReversed`
 * (hid-system#488): there null means "not known", and a missing key that the dispensing stands.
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
  /** A released result of it is being corrected. False also where the answer doesn't say. */
  readonly correctionPending: boolean
  /** A test that the laboratory has started has no released result yet. False also where the answer doesn't say. */
  readonly resultPending: boolean
}

export interface FromMergedRecord {
  /** It is of a record that was merged into this one: its page doesn't open under this patient. False also where the answer doesn't say. */
  readonly fromMergedRecord: boolean
}

export interface Problem extends FromMergedRecord {
  readonly id: string
  readonly encounterId: string
  readonly display: string
  readonly clinicalStatus: string
  /** unconfirmed (the form's own default), provisional, differential or confirmed: said beside the status, so that a guess is never read as a diagnosis. */
  readonly verificationStatus: string
  readonly createdAt: string | null
}

export interface Medication extends FromMergedRecord {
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
  readonly instructions: string | null
  /** How long it was prescribed for: one fill's length where `refills` allows more. Null for none recorded, or not known. */
  readonly length: CourseLength | null
  readonly refills: number | null
  /** Null where the EHR can't tell; undefined where the answer doesn't say. */
  readonly prescribedTimePassed: boolean | null | undefined
  readonly countedFrom: 'dispensed' | 'prescribed' | null
  /** Its latest route to another pharmacy: null for not sent, undefined where it could not be read. */
  readonly orderRoute?: unknown
  /**
   * Whether that pharmacy took back what it dispensed, which the route itself doesn't say: true for all of it, null where nobody
   * can tell, false where a dispensing stands or that pharmacy never completed it (the answer then has no such key).
   */
  readonly routeDispensingReversed: boolean | null
}

const DURATION_UNITS = ['day', 'week', 'month'] as const
export interface CourseLength { readonly durationValue: number; readonly durationUnit: typeof DURATION_UNITS[number] }

export interface LabRequest extends FromMergedRecord {
  readonly id: string
  readonly encounterId: string
  readonly testDisplay: string
  readonly priority: string | null
  readonly status: string
  readonly ownProgress: LabProgress | null
  /** Its latest route to another laboratory: null for not sent, undefined where it could not be read. */
  readonly orderRoute?: unknown
}

/** EHR-C3's measures, as the summary carries them: blood pressure is one pair from one reading. */
export const VITAL_MEASURES = ['bloodPressure', 'pulseBpm', 'temperatureC', 'respiratoryRate', 'oxygenSaturationPercent',
  'weightKg', 'heightCm'] as const
export type VitalMeasure = typeof VITAL_MEASURES[number]

export interface LatestVital extends FromMergedRecord {
  readonly measure: VitalMeasure
  /** A number, or for blood pressure the systolic and diastolic pair. */
  readonly value: number | { readonly systolicMmhg: number; readonly diastolicMmhg: number }
  readonly recordedAt: string | null
  readonly vitalId: string
  readonly encounterId: string
  readonly corrected: boolean
}

export interface ReleasedResult extends FromMergedRecord {
  readonly id: string
  readonly title: string
  readonly recordedAt: string | null
  /** When its sample was taken: null where the laboratory recorded none, undefined where the answer doesn't say. */
  readonly sampleAt: string | null | undefined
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
  /** The lab request it answers; null where the answer doesn't name both it and its visit, and the row then doesn't open. */
  readonly request: RequestRef | null
  /**
   * The request or its visit was marked as entered in error, so the result may be another patient's. False also where the
   * answer doesn't say: a missing `request` alone is no sign of it.
   */
  readonly requestInError: boolean
}
export interface RequestRef { readonly id: string; readonly encounterId: string }

/** A released result that the laboratory is correcting: never its value. */
export interface ResultBeingCorrected extends FromMergedRecord {
  readonly id: string
  readonly title: string
  /** When its last version was released. */
  readonly recordedAt: string | null
  /** As a released result's. */
  readonly sampleAt: string | null | undefined
  /** The laboratory marked the released version as an error. */
  readonly releasedInError: boolean
  readonly request: RequestRef | null
  /** As a released result's. */
  readonly requestInError: boolean
}

export interface ChartList<Item> {
  readonly items: readonly Item[]
  /** There were more than the summary's limit. */
  readonly more: boolean
}

export interface RecentResults extends ChartList<ReleasedResult> {
  /** False: Lab had more released results than the summary reads, so the newest may not be among these; null: not known. */
  readonly complete: boolean | null
  /** Null: not known, or it could not be read, so one may be missing from `items`. */
  readonly beingCorrected: ChartList<ResultBeingCorrected> | null
}

export interface OpenLabRequests extends ChartList<LabRequest> {
  /** Those whose results are all back, the newest listed; null: not known; 'unread': the answer's could not be read. */
  readonly finished: (ChartList<LabRequest> & { readonly count: number }) | 'unread' | null
  /** Whether the laboratory could be asked about every request; null: not known, as also where `finished` could not be read. */
  readonly finishedKnown: boolean | null
  /** Whether every request of the patient was read; null: not known. */
  readonly allRead: boolean | null
}

/** Records from the old Health ID system, and the notes made from the patient's paper records. */
export interface ImportedRecords {
  readonly count: number
  /** There are more than `count`. */
  readonly more: boolean
  readonly newestAt: string | null
  /** Null: missing, or they could not be read. Never read as none. */
  readonly paperNotes: { readonly signed: number; readonly unsigned: number } | null
}

/** A section as the page shows it: its content, or the sentence to show where it would be. */
export type Shown<Value> = { readonly shown: true; readonly value: Value } | { readonly shown: false; readonly message: string }

export interface ChartSummary {
  readonly problems: Shown<ChartList<Problem>>
  readonly medications: Shown<ChartList<Medication>>
  /** Shown on the patient page by the Allergies card (its own read, which its changes need): only whether it was answered. */
  readonly allergies: Shown<true>
  readonly latestVitals: Shown<readonly LatestVital[]>
  readonly openLabRequests: Shown<OpenLabRequests>
  readonly recentResults: Shown<RecentResults>
  /** Null: the answer says nothing of them. */
  readonly importedRecords: Shown<ImportedRecords> | null
  /** The EHR left the notes from paper out for the role: said whatever it says of the older records. */
  readonly paperNotesNotForRole: boolean
  /** The contract's sentence when the pharmacy or laboratory progress could not be read (ORD-3 `unknown` items). */
  readonly progressNotes: { readonly medications: string | null; readonly openLabRequests: string | null }
  /** The summary's own limits, where the answer gives them, so "the newest 10" says the number the EHR used. */
  readonly limits: Readonly<Partial<Record<typeof LIMITS[number], number>>>
}
/** `labRequestsRead`: how many of the newest requests were checked. */
const LIMITS = ['problems', 'medications', 'openLabRequests', 'labRequestsRead', 'recentResults'] as const

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const id = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const time = (value: unknown): string | null => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null
/** A dose as the EHR answers it: text ("1.0000") or a number; anything else is none. */
const amount = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : null
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
const known = (value: unknown): boolean | null => typeof value === 'boolean' ? value : null
/** Only where the answer says so. */
const merged = (row: Record<string, unknown>): FromMergedRecord => ({ fromMergedRecord: row.fromMergedRecord === true })
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Unreadable: the section is said as could not be loaded. */
class Unreadable extends Error {}
const unreadable = (): never => { throw new Unreadable('This part of the chart could not be read.') }

/** What `read` gives, or null where it can't be read. */
function readable<Value>(read: () => Value): Value | null {
  try { return read() } catch (caught) {
    if (!(caught instanceof Unreadable)) throw caught
    return null
  }
}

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
  if (!record(value)) return { status: 'unknown', receivedAt: null, collectedAt: null, lastResultAt: null, correctionPending: false, resultPending: false }
  const status = LAB_STATES.find(state => state === value.status) ?? 'unknown'
  return { status, receivedAt: time(value.receivedAt), collectedAt: time(value.collectedAt), lastResultAt: time(value.lastResultAt),
    correctionPending: value.correctionPending === true, resultPending: value.resultPending === true }
}

function problem(row: unknown): Problem {
  if (!record(row) || !id(row.id) || !id(row.encounterId)) return unreadable()
  // A diagnosis saved by name only may carry no code (planned contract, ICD-11); the name is what is shown.
  const display = text(row.display) ?? unreadable()
  return { ...merged(row), id: row.id, encounterId: row.encounterId, display, clinicalStatus: text(row.clinicalStatus) ?? '',
    verificationStatus: text(row.verificationStatus) ?? '', createdAt: time(row.createdAt) }
}

function medication(row: unknown): Medication {
  if (!record(row) || !id(row.id) || !id(row.encounterId)) return unreadable()
  const medicationDisplay = text(row.medicationDisplay) ?? unreadable()
  return {
    ...merged(row), id: row.id, encounterId: row.encounterId, medicationDisplay,
    doseQuantity: amount(row.doseQuantity), doseUnit: text(row.doseUnit), routeCode: text(row.routeCode), frequency: text(row.frequency),
    status: text(row.status) ?? '', startsOn: time(row.startsOn), endsOn: time(row.endsOn), createdAt: time(row.createdAt),
    ownProgress: pharmacyProgress(row.ownProgress), instructions: text(row.instructions), length: courseLength(row),
    refills: whole(row.refillsAllowed) ? row.refillsAllowed : null,
    prescribedTimePassed: row.prescribedTimePassed === null ? null : known(row.prescribedTimePassed) ?? undefined,
    countedFrom: row.countedFrom === 'dispensed' || row.countedFrom === 'prescribed' ? row.countedFrom : null, orderRoute: row.orderRoute,
    // Any other value isn't known here, and is never read as checked.
    routeDispensingReversed: row.routeDispensingReversed === undefined ? false : row.routeDispensingReversed === true || null,
  }
}

function courseLength({ durationValue, durationUnit }: Record<string, unknown>): CourseLength | null {
  const unit = DURATION_UNITS.find(each => each === durationUnit)
  return unit && whole(durationValue) && durationValue > 0 ? { durationValue, durationUnit: unit } : null
}

/**
 * Where a medicine stands on a Lagos day (YYYY-MM-DD): not started, its prescribed time passed, or current. Whether that time
 * has passed is the EHR's to say; where its answer doesn't, only an end date before today does.
 */
export function courseState({ startsOn, endsOn, prescribedTimePassed }: Pick<Medication, 'startsOn' | 'endsOn' | 'prescribedTimePassed'>,
  today = lagosDay()): 'current' | 'later' | 'passed' {
  if (startsOn && lagosDay(startsOn) > today) return 'later'
  const passed = prescribedTimePassed === undefined ? endsOn !== null && lagosDay(endsOn) < today : prescribedTimePassed
  return passed ? 'passed' : 'current'
}

/** The EHR's own count (0154, a refill's last day): a month is 30 days. */
const UNIT_DAYS: Readonly<Record<CourseLength['durationUnit'], number>> = { day: 1, week: 7, month: 30 }

/**
 * Whether the length of a medicine, for its first fill and each refill, is over since it started (or was written), where the
 * EHR can't tell. Like an end date it is over only once its last day is. Not said where the refills aren't known: the EHR
 * answers 0 for none.
 */
export function timeMayHavePassed({ prescribedTimePassed, length, refills, startsOn, createdAt }:
  Pick<Medication, 'prescribedTimePassed' | 'length' | 'refills' | 'startsOn' | 'createdAt'>, today = lagosDay()): boolean {
  const start = startsOn ?? createdAt
  if (prescribedTimePassed !== null || length === null || refills === null || start === null) return false
  const days = length.durationValue * UNIT_DAYS[length.durationUnit] * (refills + 1)
  return Date.parse(today) - Date.parse(lagosDay(start)) > days * 86_400_000
}

const NO_END_DAYS = 30

/** Whether a medicine has neither an end date nor a known length, and was written more than 30 days ago. */
export function noEndRecorded({ endsOn, length, createdAt }: Pick<Medication, 'endsOn' | 'length' | 'createdAt'>, today = lagosDay()): boolean {
  return endsOn === null && length === null && createdAt !== null
    && Date.parse(today) - Date.parse(lagosDay(createdAt)) > NO_END_DAYS * 86_400_000
}

function labRequest(row: unknown): LabRequest {
  if (!record(row) || !id(row.id) || !id(row.encounterId)) return unreadable()
  const testDisplay = text(row.testDisplay) ?? unreadable()
  return { ...merged(row), id: row.id, encounterId: row.encounterId, testDisplay, priority: text(row.priority), status: text(row.status) ?? '', ownProgress: labProgress(row.ownProgress),
    orderRoute: row.orderRoute }
}

const released = (row: Record<string, unknown>, sampleAt: unknown) => ({ ...merged(row), requestInError: row.requestInError === true, id: id(row.id) ? row.id : unreadable(), title: text(row.title) ?? unreadable(), recordedAt: time(row.recordedAt),
  sampleAt: sampleAt === null ? null : time(sampleAt) ?? undefined,
  request: id(row.labRequestId) && id(row.encounterId) ? { id: row.labRequestId, encounterId: row.encounterId } : null })

function beingCorrected(row: unknown): ResultBeingCorrected {
  return record(row) ? { ...released(row, row.collectedAt), releasedInError: row.releasedInError === true } : unreadable()
}

function result(row: unknown): ReleasedResult {
  if (!record(row)) return unreadable()
  if (!record(row.fields)) return unreadable()
  const { numericValue, textValue, unit, referenceRange, recordedFlag, revisionKind, correctionReason } = row.fields
  const kind = text(revisionKind)
  const number = amount(numericValue)
  return { ...released(row, row.effectiveAt), value: number ?? text(textValue), numeric: number !== null, unit: text(unit), referenceRange: text(referenceRange),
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
    rows.push({ ...merged(entry), measure, value: reading, recordedAt: time(entry.recordedAt), vitalId: entry.vitalId, encounterId: entry.encounterId, corrected: entry.corrected === true })
  }
  return rows
}

function allergies(value: unknown): true {
  return record(value) && Array.isArray(value.recorded) && record(value.patientReported) ? true : unreadable()
}

function recentResults(value: unknown): RecentResults {
  const page = list(value, result)
  const { complete, beingCorrected: correcting } = value as Record<string, unknown>
  return { ...page, complete: known(complete), beingCorrected: readable(() => list(correcting, beingCorrected)) }
}

function openLabRequests(value: unknown): OpenLabRequests {
  const page = list(value, labRequest)
  const { finished: done, finishedKnown, allRead } = value as Record<string, unknown>
  const finished = done === undefined || done === null ? null
    : readable(() => ({ ...list(done, labRequest), count: record(done) && whole(done.count) ? done.count : unreadable() })) ?? 'unread'
  return { ...page, finished, finishedKnown: finished === 'unread' && finishedKnown === true ? null : known(finishedKnown), allRead: known(allRead) }
}

function importedRecords(value: unknown): ImportedRecords {
  if (!record(value) || !whole(value.count) || typeof value.more !== 'boolean') return unreadable()
  const visits = value.paperVisits
  const notes = (key: string) => Array.isArray(visits)
    ? visits.reduce<number>((sum, visit: unknown) => sum + (record(visit) && whole(visit[key]) ? visit[key] : unreadable()), 0) : unreadable()
  return { count: value.count, more: value.more, newestAt: time(value.newestAt),
    paperNotes: readable(() => ({ signed: notes('signedNotes'), unsigned: notes('unsignedNotes') })) }
}

const READERS = {
  problems: (value: unknown) => list(value, problem),
  medications: (value: unknown) => list(value, medication),
  allergies,
  latestVitals,
  openLabRequests,
  recentResults,
  importedRecords,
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
      const value = readable(() => READERS[key](sections[key]) as ReturnType<Read[Key]>)
      return value === null ? { shown: false, message: LEFT_OUT_UNAVAILABLE } : { shown: true, value }
    }
    // Neither answered nor listed as left out (an answer this page does not know): said as could not be loaded.
    return { shown: false, message: leftOutMessage(entry(key)) }
  }

  const paper = entry('importedRecords.paperVisits')
  const paperNotesNotForRole = paper !== undefined && leftOutMessage(paper) === LEFT_OUT_PERMISSION
  /** The older records; what `leftOut` says of the notes from paper goes before any list of them. */
  function olderRecords(): ChartSummary['importedRecords'] {
    if (!Object.hasOwn(sections, 'importedRecords') && !entry('importedRecords') && (!paper || paperNotesNotForRole)) return null
    const older = section('importedRecords')
    return older.shown && paper ? { shown: true, value: { ...older.value, paperNotes: null } } : older
  }

  const limits: Record<string, number> = {}
  if (record(answer.limits)) {
    for (const key of LIMITS) {
      const value = answer.limits[key]
      if (whole(value) && value > 0) limits[key] = value
    }
  }

  return {
    problems: section('problems'),
    medications: section('medications'),
    allergies: section('allergies'),
    latestVitals: section('latestVitals'),
    openLabRequests: section('openLabRequests'),
    recentResults: section('recentResults'),
    importedRecords: olderRecords(),
    paperNotesNotForRole,
    progressNotes: {
      medications: entry('medications.ownProgress') ? PHARMACY_PROGRESS_UNAVAILABLE : null,
      openLabRequests: entry('openLabRequests.ownProgress') ? LAB_PROGRESS_UNAVAILABLE : null,
    },
    limits,
  }
}

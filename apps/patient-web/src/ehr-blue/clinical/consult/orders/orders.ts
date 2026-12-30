import { staffApi, type ClinicalRecord, type OrderRouteKind, type Page } from '../../../../staff/api'
import { usesNovuBackend } from '../../../../backendContract'
import { learnLateCorrectionFrom } from '../../../../lateCorrectionServed'
import { learnWrongPatientServed } from '../../../../wrongPatientServed'
import type { StaffPeriod } from '../../../../staff/App'
import { priorityLabel } from '../../../../staff/orderRoutes'
import type { Chart } from '../../parts/chart'
import { readOrderRoute, rowVersion } from './words'

/** The two kinds of order raised from an encounter, as the design's workspaces name them. */
export type OrderKind = 'pharmacy' | 'laboratory'

export interface KindInfo {
  readonly record: 'prescriptions' | 'lab-requests'
  readonly route: OrderRouteKind
  readonly read: string
  readonly write: string
  /** The design's workspace title. */
  readonly title: string
  /** Today's word for one order. */
  readonly what: string
  /** Classic's empty list sentence (staff/routes/Clinical.tsx:1853: "No {tab label} for this encounter."), with "consultation" for "encounter" (the word on blue screens). */
  readonly empty: string
}

export const KINDS: Readonly<Record<OrderKind, KindInfo>> = {
  pharmacy: {
    record: 'prescriptions', route: 'prescription', read: 'ehr.prescription.read', write: 'ehr.prescription.write',
    title: 'Pharmacy', what: 'prescription', empty: 'No prescriptions for this consultation.',
  },
  laboratory: {
    record: 'lab-requests', route: 'lab_request', read: 'ehr.lab-request.read', write: 'ehr.lab-request.write',
    title: 'Laboratory', what: 'lab request', empty: 'No lab requests for this consultation.',
  },
}

/** Today's record title (Clinical.tsx recordTitle). */
export function orderTitle(kind: OrderKind, record: ClinicalRecord): string {
  const name = kind === 'pharmacy' ? record.medicationDisplay : record.testDisplay
  return typeof name === 'string' && name.trim() ? name : kind === 'pharmacy' ? 'Prescription' : 'Lab request'
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

/**
 * This hospital's own laboratory or pharmacy, named by its facility, never by an id: "Demo Hospital laboratory", or
 * "Demo Laboratory" as it is for a facility named so. The EHR's reads name no department, so the facility's name is the
 * one there is.
 */
export function ownDepartment(kind: OrderKind, facilityName: string): string {
  const name = facilityName.trim()
  const department = kind === 'laboratory' ? 'laboratory' : 'pharmacy'
  if (!name) return `this hospital’s ${department}`
  // A facility already named for it ("Demo Laboratory") is not said twice ("Demo Laboratory laboratory").
  return name.toLowerCase().endsWith(department) ? name : `${name} ${department}`
}

/**
 * An order's status as its badge says it, or undefined for the status's own words: an active lab request has been
 * ordered, so it says "Ordered" (QA of 1 Dec, item 5), never "Active". A prescription's "Active" is its course of
 * treatment, and stays.
 */
export function orderStatusLabel(kind: OrderKind, status: string): string | undefined {
  return kind === 'laboratory' && status === 'active' ? 'Ordered' : undefined
}

/** "Routine", "As soon as possible": today's priority words. */
export function priorityText(value: unknown): string {
  return priorityLabel(text(value)) ?? ''
}

/**
 * Classic's detail line under an order in the encounter's list (staff/routes/Clinical.tsx recordDetail :427-428): a
 * prescription's frequency, a lab request's test code and priority (in words), "TC-0001 · Routine". The test code is
 * the clinical code classic shows; the house rule that keeps codes off facility screens is about permission, error,
 * media and scan codes, not a test's code. The status is the row's badge.
 */
export function orderDetail(kind: OrderKind, record: ClinicalRecord): string {
  const parts = kind === 'pharmacy' ? [text(record.frequency)] : [text(record.testCode), priorityText(record.priority)]
  return parts.map(part => part.trim()).filter(Boolean).join(' · ')
}

/** What today's page learns from a records answer: the served receiving-side reports, and whether orders may be sent elsewhere. */
export function learnFrom(answer: Page<ClinicalRecord> & { crossFacilityOrders?: boolean; wrongPatientReports?: boolean }) {
  if (answer?.wrongPatientReports === true) learnWrongPatientServed(true)
  learnLateCorrectionFrom(answer, (Array.isArray(answer?.items) ? answer.items : []).map(item => item.orderRoute))
  return answer?.crossFacilityOrders === true
}

export interface OrderRead {
  readonly record: ClinicalRecord | null
  readonly crossFacilityOrders: boolean
}

/**
 * One order of this encounter, found in today's records list (there is no single-record read): the newest page
 * first, then older pages until it is found. `fresh` re-reads past the client's de-duplication, as today's page
 * does after a change. Null when it is not there, or is of another patient or encounter.
 */
export async function readOrder(chart: Chart, encounterId: string, kind: OrderKind, orderId: string, fresh: boolean): Promise<OrderRead> {
  const recordKind = KINDS[kind].record
  let answer = fresh
    ? await staffApi.records(chart.facilityId, chart.patientId, encounterId, recordKind, { cursor: undefined, fresh: true })
    : await staffApi.records(chart.facilityId, chart.patientId, encounterId, recordKind)
  const crossFacilityOrders = learnFrom(answer)
  for (let pages = 1; ; pages += 1) {
    const found = (Array.isArray(answer?.items) ? answer.items : []).find(item => item.id === orderId)
    // The address names the consultation and the order, never the patient: one of another patient or consultation is
    // not shown under the open patient (as encounters and visit records are checked).
    if (found) return { record: found.patientId === chart.patientId && found.encounterId === encounterId ? found : null, crossFacilityOrders }
    if (!answer?.nextCursor || pages >= 40) return { record: null, crossFacilityOrders }
    answer = await staffApi.records(chart.facilityId, chart.patientId, encounterId, recordKind, { cursor: answer.nextCursor, fresh })
  }
}

/** What this member may do with orders, by today's rules (Clinical.tsx `Clinical()` gates). */
export function orderRights(chart: Chart, crossFacilityOrders: boolean) {
  const novu = usesNovuBackend()
  const canRouteOrders = novu && crossFacilityOrders && chart.canWrite && chart.can('ehr.order-route.send')
  return {
    novu,
    canSendToLab: chart.can('lab.work-item.accept'),
    canRoute: (kind: OrderKind) => canRouteOrders && chart.can(KINDS[kind].write),
    canWithdraw: novu && chart.purpose === 'direct-care' && chart.can('ehr.order-route.send'),
  }
}

/** The patient as today's order wording names them: the lookup's full name, else the Health ID. */
export function patientWord(chart: Chart): string {
  return chart.patient.lookup.patient.fullName ?? chart.patient.hid
}

export function routeOf(record: ClinicalRecord) {
  return readOrderRoute(record.orderRoute)
}

/** A draft or active order with no route in force (or one that may be sent again): Clinical.tsx `mayBeSent`. */
export function mayBeSent(record: ClinicalRecord): boolean {
  const route = routeOf(record)
  return (record.status === 'draft' || record.status === 'active') && route !== undefined && (route === null || route.resendAllowed)
}

/**
 * A warning about an order, as its page says it: with what the order, read since, came to (reloadSentence `what`,
 * `listChanged`). A create leaves one for the saved order's page, which reads the list afresh, so the list is read once
 * after a create and said once, as today's page does (Clinical.tsx labWarning :1447-1448, createAndSend :1659-1667).
 */
export interface OrderWarning {
  readonly text: string
  readonly what: string
  readonly listChanged: boolean
  /** What the page says in its place where the order, read since, shows that it no longer holds; null where it stands. */
  readonly instead?: (record: ClinicalRecord) => string | null
  /**
   * The same warning in other words, where the order as read needs them; null where its own stand. `stale`: that read is
   * of before, as the one after it failed.
   */
  readonly reworded?: (record: ClinicalRecord | undefined, stale: boolean) => string | null
  /** How a cancellation ended: over once it is asked for again, which says its own end. */
  readonly cancelEnd?: true
  /** The order may have been sent to another facility: while the page says so, nothing beside it asks for a send. */
  readonly maybeSent?: true
}

/**
 * This facility's Lab or Pharmacy took the order: the version it holds and, when its answer says, when it accepted it.
 * Read from the answer to Send to Lab, Send to Pharmacy, or an active create or activation Lab accepted (Lab's and
 * Pharmacy's work item: sourceEhrOrderVersion or sourceEhrPrescriptionVersion, acceptedAt). Held in the page's memory
 * only: the EHR's read of an order does not say whether this facility's Lab or Pharmacy holds it.
 */
export interface Sent {
  readonly to: 'lab' | 'pharmacy'
  readonly version: number
  readonly acceptedAt: string | null
}

/** What a send's answer says was taken, or null when neither it nor the send names a version. */
export function sentFrom(to: Sent['to'], answer: unknown, sentVersion: number | null): Sent | null {
  const item = typeof answer === 'object' && answer !== null ? answer as Record<string, unknown> : {}
  const version = rowVersion(item[to === 'lab' ? 'sourceEhrOrderVersion' : 'sourceEhrPrescriptionVersion']) ?? sentVersion
  if (version === null) return null
  const accepted = typeof item.acceptedAt === 'string' && !Number.isNaN(Date.parse(item.acceptedAt)) ? item.acceptedAt : null
  return { to, version, acceptedAt: accepted }
}

/** What a save says about the order it saved, for that order's own page to show. */
export interface Flash {
  readonly orderId: string
  readonly success?: string
  /** What the save found that the prescriber is still to look at (the same medicine, already prescribed). */
  readonly note?: string
  readonly warning?: OrderWarning
  /** The created request Lab accepted, so its page offers no Send to Lab. */
  readonly sent?: Sent | null
}

/** The consultation and kind of order a message is about; with the order's id, the one page it is for. */
export interface OrderPlace { readonly encounterId: string; readonly kind: OrderKind; readonly orderId: string }

/**
 * What each save said, until the page of the order it saved has said it, by facility, patient and order. The frame
 * rebuilds the page at every new address (BlueFrame.tsx), so nothing a page holds in its own state reaches the next one:
 * this is held beside the pages, in this module's memory only (never in the address, the router's state or the browser's
 * storage).
 *
 * Kept by the member's stretch of work (staff/App.tsx StaffPeriod): closing the patient and opening them again loses
 * nothing, and a sign-out, another account or another facility leaves it all behind.
 */
const left = new WeakMap<StaffPeriod, Map<string, Flash>>()

const placeOf = (chart: Pick<Chart, 'facilityId' | 'patientId'>, { encounterId, kind, orderId }: OrderPlace) =>
  JSON.stringify([chart.facilityId, chart.patientId, encounterId, kind, orderId])

/**
 * Leaves what a save said for the page of the order it saved. Answers whether that page may open next: a save answered
 * once its patient was closed, or another one opened, moves nobody, and the order says it when it is opened.
 */
export function leaveForOrder(chart: Chart, place: Omit<OrderPlace, 'orderId'>, said: Flash): boolean {
  const messages = left.get(chart.period) ?? new Map<string, Flash>()
  messages.set(placeOf(chart, { ...place, orderId: said.orderId }), said)
  left.set(chart.period, messages)
  return chart.period.patient?.lookup.patient.patientId === chart.patientId
}

/** What the save of this order said, or null once its page has said it (saidOnce). */
export function leftForOrder(chart: Chart, place: OrderPlace): Flash | null {
  return left.get(chart.period)?.get(placeOf(chart, place)) ?? null
}

/** The order's page has said it: never again when the order is opened later, when it may no longer be true. */
export function saidOnce(chart: Chart, place: OrderPlace) {
  left.get(chart.period)?.delete(placeOf(chart, place))
}

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { StaffSession } from '../../../staff/api'
import { isDemoFacility } from '../../blueFacilities'

/*
 * Where the patient billing pages show (hid-system BILL-1, migrations 0157-0162, docs/EHR_PLANNED_CONTRACT.md "BILL-1"):
 * Payments, Take payment, Price list, End of day, Payment setup, the lab's Tests & prices, Till and Settings, and the
 * pharmacy's Sell, Sales & receipts, Stock, Products & prices, Till and Settings.
 *
 * Health ID serves BILL-1 (backend release I), and it is switched on in production. Where it is switched off, and on a
 * backend before 0157, every billing route answers 404 (BILLING_NOT_AVAILABLE, or the gateway's own). So the pages
 * always show at the four demo facilities, and at any other facility once a billing route there has answered anything
 * but 404 (the contract: "served.ts opens the pages at a facility when the bills route answers anything but 404"). What
 * a facility answered is kept in memory for the page's life, never in the browser. Until a facility has answered, its
 * pages are left out of the menu, search and Home, and their address says why (BillingHidden.tsx): checking, can't be
 * reached, or not switched on here, to a session that holds the page's code, and "not open to your role" to any other.
 *
 * The frame asks once per facility (useBillingProbe: GET commercial/bills/summary, numbers only, no patient), and every
 * billing answer a page gets teaches the same (api.ts). Lab walk-ins and results sent to outside doctors are not part of
 * BILL-1 (they come with the lab stream): they stay at the demo facilities only (labCounterOpen).
 */

const served = new Map<string, boolean>()
const listeners = new Set<() => void>()
let version = 0
const changed = () => { version += 1; for (const listener of listeners) listener() }
const keyOf = (facilityId: string) => facilityId.toLowerCase()

/**
 * Records what a billing answer at a facility said: `true` (any answer but 404) once and for all for the page's life;
 * `false` (404: the routes are not served, or not switched on there) only while nothing has said otherwise.
 */
export function learnBillingServed(facilityId: string | null | undefined, value: boolean): void {
  if (!facilityId) return
  const key = keyOf(facilityId)
  const now = served.get(key)
  if (now === true || now === value) return
  served.set(key, value)
  changed()
}

/** What a facility has answered: true, false, or null while it has not answered yet. */
export function billingServed(facilityId: string | null | undefined): boolean | null {
  if (!facilityId) return null
  return served.get(keyOf(facilityId)) ?? null
}

/** Hears each change of what was learned (as useSyncExternalStore's subscribe), as a page entry's listedChanges. */
export function subscribeBillingServed(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** A number that changes whenever anything was learned: the frame works its pages out again when it does. */
export function billingServedVersion(): number { return version }

/** What a facility has answered (billingServed), re-rendering the caller when it is learned. */
export function useBillingServed(facilityId: string | null | undefined): boolean | null {
  useSyncExternalStore(subscribeBillingServed, billingServedVersion, billingServedVersion)
  return billingServed(facilityId)
}

/** For tests: forget what was learned and which facilities were asked, as a new page would. */
export function forgetBillingServed(): void {
  served.clear()
  probes.clear()
  changed()
}

/** Whether the billing pages show at this facility: a demo facility, or one whose billing routes have answered. */
export function pointOfCareOpen(facilityId: string | null | undefined): boolean {
  return isDemoFacility(facilityId) || billingServed(facilityId) === true
}

/**
 * Whether a failed billing read shows nothing: until a billing answer at this facility has been seen, a server error of
 * any code, a timeout or a lost connection (as the patient page's Appointments card, #350 and #351). The production
 * gateway answers every 502, 503 and 504 as its own 503 UPSTREAM_UNAVAILABLE, so billing's 503 BILLING_UNAVAILABLE (a
 * database without 0157-0162, whose switched-on check is a function of 0158) can arrive renamed, and the demo facilities,
 * which show billing without asking, would otherwise show a broken card on Home. It learns nothing. Once billing has
 * answered here, a failure is said in plain words, with Try again.
 */
export function quietUntilBillingServed(facilityId: string | null | undefined,
  failure: { readonly status?: number; readonly code?: string } | undefined): boolean {
  if (billingServed(facilityId) === true) return false
  if (failure?.status === undefined) return true
  return failure.status >= 500 || failure.status === 0 || failure.code === 'NETWORK_ERROR' || failure.code === 'REQUEST_TIMEOUT'
}

/** The same, re-rendering the caller when it is learned. */
export function usePointOfCareOpen(facilityId: string | null | undefined): boolean {
  useSyncExternalStore(subscribeBillingServed, billingServedVersion, billingServedVersion)
  return pointOfCareOpen(facilityId)
}

/** A billing page's `visible`: shown only where its routes answer. */
export const pointOfCareShown = (session: StaffSession): boolean => pointOfCareOpen(session.actor.facility?.id)

/**
 * The lab's walk-in requests and results sent to outside doctors (POINT_OF_CARE_SPEC §4 and §6): not in BILL-1, served by
 * no Health ID release yet, so at the four demo facilities only, as before.
 */
export function labCounterOpen(facilityId: string | null | undefined): boolean {
  return isDemoFacility(facilityId)
}
export const labCounterShown = (session: StaffSession): boolean => labCounterOpen(session.actor.facility?.id)

/**
 * A paper prescription queued for the pharmacy to pick (a walk-in that is not a counter sale): release 1 refuses it 409
 * WALK_IN_QUEUE_NOT_AVAILABLE (BILL-13: it comes with the pharmacy and lab stream). Its page stays at the demo facilities
 * only, as a design to review, and says so instead of sending it.
 */
export function walkInQueueOpen(facilityId: string | null | undefined): boolean {
  return isDemoFacility(facilityId)
}

/**
 * The codes of a facility's administrators (admin, org_admin: hid-system 0006), who also hold billing codes (0157) but
 * may hold no lab, pharmacy or clinical code at all (0136 C6 took the lab and pharmacy queue reads from admin; org_admin
 * never had them). Holding either means the session is not billing only.
 */
const ADMINISTRATOR_PERMISSIONS: readonly string[] = ['organization.manage', 'workforce.manage']

/**
 * Whether this session's work at its facility is patient billing only: it holds a billing code (the facility's own
 * subscription, billing.subscription.*, aside) and no clinical, lab, pharmacy, Migrate, outreach or administrator code.
 * A cashier or a billing officer (hid-system 0157), never a pharmacist, lab scientist, doctor or administrator.
 */
export function billingOnly(permissions: readonly string[]): boolean {
  return permissions.some(code => code.startsWith('billing.') && !code.startsWith('billing.subscription.'))
    && !permissions.some(code => /^(ehr|lab|pharmacy|ocr|outreach)\./.test(code) || code === 'identity.patient.read'
      || ADMINISTRATOR_PERMISSIONS.includes(code))
}

/**
 * The codes that open a billing page, in the order the frame asks by: a session holding none of them has no billing page
 * to show, so is not asked. Each has a read of its own behind BILL-1's routes, so its answer teaches learnBillingServed.
 */
const BILLING_READS: readonly string[] = ['billing.bill.read', 'billing.catalogue.read', 'billing.shift.own', 'billing.shift.manage', 'pharmacy.stock.read']

/** At most one question a minute, and at most this many more after the first, per facility per page life. */
export const BILLING_PROBE_GAP_MS = 60_000
export const BILLING_PROBE_REASKS = 3

/** Where the frame's question about a facility stands: on its way, or its last answer was a server error or no answer. */
type Probe = { asks: number; lastAt: number; state: 'asking' | 'unavailable' | 'answered' }
const probes = new Map<string, Probe>()

/**
 * What is known of billing at a facility, for the words a page says while it is not shown: 'served' or 'not-served'
 * once a billing route has answered (learnBillingServed); 'asking' while the frame's question is on its way;
 * 'unavailable' when it last met a server error or no answer, so it is asked again later; null when nothing was asked or
 * learned (a session with no billing code, or an answer that says neither).
 */
export type BillingProbeState = 'asking' | 'unavailable' | 'served' | 'not-served'
export function billingProbeState(facilityId: string | null | undefined): BillingProbeState | null {
  if (!facilityId) return null
  const learned = billingServed(facilityId)
  if (learned !== null) return learned ? 'served' : 'not-served'
  const probe = probes.get(keyOf(facilityId))
  return probe?.state === 'asking' || probe?.state === 'unavailable' ? probe.state : null
}

/**
 * The question itself, by the first code the session holds: numbers or one page only, no patient. With none of them
 * (only a billing page's address asks then: BillingHidden.tsx), the day's summary, whose refusal of the role in BILL-1's
 * own words (403 BILLING_NOT_ALLOWED) says billing is served here as well as an answer would.
 */
async function askOnce(facilityId: string, reads: readonly string[]): Promise<{ readonly ok: boolean; readonly notAvailable?: boolean; readonly status?: number }> {
  const { commerce } = await import('./api')
  if (reads.includes('billing.bill.read')) return commerce.billSummary(facilityId)
  if (reads.includes('billing.catalogue.read')) return commerce.catalogueItems(facilityId, {})
  if (reads.includes('billing.shift.own')) return commerce.currentShift(facilityId)
  if (reads.includes('billing.shift.manage')) return commerce.shifts(facilityId, {})
  if (reads.includes('pharmacy.stock.read')) return commerce.stock(facilityId, {})
  return commerce.billSummary(facilityId)
}

/**
 * Asks a facility whether billing is served there, unless it is being asked, has answered, or was asked under a minute
 * ago or too often already. Billing's 503 is answered, not thrown, by api.ts, so the answer is read here: a server error
 * or no answer (any 5xx, status 0, a lost connection) learns nothing and may be asked again; decided by its status alone,
 * whatever its code (the production gateway renames every 5xx its own 503 UPSTREAM_UNAVAILABLE). A 404 or 501 that is
 * no missing record, a success, or a refusal in BILL-1's own words is learned by api.ts. Any other refusal (a 403 of the
 * gateway's) learns nothing and is not asked again. Without `waitTheGap` (Try again, pressed by the staff member), a
 * server error is asked again at once, still within the cap.
 */
function askBilling(facilityId: string, reads: readonly string[], waitTheGap = true): void {
  const key = keyOf(facilityId)
  const before = probes.get(key)
  if (before && (before.state !== 'unavailable' || before.asks > BILLING_PROBE_REASKS
    || (waitTheGap && Date.now() - before.lastAt < BILLING_PROBE_GAP_MS))) return
  const probe: Probe = { asks: (before?.asks ?? 0) + 1, lastAt: Date.now(), state: 'asking' }
  probes.set(key, probe)
  changed()
  const settle = (state: Probe['state']) => { if (probes.get(key) === probe) { probe.state = state; changed() } }
  askOnce(facilityId, reads).then(answer => {
    const quiet = !answer.ok && !answer.notAvailable && (answer.status === undefined || answer.status === 0 || answer.status >= 500)
    settle(billingServed(facilityId) === null && quiet ? 'unavailable' : 'answered')
  }, () => settle('unavailable'))
}

/** The billing codes a session holds that the frame asks by (BILLING_READS). */
const readsOf = (session: StaffSession): string[] => (session.actor.facility?.permissions ?? []).filter(code => BILLING_READS.includes(code))

/**
 * Why a billing page is not shown, to a session that holds its code (BillingHidden.tsx; a session that does not is told
 * the page is not open to its role, whatever billing answered): 'not-switched-on' once a billing route here answered 404;
 * 'unavailable' when the last question met a server error or no answer, or an answer that said neither (a gateway's own
 * refusal); 'checking' while the question is on its way, or before it is asked.
 */
export type BillingHiddenWhy = 'checking' | 'unavailable' | 'not-switched-on'
export function billingHiddenWhy(facilityId: string | null | undefined): BillingHiddenWhy {
  const state = billingProbeState(facilityId)
  if (state === 'not-served') return 'not-switched-on'
  if (state === 'unavailable') return 'unavailable'
  const probe = facilityId ? probes.get(keyOf(facilityId)) : undefined
  return state === null && probe?.state === 'answered' ? 'unavailable' : 'checking'
}

/** Whether a facility whose last question met a server error may still be asked again in this page's life. */
export function billingMayAskAgain(facilityId: string | null | undefined): boolean {
  if (!facilityId) return false
  const probe = probes.get(keyOf(facilityId))
  return probe?.state === 'unavailable' && probe.asks <= BILLING_PROBE_REASKS
}

/**
 * Asks whether billing is served at the session's facility, from a billing page's address, which shows only once it is:
 * as the frame asks (useBillingProbe), also for a session holding none of BILLING_READS (askOnce), at a facility that is
 * not a demo facility and has not answered yet. `now`: the staff member pressed Try again, so a server error is asked
 * again at once rather than after a minute, within the same cap.
 */
export function askBillingFor(session: StaffSession, now = false): void {
  const facilityId = session.actor.facility?.id
  if (!facilityId || isDemoFacility(facilityId) || billingServed(facilityId) !== null) return
  askBilling(facilityId, readsOf(session), !now)
}

/**
 * Asks whether billing is served at the session's facility, for a session that could open a billing page there, at a
 * facility that is not a demo facility and has not answered yet: GET commercial/bills/summary (or, for a role that
 * reads no bills, the price list, its own day, every day, or the pharmacy's stock: BILLING_READS). Numbers or one page
 * only, no patient. The answer teaches learnBillingServed through api.ts. A server error or no answer is asked again
 * when the window comes back into focus or into view, or the address changes (`at`): at most once a minute and
 * BILLING_PROBE_REASKS more times in the page's life, as each server error counts towards the gateway's alarm. Returns
 * the version of what was learned, so the frame works its pages out again.
 */
export function useBillingProbe(session: StaffSession | null, at?: string): number {
  const facilityId = session?.actor.facility?.id ?? null
  const held = session ? readsOf(session).join(',') : ''
  const learned = useSyncExternalStore(subscribeBillingServed, billingServedVersion, billingServedVersion)
  const [returned, setReturned] = useState(0)
  useEffect(() => {
    const again = () => { if (document.visibilityState !== 'hidden') setReturned(count => count + 1) }
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again) }
  }, [])
  useEffect(() => {
    if (!facilityId || !held || isDemoFacility(facilityId) || billingServed(facilityId) !== null) return
    askBilling(facilityId, held.split(','))
  }, [facilityId, held, at, returned])
  return learned
}

/** Whether the backend takes a queued (not counter) walk-in: not in release 1 (BILL-13). The pages say so and send nothing. */
export function walkInQueueServed(): boolean {
  return false
}

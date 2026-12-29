/**
 * Browser routes verified against hid-system c4b5445, and later each where its
 * comment says; the patient enrollment routes against hid-system main f9dbaf0
 * (#82, #84, #85 and #86: ADR-061, ADR-062 and ADR-063). Paths include /api/v1.
 */
export type HidService = 'auth' | 'enrollment' | 'identity' | 'access' | 'ehr' | 'files'
  | 'notifications' | 'lab' | 'pharmacy' | 'ocr' | 'outreach' | 'admin' | 'commercial' | 'platform' | 'support'
  | 'partners'
export type EndpointMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type EndpointAuth = { readonly kind: 'public' | 'authenticated' }
/**
 * 'surface-verified': hid-system serves the route. Patient billing (BILL-1), Appointments (APPT-1), the emergency
 * department board (ED-1) and the waiting list (0135) count as served: they are live on the deployed backend
 * (staging-novu-ci-20261005, backend releases A, H and I), whatever hid-system main serves. 'proposed': built against
 * but not served by hid-system main: facility billing (specified in
 * docs/BILLING_SPEC.md; callers treat a 404 as "not available yet"), support
 * chat, and the staging-branch routes for hospital chat and `/imported-records`,
 * which hid-system's `staging` and `staging-novu-ci-20261005` branches serve (their
 * screens are off unless the build turns them on), hid-system #109's
 * emergency-contact availability read and admin commands, which only
 * `staging-novu-ci-20261005` serves, and facility self sign-up's availability
 * and confirmation reads and support's review, release and open applications,
 * with their search and the waiver of a refusal (P4), and the applicant's
 * withdrawal, the facility's staff and its invitations, and support's
 * administrator access, first-30-days limits and staff reads (P4b), and lab
 * requests and prescriptions sent to a laboratory or pharmacy at another
 * facility, with the patient's list of them and support's tools (P4c), which
 * only `staging-novu-ci-20261005` serves; the wrong-patient report on those
 * orders, support's list and review of the reports and the ordering facility's
 * Overview read (item 3, hid-system 0088), which `staging-novu-ci-20261005`
 * serves since hid-system bd8676e; the late correction of an order that has
 * ended (D17, hid-system 0090: the receiving facility's lookup by reference and
 * its withdrawal), which `staging-novu-ci-20261005` serves since hid-system
 * a3b1822; and "We can't complete this order" (D18, hid-system 0091 on
 * `staging-novu-ci-20261005`: the receiving facility ends an order it accepted
 * and can't complete), which no hid-system release serves yet; and phone and
 * computer notifications (B6, hid-system 0097 on `staging-novu-ci-20261005`:
 * the patient's push subscriptions), which answer 404 until the owner configures
 * the push keys as well; Outreach campaign management's governance and
 * campaign staff reads (hid-system#222, migration 0111); and Migrate learning's
 * "Reading quality" counts, Session B's per-facility OCR quality summary, on a
 * hid-system branch and not on main yet: callers treat a 404 as "not available
 * yet" and show nothing. The Partner Hub (hid-system EARN-1: partner-web's `partners.*` routes and the admin
 * console's `admin.partner*` routes) is proposed until hid-system serves it.
 */
export type ContractStatus = 'surface-verified' | 'proposed'
export interface EndpointDescriptor {
  readonly name: string
  readonly path: string
  readonly service: HidService
  readonly methods: readonly EndpointMethod[]
  readonly auth: EndpointAuth
  /** Per-method backend permissions, all required; absent means session only. */
  readonly permissions?: Partial<Record<EndpointMethod, readonly string[]>>
  /** Query keys required by a method; for example OCR job lookup is scoped to a document. */
  readonly requiredQuery?: Partial<Record<EndpointMethod, readonly string[]>>
  /**
   * Query keys a method refuses, so the value never leaves the browser in an address; for example the order-route
   * lookups refuse a Health ID (hid-system #116), which goes in their searches' POST bodies instead.
   */
  readonly forbiddenQuery?: Partial<Record<EndpointMethod, readonly string[]>>
  /** The shared JSON client cannot consume a download response. */
  readonly responseKind?: 'json' | 'download'
  readonly status: ContractStatus
  readonly note?: string
}

const G = ['GET'] as const, P = ['POST'] as const, GP = ['GET', 'POST'] as const
const GPA = ['GET', 'PATCH'] as const
const r = (name: string, service: HidService, path: string, methods: readonly EndpointMethod[],
  isPublic = false, permissions?: Partial<Record<EndpointMethod, readonly string[]>>,
  note?: string): EndpointDescriptor => ({ name, service, path, methods,
    auth: { kind: isPublic ? 'public' : 'authenticated' },
    ...(permissions ? { permissions } : {}), status: 'surface-verified',
    ...(note ? { note } : {}) })
const proposed = (descriptor: EndpointDescriptor): EndpointDescriptor => ({ ...descriptor, status: 'proposed' })
const one = (method: EndpointMethod, ...permissions: string[]): Partial<Record<EndpointMethod, readonly string[]>> =>
  ({ [method]: permissions })

/**
 * hid-system main 41542fc does not serve these: support chat, hospital ("ask about this patient") chat and
 * `/imported-records` are served by its `staging` and `staging-novu-ci-20261005` branches, which Health-id's
 * staging chain (#61) was built against. Patient record chat, imported history and its sharing choice are
 * served by main (#94, #95) under the contracts in the entries further down.
 */
const NOT_ON_MAIN = 'Served by a hid-system staging branch; not served by hid-system main (41542fc).'
/** hid-1.0 patient parity B2 (owner decisions of 2026-10-28): served once hid-system 0093 is, and only by Novu. */
const PARITY_B2 = 'Served by hid-system staging-novu-ci-20261005 from migration 0093 (patient parity B2); not served by hid-system main, '
  + 'and an Identity before 0093 answers 404, which the portal takes as not offered.'
/**
 * hid-1.0 patient parity B3 (owner decisions of 2026-10-28; lead's decisions for the wave): served once hid-system 0094
 * is, and only by Novu. A backend before it answers 404, which the portal takes as not offered: the section is hidden.
 */
const PARITY_B3 = 'Served by hid-system staging-novu-ci-20261005 from migration 0094 (patient parity B3); not served by hid-system main, '
  + 'and a backend before 0094 answers 404, which the portal takes as not offered.'
/**
 * hid-1.0 patient parity B4 (owner approval 2026-10-28; contract b45-contract.md §2): sharing with a clinician, invitations
 * by email, and the clinician's side. Served once hid-system 0095 is, and only by Novu. A backend before it, or one with
 * PATIENT_SHARES_ENABLED off, answers 404, which the portal takes as not offered: the section is hidden.
 */
const PARITY_B4 = 'Novu only, hid-system 0095 (patient parity B4, sharing); not served by hid-system main, and a backend before 0095 '
  + '(or with sharing switched off) answers 404, which the portal takes as not offered.'
/** Account deletion (hid-1.0 parity B5): hid-system main's 0064 routes, which Novu serves from 0096 under the same paths. */
/** Allergies (EHR clinical safety): served from hid-system 0117; a backend before it answers 404, which the chart takes as not offered. */
const ALLERGIES_0117 = 'Novu: hid-system 0117 (allergies); 404 before, when the chart shows the patient-reported allergies only. '
  + 'Direct care only (X-Purpose-Of-Use: direct-care) at the selected facility.'
/**
 * The reasons given to go ahead over an allergy warning, stored with a prescription (hid-system#218 at 7fbb04aa). The
 * website reads them from the existing answers; an EHR before 7fbb04aa sends no such member.
 */
const PRESCRIPTION_ALLERGY_ACKNOWLEDGEMENTS = 'From hid-system#218 at 7fbb04aa (0117) each prescription read (every list item, and the '
  + 'one-prescription GET; never a write answer) also carries allergyAcknowledgements: the reasons given to go ahead over an '
  + 'allergy warning, oldest first, [] when none, each { id, stage (create, activate, resume, send, or handoff: given when '
  + 'handing an active prescription to this facility\'s Pharmacy), reason, createdBy (an account id), createdByMembershipId '
  + '(the membership at this facility: "you" when it is the session\'s membership here), createdAt, '
  + 'matchedRecordedAllergyIds, patientReportedMatched, patientReportedTerms }. The member absent comes from an '
  + 'EHR without the allergy check, where no warning can have been overridden, so the page says nothing about overrides; '
  + 'a member that is there but can\'t be read means whether a warning was overridden can\'t be shown, never "none".'
/** A patient's records imported from paper, listed by Lab and Pharmacy: proposed, 404 until served. */
const PAPER_RECORD_LISTS = 'Not served by hid-system yet (404 until it is). Direct care at the working facility.'
const ACCOUNT_DELETION_NOTE = 'Novu: hid-system 0096; 404 before'
/** The waiting list (hid-system 0135, EHR-C7, Release A on staging-novu-ci-20261005, the deployed line): live. */
const WAITING_LIST = 'hid-system 0135 (EHR-C7, Release A; live on staging-novu-ci-20261005, the deployed line); 404 before it.'
/**
 * The emergency department board (hid-system ED-1, migrations 0163 and 0164; backend release I, hid-system#358, live
 * since 1 Dec 2026, so recorded as served, and switched off): an ehr-api before it answers 404, and while the service
 * flag ED_BOARD_ENABLED is off every route answers 503 ED_BOARD_NOT_AVAILABLE. Direct care at the X-Facility-ID facility (an
 * arrival from an emergency search's matchRef sends emergency). Every route also needs 0135's ehr.encounter.read and
 * ehr.encounter.write. No Health ID or NIN in any path, query, body or answer.
 */
const ED_1 = 'hid-system ED-1 (0163-0164, backend release I: hid-system#358, live, switched off): 404 before it, 503 '
  + 'ED_BOARD_NOT_AVAILABLE while ED_BOARD_ENABLED is off. X-Facility-ID, direct-care; every write an Idempotency-Key.'
/** ED-1's codes, each with 0135's waiting-list pair (the backend checks all of them). */
const ed = (method: EndpointMethod, code: string) => one(method, code, 'ehr.encounter.read', 'ehr.encounter.write')
/**
 * Appointments (hid-system APPT-1, migrations 0155 and 0156; backend release H, hid-system#354): live, so recorded as
 * served. An ehr-api before it answers 404, and while the service flag APPOINTMENTS_ENABLED is off every route answers
 * 503 APPOINTMENTS_NOT_AVAILABLE. Staff routes are direct care at the
 * X-Facility-ID facility. No Health ID or NIN in any path, query or answer.
 */
const APPT_1 = 'hid-system APPT-1 (0155-0156, backend release H: hid-system#354, live): 404 before it, 503 '
  + 'APPOINTMENTS_NOT_AVAILABLE while APPOINTMENTS_ENABLED is off. X-Facility-ID, direct-care.'
/**
 * The Partner Hub (hid-system EARN-1, contract docs/PARTNER_HUB_CONTRACT.md, merged as hid-system#360). Not live and not
 * served by hid-system main: identity-api answers 404 before EARN-1. While PARTNER_HUB_ENABLED is off the partner and
 * invitation routes answer 503 PARTNER_UNAVAILABLE except for the sealed QA members, and the gateway turns every 503 on
 * these paths (flag off, schema missing, database failure) into its own 503 UPSTREAM_UNAVAILABLE, so screens branch on
 * the status, never on the code. Partner routes run without a facility; money is kobo, days are Lagos YYYY-MM-DD.
 */
const EARN_1 = 'hid-system EARN-1 (Partner Hub contract, hid-system#360; not live, not served by hid-system main): 404 before '
  + 'it; every 503 (flag off for a non-QA caller, schema missing, database failure) reaches the browser as the gateway\'s 503 '
  + 'UPSTREAM_UNAVAILABLE, so screens branch on the status.'
/** Every partner route but /me, /agreement and /agreement/acceptances passes the agreement gate. */
const EARN_GATED = `${EARN_1} Agreement gate: 428 PARTNER_AGREEMENT_REQUIRED with reason NO_ACTIVE_AGREEMENT or NOT_ACCEPTED.`
/** Partner and admin writes: CSRF and an Idempotency-Key; PATCH, PUT and DELETE also If-Match with the rowVersion. */
const EARN_WRITE = 'CSRF and Idempotency-Key (^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$); a replay answers its first status with '
  + '"replayed": true.'
const EARN_VERSIONED = `${EARN_WRITE} If-Match with the rowVersion (428 IF_MATCH_REQUIRED without it, 412 VERSION_CONFLICT).`
/**
 * Admin lists leave QA members and their rows out unless includeQa=true. Each list takes its own filters (contract 6.4
 * and section 10); any other key is 400 VALIDATION_FAILED naming it.
 */
const earnAdminList = (filters: string) => `${EARN_1} Filters includeQa (default false: QA members and their rows are left `
  + `out), ${filters}, page, pageSize; any other key is 400. Answers { items, page, pageSize, total }.`
/** The members list's filters are not pinned by the contract (6.4 names none): the common ones. */
const EARN_ADMIN_LIST = earnAdminList('memberId, status, q, from, to')
const PARTNER_PATH = '/api/v1/commercial/partner'
const ADMIN_PARTNERS = '/api/v1/admin/partners'
const PARTNER_READ = (method: EndpointMethod) => one(method, 'platform.partner.read')
const PARTNER_MANAGE = (method: EndpointMethod) => one(method, 'platform.partner.manage')
const PARTNER_LEDGER = (method: EndpointMethod) => one(method, 'platform.partner.ledger')
/** The day list and the call list take ids and a day only: a Health ID or NIN is refused before it reaches an address. */
const APPT_NO_ID_QUERY: Partial<Record<EndpointMethod, readonly string[]>> = { GET: ['healthId', 'nin', 'phone'] }
/**
 * "Notifications on this device" (B6, contract b6-contract.md §3): payload-free Web Push, the subscription stored by
 * Identity. Served by Novu from hid-system 0097, and only once the owner has configured the push keys: before that, and
 * on a backend before 0097, each route answers 404, which the portal takes as not offered (the section is hidden).
 */
const WEB_PUSH_NOTE = 'Novu: hid-system 0097 (B6); 404 before, and while push is not configured'
/**
 * Collected sign-up fields (hid-system 0114, owner: "allow trading name, all fields required"): facility sign-up's role,
 * phone and facility details, Facility setup's facility profile, and patient registration's desk fields. Novu only.
 * Released in three steps (hid-system docs/INTERFACE_CONTRACT.md section 43.0): the 0114 backend, which takes the new sign-up and desk fields all or none (a
 * partial set is refused) so the live website keeps working; then this website, which always sends every one; then a
 * follow-up backend that makes them required in the API. Before 0114 Identity refuses them as unknown fields.
 */
const COLLECTED_FIELDS = 'hid-system 0114 (claude/collect-signup-fields-be): Novu only; not served by hid-system main. '
  + 'The new sign-up and desk fields are all or none until the follow-up release makes them required.'
const CHAT_NOTE = `${NOT_ON_MAIN} The screen is off unless the build turns it on.`
/**
 * Outreach campaigns managed by their own admins (ADR-045 option B, hid-system#222, migration 0111): from then Identity
 * accepts outreach.campaign.write, and only a campaign's admins open, close or add members to it (403
 * OUTREACH_CAMPAIGN_ADMIN_REQUIRED otherwise). Not served before (404): the page then offers no campaign management.
 */
const OUTREACH_CAMPAIGN_ADMINS = 'Outreach campaign admins (hid-system#222, 0111); 404 before, and the page then offers no campaign management.'
/**
 * Open sign-up to run outreach on outreach. (owner decisions of 11 November 2026; hid-system identity-api
 * OutreachOrganiserController, OutreachInvitationsController and OutreachOrganisersAdminController, with the database's
 * "outreach organisers" migration): proposed, not served by any hid-system release yet. Callers treat a 404 as "not
 * open" and show nothing else; every sign-up route also answers 423 OUTREACH_ORGANISER_SIGNUP_UNAVAILABLE while the
 * control outreach_organiser_signup_enabled (seeded off) is off.
 */
const OUTREACH_SIGNUP = 'Open sign-up on outreach. (proposed: identity-api outreach organisers); not served by hid-system main (404).'
/**
 * The same POST on a Novu build (hid-system staging-novu-ci-20261005, "Patient chat safety PR 1", #167): the staging
 * contract, no notice or idempotency key.
 */
const NOVU_PATIENT_CHAT_NOTE = 'Novu (staging-novu-ci-20261005, hid-system #167): { question (1 to 500) } answers '
  + "{ status: 'ready' | 'preparing', answer, sources, coverage? }; the answer ends with the server's \"Talk to your doctor\" "
  + 'lines and sources lists only the cited ones, each with originLabel. 400 INVALID_QUESTION; 429 PATIENT_CHAT_RATE_LIMITED; '
  + '409 CHAT_SOURCES_CHANGED, CHAT_CONVERSATION_CHANGED or CHAT_ACCESS_CHANGED (ask again); 503 PATIENT_CHAT_UNAVAILABLE or '
  + 'PATIENT_CHAT_DISABLED.'
/**
 * Patient billing release 1 with pharmacy point-of-care stock (hid-system BILL-1, migrations 0157-0162; backend release
 * I, docs/EHR_PLANNED_CONTRACT.md "BILL-1"): live, so recorded as served, and switched on in production
 * (COMMERCIAL_BILLING_ENABLED). ehr-api serves the commercial billing paths (the gateway's BILL-9 prefixes) and
 * pharmacy-api stock and counter sales. A backend before 0157 answers 404, and wherever COMMERCIAL_BILLING_ENABLED is off
 * every route answers 404 BILLING_NOT_AVAILABLE at a real facility: callers treat both as "not switched on". Online
 * payment links answer 404 ONLINE_PAYMENT_NOT_AVAILABLE while COMMERCIAL_ONLINE_PAYMENT_ENABLED is off. X-Facility-ID;
 * routes that show patients need X-Purpose-Of-Use: healthcare-operations; every write takes an Idempotency-Key. No Health
 * ID or NIN in any path or query: a `q` shaped like one is refused 400 BILLING_SEARCH_TEXT_NOT_ALLOWED. Money is kobo, a
 * day the Lagos day.
 */
const BILL_1 = 'BILL-1 (hid-system 0157-0162, backend release I; live): 404 before it, 404 BILLING_NOT_AVAILABLE where '
  + 'switched off at a real facility. X-Facility-ID, X-Purpose-Of-Use healthcare-operations; Idempotency-Key on every write.'
/**
 * docs/POINT_OF_CARE_SPEC.md beyond BILL-1: the lab's walk-in requests, results sent to outside doctors and photos of
 * outside orders. Proposed, not served by any hid-system release yet; callers treat a 404 as "not switched on".
 */
const POINT_OF_CARE = 'Point of care (docs/POINT_OF_CARE_SPEC.md); not served by hid-system yet (404). Every POST takes Idempotency-Key.'
const STAFF_CHAT_NOTE = 'Staff sessions holding ehr.record-chat.use, for direct care only (X-Purpose-Of-Use: direct-care, never break-glass). '
  + 'Off by default in hid-system (ADR-069, 0101): 503 RECORD_CHAT_DISABLED until RECORD_CHAT_STAFF_ENABLED and the platform control are on.'
const RECORD_CHAT_NOTE = 'Patient sessions only (403 PATIENT_SESSION_REQUIRED otherwise). Off by default in hid-system '
  + '(ADR-068, 0100): 503 RECORD_CHAT_DISABLED until the flag and the platform control are on.'
/**
 * Emergency contacts: hid-system main's patient-safety controller (services/identity-api/src/patient-safety), which
 * hid-system #109 serves on staging-novu-ci-20261005 under the same paths and answers, with an availability read and
 * two admin commands main does not have.
 */
const EMERGENCY_CONTACTS_NOTE = 'Served by hid-system main and, from hid-system #109, by staging-novu-ci-20261005. There, adding a '
  + 'contact and sending a code need delivery on for the patient (409 EMERGENCY_CONTACT_DELIVERY_UNAVAILABLE otherwise); '
  + 'listing, changing and removing do not.'
const EMERGENCY_CONTACTS_NOVU = 'Served by staging-novu-ci-20261005 from hid-system #109; not served by hid-system main (404).'
/**
 * Facility self sign-up on Novu (P4, owner decision D14): main's provider-enrollment routes, ending with a password
 * that signs the administrator in (main before #71, no authenticator), closed by the platform control
 * provider_self_service_enabled; plus an availability read, a read of what a confirmed sign-up registers, and
 * support's review and release of each new facility and its view of open applications, which main does not have.
 * Checked against the backend's "Website contract v2" (P4 round 2).
 */
const SELF_SIGN_UP_NOVU = 'Served by staging-novu-ci-20261005 from facility self sign-up (P4); not served by hid-system main (404).'
const SELF_SIGN_UP_CLOSED = 'On Novu every route answers 423 PROVIDER_ENROLLMENT_UNAVAILABLE while self sign-up is closed.'
/**
 * Full access after support's review and facility staff invitations (P4b, owner's fourth and fifth decisions): a
 * self-signed-up facility's administrator manages its staff and vouches for their licences; invitees join with an
 * emailed link or code; support reviews the facility, confirming the administrator's own clinical access. Novu only.
 */
const STAFF_P4B_NOVU = 'Served by staging-novu-ci-20261005 from full access after review and staff invitations (P4b); '
  + 'not served by hid-system main (404).'
/** The session field P4b adds to each facility of a staff session (Identity's current-staff-context). */
const SELF_SERVICE_SESSION = 'On Novu since P4b each facility that signed itself up carries selfService { review: '
  + "'pending' | 'reviewed', organizationType }; governed and legacy facilities carry none."
/** The staff routes' shared rules (P4b SPEC 6.3-6.5). */
const STAFF_ROUTE = `${STAFF_P4B_NOVU} Staff session with X-Facility-ID (healthcare-operations) and workforce.manage, `
  + 'CSRF on POST; only at a self-signed-up facility (403 STAFF_MANAGEMENT_NOT_AVAILABLE otherwise).'
/**
 * One-person lab (owner decision 33.3, hid-system 0111): a facility's own settings, read and switched by its
 * administrator. Off at every facility until switched on.
 */
const FACILITY_SETTINGS_ROUTE = 'hid-system 0111 (claude/ehr-e-lab-one-person-release); not served by hid-system main (404, '
  + 'which the Facility profile takes as "show nothing"). Staff session with X-Facility-ID (healthcare-operations) and '
  + 'organization.manage there; CSRF on POST.'
const STAFF_INVITATIONS_CLOSED = '423 STAFF_INVITATIONS_UNAVAILABLE while invitations are switched off.'
/**
 * Cross-facility orders (P4c, owner's fifth and sixth decisions): a clinician sends a lab request or prescription to a
 * reviewed laboratory or pharmacy at another facility, attesting that the patient agreed (no in-app approval); the
 * receiver accepts it with the patient's Health ID or date of birth and works it in its own Lab or Pharmacy; results
 * and dispensing come back to the order. The patient sees every order sent and may stop it until acceptance. Novu only.
 */
const ORDER_ROUTES_P4C_NOVU = 'Served by staging-novu-ci-20261005 from cross-facility orders (P4c); not served by '
  + 'hid-system main (404).'
/** The two P4c switches, answered by every order-route route (SPEC-FINAL §11). */
const ORDER_ROUTES_PAUSED = '423 CROSS_FACILITY_ORDERS_UNAVAILABLE while cross_facility_orders_enabled (or, for work on '
  + 'accepted orders, cross_facility_route_access_enabled) is off.'
/**
 * Incoming while route access is off (item 4 integration: the services answer the list's 423 as a problem, so neither
 * field is in it): the work list, which that switch never refuses, still says them.
 */
const RECEIVING_PAUSED = 'While cross_facility_route_access_enabled is off the list\'s 423 is a problem without receives or '
  + 'routesHere; the work list still answers them then.'
/**
 * What item 4 (hid-system 0089, B1 and owner decision D4) adds to the Lab and Pharmacy work lists and Incoming: two facts
 * about the session's own facility, for this service's orders, answered only to a member holding the receive permission.
 */
const RECEIVING_FIELDS = 'Since item 4 (hid-system 0089) also receives (whether this facility receives this service\'s '
  + 'orders from other facilities now: H4, whatever the switches say) and routesHere { waiting, held } (whether orders '
  + 'sent here wait, and whether accepted ones are held here: booleans only, no patient and no count), both only to a '
  + 'member holding the receive permission and omitted when they could not be read; an earlier backend sends neither.'
/** The staff order-route routes' shared rules (SPEC-FINAL §10.1, §10.2). */
const ORDER_ROUTE_STAFF = `${ORDER_ROUTES_P4C_NOVU} Staff session with X-Facility-ID and X-Purpose-Of-Use: direct-care `
  + '(any other purpose 403 PERMISSION_DENIED); CSRF on POST; a stale version 412 VERSION_CONFLICT.'
const ORDER_ROUTE_SEND = 'POST sends the order (a draft is activated) with Idempotency-Key and { expectedRowVersion, '
  + 'receivingFacilityId, patientAgreed: true, attestationTextVersion } (the clinician\'s attestation, the text of '
  + 'ehr.orderRouteAttestation): 201 { route: OrderRouteSummary, order { id, status, rowVersion }, replayed }; 409 '
  + 'ORDER_ROUTE_DESTINATION_INELIGIBLE, _ORDER_NOT_ELIGIBLE, _ORDER_IN_WORK, _ALREADY_SENT, _RESEND_LIMIT, '
  + '_DESTINATION_BUSY, _PATIENT_DENIED, _PATIENT_APP_REQUIRED, _ATTESTATION_OUTDATED, IDEMPOTENCY_KEY_REUSED; 429 '
  + 'ORDER_ROUTE_SEND_LIMIT, _PAIR_LIMIT. GET lists the order\'s routes, newest first: { items: OrderRouteView[] } (the '
  + `summary, attestation, events, and results or dispensings come back). ${ORDER_ROUTES_PAUSED}`
const ORDER_ROUTE_WITHDRAW = 'Withdraws a route still waiting for acceptance, without a consent check. Body { '
  + "expectedVersion, reason: 'sent_in_error' | 'patient_request' | 'other' }; 200 { route }. 404 ORDER_ROUTE_NOT_FOUND, "
  + '409 ORDER_ROUTE_NOT_PENDING.'
/** What P4c adds to the EHR's order lists and reads (SPEC-FINAL §10.1). */
const ORDER_LISTS_P4C = 'On Novu since P4c the page also answers crossFacilityOrders (whether orders between facilities '
  + 'are on), and each item orderRoute: its latest route to another facility (OrderRouteSummary) or null; absent when '
  + 'routes could not be read (emergency access). With the wrong-patient report (item 3, hid-system 0088) the lab-request '
  + 'and prescription pages also answer wrongPatientReports: true (the receiving facility can end an order it accepted '
  + 'for the wrong person; an earlier backend sends no such field). With the late correction (D17, hid-system 0090) they '
  + 'also answer lateCorrection: true, and each orderRoute carries wrongPatient { reportedAt, late } | null and '
  + 'correctableUntil (a time while the receiving facility may still withdraw what it recorded, else null); an earlier '
  + 'backend sends none of these. With "We can\'t complete this order" (D18, hid-system 0091) an orderRoute\'s endedKind '
  + 'may be receiving_unable, with notCompleted { reason, sampleTaken, resultRecorded } | null (sampleTaken: a sample was '
  + 'collected there and not rejected); an earlier backend sends no such field.'
/** The Lab and Pharmacy order-route routes' shared rules (SPEC-FINAL §10.2). */
const RECEIVE_ROUTE = `${ORDER_ROUTE_STAFF} Accept needs Idempotency-Key and { expectedVersion, patientIdentifier { kind: `
  + "'health_id' | 'date_of_birth', value }, reference? } (Pharmacy also reason, 8 to 500; reference, optional, is the "
  + "order's 8-character reference from the patient's app, which names the order with a date of birth): 201 { route, "
  + 'workItemId, patient { fullName, sex, dateOfBirth, healthIdLast4 }, clinicalInformation | instructions, orderer, '
  + 'replayed }; 400 ORDER_ROUTE_INVALID (also a malformed reference); 409 ORDER_ROUTE_PATIENT_MISMATCH (with '
  + 'attemptsLeft: min(5 - wrong tries that named the order, a Health ID or a date of birth with the reference, 20 - all '
  + 'wrong tries); a date of birth alone does not lower the 5), _REFERENCE_MISMATCH (another order\'s reference; nothing '
  + 'counted), _ACCEPT_LOCKED, _ORDER_IN_WORK, _NOT_PENDING, _EXPIRED, _DESTINATION_INELIGIBLE, '
  + '_ORDERING_FACILITY_UNAVAILABLE, _PATIENT_DENIED, _HEALTH_ID_REQUIRED; 429 ORDER_ROUTE_ACCEPT_LIMITED. Decline takes '
  + '{ expectedVersion, reason }. The list takes view (incoming, the default, or recent) only and answers { items, '
  + 'receives?, routesHere?, crossFacilityOrders, crossFacilityWork } (receives and routesHere: see the work lists); '
  + 'since hid-system #116 a healthId query is refused 400 '
  + 'HEALTH_ID_NOT_ACCEPTED_IN_URL before any other check (a Health ID in an address is kept by access logs and browser '
  + "history): one patient's orders are found with the search's POST. Before acceptance no row names the patient. "
  + `${ORDER_ROUTES_PAUSED} ${RECEIVING_PAUSED}`
/** P4c review: one patient's incoming (or recent) orders, found by the Health ID in the body, never in an address. */
const RECEIVE_SEARCH = `${ORDER_ROUTE_STAFF} Body { view?: 'incoming' | 'recent', healthId } (1 to 64; the Health ID is `
  + 'checked, 400 ORDER_ROUTE_INVALID); the same permission, audit row and answer as the list\'s GET: { items, '
  + `receives?, routesHere?, crossFacilityOrders, crossFacilityWork }. ${ORDER_ROUTES_PAUSED} ${RECEIVING_PAUSED}`
/** What P4c adds to the Lab and Pharmacy work lists and per-item routes. */
const WORK_LISTS_P4C = 'On Novu since P4c items of orders from other facilities carry orderRoute { id, reference, '
  + 'effectiveState, access, orderingFacilityName, ordererName, ordererLicence? } and patient?, and the answer '
  + 'crossFacilityOrders and crossFacilityWork; every per-item route may answer 409 ORDER_ROUTE_CLOSED or 423 '
  + 'CROSS_FACILITY_ORDERS_UNAVAILABLE. With the wrong-patient report (item 3, hid-system 0088) orderRoute also carries '
  + 'version (the route\'s, a number: the report\'s expectedVersion) and endedKind (null while the route is live; '
  + 'wrong_patient, support, order_changed, entered_in_error, receiving_released or ordering_released); an item ended '
  + 'wrong_patient is listed only under the patient\'s own consent (access none, no patient), and every write on it '
  + `answers 409 ORDER_ROUTE_CLOSED. ${RECEIVING_FIELDS} With the late correction (D17, hid-system 0090) the answer also `
  + 'carries lateCorrection: true for a member holding the receive permission (an earlier backend sends no such field), '
  + 'and an item whose route was reported, in its window or after it ended, answers every write 409 ORDER_ROUTE_CLOSED. '
  + 'With "We can\'t complete this order" (D18, hid-system 0091) the answer also carries cannotComplete: true for a member '
  + 'holding the receive permission, and endedKind may be receiving_unable (access read while this facility may still '
  + 'read it, up to 7 days (never past the order\'s 30 days) only when a laboratory had opened an accession; nothing more '
  + 'can be recorded on it: a Lab write '
  + 'answers 409 ORDER_ROUTE_CLOSED under the patient\'s own consent and 404 while only the order lets this facility '
  + 'read it (what it would write is not found for writing, e.g. LAB_EXECUTION_NOT_FOUND, LAB_RESULT_NOT_FOUND), and a '
  + 'dispensing 409 ORDER_ROUTE_CLOSED; the website offers no write there); an earlier backend sends no such field.'
/**
 * The wrong-patient report (item 3, owner decisions D1-D19 of 2026-10-26; hid-system 0088, C25-C28): a laboratory or
 * pharmacy ends an order it accepted for someone who was not the patient, and in the same transaction every result or
 * dispensing it sent back is withdrawn; support reviews each report; the ordering facility's Overview lists such orders
 * for 30 days. Served by staging-novu-ci-20261005 since hid-system bd8676e (item 3's release).
 */
const WRONG_PATIENT_NOVU = 'Served by staging-novu-ci-20261005 since hid-system bd8676e (the wrong-patient report, item 3, '
  + 'hid-system 0088); not served by hid-system main (404).'
/** The Lab and Pharmacy command (C25, SPEC-FINAL §5.1). */
const WRONG_PATIENT_ROUTE = `${WRONG_PATIENT_NOVU} Staff session with X-Facility-ID and X-Purpose-Of-Use: direct-care (any `
  + 'other purpose 403 PERMISSION_DENIED); CSRF; Idempotency-Key required (400 IDEMPOTENCY_KEY_REQUIRED; 16 to 128 '
  + 'characters, a letter or digit first). Body { expectedVersion, reason: wrong_order_chosen | someone_elses_details | '
  + 'suspected_misuse | other, note (8 to 500 after trimming; for Health ID support only) }. Any member holding the '
  + 'receive permission ends an order accepted here (it becomes cancelled), or the access of a completed one, while it may '
  + 'still be worked, and in the same transaction every result version or dispensing it sent back is withdrawn: 200 { '
  + 'route { id, version, effectiveState: cancelled | completed, endedKind: wrong_patient }, resultsVoided, '
  + 'resultReportsMarked, dispensingReversed, replayed } (the same key and report replays). 400 VALIDATION_FAILED (the '
  + 'body: an unknown reason or field, a note outside 8 to 500 as sent), ORDER_ROUTE_INVALID (a note under 8 once trimmed, '
  + 'or the command\'s own check); 403 PERMISSION_DENIED, ORDER_ROUTE_CORRECTION_PERMISSION_REQUIRED (the problem member '
  + 'permission names lab.result.entered-in-error or pharmacy.dispensing.reverse: something must be withdrawn); 404 '
  + 'ORDER_ROUTE_NOT_FOUND; 409 ORDER_ROUTE_NOT_ACCEPTED, '
  + 'ORDER_ROUTE_ALREADY_ENDED (checked before the version), IDEMPOTENCY_KEY_REUSED, ORDER_ROUTE_CHANGED_CONCURRENTLY; 412 '
  + 'VERSION_CONFLICT (something was returned or changed: read the route again); 423 CROSS_FACILITY_ORDERS_UNAVAILABLE '
  + 'while cross_facility_route_access_enabled is off; 503 ORDER_ROUTE_UNAVAILABLE. It can\'t be undone, and the order '
  + 'can\'t be received again: the clinician writes a new one.'
/**
 * "We can't complete this order" (D18, owner decisions D18-1 to D18-15 of 2026-10-27; hid-system 0091 on
 * staging-novu-ci-20261005, C31): a laboratory or pharmacy that accepted an order and can't complete it ends it with one
 * fixed reason of its kind (D18-5; no free text, D18-6), stating that the person it accepted it for was the order's
 * patient. The same codes as the services' DTOs, 0091's command and its endings table (D18-5, SPEC-FINAL §4.3).
 */
export const ORDER_ROUTE_CANNOT_COMPLETE_REASONS = {
  lab_request: ['test_not_offered', 'supplies_unavailable', 'equipment_unavailable', 'sample_unusable', 'sample_not_obtained',
    'cannot_meet_priority', 'patient_declined', 'patient_did_not_return', 'other'],
  prescription: ['out_of_stock', 'medicine_unavailable', 'needs_prescriber_review', 'controlled_requirements',
    'cannot_meet_priority', 'patient_declined', 'patient_did_not_return', 'other'],
} as const
const CANNOT_COMPLETE_NOVU = 'Proposed for staging-novu-ci-20261005 by "We can\'t complete this order" (D18, hid-system 0091 '
  + '(staging-novu-ci-20261005)); not served by hid-system main, nor by staging-novu-ci-20261005 before that release (404).'
/** The Lab and Pharmacy command (C31, SPEC-FINAL §5.1). */
const CANNOT_COMPLETE_ROUTE = `${CANNOT_COMPLETE_NOVU} Staff session with X-Facility-ID and X-Purpose-Of-Use: direct-care `
  + '(any other purpose 403 PERMISSION_DENIED); CSRF; Idempotency-Key required (400 IDEMPOTENCY_KEY_REQUIRED; 16 to 128 '
  + 'characters, a letter or digit first). Body (no other field) { expectedVersion (an integer, at least 1), reason, '
  + 'confirmedPatient: true (the member states that the person it accepted the order for was the order\'s patient), '
  + 'criticalValueTold? (Lab only: true once the ordering facility was phoned about a possibly critical value; Pharmacy '
  + 'refuses the field) }, the reason one of its kind\'s list: Lab reason: '
  + `${ORDER_ROUTE_CANNOT_COMPLETE_REASONS.lab_request.join(' | ')}; Pharmacy reason: `
  + `${ORDER_ROUTE_CANNOT_COMPLETE_REASONS.prescription.join(' | ')}. Any member holding the receive permission ends an `
  + 'order accepted here, inside its 30 days of work, that has not ended and from which nothing has come back (D18-1, '
  + 'D18-10): it becomes cancelled, endedKind receiving_unable, nothing more can be recorded on it, and this facility '
  + 'reads it up to 7 more days (never past its 30 days of work) only when a laboratory had opened an accession, else not '
  + 'at all (D18-2); the patient\'s inbox '
  + 'gets ORDER_ROUTE_NOT_COMPLETED. 200 { route { id, version (a number), effectiveState: cancelled, endedKind: '
  + 'receiving_unable }, reason, readUntil (the route\'s access end: the ending\'s moment when reads ended at once), '
  + 'specimensCollected, resultsRecorded, criticalCandidates, replayed } (the same key and request replays; never the '
  + 'patient). 400 VALIDATION_FAILED (the body: a reason not of this service\'s list, a version not an integer of at least '
  + '1, confirmedPatient not true, an unknown field), ORDER_ROUTE_INVALID (the command\'s own check); 403 '
  + 'PERMISSION_DENIED; 404 ORDER_ROUTE_NOT_FOUND; 409 ORDER_ROUTE_NOT_ACCEPTED, ORDER_ROUTE_ALREADY_ENDED (ended any way, '
  + 'lapsed or reported; checked before the version), ORDER_ROUTE_ALREADY_RETURNED (a result or dispensing went back), '
  + 'ORDER_ROUTE_RESULT_READY (Lab: a checked result waits to be released; checked before the version), '
  + 'ORDER_ROUTE_CRITICAL_VALUE_NOT_TOLD (Lab: a possibly critical value and criticalValueTold not true; checked before the '
  + 'limits, so a member or facility at its limit is still asked), '
  + 'IDEMPOTENCY_KEY_REUSED, ORDER_ROUTE_CHANGED_CONCURRENTLY; 412 VERSION_CONFLICT; 423 '
  + 'CROSS_FACILITY_ORDERS_UNAVAILABLE while cross_facility_route_access_enabled is off; 429 '
  + 'ORDER_ROUTE_CANNOT_COMPLETE_LIMIT (20 per staff member (counted by account, at every facility it belongs to) and 50 per '
  + 'facility in any 24 hours, never lifted, D18-7; the '
  + 'problem member retryAfter is the ISO time from which another is possible); 503 ORDER_ROUTE_UNAVAILABLE. It can\'t be '
  + 'undone, and the order can\'t be sent again: the clinician writes a new one (D18-9).'
/** What the wrong-patient report changes in the EHR's reads of an order's routes (C3, C4). */
const ORDER_ROUTES_WRONG_PATIENT = 'With the wrong-patient report (item 3, hid-system 0088) a route\'s endedKind may be '
  + 'wrong_patient (cancelled, or completed with endedAt), with resendAllowed false, and each result version withdrawn '
  + 'comes back as a report of kind entered_in_error beside its released one. With the late correction (D17, hid-system '
  + '0090) each route also carries wrongPatient { reportedAt, late } | null (the receiving facility\'s report, in its '
  + 'window or after the order had ended, whatever the ending: a late one keeps the earlier ending) and correctableUntil '
  + '(acceptance + 180 days while the receiving facility may still withdraw what it recorded, else null); an earlier '
  + 'backend sends neither. With "We can\'t complete this order" (D18, hid-system 0091) endedKind may be receiving_unable '
  + '(cancelled: the receiving facility accepted it and couldn\'t complete it), and each route also carries notCompleted '
  + '{ reason, sampleTaken, resultRecorded } | null (an object only for a route ended receiving_unable with no '
  + 'wrong-patient report; sampleTaken and resultRecorded null for a prescription); an earlier backend sends no such field.'
/**
 * The late correction (D17, owner decisions D17-1 to D17-13 of 2026-10-26; hid-system 0090, C29 and C30): a laboratory or
 * pharmacy finds an order it accepted by its exact reference, and withdraws what it recorded on it after the order has
 * ended, until 180 days after it accepted it. Served by staging-novu-ci-20261005 since hid-system a3b1822 (D17's release).
 */
const LATE_CORRECTION_NOVU = 'Served by staging-novu-ci-20261005 since hid-system a3b1822 (the late correction, D17, '
  + 'hid-system 0090); not served by hid-system main (404).'
/** The lookup (C30, SPEC-FINAL §5.1). */
const LATE_CORRECTION_LOOKUP = `${LATE_CORRECTION_NOVU} Staff session with X-Facility-ID and X-Purpose-Of-Use: direct-care `
  + '(any other purpose 403 PERMISSION_DENIED); CSRF; audited (lab.order-route.correctable or pharmacy.order-route.correctable, '
  + 'with the route ids, never the patient). A POST so the reference, also an acceptance factor, is in no address. Body { reference } (1 to 16; trimmed '
  + 'and upper-cased, 8 hexadecimal characters). 200 { items [{ id, reference, kind, version, effectiveState, '
  + 'orderingFacilityName, acceptedAt, completedAt, endedAt, endedKind, returned, correction: open | correctable | reported '
  + '| receiver_released | too_late, correctableUntil, wrongPatient { reportedAt, late } | null, details { what, acceptedBy, acceptedWith: '
  + 'health_id | date_of_birth_with_reference | date_of_birth, returned [{ at, withdrawn }] } | null (only while open or '
  + 'correctable) }], lateCorrection: true }: only orders this facility accepted, at most 5, newest acceptance first; no '
  + 'patient, orderer, work item or value. items: [] when none was accepted here: never 404 for that. 400 '
  + 'VALIDATION_FAILED (the body), ORDER_ROUTE_INVALID (not 8 hexadecimal characters); 403 PERMISSION_DENIED; 423 '
  + 'CROSS_FACILITY_ORDERS_UNAVAILABLE while cross_facility_route_access_enabled is off; 503 ORDER_ROUTE_UNAVAILABLE. '
  + 'Lab and Pharmacy never answer ORDER_ROUTE_LOOKUP_INVALID (support\'s Find code).'
/** The late withdrawal (C29, SPEC-FINAL §5.1). */
const LATE_CORRECTION_ROUTE = `${LATE_CORRECTION_NOVU} Staff session with X-Facility-ID and X-Purpose-Of-Use: direct-care `
  + '(any other purpose 403 PERMISSION_DENIED); CSRF; Idempotency-Key required (400 IDEMPOTENCY_KEY_REQUIRED; 16 to 128 '
  + 'characters, a letter or digit first). Body (all required, no other field) { expectedVersion, reason: '
  + 'wrong_order_chosen | someone_elses_details | suspected_misuse | other, discoveredBy: patient | ordering_facility | '
  + 'own_check | support | other, discoveredOn (YYYY-MM-DD, the Lagos day the facility found out: not in the future, not '
  + 'before the acceptance day), note (8 to 500 after trimming; for Health ID support only) }. Any member holding the '
  + 'receive permission withdraws, after the order has ended or lapsed and until 180 days after acceptance, every result '
  + 'version it recorded (marked entered in error) or the dispensing (reversed), in one transaction; an order whose time '
  + 'had only run out ends wrong_patient, one that had ended another way keeps that ending. 200 { route { id, version, '
  + 'effectiveState, endedKind }, late: true, endedKindBefore, resultsVoided, resultReportsMarked, dispensingReversed, '
  + 'correctableUntil, replayed } (the same key and request replays). 400 VALIDATION_FAILED (the body: a missing or unknown '
  + 'field, an unknown reason or discoveredBy, a date not in that form, a note outside 8 to 500 as sent), ORDER_ROUTE_INVALID '
  + '(a note under 8 once trimmed, discoveredOn not a calendar date, in the future or before the acceptance, or the '
  + 'command\'s own check); 403 '
  + 'PERMISSION_DENIED, ORDER_ROUTE_CORRECTION_PERMISSION_REQUIRED (the problem member permission names '
  + 'lab.result.entered-in-error or pharmacy.dispensing.reverse); 404 ORDER_ROUTE_NOT_FOUND; 409 ORDER_ROUTE_NOT_ACCEPTED, '
  + 'ORDER_ROUTE_STILL_OPEN (use the wrong-patient report), ORDER_ROUTE_ALREADY_REPORTED, ORDER_ROUTE_CORRECTION_TOO_LATE, '
  + 'IDEMPOTENCY_KEY_REUSED, ORDER_ROUTE_CHANGED_CONCURRENTLY; 412 VERSION_CONFLICT; 423 '
  + 'CROSS_FACILITY_ORDERS_UNAVAILABLE; 429 ORDER_ROUTE_CORRECTION_LIMIT (5 per member and 20 per facility in any 24 '
  + 'hours; the problem member retryAfter is the ISO time from which another is possible); 503 ORDER_ROUTE_UNAVAILABLE. '
  + 'It can\'t be undone.'

export const HID_ENDPOINTS: readonly EndpointDescriptor[] = [
  proposed(r('support.chat','support','/api/v1/support/chat',P,true,undefined,CHAT_NOTE)),
  r('ehr.patientChatAvailability','ehr','/api/v1/ehr/me/chat/availability',G,false,undefined,
    `${RECORD_CHAT_NOTE} 200 { available: false } while off; no model call.`),
  r('ehr.patientChat','ehr','/api/v1/ehr/me/chat',P,false,undefined,
    `${RECORD_CHAT_NOTE} Needs Idempotency-Key (16 to 128 URL-safe characters) and { question (1 to 1000), noticeVersion } `
    + 'taken from availability (428 CHAT_NOTICE_REQUIRED otherwise). ' + NOVU_PATIENT_CHAT_NOTE),
  proposed(r('ehr.patientChatSource','ehr','/api/v1/ehr/me/chat/sources/:kind/:sourceId',G,false,undefined,
    `${CHAT_NOTE} From hid-system #167 (staging-novu-ci-20261005): only a source the current saved answer cites, as `
    + '{ kind, id, kindLabel, title, recordedAt, effectiveAt, originLabel, provenance, items: [{ label, value }], notices }; '
    + 'anything else 404 CHAT_SOURCE_UNAVAILABLE, and 503 CHAT_HISTORY_SOURCE_UNAVAILABLE while a service it needs is down.')),
  r('ehr.staffPatientChatAvailability','ehr','/api/v1/ehr/patients/:patientId/chat/availability',G,false,one('GET','ehr.record-chat.use'),
    `${STAFF_CHAT_NOTE} 200 { available: false } while off; otherwise names the categories this member's permissions let chat read (released) and the rest (withheld, Lab always among them). No model call.`),
  r('ehr.staffPatientChat','ehr','/api/v1/ehr/patients/:patientId/chat',P,false,one('POST','ehr.record-chat.use'),
    `${STAFF_CHAT_NOTE} Needs Idempotency-Key (16 to 128 URL-safe characters) and { question (1 to 1000), noticeVersion } taken from availability (428 CHAT_NOTICE_REQUIRED otherwise). 403 CONSENT_REQUIRED without a standard consent, 403 BREAK_GLASS_EXCLUDED under break-glass.`),
  r('ehr.staffPatientChatHistory','ehr','/api/v1/ehr/patients/:patientId/chat/history',['GET','DELETE'],false,
    {GET:['ehr.record-chat.use'],DELETE:['ehr.record-chat.use']},
    `${STAFF_CHAT_NOTE} The asking member's own exchanges only; available while chat is off. DELETE answers 200 { cleared, deletedCount }, or 409 CHAT_HISTORY_ON_HOLD.`),
  proposed(r('ehr.staffPatientChatSource','ehr','/api/v1/ehr/patients/:patientId/chat/sources/:kind/:sourceId',G,false,one('GET','ehr.note.read'),CHAT_NOTE)),
  r('ehr.patientChatHistory','ehr','/api/v1/ehr/me/chat/history',['GET','DELETE'],false,undefined,
    'Patient sessions only; available while chat is off. Newest first, at most 50. DELETE answers 200 { cleared, deletedCount }, '
    + 'or 409 CHAT_HISTORY_ON_HOLD.'),
  r('auth.patientLogin','auth','/api/v1/auth/patient/login',P,true,undefined,
    'With the right password for a suspended, blocked or disabled account, 403 ACCOUNT_SUSPENDED with a detail naming support '
    + '(owner decision 2026-10-28); a wrong password stays the generic 401. Google sign-in the same where it applies.'),
  r('auth.staffLogin','auth','/api/v1/auth/login',P,true,undefined,
    'Requires Origin and a workforce Turnstile action. Since hid-system #71 returns an MFA status, not a session.'),
  r('auth.googleNonce','auth','/api/v1/auth/google/nonce',G,true),
  r('auth.googleOnboarding','auth','/api/v1/auth/google/onboarding',G,true),
  r('auth.googleExchange','auth','/api/v1/auth/oidc/exchange',P,true),
  r('auth.googleLink','auth','/api/v1/auth/google/link',P),
  r('auth.session','auth','/api/v1/auth/session',G,false,undefined,SELF_SERVICE_SESSION),
  r('auth.refresh','auth','/api/v1/auth/refresh',P,true,undefined,`Requires refresh cookie and CSRF header. ${SELF_SERVICE_SESSION}`),
  r('auth.logout','auth','/api/v1/auth/logout',P),
  // A product's sign-out with single sign-on on auth. (ADR-070, contract v2 item 4); the browser never calls the start,
  // callback or back-channel routes, which are navigations and server-to-server calls.
  proposed(r('auth.ssoLogout','auth','/api/v1/auth/sso/logout',P,false,undefined,
    'Single sign-on (ADR-070, proposed): not served by hid-system main, where it answers 404, as it does on a host that is '
    + 'not a single sign-on client. Runs the sign-out of auth.logout, with its checks, then answers 200 { endSessionUrl }: '
    + 'the provider\'s end-session address, for the browser to open.')),
  r('auth.facility','auth','/api/v1/auth/facility',P,false,undefined,SELF_SERVICE_SESSION),
  r('auth.otpStart','auth','/api/v1/auth/otp/start',P,true),
  r('auth.otpVerify','auth','/api/v1/auth/otp/verify',P,true),
  r('auth.otpComplete','auth','/api/v1/auth/otp/complete',P,true),
  // Phase 4 Stage 2A platform sign-in (hid-system phase-4-stage-2-backend-security
  // at 7cbbf98, ADR-038). A password yields only an MFA challenge cookie.
  r('auth.adminLogin','auth','/api/v1/auth/admin/login',P,true,undefined,
    'Requires Origin and Turnstile action admin-login. Returns mfa_required or mfa_enrollment_required.'),
  r('auth.adminMfaVerify','auth','/api/v1/auth/admin/mfa/verify',P,true,undefined,
    'Uses the challenge cookie; takes a TOTP code or one recovery code. Returns a platform session.'),
  r('auth.adminMfaEnrollStart','auth','/api/v1/auth/admin/mfa/enroll/start',P,true,undefined,
    'Uses the challenge cookie. The only response that contains the TOTP secret.'),
  r('auth.adminMfaEnrollActivate','auth','/api/v1/auth/admin/mfa/enroll/activate',P,true,undefined,
    'Returns a platform session and the recovery codes, once.'),
  r('auth.adminRefresh','auth','/api/v1/auth/admin/refresh',P,true,undefined,
    'Requires the platform refresh cookie and CSRF header.'),
  r('auth.adminLogout','auth','/api/v1/auth/admin/logout',P),
  // Staff sign-in with an authenticator (hid-system #71 at 8f3eff1, ADR-054,
  // migration 0088). Each step needs Origin and the staff challenge cookie
  // (hid_access_mfa, path /api/v1/auth/mfa), and no Turnstile, CSRF or session.
  r('auth.staffMfaVerify','auth','/api/v1/auth/mfa/verify',P,true,undefined,
    'Takes a TOTP code or one recovery code. Returns a staff session.'),
  r('auth.staffMfaEnrollEmailCode','auth','/api/v1/auth/mfa/enroll/email-code',P,true,undefined,
    'No body. Emails a six-digit enrolment code to the account address; a resend replaces it.'),
  r('auth.staffMfaEnrollStart','auth','/api/v1/auth/mfa/enroll/start',P,true,undefined,
    'Takes the emailed code, or none after provider activation. The only response that contains the TOTP secret.'),
  r('auth.staffMfaEnrollActivate','auth','/api/v1/auth/mfa/enroll/activate',P,true,undefined,
    'Takes the first TOTP code. Returns a staff session and the recovery codes, once.'),

  r('enrollment.start','enrollment','/api/v1/identity/patient-enrollments',P,true),
  r('enrollment.availability','enrollment','/api/v1/identity/patient-enrollments/availability',G,true,undefined,
    'hid-system#68 (FE-4); since #84 (ADR-062) 200 { open, online, facility }, each a boolean. only open: true opens a start; '
    + 'online and facility say which route to prove the NIN holder is on. An Identity before #84 sends { open } only. '
    + 'signup: true says enrollment.signup (the sign-up without a NIN) is served; without it the NIN-first start is used.'),
  proposed(r('enrollment.signup','enrollment','/api/v1/identity/patient-enrollments/signup',P,true,undefined,
    'The sign-up without a NIN (owner decision, 2026-10-27; served once availability says signup: true). Idempotency-Key header; '
    + 'body { firstName, lastName, email, phone, gender: male|female, hospitalCurrentlyUsing?, termsAccepted: true, turnstileToken, '
    + 'turnstileAction: patient-enrollment }. 200 the verify_contact progress, a code sent to the email, and the enrollment cookie; '
    + '409 PATIENT_EMAIL_ALREADY_REGISTERED or PATIENT_PHONE_ALREADY_REGISTERED.')),
  r('enrollment.current','enrollment','/api/v1/identity/patient-enrollments/current',G,true),
  r('enrollment.google','enrollment','/api/v1/identity/patient-enrollments/google',P,true),
  r('enrollment.contact','enrollment','/api/v1/identity/patient-enrollments/contact',P,true),
  r('enrollment.verifyContact','enrollment','/api/v1/identity/patient-enrollments/contact/verify',P,true),
  r('enrollment.activate','enrollment','/api/v1/identity/patient-enrollments/activate',P,true,undefined,
    'Returns { stage: active, hidCode }. With signedIn: true (owner decision 2026-10-28) it also set the cookies and session a patient '
    + 'login sets, for the browser holding the enrollment cookie, once; absent from an Identity before it, false on a replay or when no '
    + 'session could be made. Takes dateOfBirth and gender only for the requiredProfileFields the NIN record lacks (ADR-061).'),
  // The NIN holder step (#84, ADR-062) and the facility route (#85, ADR-063). Each
  // POST needs Origin and the enrollment cookie, and takes no Turnstile token or Idempotency-Key.
  r('enrollment.holder','enrollment','/api/v1/identity/patient-enrollments/holder',P,true,undefined,
    'No body; texts a six-digit code to the phone on the NIN record. 200 { challengeId, expiresInSeconds, resendAfterSeconds }.'),
  r('enrollment.holderVerify','enrollment','/api/v1/identity/patient-enrollments/holder/verify',P,true,undefined,
    'Body { challengeId, code }; 200 { stage: verify_contact, requiredProfileFields }. 409 NIN_ALREADY_REGISTERED only after a correct code.'),
  r('enrollment.facilityCode','enrollment','/api/v1/identity/patient-enrollments/facility-code',P,true,undefined,
    'No body; answers the verify_holder progress with facility.deskCode. A new code replaces the last; five per enrollment.'),
  r('enrollment.participatingFacilities','enrollment','/api/v1/identity/patient-enrollments/participating-facilities',G,true,undefined,
    'No input; 200 { facilities: [{ name, addressLine?, town, lga, state, hours? }], whatToBring }. Empty while the facility route is off.'),

  r('identity.me','identity','/api/v1/identity/me',G),
  r('identity.accessHistory','identity','/api/v1/identity/me/access-history',G),
  // hid-1.0 patient parity B2 (hid-system 0093 on staging-novu-ci-20261005): who viewed or changed the record.
  proposed(r('identity.accessLog','identity','/api/v1/identity/me/access-log',G,false,undefined,
    `${PARITY_B2} Patient sessions only. Optional limit (1 to 100, 50 by default) and before (the opaque nextBefore of `
    + 'the page before); 200 { events: [{ id, at, action, actorKind, actorName, facilityName }], nextBefore }, newest first. '
    + 'action is viewed, changed, access_granted, access_ended or emergency_access; actorKind clinician, facility, patient, '
    + 'support or system. Refused attempts and record contents are never sent.')),
  r('identity.accessPin','identity','/api/v1/identity/me/access-pin',['POST','DELETE']),
  r('identity.verifyNin','identity','/api/v1/identity/me/verification/nin',P),
  // hid-1.0 patient parity B3 (hid-system 0094 on staging-novu-ci-20261005): the profile's coverage, photo and contact
  // details. GET identity.me gains email, emailVerified, phone, phoneVerified and hasPhoto there.
  proposed(r('identity.profileDetails','identity','/api/v1/identity/me/profile-details',['GET','PUT'],false,undefined,
    `${PARITY_B3} Patient sessions only, CSRF on PUT. 200 { hospitalCurrentlyUsing, hmoName, rowVersion }; PUT `
    + '{ hospitalCurrentlyUsing, hmoName, expectedVersion } answers the same, 409 VERSION_CONFLICT on a stale version. Each '
    + 'value is null or at most 120 characters with no control characters.')),
  { ...proposed(r('identity.myPhoto','identity','/api/v1/identity/me/photo',G,false,undefined,
    `${PARITY_B3} Patient sessions only. The image bytes, Content-Type the stored type (image/jpeg or image/png), `
    + 'Cache-Control: private, no-store; 404 PHOTO_NOT_FOUND. Shown only through a blob: URL held in memory.')),
  responseKind: 'download' },
  proposed(r('identity.myPhotoChange','identity','/api/v1/identity/me/photo',['PUT','DELETE'],false,undefined,
    `${PARITY_B3} Patient sessions only, CSRF. PUT { mediaType: image/jpeg | image/png, data: base64 } (decoded at most `
    + '300 KB and 1024 x 1024; the server checks the type by its magic bytes) answers { hasPhoto: true }, 400 PHOTO_INVALID '
    + 'otherwise; DELETE answers { hasPhoto: false }. The portal always sends a JPEG it drew itself, at most 256 x 256 with no '
    + 'metadata, in a body of at most 8,000 bytes: production\'s edge (AWS WAF SizeRestrictions_BODY) refuses one over 8 KB.')),
  proposed(r('identity.contactChanges','identity','/api/v1/identity/me/contact-changes',P,false,undefined,
    `${PARITY_B3} Patient sessions only, CSRF. { channel: email, email, currentPassword } sends a 6-digit code to the new `
    + 'address and answers { changeId, maskedContact, expiresInSeconds, resendAfterSeconds }; { channel: phone, phone, '
    + 'currentPassword } changes the phone at once (no SMS is sent) and answers { phone, phoneVerified: false }. The old '
    + 'email is told either way. 403 PASSWORD_INCORRECT (rate limited), 409 CONTACT_UNAVAILABLE, 409 PASSWORD_REQUIRED for '
    + 'an account without a password. 409 QA_PATIENT_PHONE_NOT_ALLOWED for a phone on a test (QA) account (hid-system#456). The account\'s own email is taken only while it is not verified, and its code verifies '
    + 'it; an Identity before that answers 400 CONTACT_UNCHANGED.')),
  proposed(r('identity.contactChangeVerify','identity','/api/v1/identity/me/contact-changes/:changeId/verify',P,false,undefined,
    `${PARITY_B3} Patient sessions only, CSRF. { code } answers { email }: sign-in and recovery use the new address from `
    + 'then on. 400 OTP_INVALID_OR_EXPIRED for a wrong or expired code.')),
  // hid-1.0 patient parity B4 (hid-system 0095 on Novu): share my records with a clinician, and invite one by email.
  proposed(r('identity.shareProviderSearch','identity','/api/v1/identity/me/share-providers/search',P,false,undefined,
    `${PARITY_B4} Patient sessions only, CSRF. { query } (3 to 80 characters) answers { items: [{ membershipId, clinicianName, `
    + 'role, facilityName, organizationName, newOnHealthId }] }, at most 10; never an email, phone, licence or id beyond the '
    + 'membership. 400 SHARE_SEARCH_QUERY_INVALID, 429 SHARE_SEARCH_LIMITED (30 an hour).')),
  proposed(r('identity.shares','identity','/api/v1/identity/me/shares',P,false,undefined,
    `${PARITY_B4} Patient sessions only, CSRF, Idempotency-Key. { membershipId, level, duration } answers 201 { consentGrantId, `
    + 'membershipId, scope, level, duration, startsAt, expiresAt, clinicianName, facilityName, replacedConsentGrantId, replayed }. '
    + '403 PATIENT_RECENT_AUTH_REQUIRED (10 minutes), 404 SHARE_PROVIDER_UNAVAILABLE, 429 SHARE_CREATE_LIMITED.')),
  proposed(r('identity.shareInvitations','identity','/api/v1/identity/me/share-invitations',GP,false,undefined,
    `${PARITY_B4} Patient sessions only. GET (the portal's probe for sharing) answers { items, limits }; POST (CSRF, `
    + 'Idempotency-Key) { email, name?, level, duration } answers 201 { invitationId, reference, status: pending, expiresAt, '
    + 'deliveryOutcome, replayed }, the same whether or not the address is registered. 409 SHARE_INVITATION_ALREADY_OPEN, '
    + 'SHARE_INVITATION_TOO_MANY_OPEN; 429 SHARE_INVITATION_LIMITED.')),
  proposed(r('identity.shareInvitationCancel','identity','/api/v1/identity/me/share-invitations/:invitationId/cancel',P,false,undefined,
    `${PARITY_B4} Patient sessions only, CSRF, no body: { invitationId, status: cancelled, replayed }. Declines an accepted `
    + 'offer. 404 SHARE_INVITATION_NOT_FOUND, 409 SHARE_INVITATION_NOT_CANCELLABLE.')),
  proposed(r('identity.shareInvitationConfirm','identity','/api/v1/identity/me/share-invitations/:invitationId/confirm',P,false,undefined,
    `${PARITY_B4} Patient sessions only, CSRF, no body: grants the accepting clinician access, as a share does. 403 `
    + 'PATIENT_RECENT_AUTH_REQUIRED, 409 SHARE_INVITATION_NOT_ACCEPTED or SHARE_PROVIDER_UNAVAILABLE.')),
  // Phase 3 patient safety (hid-system phase-3-patient-safety, ADR-036). On Novu, hid-1.0 parity B5 (contract
  // b45-contract.md §3): hid-system 0096 serves the same paths and answers; a backend before it answers 404, which the
  // portal takes as not offered (the card is hidden).
  r('identity.accountDeletion','identity','/api/v1/identity/me/account-deletion',GP,false,undefined,ACCOUNT_DELETION_NOTE),
  r('identity.accountDeletionConfirm','identity','/api/v1/identity/me/account-deletion/confirm',P,false,undefined,ACCOUNT_DELETION_NOTE),
  r('identity.accountDeletionCancel','identity','/api/v1/identity/me/account-deletion/cancel',P,false,undefined,ACCOUNT_DELETION_NOTE),
  r('identity.emergencyContacts','identity','/api/v1/identity/me/emergency-contacts',GP,false,undefined,EMERGENCY_CONTACTS_NOTE),
  proposed(r('identity.emergencyContactsAvailability','identity','/api/v1/identity/me/emergency-contacts/availability',G,false,undefined,
    `${EMERGENCY_CONTACTS_NOVU} Patient sessions only, no database work: 200 { delivery, channels }; delivery is false while `
    + 'delivery is off or the account is outside the pilot.')),
  r('identity.emergencyContact','identity','/api/v1/identity/me/emergency-contacts/:contactId',P),
  r('identity.emergencyContactDeactivate','identity','/api/v1/identity/me/emergency-contacts/:contactId/deactivate',P),
  r('identity.emergencyContactVerification','identity','/api/v1/identity/me/emergency-contacts/:contactId/verification',P,false,undefined,
    EMERGENCY_CONTACTS_NOTE),
  r('identity.emergencyContactVerificationConfirm','identity','/api/v1/identity/me/emergency-contacts/:contactId/verification/confirm',P),
  r('identity.facilityAudit','identity','/api/v1/audit/events',G,false,one('GET','audit.read'),
    'Gateway routes this path to Identity. Requires healthcare-operations purpose and active facility.'),
  r('identity.patientLookup','identity','/api/v1/identity/patient-lookup',P,false,one('POST','identity.patient.read')),
  // Release A on hid-system staging-novu-ci-20261005 (identity-api 4c843270, migrations 0131 and 0132): staff patient search,
  // emergency search, and opening this facility's own patient without a PIN. Keys and Health IDs go in the POST bodies,
  // never in an address; a search card carries a matchRef, never a Health ID or a patient id.
  proposed(r('identity.patientSearch','identity','/api/v1/identity/patient-search',P,false,one('POST','identity.registration.write'),
    'Release A (0132, ID-3a) on hid-system staging-novu-ci-20261005; not served by hid-system main. X-Facility-ID, '
    + 'direct-care. Body { firstName?, lastName?, dateOfBirth?, healthId?, phone? } (the strong and weak key rule); 200 '
    + '{ mode, outcome: found | no_match | no_such_patient | too_many, reach: everywhere | here, message, patients: [{ matchRef, '
    + 'matchRefExpiresAt, fullName, sex, dateOfBirth, healthIdLast4, ninStatus }] }. 400 PATIENT_SEARCH_TOO_BROAD, '
    + 'PATIENT_SEARCH_PHONE_INVALID, PATIENT_SEARCH_DATE_INVALID; 429 PATIENT_SEARCH_LIMITED; 503 PATIENT_SEARCH_UNAVAILABLE.')),
  proposed(r('identity.patientEmergencySearch','identity','/api/v1/identity/patient-search/emergency',P,false,
    one('POST','identity.break-glass.write'),
    'Release A (0132, ID-3b) on hid-system staging-novu-ci-20261005; not served by hid-system main. X-Facility-ID, '
    + 'emergency. Body exactly { firstName, lastName, dateOfBirth, reason (8-500) }; the same answer with mode emergency and '
    + 'at most 5 cards. The cards give no access: break-glass sends a card\'s matchRef with its own reason (ID-5). 400 '
    + 'EMERGENCY_SEARCH_REASON_REQUIRED, 423 BREAK_GLASS_DISABLED, 429 PATIENT_SEARCH_LIMITED.')),
  // An unknown patient's record (hid-system ID-7, 0145, Release B on staging-novu-ci-20261005; not served by hid-system
  // main). The emergency board's New arrival makes one and puts it on the board by its patientId; only "make one" is called.
  proposed(r('identity.unknownPatients','identity','/api/v1/identity/unknown-patients',P,false,
    one('POST','identity.registration.write'),
    'hid-system ID-7 (0145). X-Facility-ID, healthcare-operations (also purpose in the body), with an Idempotency-Key. Body '
    + '{ gender, estimatedAgeYears? (0-120), unknownReason, arrivalNote? (1-1000, encrypted) }. 201 { patientId, recordKind: '
    + 'unknown, label, displayName, sex, dateOfBirth, dateOfBirthEstimated, ninStatus, status, version, hid (this answer '
    + 'only, for the wristband), replayed }. A sealed demo facility is refused.')),
  proposed(r('identity.ownFacilityAccess','identity','/api/v1/identity/own-facility-access',P,false,
    one('POST','identity.patient.open-own-facility'),
    'Release A (0131, ID-4) on hid-system staging-novu-ci-20261005; not served by hid-system main. X-Facility-ID, '
    + 'direct-care. Body exactly one of { hid } or { patientId }; 200 { consentGrantId, patientId, status, expiresAt, '
    + 'existingGrant, authorization: { basis: own-facility, scope: write_records, purpose: direct-care } } for 24 hours. '
    + 'Doctors, nurses and clinicians only. 404 PATIENT_NOT_FOUND; 403 OWN_FACILITY_ACCESS_REFUSED.')),
  r('identity.authorization','identity','/api/v1/identity/authorization/check',P,false,one('POST','identity.authorization.check')),
  r('identity.consentStatus','identity','/api/v1/identity/consent-status',P,false,one('POST','identity.consent.read')),
  // The clinician's side of patient sharing (hid-1.0 parity B4, hid-system 0095 on Novu): the provider portal's Patients page.
  proposed(r('identity.sharedWithMe','identity','/api/v1/identity/shared-with-me',G,false,one('GET','identity.consent.write'),
    `${PARITY_B4} Staff sessions, X-Facility-ID, direct-care. 200 { items: [{ consentGrantId, patientId, hid, fullName, level, `
    + 'duration, scope, startsAt, expiresAt }] }: the active patient shares to the caller\'s membership, newest first, at most 100.')),
  proposed(r('identity.staffShareInvitations','identity','/api/v1/identity/share-invitations',G,false,one('GET','identity.consent.write'),
    `${PARITY_B4} Staff sessions, X-Facility-ID, direct-care. 200 { eligible, items: [{ invitationId, reference, inviteeName, `
    + 'level, duration, createdAt, expiresAt }] }: pending invitations to the caller\'s verified sign-in email, none when the '
    + 'membership may not receive shares; never the patient\'s identity.')),
  proposed(r('identity.staffShareInvitationAccept','identity','/api/v1/identity/share-invitations/:invitationId/accept',P,false,
    one('POST','identity.consent.write'),
    `${PARITY_B4} Staff sessions, X-Facility-ID, direct-care, CSRF, no body: 200 { invitationId, status: accepted, acceptedAt, `
    + 'replayed }; the patient then confirms. 404 SHARE_INVITATION_NOT_FOUND, 403 SHARE_PROVIDER_NOT_ELIGIBLE, 409 '
    + 'SHARE_INVITATION_NOT_PENDING.')),
  r('identity.registrationCapabilities','identity','/api/v1/identity/registration-capabilities',G,false,one('GET','identity.registration.write')),
  r('identity.resolveNin','identity','/api/v1/identity/nin/resolve',P,false,one('POST','identity.registration.write'),
    `${COLLECTED_FIELDS} Body { nin, firstName, lastName, dateOfBirth, gender?, purpose } and, all or none from 0114 (required `
    + 'after the follow-up release; the website always sends them), the desk fields { phone, addressLine, city, stateCode, lga, hasExistingHealthId, existingHealthId (exactly when '
    + 'hasExistingHealthId) }; the answer adds contactRecorded. Allergies are refused as an unknown field.'),
  // hid-system 0130 (ID-2, owner Q106): registration at the desk without a NIN, docs/INTERFACE_CONTRACT.md ID-2.
  r('identity.registrationWithoutNin','identity','/api/v1/identity/registration-cases/without-nin',P,false,
    one('POST','identity.registration.write'),
    'X-Facility-ID, healthcare-operations, Idempotency-Key. Body { firstName, lastName, dateOfBirth, gender?, noNinReason, purpose, '
    + 'phone, addressLine, city, stateCode, lga (together; all or none for noNinReason child), hasExistingHealthId, existingHealthId '
    + '(exactly when hasExistingHealthId) }; 201 { caseId, status, version, outcome: registered | sent_for_review, identityEvidence: '
    + 'none, ninStatus, replayed, patient? }. 400 PHONE_REQUIRED, NOT_A_CHILD, REGISTRATION_WITHOUT_NIN_INVALID; 403 '
    + 'REGISTRATION_WITHOUT_NIN_DENIED, REGISTRATION_WITHOUT_NIN_NOT_AVAILABLE; 409 IDEMPOTENCY_KEY_REUSED; 503 '
    + 'REGISTRATION_WITHOUT_NIN_UNAVAILABLE.'),
  // SX-10 (hid-system a30888a6; evidence from 0130): the desk's registrations and, for approvers, the facility's.
  { ...r('identity.registrationCases','identity','/api/v1/identity/registration-cases',G,false,one('GET','identity.registration.write'),
    'X-Facility-ID, X-Purpose-Of-Use (direct-care, emergency or healthcare-operations). Query only view (mine, the default, '
    + 'or facility, which also needs identity.registration.approve), status, evidence (none or nin), limit (1 to 100, 50 by '
    + 'default) and cursor; any other key is 400 VALIDATION_FAILED. 200 { view, cases: [{ caseId, status, version, '
    + 'candidateCount, contactRecorded, ninStatus, identityEvidence, patient?, fullName, dateOfBirth, createdAt, updatedAt, '
    + 'createdByMe, createdByMembershipId, createdByName }], nextCursor }, newest first. createdByName (hid-system #340) is '
    + 'the starter\'s name by SX-9\'s rule (login display name, else staff full name, trimmed), null once the login is '
    + 'deleted or neither is set; a name only, no contact, account, role or licence. The page shows it, else "Started by '
    + 'you" on the member\'s own, and reads an answer without it (an Identity before #340) as no name; it does not read '
    + 'createdByMembershipId. 400 REGISTRATION_CASE_CURSOR_INVALID; '
    + '403 REGISTRATION_CASE_LIST_DENIED (view facility without approve).'),
  forbiddenQuery: { GET: ['hid', 'healthId', 'nin'] } },
  r('identity.registrationCase','identity','/api/v1/identity/registration-cases/:caseId',G,false,one('GET','identity.registration.write')),
  // hid-system 0138 (ID-6, Akos P0-1, Release B): "Verify NIN later", the desk's QoreID check of a NIN added to this
  // facility's own patient registered without one, docs/INTERFACE_CONTRACT.md ID-6.
  r('identity.linkPatientNin','identity','/api/v1/identity/patients/:patientId/nin',P,false,one('POST','identity.registration.write'),
    'X-Facility-ID, healthcare-operations, Idempotency-Key (kept for a retry of the same NIN, new for another). Body exactly '
    + '{ nin, purpose: healthcare-operations }: the NIN only ever in the body, never the path. This facility\'s own patients '
    + 'only (0131 own-facility basis); a consent grant does not allow it. Offered while registration-capabilities answers '
    + 'nin.available true. 200 { patientId, outcome: nin_linked | already_linked, ninStatus: verified, message, replayed }, never '
    + 'the NIN. 400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED, PURPOSE_OF_USE_REQUIRED; 403 PERMISSION_DENIED, '
    + 'NIN_LINK_NOT_PERMITTED; 404 PATIENT_NOT_FOUND; 409 PATIENT_ALREADY_HAS_NIN, PATIENT_NOT_IDENTIFIED, NIN_LINK_TRY_LATER, '
    + 'NIN_ON_ANOTHER_RECORD, NIN_CHECK_IN_PROGRESS, NIN_CHECK_HELD (retryAfterSeconds), IDEMPOTENCY_KEY_REUSED; 422 '
    + 'NIN_VERIFICATION_FAILED (Q117); 429 QOREID_RATE_LIMITED. Every 502, 503 and 504 reaches the browser as the gateway\'s 503 '
    + 'UPSTREAM_UNAVAILABLE. 409 PATIENT_ALREADY_HAS_NIN carries two answers told apart only by detail, read word for word: '
    + '"This patient already has a verified NIN." (shown as NIN Verified) and "This patient\'s earlier records hold a different '
    + 'NIN. Ask Health ID support to review it." (not verified). Any other detail is shown as neither and never as NIN Verified; '
    + 'Identity rewording either needs this website to change with it, or a code of its own for the second.'),
  r('identity.registrationApprove','identity','/api/v1/identity/registration-cases/:caseId/approve-new',P,false,one('POST','identity.registration.approve')),
  r('identity.registrationEnroll','identity','/api/v1/identity/registration-cases/:caseId/enroll',P,false,one('POST','identity.registration.approve')),
  r('identity.registrationLink','identity','/api/v1/identity/registration-cases/:caseId/link-existing',P,false,one('POST','identity.registration.approve')),
  // Facility-assisted registration (hid-system main f9dbaf0: #85, migration 0094, ADR-063). A staff
  // session with MFA, X-Facility-ID, CSRF and an Idempotency-Key; 503 ASSISTED_REGISTRATION_DISABLED while off.
  r('identity.assistedVerifications','identity','/api/v1/identity/assisted-verifications',P,false,
    one('POST','identity.patient.assisted_registration'),
    'Body { deskCode, method, documentType, document, attestations }; 200 { outcome: verified }. The same key replays the stored outcome.'),
  // P4b: a self-signed-up facility's own staff, managed by its administrator (the Staff page).
  proposed(r('identity.facilityStaff','identity','/api/v1/identity/facility-staff',G,false,one('GET','workforce.manage'),
    `${STAFF_ROUTE} Allowed before support's review. 200 { facility { id, name, organizationType, reviewState, `
    + 'firstThirtyDaysEndAt, invitationsOpen, deliveryPaused }, canInvite, limits, inviteOptions { roles [{ code, '
    + 'licenceBody }], attestation { version, text } }, administratorLicence { body, numberHint, recordedAt } | null, '
    + 'administratorLicenceBodies, members [...], invitations [...] }; licence numbers only as their last 4 characters.')),
  proposed(r('identity.facilityAdministratorLicence','identity','/api/v1/identity/facility-staff/administrator-licence',P,false,
    one('POST','workforce.manage'),
    `${STAFF_ROUTE} The administrator's own licence, only before support's review (409 FACILITY_ALREADY_REVIEWED after). `
    + 'Body { licenceBody (MDCN, NMCN, MLSCN or PCN), licenceNumber (3 to 100) }; 200 { licenceBody, numberHint, '
    + 'recordedAt }. 400 ADMINISTRATOR_LICENCE_INVALID, 403 STAFF_MANAGEMENT_NOT_ADMINISTRATOR.')),
  // The facility's details (hid-system 0114, hid-system docs/INTERFACE_CONTRACT.md section 43.4): read and saved by Facility setup.
  proposed(r('identity.facilityProfile','identity','/api/v1/identity/facility-profile',GP,false,
    { GET: ['workforce.manage'], POST: ['workforce.manage'] },
    `${COLLECTED_FIELDS} Staff session with X-Facility-ID (healthcare-operations) and workforce.manage, CSRF on POST; only `
    + 'at a self-signed-up facility (403 STAFF_MANAGEMENT_NOT_AVAILABLE otherwise; 403 PERMISSION_DENIED). GET 200 with '
    + 'ETag: { facility { id, name, reviewState }, version (0 with no profile), profile | null }. POST (not PUT: the API\'s '
    + 'CORS allows GET and POST) takes If-Match "<version>" and an Idempotency-Key, body FacilityProfile, every field '
    + 'required: 200 { facilityId, version, changedFields, replayed }. 412 VERSION_CONFLICT, 428 IF_MATCH_REQUIRED, 409 '
    + 'IDEMPOTENCY_KEY_REUSED or FACILITY_PROFILE_SEALED, 400 VALIDATION_FAILED or FACILITY_PROFILE_INVALID, 503 '
    + 'FACILITY_PROFILE_UNAVAILABLE.')),
  // SX-9 (hid-system staging-novu-ci-20261005): the working facility's members' names by membership, for "Accepted by
  // <name>" on Pharmacy (ORD-4). Any member active at the facility; no permission beyond membership.
  // Appointments' printable call list (APPT-1 route 11, 0156): Identity holds the contact key, so it reads the phone.
  { ...r('identity.appointmentCallList','identity','/api/v1/identity/appointment-call-list',G,false,
    one('GET','ehr.appointment.write'),
    `${APPT_1} ?day=YYYY-MM-DD[&clinicId][&clinicianMembershipId]: this facility's booked appointments that day, at most 500, `
    + '{ items: [{ appointmentId, startsAt, clinicName, clinicianMembershipId, fullName, healthIdLast4, phone (E.164 or '
    + 'null), phoneSource (facility_contact or null) }] }. No reason, visit type or date of birth.'),
  requiredQuery: { GET: ['day'] }, forbiddenQuery: APPT_NO_ID_QUERY },
  proposed(r('identity.facilityStaffNames','identity','/api/v1/identity/facility-staff-names',G,false,undefined,
    'hid-system SX-9 (staging-novu-ci-20261005). X-Facility-ID required (400 FACILITY_REQUIRED; 403 FACILITY_ACCESS_DENIED; '
    + '403 PATIENT_SCOPE_DENIED), read as healthcare-operations whatever X-Purpose-Of-Use says. Query membershipIds: up to 100 '
    + 'comma-separated UUIDs (400 VALIDATION_FAILED). 200 { facilityId, staff [{ membershipId, name (null for a deleted '
    + 'login: "Former staff member"), current }], complete }.')),
  // One-person lab (owner decision 33.3, hid-system 0111): the facility administrator's switch.
  proposed(r('identity.facilitySettings','identity','/api/v1/identity/facility-settings',G,false,one('GET','organization.manage'),
    `${FACILITY_SETTINGS_ROUTE} 200 { onePersonLab { enabled, changedAt, changedByName, reason } } (null until first `
    + 'changed). 403 PERMISSION_DENIED or FACILITY_SETTING_PERMISSION_DENIED; 503 FACILITY_SETTINGS_UNAVAILABLE.')),
  proposed(r('identity.facilityOnePersonLab','identity','/api/v1/identity/facility-settings/one-person-lab',P,false,
    one('POST','organization.manage'),
    `${FACILITY_SETTINGS_ROUTE} Body { enabled, reason (10 to 500 characters after trimming) }; 200 { enabled, changedAt, `
    + 'settingId }, audited identity.facility.one-person-lab.on or .off. 400 VALIDATION_FAILED, FACILITY_SETTING_REASON_INVALID, '
    + 'FACILITY_SETTING_INVALID; 403 PERMISSION_DENIED, FACILITY_SETTING_PERMISSION_DENIED; 409 FACILITY_SETTING_UNCHANGED; '
    + '503 FACILITY_SETTINGS_UNAVAILABLE.')),
  proposed(r('identity.staffInvitationCreate','identity','/api/v1/identity/staff-invitations',P,false,one('POST','workforce.manage'),
    `${STAFF_ROUTE} After support's review (409 FACILITY_REVIEW_PENDING before). Idempotency-Key (16 to 128, starting `
    + 'with a letter or digit) and body { name, email, role, licenceBody?, licenceNumber?, attested: true, '
    + 'currentPassword }: no licence for a receptionist. 201 { invitationId, version, expiresAt, deliveryOutcome, replayed: '
    + 'false }; a replay 200 with replayed: true. 403 STAFF_REAUTHENTICATION_FAILED or STAFF_RECENT_RECOVERY_HOLD; 409 '
    + 'and 429 limits. Never says whether the email has a Health ID account. ' + STAFF_INVITATIONS_CLOSED)),
  proposed(r('identity.staffInvitationResend','identity','/api/v1/identity/staff-invitations/:invitationId/resend',P,false,
    one('POST','workforce.manage'),
    `${STAFF_ROUTE} Body { expectedVersion }; 200 { version, expiresAt, deliveryOutcome }: a new link and code (the old `
    + `ones answer 410 STAFF_INVITATION_SUPERSEDED), 7 more days. 409 STAFF_INVITATION_RESEND_TOO_SOON (a minute), `
    + `_SEND_LIMIT (5 sends). ${STAFF_INVITATIONS_CLOSED}`)),
  proposed(r('identity.staffInvitationRevoke','identity','/api/v1/identity/staff-invitations/:invitationId/revoke',P,false,
    one('POST','workforce.manage'),
    `${STAFF_ROUTE} Body { expectedVersion }; 200 { version, revokedAt }. 409 STAFF_INVITATION_NOT_PENDING. Not closed `
    + 'by the invitations switch.')),
  proposed(r('identity.facilityStaffEnd','identity','/api/v1/identity/facility-staff/:membershipId/end',P,false,
    one('POST','workforce.manage'),
    `${STAFF_ROUTE} Body { expectedVersion, reason (8 to 500), currentPassword }; 200 { version, endedAt, grantsRevoked }: `
    + 'the member\'s facility roles and patients\' consents to them here end. Never the caller\'s own or an administrator\'s '
    + 'membership (409 FACILITY_STAFF_SELF, _ADMINISTRATOR). Not closed by the invitations switch.')),
  proposed(r('identity.facilityStaffRole','identity','/api/v1/identity/facility-staff/:membershipId/role',P,false,
    one('POST','workforce.manage'),
    `${STAFF_ROUTE} Body { expectedVersion, role, licenceBody?, licenceNumber?, attested: true, reason (8 to 500), `
    + 'currentPassword }; 200 { version, roleCode }. 409 FACILITY_STAFF_ROLE_UNCHANGED, _PLATFORM_ACCOUNT. '
    + STAFF_INVITATIONS_CLOSED)),
  // P4b: existing staff accept an invitation signed in on their own host (no X-Facility-ID, no permission, no audit row).
  proposed(r('identity.staffInvitationSignedInPreview','identity','/api/v1/identity/staff-invitations/signed-in/preview',P,false,
    undefined,
    `${STAFF_P4B_NOVU} A staff session, CSRF, and no X-Facility-ID. Body { invitationId, token } (the link) or { code } `
    + '(typed; the email is the session\'s). 200 { invitationId, facilityId, facilityName, roleCode, inviterName, expiresAt }. '
    + '409 STAFF_INVITATION_EMAIL_MISMATCH, _ALREADY_MEMBER, _ACCOUNT_UNAVAILABLE, and open\'s refusals. '
    + STAFF_INVITATIONS_CLOSED)),
  proposed(r('identity.staffInvitationSignedInAccept','identity','/api/v1/identity/staff-invitations/signed-in/accept',P,false,
    undefined,
    `${STAFF_P4B_NOVU} As the preview; 200 { accepted: true, facilityId, membershipId, facilityName, roleCode }. The `
    + `session lists the new facility from its next request. ${STAFF_INVITATIONS_CLOSED}`)),
  // P4c: the directory a clinician picks a laboratory or pharmacy at another facility from.
  { ...proposed(r('identity.orderDestinations','identity','/api/v1/identity/order-destinations',G,false,
    one('GET','ehr.order-route.send'),
    `${ORDER_ROUTES_P4C_NOVU} Staff session with X-Facility-ID (Identity reads it as direct-care). Query kind (laboratory `
    + 'or pharmacy) and query (3 to 80 characters of the facility or organization name). 200 { items [{ facilityId, '
    + 'facilityName, organizationName, registeredAddress (the CAC registered office) | null, newOnHealthId }] }: at most '
    + '10 reviewed or governed facilities listed for orders, never this one. 400 ORDER_DESTINATION_QUERY_INVALID, 429 '
    + `ORDER_DESTINATION_SEARCH_LIMITED (60 searches an hour per member). ${ORDER_ROUTES_PAUSED}`)),
  requiredQuery: { GET: ['kind', 'query'] } },
  proposed(r('enrollment.providerAvailability','enrollment','/api/v1/identity/provider-enrollments/availability',G,true,undefined,
    `${SELF_SIGN_UP_NOVU} Public, no session, never an error: 200 { open: true }, { open: false, reason: 'closed' } (switched `
    + 'off or not configured) or { open: false, reason: \'unavailable\' } (a fault: try again shortly, never shown as closed). '
    + 'Since P4c the open answer is { open: true, crossFacilityOrders } (whether orders between facilities are on).')),
  r('enrollment.providerStart','enrollment','/api/v1/identity/provider-enrollments',P,true,undefined,
    'Accountless; refused when signed in. Requires Origin and Turnstile action provider-enrollment (on Novu, '
    + 'app.* and staging.* only). Answers { accepted, challengeId, expiresInSeconds, resendAfterSeconds }; on Novu also '
    + 'codeSent: false when no code was sent, with challengeId and expiresInSeconds naming the code still in force (absent '
    + `when none can be entered) and resendAfterSeconds the real wait, up to about a day. ${SELF_SIGN_UP_CLOSED} `
    + `${COLLECTED_FIELDS} The body also takes administratorRole, administratorPhone and facilityProfile there, all `
    + 'or none (required after the follow-up release; the website always sends them); 400 FACILITY_PROFILE_INVALID, 503 COLLECTED_FIELDS_UNAVAILABLE.'),
  r('enrollment.providerVerify','enrollment','/api/v1/identity/provider-enrollments/verify',P,true,undefined,
    `Accountless; verifies the emailed code and sets the enrollment cookie. ${SELF_SIGN_UP_CLOSED}`),
  // P4 round 2 (R13): the applicant sees the organization a CAC number names before its account is made.
  proposed(r('enrollment.providerProfile','enrollment','/api/v1/identity/provider-enrollments/profile',G,true,undefined,
    `${SELF_SIGN_UP_NOVU} Accountless and refused when signed in; reads the enrollment cookie that verify sets, with no `
    + 'Origin (a same-origin GET), and changes nothing: 200 { organizationName (the verified legal name), registrationNumber '
    + '(the CAC number as entered), productCode, organizationType, administratorName, administratorEmail }, 401 '
    + `ORGANIZATION_COMPLETION_SESSION_INVALID without a live, ready session. ${SELF_SIGN_UP_CLOSED}`)),
  r('enrollment.providerActivate','enrollment','/api/v1/identity/provider-enrollments/activate',P,true,undefined,
    'Accountless; uses the enrollment cookie. On Novu it signs the administrator in: the session cookies and '
    + `{ activated, organizationId, facilityId, accountId, actor, expiresAt }. ${SELF_SIGN_UP_CLOSED} `
    + 'On hid-system main since #71 it returns an MFA status, not a session. On Novu since P4b the administrator '
    + 'holds org_admin_awaiting_review until support\'s review, and the actor\'s facility carries selfService '
    + "{ review: 'pending', organizationType }."),
  // P4 leftover 1 (P4b): "This isn't my organization" closes the applicant's own open sign-up.
  proposed(r('enrollment.providerWithdraw','enrollment','/api/v1/identity/provider-enrollments/withdraw',P,true,undefined,
    `${SELF_SIGN_UP_NOVU} Accountless and refused when signed in (409 PROVIDER_ENROLLMENT_REQUIRES_SIGN_OUT); Origin `
    + '(403 ORIGIN_DENIED) and the enrollment cookie that verify sets, no body. Closes that sign-up, ends its session '
    + 'and codes and frees its CAC number, with no 7-day refusal: 200 { withdrawn: true }, the cookie cleared; 401 '
    + `ORGANIZATION_COMPLETION_SESSION_INVALID without a live session. ${SELF_SIGN_UP_CLOSED}`)),
  // P4b: an invitee opens their invitation and, for a new or dormant account, sets a password (no session issued).
  proposed(r('enrollment.staffInvitationOpen','enrollment','/api/v1/identity/staff-invitations/open',P,true,undefined,
    `${STAFF_P4B_NOVU} Accountless and refused when signed in (409 STAFF_INVITATION_REQUIRES_SIGN_OUT); Origin and `
    + 'Turnstile action staff-invitation (app.* and staging.* only). Body { invitationId, token } (the link) or { email, '
    + 'code } (typed), with turnstileAction and turnstileToken. 200 { invitationId, facilityName, roleCode, inviterName, '
    + 'inviteeName, email, expiresAt, accountCase, linkRequired }, plus the hid_staff_invitation cookie for a new or '
    + 'dormant account opened by its link. 401 STAFF_INVITATION_CODE_INVALID, 429 STAFF_INVITATION_LOCKED or '
    + 'STAFF_INVITATION_RATE_LIMITED, 410 STAFF_INVITATION_SUPERSEDED, _EXPIRED or _WITHDRAWN, 409 '
    + `STAFF_INVITATION_ALREADY_ACCEPTED. ${STAFF_INVITATIONS_CLOSED}`)),
  proposed(r('enrollment.staffInvitationAccept','enrollment','/api/v1/identity/staff-invitations/accept',P,true,undefined,
    `${STAFF_P4B_NOVU} Accountless; Origin and the hid_staff_invitation cookie that open sets. Body { password } (12 to `
    + '256). 200 { accepted: true, facilityName, roleCode }: the cookie cleared and no session cookie; the person signs '
    + 'in on their role\'s host. 401 STAFF_INVITATION_SESSION_INVALID, 410 _EXPIRED or _WITHDRAWN, 409 _ACCOUNT_EXISTS, '
    + `_ACCOUNT_CHANGED, _PATIENT_ACCOUNT or _ACCOUNT_UNAVAILABLE. ${STAFF_INVITATIONS_CLOSED}`)),
  // Clinician self sign-up and its status page (hid-system ADR-066, branch
  // claude/clinician-self-signup at fa58e2b, re-checked at 9e981e4, and P3's
  // search limit at 1d6ff6f; not merged). Every route needs
  // Origin and no CSRF or session; after the email code the browser holds only
  // the httpOnly capability cookie hid_clinician_application (path
  // /api/v1/identity/clinician-applications). Nothing here issues a session.
  r('enrollment.clinicianAvailability','enrollment','/api/v1/identity/clinician-applications/availability',G,true,undefined,
    'No input; 200 { open: boolean }. Anything but { open: true } means not open.'),
  r('enrollment.clinicianEmailCode','enrollment','/api/v1/identity/clinician-applications/email-code',P,true,undefined,
    'Turnstile action clinician-application (main site only). The same 202 for every address. Refused while signed in.'),
  r('enrollment.clinicianEmailVerify','enrollment','/api/v1/identity/clinician-applications/email-code/verify',P,true,undefined,
    'Sets the draft capability cookie. 409 CLINICIAN_EMAIL_IN_USE only after a correct code.'),
  r('enrollment.clinicianFacilitySearch','enrollment','/api/v1/identity/clinician-applications/facility-search',P,true,undefined,
    'Draft or ready capability; at most 10 verified facilities. 30 searches per capability, then (since 7cd8038) '
    + '429 CLINICIAN_APPLICATION_SEARCH_LIMITED with no Retry-After: only a new capability searches again.'),
  r('enrollment.clinicianSubmit','enrollment','/api/v1/identity/clinician-applications',P,true,undefined,
    'Draft capability and Idempotency-Key. Creates the account and the application; no session, no role. '
    + 'Since 9e981e4 a draft takes at most five hashed submissions (then 401).'),
  r('enrollment.clinicianAuthenticatorEmailCode','enrollment','/api/v1/identity/clinician-applications/authenticator/email-code',P,true,undefined,
    'No body. Emails the enrolment proof code (0088).'),
  r('enrollment.clinicianAuthenticatorStart','enrollment','/api/v1/identity/clinician-applications/authenticator/start',P,true,undefined,
    'Takes the emailed code. The only response that contains the TOTP secret.'),
  r('enrollment.clinicianAuthenticatorActivate','enrollment','/api/v1/identity/clinician-applications/authenticator/activate',P,true,undefined,
    'Takes the first TOTP code. Returns the recovery codes once and the applications; no session.'),
  r('enrollment.clinicianAuthenticatorVerify','enrollment','/api/v1/identity/clinician-applications/authenticator/verify',P,true,undefined,
    'A TOTP code or one recovery code. Returns the applications; no session.'),
  r('enrollment.clinicianAuthenticatorChallenge','enrollment','/api/v1/identity/clinician-applications/authenticator/challenge',P,true,undefined,
    'Opens the authenticator step again after it expired.'),
  r('enrollment.clinicianStatusEmailCode','enrollment','/api/v1/identity/clinician-applications/status/email-code',P,true,undefined,
    'Turnstile action clinician-application-status (main site only). The same 202 for every address.'),
  r('enrollment.clinicianStatusEmailVerify','enrollment','/api/v1/identity/clinician-applications/status/email-code/verify',P,true,undefined,
    'Sets the account capability cookie; answers which authenticator step comes next.'),
  r('enrollment.clinicianCurrent','enrollment','/api/v1/identity/clinician-applications/current',G,true,undefined,
    'The applicant\'s applications, from the capability cookie.'),
  r('enrollment.clinicianWithdraw','enrollment','/api/v1/identity/clinician-applications/:applicationId/withdraw',P,true,undefined,
    'If-Match "<version>".'),
  r('enrollment.clinicianApply','enrollment','/api/v1/identity/clinician-applications/current/applications',P,true,undefined,
    'Ready capability and Idempotency-Key: apply to another facility.'),
  r('enrollment.clinicianSessionEnd','enrollment','/api/v1/identity/clinician-applications/session/end',P,true,undefined,
    'Always 204; ends the capability and clears its cookie.'),
  r('identity.organizationApply','enrollment','/api/v1/identity/organization-applications',P,true),
  r('identity.organizationCompletionStart','enrollment','/api/v1/identity/organization-applications/completion/start',P,true),
  r('identity.organizationCompletionVerify','enrollment','/api/v1/identity/organization-applications/completion/verify',P,true),
  r('identity.organizationCompletionProfile','enrollment','/api/v1/identity/organization-applications/completion/profile',GPA,true),
  r('identity.organizationVerifyCac','identity','/api/v1/identity/organizations/verification/cac/:organizationContext',P,false,one('POST','organization.manage')),

  r('access.patientRequests','access','/api/v1/identity/me/access-requests',G),
  r('access.staffRequests','access','/api/v1/identity/access-requests',GP,false,{GET:['identity.consent.write'],POST:['identity.consent.write']}),
  r('access.approve','access','/api/v1/identity/access-requests/:requestId/approve',P),
  r('access.deny','access','/api/v1/identity/access-requests/:requestId/deny',P),
  r('access.breakGlass','access','/api/v1/identity/break-glass',P,false,one('POST','identity.consent.write','identity.break-glass.write'),
    'On Novu since P4b, a facility that signed itself up may activate emergency access 5 times a day in its first 30 days '
    + 'after support\'s review: 429 EMERGENCY_PROBATION_LIMITED beyond that, until support ends the limits.'),
  r('access.verifyPin','access','/api/v1/identity/standard-access/pin',P,false,one('POST','identity.patient-access-pin.verify')),
  r('access.closeOwnGrant','access','/api/v1/identity/consent-grants/:grantId/close',P,false,one('POST','identity.consent.write')),
  r('access.revokeMyGrant','access','/api/v1/identity/me/consent-grants/:grantId/revoke',P),
  r('notifications.list','notifications','/api/v1/identity/me/notifications',G),
  r('notifications.read','notifications','/api/v1/identity/me/notifications/:notificationId/read',P),
  // hid-1.0 patient parity B2 (hid-system 0093 on staging-novu-ci-20261005): the bell's count; an Identity before it answers 404.
  proposed(r('notifications.unreadCount','notifications','/api/v1/identity/me/notifications/unread-count',G,false,undefined,
    `${PARITY_B2} Patient sessions only: 200 { unread }, the unread inbox items and unread imported hid-1.0 notifications. `
    + 'Read every minute while the portal is visible, without renewing the sign-in.')),
  // The patient's notifications carried over from hid-1.0 (hid-system 0062 on staging-novu-ci-20261005).
  proposed(r('notifications.imported','notifications','/api/v1/identity/me/imported-notifications',G,false,undefined,
    'Served by hid-system staging-novu-ci-20261005 (0062); not served by hid-system main. Optional limit (1 to 100) and offset; '
    + '200 [{ id, title, message, type, readAt, createdAt }]. Each list is audited, so it is read once per visit and never polled.')),
  proposed(r('notifications.importedRead','notifications','/api/v1/identity/me/imported-notifications/:notificationId/read',P,false,undefined,
    'Served by hid-system staging-novu-ci-20261005 (0062); not served by hid-system main. 200 { id, readAt }; audited.')),
  // Phone and computer notifications (B6, hid-system 0097 on staging-novu-ci-20261005): patient sessions only, CSRF on
  // PUT and POST. The endpoint, a bearer capability, goes in a body only and is never answered back.
  proposed(r('notifications.webPush','notifications','/api/v1/identity/me/web-push',G,false,undefined,
    `${WEB_PUSH_NOTE}. 200 { applicationServerKey, keyId, limit, subscriptions: [{ id, endpointDigest, pushService, `
    + 'thisSignIn, keyCurrent, createdAt, boundAt, lastDeliveredAt }] }; never an endpoint or key.')),
  proposed(r('notifications.webPushSubscription','notifications','/api/v1/identity/me/web-push/subscription',['PUT'],false,undefined,
    `${WEB_PUSH_NOTE}. Body { endpoint, expirationTime, keys: { p256dh, auth }, keyId } (about 2.3 KB at most); 200 { id, created, `
    + 'endpointDigest, pushService }; 409 WEB_PUSH_KEY_CHANGED when keyId is not the current key; 429 WEB_PUSH_RATE_LIMITED.')),
  proposed(r('notifications.webPushSubscriptionRemove','notifications','/api/v1/identity/me/web-push/subscription/remove',P,false,undefined,
    `${WEB_PUSH_NOTE}. Body { endpoint }; 200 { removed }; idempotent and never rate limited.`)),

  r('ehr.myRecords','ehr','/api/v1/ehr/me/records',G),
  // hid-1.0 patient parity B3 (hid-system 0094 on staging-novu-ci-20261005): the health information the patient enters,
  // kept apart from clinicians' records, and the clinician's read of it.
  // "My appointments" in the portal (APPT-1 route 12, 0156; read only, Q-APPT-4 A). Patient sessions only.
  r('ehr.myAppointments','ehr','/api/v1/ehr/me/appointments',G,false,undefined,
    `${APPT_1.replace(' X-Facility-ID, direct-care.', '')} Patient sessions only (403 PATIENT_SESSION_REQUIRED). `
    + '?when=upcoming|past[&limit=1..50][&cursor] answers { items: [{ appointmentId, facilityName, clinicName, '
    + 'departmentCode, clinicianName, startsAt, endsAt, lengthMinutes, visitType, reason, status }], nextCursor }.'),
  proposed(r('ehr.myHealthProfile','ehr','/api/v1/ehr/me/health-profile',['GET','PUT'],false,undefined,
    `${PARITY_B3} Patient sessions only, CSRF on PUT. 200 { bloodGroup, genotype, allergies, currentMedications, `
    + 'chronicConditions, medicalNotes, rowVersion, updatedAt }; PUT the six with expectedVersion answers the same, 409 '
    + 'VERSION_CONFLICT on a stale version. bloodGroup A+ A- B+ B- AB+ AB- O+ O- or null; genotype AA AS AC SS SC CC or null; '
    + 'each text null or at most 1000 characters, newlines the only control characters. The portal sends no body over 8,000 '
    + 'bytes (production\'s edge refuses one over 8 KB), which long texts of several bytes a character can reach.')),
  proposed(r('ehr.patientReportedHealthProfile','ehr','/api/v1/ehr/patients/:patientId/reported-health-profile',G,false,
    one('GET','ehr.note.read'),
    `${PARITY_B3} Staff sessions with X-Facility-ID and X-Purpose-Of-Use: direct-care, while access to the patient is granted, `
    + 'authorised and audited as the chart reads are (a view in the patient\'s access log). 200 { bloodGroup, genotype, '
    + 'allergies, currentMedications, chronicConditions, medicalNotes, updatedAt }, shown as reported by the patient.')),
  proposed(r('ehr.allergies','ehr','/api/v1/ehr/patients/:patientId/allergies',GP,false,
    {GET:['ehr.note.read'],POST:['ehr.note.write']},
    `${ALLERGIES_0117} GET { recorded: RecordedAllergy[] (each with recordedHere), patientReported: { allergies, updatedAt } }, `
    + 'in the EHR\'s order: active first, the most serious first (severe, not known, moderate, mild), then newest; at most 200. '
    + 'POST { substance, reaction?, severity } with Idempotency-Key, 201 the recorded allergy; "NKDA", "No known allergies", '
    + '"none" and the like are refused with 400 ALLERGY_NOT_A_SUBSTANCE (no errors member).')),
  proposed(r('ehr.allergyEnteredInError','ehr','/api/v1/ehr/patients/:patientId/allergies/:allergyId/entered-in-error',P,false,
    one('POST','ehr.note.write'),
    `${ALLERGIES_0117} { expectedRowVersion, reason } marks a recorded allergy entered in error; only at the facility that `
    + 'recorded it (409 ALLERGY_RECORDED_ELSEWHERE); 409 ALLERGY_ALREADY_ENTERED_IN_ERROR when it already is; 412 '
    + 'VERSION_CONFLICT. On either of the last two the chart reads the list again and says so: on the 409 that the allergy '
    + 'is already marked entered in error, on the 412 that it changed since it was shown.')),
  proposed(r('ehr.allergyCheck','ehr','/api/v1/ehr/patients/:patientId/allergy-check',P,false,one('POST','ehr.prescription.write'),
    `${ALLERGIES_0117} { medicationDisplay, medicationCode? } answers { matches, acknowledgementRequired, warningToken } `
    + '(warningToken: 64 lower-case hex, on every answer; kept only when acknowledgementRequired). A prescription create (a '
    + 'draft too), Activate or Resume (PATCH status active), a send to another facility (of a draft or an active '
    + 'prescription alike) and the hand-off of an active prescription to this facility\'s Pharmacy (ehr.prescriptionPharmacy) '
    + 'that match are refused with 409 ALLERGY_ACKNOWLEDGEMENT_REQUIRED (errors: one '
    + 'allergyAcknowledgement entry per match, then '
    + 'allergyAcknowledgement.warningToken with the current token) until the body carries allergyAcknowledgement { reason '
    + '(10-500, a word of three letters), warningToken }; a token that is not the current warning\'s gets the same 409. From '
    + 'hid-system#218 at 7fbb04aa the 409 also names each refused part in an allergyAcknowledgement.rejected entry, read by code '
    + '(never by its sentence or the detail): ALLERGY_ACKNOWLEDGEMENT_MISSING (none sent: the first warning), '
    + 'ALLERGY_ACKNOWLEDGEMENT_REASON_MISSING, ALLERGY_ACKNOWLEDGEMENT_REASON_INVALID, ALLERGY_WARNING_TOKEN_INVALID (not 64 '
    + 'lower-case hex) and ALLERGY_WARNING_TOKEN_STALE (another warning\'s: the warning changed); a reason and a token can be '
    + 'refused together. A reason or token that breaks those rules now gets this 409 with its code instead of a 400; a 400 is '
    + 'left for a body that is not well formed. An EHR before 7fbb04aa names no refused part. Sent only after a warning: a '
    + 'backend before 0117 refuses the property (400).')),
  r('ehr.myImportedHistory','ehr','/api/v1/ehr/me/imported-history',G,false,undefined,
    'Patient sessions only. 503 IMPORTED_HISTORY_DISABLED until hid-system turns the patient read on (ADR-067, 0099). '
    + 'Optional cursor. Not part of ehr.myRecords.'),
  r('ehr.importedHistory','ehr','/api/v1/ehr/patients/:patientId/imported-history',G,false,one('GET','ehr.imported-history.read'),
    'Direct care only (X-Purpose-Of-Use: direct-care, else 400 DIRECT_CARE_PURPOSE_REQUIRED) at the selected facility; '
    + '{ shared: false } with no record until the patient shares. 503 IMPORTED_HISTORY_DISABLED while off. Optional cursor.'),
  r('identity.importedHistorySharing','identity','/api/v1/identity/me/imported-history-sharing',GP,false,undefined,
    'Patient sessions only. GET { shared, updatedAt }; POST { shared } answers { shared, changed, updatedAt }. Turning sharing on '
    + 'needs a recent sign-in (403 PATIENT_RECENT_AUTH_REQUIRED) and no recovery in the last 24 hours (403 PATIENT_RECENT_RECOVERY_HOLD); '
    + '503 IMPORTED_HISTORY_SHARING_DISABLED while the switch is off.'),
  proposed(r('identity.sharedCard','identity','/api/v1/identity/shared-cards/:token',G,true,undefined,
    'PROPOSED by the patient-portal redesign (BACKEND-NEEDS.md §2); no backend serves it. Public: the link in the email a provider '
    + 'receives when a patient shares. Answers { card, sharedBy, recipientEmail, level, duration, expiresAt, records } while the share '
    + 'is active, 404 once it has ended or been revoked. Every read is audited to the patient\'s access log as the recipient.')),
  // A record the patient adds themselves ("Add a record", BACKEND-NEEDS.md §1): the entry is saved first, with no file bytes
  // in it, then each photo or file goes up under it as staff uploads do (an upload link, a PUT of the exact bytes to it, a
  // confirm). Until a backend serves them, and while they are off, each answers 404 NOT_FOUND (off looks the same as not
  // built), and the portal sends no file at all. The entries are listed in ehr.myRecords' own answer, under
  // `patientEntries`: there is no list route. Uploads have a switch of their own: the portal offers them only once that
  // answer carries `patientEntryFiles: true`. The portal says each refusal in its own fixed words, by status and code
  // alone, and never shows the server's.
  proposed(r('ehr.myPatientEntries','ehr','/api/v1/ehr/me/patient-entries',P,false,undefined,
    'PROPOSED by the patient-portal redesign (BACKEND-NEEDS.md §1); no backend serves it. Patient sessions only, no facility. POST '
    + '(Idempotency-Key, one per Save) { kind, title, facilityName, occurredOn, notes }, a JSON body of at most 8000 bytes with no file '
    + 'in it, answers 201 { entry }; the same key with the same body replays it. A record the patient adds themselves, kept apart from '
    + 'clinicians\' and shown as "added by you". Not read back here: ehr.myRecords lists the entries under patientEntries [{ id, source: '
    + '\'patient\', kind, title, facilityName, occurredOn, notes, createdAt, documents[] }], newest first, removed entries left out; that '
    + 'key, or a 201, says served and turns on text entries only. Until then the Save answers 404 NOT_FOUND and nothing is saved. While '
    + 'patient entries are off (before migration 0110) the records answer leaves out patientEntries and every patient-entry route answers '
    + 'exactly as if it were not built (404 NOT_FOUND): off must look the same as not built. Photos and files are a separate signal: the '
    + 'portal offers uploads only once the records answer carries patientEntryFiles: true (exactly true; anything else says nothing, and '
    + 'nothing turns it off for the page\'s life). Without it the drawer offers no picker and sends no upload request. While patient '
    + 'uploads are off (before NDPA sign-off) the records answer leaves out patientEntryFiles (or sends false) and the upload-intent and complete routes '
    + 'answer 404 NOT_FOUND. The backend must not send patientEntryFiles: true until uploads are cleared under the NDPA.')),
  proposed(r('ehr.myPatientEntryUploadIntent','ehr','/api/v1/ehr/me/patient-entries/:entryId/documents/upload-intents',P,false,undefined,
    'PROPOSED (BACKEND-NEEDS.md §1); no backend serves it. Patient sessions only. Idempotency-Key, one per file. Body { fileName, '
    + 'mediaType: application/pdf | image/jpeg | image/png, sizeBytes (1 to 10485760 bytes; at most 5 files per entry), sha256Hex }; the server '
    + 'sets the patient, classification and retention. 201 { document: { id, status: \'initiated\', scanStatus: \'pending\' }, upload: '
    + '{ method: \'PUT\', url, requiredHeaders, expiresInSeconds } }, the staff shape: the exact bytes are PUT to upload.url, no cookies. '
    + 'The same key before that document is confirmed answers 201 again for it, with a link still valid; once it is confirmed, 409 '
    + 'PATIENT_DOCUMENT_ALREADY_UPLOADED with { document: { id, status, scanStatus } }: the file is uploaded, and the portal sends no PUT '
    + 'and no confirm. At most 10 files per patient per Lagos calendar day (Africa/Lagos), across all their entries: each new key answered '
    + '201 counts once, confirmed or not, and a removed entry\'s files still count. A new key past them answers 429 '
    + 'PATIENT_DOCUMENT_DAILY_LIMIT and opens no document, with Retry-After (the seconds until the next Lagos midnight; the portal does not '
    + 'depend on it); a replayed key is never refused for it. The portal checks each file\'s first 8 bytes against its type before it is '
    + 'listed (JPEG FF D8 FF, PNG 89 50 4E 47 0D 0A 1A 0A, PDF %PDF-). A photo arrives without its metadata (EXIF and GPS, XMP, IPTC, '
    + 'C2PA, comments, text chunks), taken out in the browser without re-encoding; the server must not rely on that.')),
  proposed(r('ehr.myPatientEntryDocumentComplete','ehr','/api/v1/ehr/me/patient-entries/:entryId/documents/:documentId/complete',P,false,undefined,
    'PROPOSED (BACKEND-NEEDS.md §1); no backend serves it. Patient sessions only; only the account that asked for the link. No body. '
    + 'The server checks the stored object\'s size and SHA-256 against sizeBytes and sha256Hex, and its leading bytes against mediaType '
    + '(JPEG FF D8 FF, PNG 89 50 4E 47 0D 0A 1A 0A, PDF %PDF-), not the request\'s Content-Type: 200 { document: { id, status, '
    + 'scanStatus } }; 409 PATIENT_DOCUMENT_UPLOAD_INCOMPLETE for a missing object or a size or SHA-256 that does not match (the portal '
    + 'offers Try again); 409 PATIENT_DOCUMENT_TYPE_MISMATCH for leading bytes that are not mediaType\'s (the portal says the file isn\'t a '
    + 'JPEG, PNG or PDF, with no Try again).')),
  proposed(r('ehr.myPatientEntryWithdraw','ehr','/api/v1/ehr/me/patient-entries/:entryId/withdraw',P,false,undefined,
    'PROPOSED (BACKEND-NEEDS.md §1); no backend serves it. Patient sessions only. No body. 200 { entry: { id, status: \'withdrawn\', '
    + 'withdrawnAt } }, and a replay answers the same: the entry and its files are gone from the list, the patient chat and every staff '
    + 'read. Nothing is erased, so the portal says "Removed from your records", never "deleted". An id that is not one of the patient\'s '
    + 'entries answers 404 PATIENT_ENTRY_NOT_FOUND: the portal says the record has already been removed and reads the records again.')),
  proposed(r('ehr.myImportedAttachment','ehr','/api/v1/ehr/me/imported-attachments/:fileId/download',G,false,undefined,
    `${NOT_ON_MAIN} Offered only when ehr.myRecords carries importedRecords, which main's does not.`)),
  proposed(r('ehr.importedRecords','ehr','/api/v1/ehr/patients/:patientId/imported-records',G,false,one('GET','ehr.note.read'),
    `${NOT_ON_MAIN} The chart asks only when VITE_HID_IMPORTED_RECORDS_ENABLED is true. Main serves imported history at ehr.importedHistory instead.`)),
  proposed(r('ehr.importedAttachment','ehr','/api/v1/ehr/patients/:patientId/imported-attachments/:fileId/download',G,false,one('GET','ehr.note.read','ehr.document.read'),
    `${NOT_ON_MAIN} The chart asks only when VITE_HID_IMPORTED_RECORDS_ENABLED is true.`)),
  r('ehr.emergencyRecords','ehr','/api/v1/ehr/patients/:patientId/emergency-records',G,false,one('GET','ehr.encounter.read','ehr.note.read'),
    'From hid-system#218 at 7fbb04aa (0117) the answer also carries allergies { recorded, patientReported }: the active allergies '
    + 'recorded at every facility, most serious first, each { source, id, substance, reaction, severity, recordedHere, recordedOn }, '
    + 'and the patient\'s own words { source, allergies, updatedAt } (updatedAt: when the patient last changed any part of their '
    + 'health profile). Read only, under the same emergency purpose and break-glass check. The member absent (an EHR before '
    + '7fbb04aa) means the allergies can\'t be shown here, never "none".'),
  // Any one permission opens it, so none is listed here as required (this registry's permissions are all required).
  r('ehr.chartSummary','ehr','/api/v1/ehr/patients/:patientId/chart-summary',G,false,undefined,
    'EHR-C4 (hid-system 4c843270): open to a role holding any one of ehr.encounter.read, ehr.diagnosis.read, '
    + 'ehr.prescription.read, ehr.lab-request.read, ehr.vital.read or ehr.note.read; each section is then answered only '
    + 'with its own route\'s permission, and one not answered is listed in leftOut { section, reason, message }. The '
    + 'patient page asks under direct care; an EHR before EHR-C4 answers 404 and the page reads today\'s lists instead.'),
  r('ehr.encounters','ehr','/api/v1/ehr/patients/:patientId/encounters',GP,false,{GET:['ehr.encounter.read'],POST:['ehr.encounter.write']}),
  r('ehr.encounter','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId',GPA,false,{GET:['ehr.encounter.read'],PATCH:['ehr.encounter.write']}),
  // The part write permissions (ehr.note.write, ehr.diagnosis.write) are needed only for the parts sent.
  proposed(r('ehr.consultations','ehr','/api/v1/ehr/patients/:patientId/consultations',P,false,one('POST','ehr.encounter.write'),
    'EHR-C5 (hid-system 4c843270): direct-care, with an Idempotency-Key of 16 to 128 URL-safe characters. Body { visit, '
    + 'note?, vitals?, diagnoses? (at most 20) }, each part the body of its own route; all saved in one transaction or none. '
    + 'Always on the open visit today (EHR-C1). 201 { encounter (with reusedOpenVisit), note, vitals, diagnoses }. A backend '
    + 'before it answers 404, and New consultation then saves with the separate routes.')),
  // The waiting list (hid-system 0135, EHR-C7, Release A): live on the deployed line, so recorded as served.
  r('ehr.visitQueue','ehr','/api/v1/ehr/visit-queue',G,false,one('GET','ehr.encounter.read','ehr.encounter.write'),
    `${WAITING_LIST} X-Facility-ID, direct-care. Query includeClosedToday=true also lists rows closed today (its only query). `
    + '200 { items: card[], hasMore, limit: 200 }, most urgent first. No Health ID: a card has healthIdLast4 only.'),
  r('ehr.visitQueueCheckIn','ehr','/api/v1/ehr/visit-queue/check-in',P,false,one('POST','ehr.encounter.read','ehr.encounter.write'),
    `${WAITING_LIST} X-Facility-ID, direct-care. Body exactly one of matchRef (this member's own patient search, 10 minutes) or `
    + 'patientId (a patient already this facility\'s own). 200 { outcome: checked_in | already_on_list, entry: card }; 403 '
    + 'CHECK_IN_NEEDS_SEARCH for every refused patient.'),
  r('ehr.visitQueueEntry','ehr','/api/v1/ehr/visit-queue/:entryId',['PATCH'],false,
    one('PATCH','ehr.encounter.read','ehr.encounter.write'),
    `${WAITING_LIST} X-Facility-ID, direct-care. Body { expectedRowVersion, stage?, triageLevel? (null clears), `
    + 'assignedMembershipId? (null clears) }. 200 the card; 409 VISIT_QUEUE_ENTRY_CHANGED or VISIT_QUEUE_ENTRY_CLOSED.'),
  // The emergency department board (hid-system ED-1, migrations 0163 and 0164, backend release I; live, and switched off).
  // An ED patient is a waiting-list row plus an ED record. Every route answers 503 ED_BOARD_NOT_AVAILABLE while
  // ED_BOARD_ENABLED is off, and an ehr-api before it answers 404: the page then says "The emergency board is not
  // available yet."
  r('ehr.edBoard','ehr','/api/v1/ehr/ed-board',G,false,ed('GET','ehr.ed.read'),
    `${ED_1} Query includeClosedToday=true also lists the records that left the department today, Lagos day, whenever they arrived (its only query). 200 { items: `
    + 'card[], counts: { waiting, beingSeen, disposition }, hasMore, limit: 200 }, by column, then triage level, then '
    + 'arrival. A card has healthIdLast4 only; presentingComplaint is null with complaintHidden for the front desk.'),
  r('ehr.edAttendances','ehr','/api/v1/ehr/ed-attendances',P,false,ed('POST','ehr.ed.arrive'),
    `${ED_1} Body exactly one of matchRef (this member's direct-care search, 10 minutes; or, sent as emergency, an `
    + 'emergency search while holding an active break-glass grant here) or patientId (this facility\'s own, every unknown '
    + 'record made here), arrivalMode, arrivedAt?, triageLevel? and presentingComplaint? (ehr.ed.triage). 201 { outcome: '
    + 'arrived | moved_from_waiting_list | already_on_board, attendance, replayed }; 403 ED_ARRIVAL_NEEDS_SEARCH.'),
  r('ehr.edAttendance','ehr','/api/v1/ehr/ed-attendances/:attendanceId',G,false,ed('GET','ehr.ed.read'),
    `${ED_1} 200 { attendance: card, history: [{ kind, at, byMembershipId, fromStage, toStage, triageLevel, outcome, reason, `
    + 'complaintChanged }] }; 404 ED_ATTENDANCE_NOT_FOUND (also another facility\'s record).'),
  r('ehr.edAttendanceTriage','ehr','/api/v1/ehr/ed-attendances/:attendanceId/triage',P,false,ed('POST','ehr.ed.triage'),
    `${ED_1} Body { expectedRowVersion, triageLevel (1-5), presentingComplaint? (null clears) }. 200 { attendance, `
    + 'replayed }; 409 ED_ATTENDANCE_DECIDED; 412 ED_VERSION_CONFLICT.'),
  r('ehr.edAttendanceMove','ehr','/api/v1/ehr/ed-attendances/:attendanceId/move',P,false,ed('POST','ehr.ed.triage'),
    `${ED_1} Body { expectedRowVersion, stage? (waiting|triage|ready|with_clinician), assignedMembershipId? (null clears) }, `
    + 'at least one (400 ED_NOTHING_TO_CHANGE).'),
  r('ehr.edAttendanceVisit','ehr','/api/v1/ehr/ed-attendances/:attendanceId/visit',P,false,ed('POST','ehr.ed.triage'),
    `${ED_1} Body { expectedRowVersion, encounterId } (EHR-C1's emergency visit); 400 ED_VISIT_INVALID for every reason.`),
  r('ehr.edAttendanceDisposition','ehr','/api/v1/ehr/ed-attendances/:attendanceId/disposition',P,false,
    ed('POST','ehr.ed.disposition'),
    `${ED_1} Body { expectedRowVersion, outcome, admitToDepartmentCode? and admittingMembershipId? (admit_requested), `
    + 'referredToFacilityName? (referred_out), reason? (8-500, to change a decision) }.'),
  r('ehr.edAttendanceLeave','ehr','/api/v1/ehr/ed-attendances/:attendanceId/leave',P,false,ed('POST','ehr.ed.triage'),
    `${ED_1} Body { expectedRowVersion }: "Left the department", only once decided (409 ED_ATTENDANCE_NOT_DECIDED).`),
  r('ehr.edAttendanceCancel','ehr','/api/v1/ehr/ed-attendances/:attendanceId/cancel',P,false,ed('POST','ehr.ed.arrive'),
    `${ED_1} Body { expectedRowVersion, reason (8-500) }: an arrival made in error, while open with no visit or decision `
    + '(409 ED_CANCEL_NOT_ALLOWED). The record is kept.'),
  // Appointments, with check-in to the waiting list (hid-system APPT-1, migrations 0155 and 0156, backend release H; live).
  // Every route answers 503 APPOINTMENTS_NOT_AVAILABLE while the service flag APPOINTMENTS_ENABLED is off, and an ehr-api
  // before it answers 404: the pages then say "not available yet".
  { ...r('ehr.appointments','ehr','/api/v1/ehr/appointments',GP,false,
    { GET: ['ehr.appointment.read'], POST: ['ehr.appointment.write'] },
    `${APPT_1} GET ?day=YYYY-MM-DD (a Lagos day) [&clinicId][&clinicianMembershipId][&status=booked,checked_in,cancelled,`
    + 'no_show][&limit=1..200][&cursor] answers { items: card[], nextCursor }. POST books: { matchRef | patientId (exactly '
    + 'one), departmentCode, clinicId?, clinicianMembershipId?, startsAt, lengthMinutes?, visitType, reason? } with an '
    + 'Idempotency-Key; 201 { appointment, replayed }.'), requiredQuery: { GET: ['day'] }, forbiddenQuery: APPT_NO_ID_QUERY },
  r('ehr.appointmentBookableStaff','ehr','/api/v1/ehr/appointments/bookable-staff',G,false,one('GET','ehr.appointment.read'),
    `${APPT_1} 200 { items: [{ membershipId }] }: the nurses, clinicians and doctors here who can be booked (names from SX-9).`),
  r('ehr.appointment','ehr','/api/v1/ehr/appointments/:appointmentId',G,false,one('GET','ehr.appointment.read'),
    `${APPT_1} 200 { appointment, history }; 404 APPOINTMENT_NOT_FOUND (also another facility's).`),
  r('ehr.appointmentReschedule','ehr','/api/v1/ehr/appointments/:appointmentId/reschedule',P,false,
    one('POST','ehr.appointment.write'),
    `${APPT_1} Body { expectedRowVersion, startsAt, lengthMinutes?, clinicianMembershipId? (null removes), reason (8-500) }.`),
  r('ehr.appointmentCancel','ehr','/api/v1/ehr/appointments/:appointmentId/cancel',P,false,
    one('POST','ehr.appointment.write'), `${APPT_1} Body { expectedRowVersion, reason (8-500) }. Cancelled is final.`),
  r('ehr.appointmentNoShow','ehr','/api/v1/ehr/appointments/:appointmentId/no-show',P,false,
    one('POST','ehr.appointment.write'), `${APPT_1} Body { expectedRowVersion }, only after the start time.`),
  r('ehr.appointmentCheckIn','ehr','/api/v1/ehr/appointments/:appointmentId/check-in',P,false,
    one('POST','ehr.appointment.write','ehr.encounter.read','ehr.encounter.write'),
    `${APPT_1} Body { expectedRowVersion, identityConfirmed: true, matchRef? }. The appointment is a check-in-only basis on `
    + 'its own Lagos day at the facility that booked it (Q-APPT-6 A); with a matchRef it goes through 0135. 200 { outcome: '
    + 'checked_in | already_on_list, appointment, entry (the waiting-list card), replayed }; 403 '
    + 'APPOINTMENT_CHECK_IN_NEEDS_SEARCH.'),
  r('ehr.patientAppointments','ehr','/api/v1/ehr/patients/:patientId/appointments',G,false,one('GET','ehr.appointment.read'),
    `${APPT_1} 200 { items: card[] }: this facility's appointments for one patient, upcoming and the last 90 days.`),
  // Read with ehr.appointment.read or organization.manage (either one; the registry lists required codes only).
  r('ehr.appointmentClinics','ehr','/api/v1/ehr/appointment-clinics',GP,false,one('POST','organization.manage'),
    `${APPT_1} GET [?includeInactive=true] { items: [{ clinicId, name, departmentCode, defaultLengthMinutes, active, `
    + 'rowVersion }] } for ehr.appointment.read or organization.manage. POST { name (2-80), departmentCode, '
    + 'defaultLengthMinutes? } with an Idempotency-Key; 201 { clinic, replayed }; 409 APPOINTMENT_CLINIC_NAME_TAKEN.'),
  r('ehr.appointmentClinic','ehr','/api/v1/ehr/appointment-clinics/:clinicId',['PATCH'],false,
    one('PATCH','organization.manage'),
    `${APPT_1} Body { expectedRowVersion, name?, defaultLengthMinutes? (null: the facility's), active? }. A clinic is never `
    + 'deleted.'),
  r('ehr.appointmentSettings','ehr','/api/v1/ehr/appointment-settings',GPA,false,one('PATCH','organization.manage'),
    `${APPT_1} GET { defaultLengthMinutes, rowVersion }. PATCH (the contract's PUT: ehr-api's CORS allows GET, POST and `
    + 'PATCH) { expectedRowVersion, defaultLengthMinutes } with an Idempotency-Key.'),
  // "Ordered by me" (hid-system 0143, MY-1; Release B, live with Release C at d519e5d1). Either read permission opens it,
  // so none is listed here as required (this registry's permissions are all required).
  r('ehr.myOrders','ehr','/api/v1/ehr/my-orders',G,false,undefined,
    'MY-1 (hid-system 0143): the signed-in member\'s own lab requests (ehr.lab-request.read) and prescriptions '
    + '(ehr.prescription.read) at the working facility; kind=all lists only the kinds the member holds, and neither, or a '
    + 'kind without its permission, is 403 PERMISSION_DENIED. X-Facility-ID, direct-care only (400 PURPOSE_OF_USE_REQUIRED '
    + 'otherwise). Query, each optional: kind all|lab|prescription, state open|all, since YYYY-MM-DD (at most 2 years '
    + 'back: 400 MY_ORDERS_SINCE_TOO_OLD), limit 1-50, cursor (400 INVALID_CURSOR). No patient in the path or query. 200 '
    + '{ items: { kind, orderId, encounterId, patient { patientId, fullName, sex, dateOfBirth, healthIdLast4 }, display, '
    + 'status, priority, createdAt, updatedAt, ownProgress, orderRoute? }[], hiddenCount, hiddenCountComplete, since, '
    + 'nextCursor }; a page may hold fewer rows than limit while nextCursor is set. 503 MY_ORDERS_UNAVAILABLE.'),
  r('ehr.vitals','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/vitals',GP,false,{GET:['ehr.vital.read'],POST:['ehr.vital.write']},
    'Novu (EHR-C8b, hid-system 0142, Release B): each reading has status recorded | entered_in_error and statusChangedAt. '
    + 'The list leaves readings entered in error out unless the query includeEnteredInError=true (only true or false, '
    + 'else 400 VALIDATION_FAILED); a cursor is valid only for the choice it was issued with.'),
  r('ehr.vital','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/vitals/:vitalId',GPA,false,{GET:['ehr.vital.read'],PATCH:['ehr.vital.write']},
    'PATCH is EHR-C8b (Novu, hid-system 0142, Release B): direct-care, no Idempotency-Key. Body exactly { expectedRowVersion, '
    + 'status: entered_in_error, changeReason (3 to 500 characters) }; it cannot be undone. 200 the reading. 400 '
    + 'CHANGE_REASON_REQUIRED or VALIDATION_FAILED; 403 CONSENT_REQUIRED; 404 VITAL_NOT_FOUND; 409 '
    + 'VITAL_ALREADY_ENTERED_IN_ERROR (before the version check); 412 VERSION_CONFLICT; 503 VITALS_STATUS_UNAVAILABLE.'),
  r('ehr.vitalCorrections','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/vitals/:vitalId/corrections',GP,false,{GET:['ehr.vital.read'],POST:['ehr.vital.write']}),
  r('ehr.notes','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/clinical-notes',GP,false,{GET:['ehr.note.read'],POST:['ehr.note.write']}),
  r('ehr.note','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/clinical-notes/:noteId',GPA,false,{GET:['ehr.note.read'],PATCH:['ehr.note.write']}),
  r('ehr.noteRevisions','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/clinical-notes/:noteId/revisions',GP,false,{GET:['ehr.note.read'],POST:['ehr.note.write']}),
  r('ehr.diagnoses','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/diagnoses',GP,false,{GET:['ehr.diagnosis.read'],POST:['ehr.diagnosis.write']}),
  r('ehr.diagnosis','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/diagnoses/:diagnosisId',GPA,false,{GET:['ehr.diagnosis.read'],PATCH:['ehr.diagnosis.write']}),
  r('ehr.prescriptions','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/prescriptions',GP,false,{GET:['ehr.prescription.read'],POST:['ehr.prescription.write']},
    `${ORDER_LISTS_P4C} ${PRESCRIPTION_ALLERGY_ACKNOWLEDGEMENTS}`),
  r('ehr.prescription','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/prescriptions/:prescriptionId',GPA,false,{GET:['ehr.prescription.read'],PATCH:['ehr.prescription.write']},
    PRESCRIPTION_ALLERGY_ACKNOWLEDGEMENTS),
  r('ehr.prescriptionPharmacy','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/prescriptions/:prescriptionId/pharmacy-work-item',P,false,one('POST','pharmacy.work-item.accept'),
    'On Novu since P4c, 409 PRESCRIPTION_ROUTED while the prescription is sent to (or was accepted by) a pharmacy at another facility. '
    + "From hid-system 0100 (#139), Pharmacy's own check of the prescription, passed on by the EHR: 404 PRESCRIPTION_SOURCE_NOT_FOUND, "
    + '409 PRESCRIPTION_SOURCE_NOT_ACTIVE or PRESCRIPTION_SOURCE_VERSION_MISMATCH, 422 PRESCRIPTION_SOURCE_MISMATCH. '
    + 'From hid-system#218 (0117) the hand-off is checked against the patient\'s allergies as Activate, Resume and a send '
    + 'are: a match is refused with 409 ALLERGY_ACKNOWLEDGEMENT_REQUIRED (the same errors: one allergyAcknowledgement entry '
    + 'per match, allergyAcknowledgement.warningToken with the current token, and allergyAcknowledgement.rejected entries '
    + 'read by code) until the body carries the optional allergyAcknowledgement { reason, warningToken }. It is sent only '
    + 'after a warning, and again under the same Idempotency-Key (nothing is written on the 409); the reason is stored '
    + 'with the prescription as stage handoff.'),
  // "Send to pharmacy" for the prescriber (hid-system 0133, ehr-api at 06f98040): no Idempotency-Key.
  proposed(r('ehr.prescriptionOwnPharmacySend','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/prescriptions/:prescriptionId/own-pharmacy-send',P,false,
    one('POST','ehr.prescription.write'),
    'Novu: hid-system 0133 (ehr-api 06f98040); not served by hid-system main. X-Facility-ID and X-Purpose-Of-Use: direct-care. '
    + 'No Idempotency-Key: sending twice sends once (one own pharmacy item per prescription). Body { expectedRowVersion, '
    + 'allergyAcknowledgement? { reason, warningToken } } (the acknowledgement only after the 409 ALLERGY_ACKNOWLEDGEMENT_REQUIRED '
    + 'warning, as on ehr.prescriptionPharmacy, stored as stage handoff); 200 { pharmacyHandoff { status, reason?, message } }. '
    + 'Refusals: 412 PRESCRIPTION_VERSION_CONFLICT, 409 PRESCRIPTION_NOT_ELIGIBLE, PRESCRIPTION_ROUTED or VISIT_ENTERED_IN_ERROR, '
    + '403 CONSENT_REQUIRED, 404 CLINICAL_RESOURCE_NOT_FOUND or PRESCRIPTION_NOT_FOUND, and 503 OWN_PHARMACY_SEND_UNAVAILABLE '
    + 'on a database without 0133.')),
  r('ehr.labRequests','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/lab-requests',GP,false,{GET:['ehr.lab-request.read'],POST:['ehr.lab-request.write']},
    ORDER_LISTS_P4C),
  r('ehr.labRequest','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/lab-requests/:requestId',GPA,false,{GET:['ehr.lab-request.read'],PATCH:['ehr.lab-request.write']},
    'On Novu since P4c a PATCH answers orderRoute (as the change left it), and a request sent to another facility is never '
    + "handed to this facility's Lab: labHandoff { state: 'not_sent', code: 'ORDER_ROUTED' }."),
  // hid-system #56: sends (or sends again) a saved active lab request to Lab.
  r('ehr.labRequestLabWorkItem','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/lab-requests/:requestId/lab-work-item',P,false,one('POST','ehr.lab-request.write','lab.work-item.accept'),
    'On Novu since P4c, 409 LAB_REQUEST_ROUTED while the request is sent to (or was accepted by) a laboratory at another facility.'),
  // P4c: send an order to another facility's laboratory or pharmacy, list its routes, and withdraw one before acceptance.
  proposed(r('ehr.labRequestOrderRoutes','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/lab-requests/:requestId/order-routes',GP,false,
    {GET:['ehr.lab-request.read'],POST:['ehr.lab-request.write','ehr.order-route.send']},
    `${ORDER_ROUTE_STAFF} ${ORDER_ROUTE_SEND} ${ORDER_ROUTES_WRONG_PATIENT}`)),
  proposed(r('ehr.labRequestOrderRouteWithdraw','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/lab-requests/:requestId/order-routes/:routeId/withdraw',P,false,
    one('POST','ehr.order-route.send'), `${ORDER_ROUTE_STAFF} ${ORDER_ROUTE_WITHDRAW}`)),
  proposed(r('ehr.prescriptionOrderRoutes','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/prescriptions/:prescriptionId/order-routes',GP,false,
    {GET:['ehr.prescription.read'],POST:['ehr.prescription.write','ehr.order-route.send']},
    `${ORDER_ROUTE_STAFF} ${ORDER_ROUTE_SEND} ${ORDER_ROUTES_WRONG_PATIENT}`)),
  proposed(r('ehr.prescriptionOrderRouteWithdraw','ehr','/api/v1/ehr/patients/:patientId/encounters/:encounterId/prescriptions/:prescriptionId/order-routes/:routeId/withdraw',P,false,
    one('POST','ehr.order-route.send'), `${ORDER_ROUTE_STAFF} ${ORDER_ROUTE_WITHDRAW}`)),
  { ...proposed(r('ehr.orderRouteAttestation','ehr','/api/v1/ehr/order-route-attestation',G,false,one('GET','ehr.order-route.send'),
    `${ORDER_ROUTE_STAFF} Query kind (lab_request or prescription); also needs the kind's write permission. 200 { kind, `
    + 'version, text }: the newest attestation text, with {patient}, {orderingFacility} and {receivingFacility} for the page '
    + `to fill. 400 ORDER_ROUTE_INVALID. ${ORDER_ROUTES_PAUSED}`)),
  requiredQuery: { GET: ['kind'] } },
  // Item 3 (D10): the ordering facility's Overview card, orders sent from it that the receiver ended as accepted for the wrong person.
  proposed(r('ehr.orderRoutesWrongPatient','ehr','/api/v1/ehr/order-routes/wrong-patient',G,false,one('GET','ehr.order-route.send'),
    `${WRONG_PATIENT_NOVU} Staff session with X-Facility-ID and X-Purpose-Of-Use: direct-care (any other purpose 403 `
    + 'PERMISSION_DENIED), bound to the live membership like the order-route reads, and audited. Orders sent from this '
    + 'facility that ended wrong_patient in the last 30 days: 200 { windowDays: 30, items [{ routeId, reference, kind, '
    + 'receivingFacility { id, name }, patient { name }, endedAt, resultsWithdrawn, dispensingReversed, link { patientId, '
    + 'encounterId, kind, orderId } }] (at most 50, newest first: only the orders this member sent, whether or not they may '
    + 'still open the patient\'s record), others { count, references } (every such order a colleague sent: its reference only, at '
    + 'most 100, never a patient\'s name) }; the empty answer for a facility with none. 403 PERMISSION_DENIED; 503 '
    + 'ORDER_ROUTE_UNAVAILABLE. With the late correction (D17, hid-system 0090) the list covers reports of the last 30 days '
    + 'whatever the order\'s ending, items also carry reportedAt, late and endedKindBefore (a late report on an order that '
    + 'had ended another way keeps that ending in endedAt), and the answer lateCorrection: true; an earlier backend sends '
    + 'none of these.')),
  // P4c: the patient's orders sent to other facilities, and Stop before acceptance (the patient's only action).
  proposed(r('ehr.myOrderRoutes','ehr','/api/v1/ehr/me/order-routes',G,false,undefined,
    `${ORDER_ROUTES_P4C_NOVU} Patient sessions only. 200 { items: PatientOrderRoute[] }, newest first, at most 100: each with `
    + 'orderingFacilityName, receivingFacilityName, receivingRegisteredAddress, content (every field sent), '
    + 'attestationTextVersion, attestationText, attestedByName, actions (withdraw while it waits for acceptance) and '
    + 'enteredInError: when the order was marked entered in error, content holds only its reference, the attestation '
    + 'text and attesting clinician are null and actions is empty. With the wrong-patient report (item 3, hid-system '
    + '0088) endedKind may be wrong_patient: the content stays in full and actions is empty; the patient\'s inbox gets '
    + 'ORDER_ROUTE_WRONG_PATIENT (metadata routeId, kind, orderingFacilityName, receivingFacilityName). With the late '
    + 'correction (D17, hid-system 0090) each item also carries wrongPatient { reportedAt, late } | null and '
    + 'correctableUntil (a time while the receiving facility may still correct it, else null), and a late report on an '
    + 'order that had ended another way sends ORDER_ROUTE_WRONG_PATIENT_CORRECTED (the same metadata); an earlier backend '
    + 'sends neither field. With "We can\'t complete this order" (D18, hid-system 0091) endedKind may be receiving_unable '
    + '(cancelled; the reason is not sent to the patient, D18-4), and the patient\'s inbox gets ORDER_ROUTE_NOT_COMPLETED '
    + '(the same metadata).')),
  proposed(r('ehr.myOrderRouteWithdraw','ehr','/api/v1/ehr/me/order-routes/:routeId/withdraw',P,false,undefined,
    `${ORDER_ROUTES_P4C_NOVU} Patient sessions only; Stop. Body { expectedVersion }; 200 { route: PatientOrderRoute }. 404 `
    + 'ORDER_ROUTE_NOT_FOUND, 409 ORDER_ROUTE_NOT_PENDING (accepted or ended), 412 VERSION_CONFLICT.')),
  r('files.list','files','/api/v1/ehr/documents',G,false,one('GET','ehr.document.read'),
    'ehr.document.read or ehr.document.read-own (hid-system 0136: the front desk; the list then holds only the documents this '
    + 'login uploaded here). Item status initiated until completed; since hid-system 0110 source_deleted once Migrate\'s source page was deleted '
    + 'after 7 days (no download is offered); since hid-system#226 source_deleting while that deletion is under way, '
    + 'treated the same. An earlier backend sends neither.'),
  r('files.uploadIntent','files','/api/v1/ehr/documents/upload-intents',P,false,one('POST','ehr.document.write')),
  r('files.complete','files','/api/v1/ehr/documents/:documentId/complete',P,false,one('POST','ehr.document.write')),
  r('files.download','files','/api/v1/ehr/documents/:documentId/download',G,false,one('GET','ehr.document.read'),
    'ehr.document.read or ehr.document.read-own (hid-system 0136; another login\'s upload then answers 404 "Document not found"). 200 { url, expiresInSeconds }. Since hid-system 0110, 410 DOCUMENT_SOURCE_DELETED ("Source page deleted after 7 days") '
    + 'for a document whose source page was deleted; staffApi.documentDownload answers it as its own outcome, not an error.'),
  // Point of care (docs/POINT_OF_CARE_SPEC.md §4): photos of outside prescriptions and lab request forms (photoFileId), and
  // price-list pictures (imageFileId). Proposed; 404 until served.
  // Any one of pharmacy.walk-in.create, lab.walk-in.create or billing.catalogue.manage (permissions here are all-required).
  proposed(r('files.orderPhotos','files','/api/v1/files/order-photos',P,false,undefined,
    `${POINT_OF_CARE} Multipart, one image (field "file"), max 10 MB; answers { fileId }. Needs pharmacy.walk-in.create, `
    + 'lab.walk-in.create or billing.catalogue.manage.')),

  r('lab.workItems','lab','/api/v1/lab/work-items',G,false,one('GET','lab.work-item.read'),WORK_LISTS_P4C),
  r('lab.workItem','lab','/api/v1/lab/work-items/:workItemId',G,false,one('GET','lab.work-item.read')),
  // Point of care (docs/POINT_OF_CARE_SPEC.md): walk-in requests and results sent to outside doctors. Proposed; 404 until served.
  proposed(r('lab.walkInRequests','lab','/api/v1/lab/walk-in-requests',P,false,one('POST','lab.walk-in.create'),POINT_OF_CARE)),
  proposed(r('lab.resultShares','lab','/api/v1/lab/accessions/:accessionId/result-shares',P,false,one('POST','lab.result.share'),
    `${POINT_OF_CARE} Body { email }; answers { shareId, sentTo, expiresAt }.`)),
  r('lab.imports','lab','/api/v1/lab/imports',P,false,one('POST','lab.import.write')),
  r('lab.import','lab','/api/v1/lab/imports/:importId',G,false,one('GET','lab.import.read')),
  // A patient's imported Lab evidence (hid-system Session B, branch claude/ecstatic-ramanujan-q4i1eo-lab-patient-imports;
  // not on staging-novu-ci-20261005 yet). Migrate's "From paper records" hides it while it answers 404.
  { ...proposed(r('lab.patientImports','lab','/api/v1/lab/imports',G,false,one('GET','lab.import.read'),PAPER_RECORD_LISTS
    + ' Query patientId (Identity UUID), cursor (the last import id), limit 1-50 (20 by default). 200 { records, nextCursor }, '
    + 'newest received first, each as GET /api/v1/lab/imports/:importId with its observations; 403 LAB_IMPORT_ACCESS_DENIED.')),
  requiredQuery: { GET: ['patientId'] } },
  r('lab.createAccession','lab','/api/v1/lab/work-items/:workItemId/accession',P,false,one('POST','lab.accession.create')),
  r('lab.accession','lab','/api/v1/lab/accessions/:accessionId',G,false,one('GET','lab.accession.read')),
  r('lab.specimens','lab','/api/v1/lab/accessions/:accessionId/specimens',G,false,one('GET','lab.accession.read')),
  r('lab.collect','lab','/api/v1/lab/accessions/:accessionId/specimens/:specimenId/collect',P,false,one('POST','lab.specimen.collect')),
  r('lab.receive','lab','/api/v1/lab/accessions/:accessionId/specimens/:specimenId/receive',P,false,one('POST','lab.specimen.receive')),
  r('lab.reject','lab','/api/v1/lab/accessions/:accessionId/specimens/:specimenId/reject',P,false,one('POST','lab.specimen.reject')),
  r('lab.executions','lab','/api/v1/lab/specimens/:specimenId/executions',GP,false,{GET:['lab.execution.read'],POST:['lab.execution.start']}),
  r('lab.execution','lab','/api/v1/lab/executions/:executionId',G,false,one('GET','lab.execution.read')),
  r('lab.completeExecution','lab','/api/v1/lab/executions/:executionId/complete',P,false,one('POST','lab.execution.complete')),
  r('lab.results','lab','/api/v1/lab/executions/:executionId/results',P,false,one('POST','lab.result.enter')),
  r('lab.correctResult','lab','/api/v1/lab/executions/:executionId/results/:resultId/corrections',P,false,one('POST','lab.result.correct')),
  r('lab.verifyResult','lab','/api/v1/lab/results/:resultId/verify',P,false,one('POST','lab.result.verify'),
    'Body { expectedResultVersion, occurredAt, reason }. From hid-system 0111 (One-person lab, not on main yet) also '
    + 'selfCheck?: true, sent only when the result read says onePersonLab: true (an older image refuses the field); 409 '
    + 'LAB_RESULT_SECOND_CHECK_REQUIRED, LAB_RESULT_SELF_CHECK_REASON_REQUIRED, LAB_RESULT_SELF_CHECK_NOT_YOURS; 400 '
    + 'LAB_RESULT_SELF_CHECK_REASON_INVALID.'),
  r('lab.releaseResult','lab','/api/v1/lab/results/:resultId/release',P,false,one('POST','lab.result.release')),
  r('lab.resultHistory','lab','/api/v1/lab/results/:resultId/history',G,false,one('GET','lab.result.released.read')),
  // hid-system #51: the released results of the Lab work item accepted from one EHR lab request.
  r('lab.releasedResultsForOrder','lab','/api/v1/lab/ehr-orders/:sourceEhrOrderId/released-results',G,false,one('GET','lab.result.released.read')),
  // P4c: lab requests other facilities send to this laboratory (Incoming and Recent), one of them, accept and decline.
  { ...proposed(r('lab.orderRoutes','lab','/api/v1/lab/order-routes',G,false,one('GET','lab.order-route.receive'),RECEIVE_ROUTE)),
    forbiddenQuery: { GET: ['healthId'] } },
  proposed(r('lab.orderRouteSearch','lab','/api/v1/lab/order-routes/search',P,false,one('POST','lab.order-route.receive'),RECEIVE_SEARCH)),
  proposed(r('lab.orderRoute','lab','/api/v1/lab/order-routes/:routeId',G,false,one('GET','lab.order-route.receive'),
    `${RECEIVE_ROUTE} One route: the Incoming shape, and after acceptance, while it may be read, clinicalInformation, `
    + 'orderer.licenceNumber, patient and workItemId.')),
  proposed(r('lab.orderRouteAccept','lab','/api/v1/lab/order-routes/:routeId/accept',P,false,one('POST','lab.order-route.receive'),RECEIVE_ROUTE)),
  proposed(r('lab.orderRouteDecline','lab','/api/v1/lab/order-routes/:routeId/decline',P,false,one('POST','lab.order-route.receive'),RECEIVE_ROUTE)),
  // Item 3: "This isn't the order's patient", ending an order accepted for the wrong person and withdrawing its results.
  proposed(r('lab.orderRouteWrongPatient','lab','/api/v1/lab/order-routes/:routeId/wrong-patient',P,false,
    one('POST','lab.order-route.receive'),WRONG_PATIENT_ROUTE)),
  // D18: "We can't complete this order", ending an order accepted here that can't be completed, with one fixed reason.
  proposed(r('lab.orderRouteCannotComplete','lab','/api/v1/lab/order-routes/:routeId/cannot-complete',P,false,
    one('POST','lab.order-route.receive'),CANNOT_COMPLETE_ROUTE)),
  // D17: "Correct an order that has ended": find an accepted order by its reference, and withdraw what was recorded on it.
  proposed(r('lab.orderRouteCorrectable','lab','/api/v1/lab/order-routes/correctable',P,false,
    one('POST','lab.order-route.receive'),LATE_CORRECTION_LOOKUP)),
  proposed(r('lab.orderRouteWrongPatientCorrection','lab','/api/v1/lab/order-routes/:routeId/wrong-patient-correction',P,false,
    one('POST','lab.order-route.receive'),LATE_CORRECTION_ROUTE)),
  r('pharmacy.workItems','pharmacy','/api/v1/pharmacy/work-items',G,false,one('GET','pharmacy.work-item.read'),WORK_LISTS_P4C),
  r('pharmacy.workItem','pharmacy','/api/v1/pharmacy/work-items/:workItemId',G,false,one('GET','pharmacy.work-item.read')),
  r('pharmacy.dispense','pharmacy','/api/v1/pharmacy/work-items/:workItemId/dispensings',P,false,one('POST','pharmacy.dispensing.create')),
  r('pharmacy.dispensing','pharmacy','/api/v1/pharmacy/dispensings/:dispensingId',G,false,one('GET','pharmacy.dispensing.read')),
  r('pharmacy.reverse','pharmacy','/api/v1/pharmacy/dispensings/:dispensingId/reversals',P,false,one('POST','pharmacy.dispensing.reverse')),
  // ORD-4 (hid-system #303, Release B, migration 0144): a pharmacist accepts a prescription before dispensing. Only a
  // work item answering `pharmacyStep: "received"` offers it, so on today's backend it is never sent.
  proposed(r('pharmacy.acceptWorkItem','pharmacy','/api/v1/pharmacy/work-items/:workItemId/accept',P,false,one('POST','pharmacy.work-item.accept'),
    'hid-system ORD-4 (#303, Release B, migration 0144); not served by hid-system main until Release B is signed. X-Facility-Id, '
    + 'X-Purpose-Of-Use direct-care and Idempotency-Key; body exactly { expectedWorkItemVersion }. 201 recorded or 200 '
    + '{ alreadyAccepted: true }, each { workItemId, pharmacyStep, pharmacistAcceptance, alreadyAccepted }; 409 '
    + 'PHARMACY_PRESCRIPTION_NOT_DISPENSABLE with withdrawnReason; 503 PHARMACY_ACCEPTANCE_UNAVAILABLE.')),
  // Pharmacy point-of-care stock and counter sales (hid-system BILL-1, 0157-0162; POINT_OF_CARE_SPEC §4 counter only and §5).
  r('pharmacy.saleHandOver','pharmacy','/api/v1/pharmacy/sales/:billId/hand-over',P,false,one('POST','pharmacy.dispensing.create'),
    `${BILL_1} Body { expectedVersion? }. A counter sale handed over: every drug line taken from the batch that expires first; `
    + '409 PAYMENT_REQUIRED (a counter sale is always paid first; one of free items only is paid as made), PAYMENT_PENDING_CHECK, '
    + 'OUT_OF_STOCK, ALREADY_HANDED_OVER, BILL_NOT_A_COUNTER_SALE; 422 PRESCRIPTION_REQUIRED for a prescription-only line on a '
    + 'sale with no outside prescriber. Answers { handedOverAt, bill }.'),
  r('pharmacy.walkInOrders','pharmacy','/api/v1/pharmacy/walk-in-orders',P,false,one('POST','pharmacy.walk-in.create'),
    `${BILL_1} Counter sales only (BILL-13): counter must be true, else 409 WALK_IN_QUEUE_NOT_AVAILABLE. patient { kind: `
    + 'anonymous, name?, phone? (E.164) } or { kind: health_id, healthId } (a patient lookup, audited; only the bill moves); '
    + 'outside { prescriberName } for a prescription-only item (422 PRESCRIPTION_REQUIRED); photoFileId refused until the '
    + 'order-photo upload ships. Answers { workItemIds: [], bill }.'),
  r('pharmacy.stock','pharmacy','/api/v1/pharmacy/stock',G,false,one('GET','pharmacy.stock.read'),
    `${BILL_1} ?q (2-60, never a Health ID or NIN)&filter=low|expiring&page: { items: StockLine (onHand non-expired, `
    + 'expiredOnHand, batches with expired), nextPage }, 50 per page; only items with stock settings.'),
  r('pharmacy.stockReceipts','pharmacy','/api/v1/pharmacy/stock/receipts',P,false,one('POST','pharmacy.stock.manage'),
    `${BILL_1} 1-100 lines { catalogueItemId, batchNumber, expiresOn (after today), quantity, unitCostKobo? }; 409 STOCK_NOT_KEPT, `
    + 'BATCH_EXPIRY_MISMATCH. Answers { items: StockLine[] }.'),
  r('pharmacy.stockAdjustments','pharmacy','/api/v1/pharmacy/stock/adjustments',P,false,one('POST','pharmacy.stock.manage'),
    `${BILL_1} { catalogueItemId, batchId, change (non-zero), reason damaged|expired|count|returned, note (required for count) }; `
    + '409 STOCK_BELOW_ZERO. Answers the StockLine.'),
  r('pharmacy.stockMovements','pharmacy','/api/v1/pharmacy/stock/:catalogueItemId/movements',G,false,one('GET','pharmacy.stock.read'),
    `${BILL_1} Append-only, newest first, 50 per page: receipt, adjustment, dispensing, dispensing_reversal, counter_sale; no patient.`),
  r('pharmacy.stockSettings','pharmacy','/api/v1/pharmacy/stock/:catalogueItemId/settings',['PUT'],false,one('PUT','pharmacy.stock.manage'),
    `${BILL_1} { unit (1-40), reorderLevel (0-1,000,000), expectedVersion }: makes a drug stock-kept; 409 STOCK_UNIT_LOCKED while `
    + 'any batch holds stock. Answers the StockLine.'),
  r('pharmacy.import','pharmacy','/api/v1/pharmacy/imports/:importId',G,false,one('GET','pharmacy.import.read')),
  // A patient's imported medicines (hid-system Session B, branch claude/ecstatic-ramanujan-q4i1eo-pharmacy-patient-imports;
  // not on staging-novu-ci-20261005 yet). Migrate's "From paper records" hides it while it answers 404.
  { ...proposed(r('pharmacy.patientImports','pharmacy','/api/v1/pharmacy/imports',G,false,one('GET','pharmacy.import.read'),
    PAPER_RECORD_LISTS + ' Query patientId (Identity UUID), limit 1-100 (50 by default), cursor (the last record id). 200 '
    + '{ items, nextCursor }, newest first, each as GET /api/v1/pharmacy/imports/:importId; any other query is refused 400.')),
  requiredQuery: { GET: ['patientId'] } },
  // P4c: prescriptions other facilities send to this pharmacy, as Lab's.
  { ...proposed(r('pharmacy.orderRoutes','pharmacy','/api/v1/pharmacy/order-routes',G,false,one('GET','pharmacy.order-route.receive'),
    RECEIVE_ROUTE)), forbiddenQuery: { GET: ['healthId'] } },
  proposed(r('pharmacy.orderRouteSearch','pharmacy','/api/v1/pharmacy/order-routes/search',P,false,one('POST','pharmacy.order-route.receive'),RECEIVE_SEARCH)),
  proposed(r('pharmacy.orderRoute','pharmacy','/api/v1/pharmacy/order-routes/:routeId',G,false,one('GET','pharmacy.order-route.receive'),
    `${RECEIVE_ROUTE} One route: the Incoming shape, and after acceptance, while it may be read, instructions, `
    + 'orderer.licenceNumber, patient and workItemId.')),
  proposed(r('pharmacy.orderRouteAccept','pharmacy','/api/v1/pharmacy/order-routes/:routeId/accept',P,false,one('POST','pharmacy.order-route.receive'),RECEIVE_ROUTE)),
  proposed(r('pharmacy.orderRouteDecline','pharmacy','/api/v1/pharmacy/order-routes/:routeId/decline',P,false,one('POST','pharmacy.order-route.receive'),RECEIVE_ROUTE)),
  // Item 3: the same for a prescription, reversing its dispensing.
  proposed(r('pharmacy.orderRouteWrongPatient','pharmacy','/api/v1/pharmacy/order-routes/:routeId/wrong-patient',P,false,
    one('POST','pharmacy.order-route.receive'),WRONG_PATIENT_ROUTE)),
  // D18: the same for a prescription.
  proposed(r('pharmacy.orderRouteCannotComplete','pharmacy','/api/v1/pharmacy/order-routes/:routeId/cannot-complete',P,false,
    one('POST','pharmacy.order-route.receive'),CANNOT_COMPLETE_ROUTE)),
  // D17: the same for a prescription, reversing its dispensing.
  proposed(r('pharmacy.orderRouteCorrectable','pharmacy','/api/v1/pharmacy/order-routes/correctable',P,false,
    one('POST','pharmacy.order-route.receive'),LATE_CORRECTION_LOOKUP)),
  proposed(r('pharmacy.orderRouteWrongPatientCorrection','pharmacy','/api/v1/pharmacy/order-routes/:routeId/wrong-patient-correction',P,false,
    one('POST','pharmacy.order-route.receive'),LATE_CORRECTION_ROUTE)),

  // hid-system 0136 (Q112 A): starting or retrying a reading needs ocr.job.write and ocr.job.start; following one takes
  // ocr.job.read or the front desk's ocr.job.read-own (its own uploads' readings only), which an all-required list can't
  // say, so the GETs keep the full code and their notes name the other (apps/patient-web/src/scanAccess.ts).
  { ...r('ocr.jobs','ocr','/api/v1/ocr/jobs',GP,false,{GET:['ocr.job.read'],POST:['ocr.job.write','ocr.job.start']},
    'GET: ocr.job.read or ocr.job.read-own (hid-system 0136); with the "-own" code only, a job whose document this login did '
    + 'not upload answers 404 OCR_JOB_NOT_FOUND (ehr-api\'s source read refuses it); a document with no job answers { job: null }.'),
    requiredQuery: { GET: ['documentId'] } },
  r('ocr.job','ocr','/api/v1/ocr/jobs/:jobId',G,false,one('GET','ocr.job.read'),
    'ocr.job.read or ocr.job.read-own (hid-system 0136); with the "-own" code only, another login\'s upload answers 404 OCR_JOB_NOT_FOUND.'),
  r('ocr.retry','ocr','/api/v1/ocr/jobs/:jobId/retry',P,false,one('POST','ocr.job.write','ocr.job.start')),
  r('ocr.extractions','ocr','/api/v1/ocr/jobs/:jobId/extractions',G,false,one('GET','ocr.job.read')),
  r('ocr.validation','ocr','/api/v1/ocr/jobs/:jobId/validation',P,false,one('POST','ocr.validation.write')),
  r('ocr.validations','ocr','/api/v1/ocr/jobs/:jobId/validations',GP,false,{GET:['ocr.job.read'],POST:['ocr.validation.write']}),
  r('ocr.patientConfirmation','ocr','/api/v1/ocr/jobs/:jobId/patient-confirmation',P,false,one('POST','ocr.patient.confirm')),
  r('ocr.publications','ocr','/api/v1/ocr/validations/:validationId/publications',GP,false,{GET:['ocr.job.read'],POST:['ocr.publication.write']}),
  // Session B's review-outcome summary (hid-system claude/ecstatic-ramanujan-q4i1eo-ocr-review-outcomes, #236), not on
  // main yet, for the one facility named by X-Facility-ID. Either a platform administrator (platform.admin.access and
  // platform.operations.read) or that facility's manager (workforce.manage there), so no permission list is recorded
  // (permissions here are all-required); the note names both. Migrate's "Reading quality" view reads it
  // (ehr-blue/departments/migrate/readingQualityApi.ts); 404 until served.
  proposed(r('ocr.qualitySummary','ocr','/api/v1/ocr/quality/summary',G,false,undefined,
    'On a hid-system branch, not main. Requires platform.admin.access and platform.operations.read (platform '
    + 'administrators), or workforce.manage at the X-Facility-ID facility, which must be the current one and not awaiting '
    + 'support review (its manager); otherwise 403. from/to optional YYYY-MM-DD (default the last 28 days, at most 92); '
    + 'widened to ISO weeks. A manager gets finished weeks only, groups fewer than 3 reviewers checked suppressed, and '
    + '{ available: false, reason: "too_few_reviewers" } when fewer than 3 reviewers contributed.')),

  r('outreach.campaigns','outreach','/api/v1/outreach/registration-cases/campaigns',GP,false,{GET:['outreach.campaign.read'],POST:['outreach.campaign.write']}),
  proposed(r('outreach.campaignGovernance','outreach','/api/v1/outreach/registration-cases/campaigns/governance',G,false,one('GET','outreach.campaign.read'),
    `${OUTREACH_CAMPAIGN_ADMINS} Answers { rule: 'campaign_admins' }. With open sign-up on outreach. it adds organiserStatus `
    + '(not_outreach_group|unverified|suspended|unknown): unverified is any outreach group not paused; nothing waits for a check.')),
  proposed(r('outreach.campaignStaff','outreach','/api/v1/outreach/registration-cases/campaigns/:campaignId/staff',G,false,one('GET','outreach.campaign.read'),
    `${OUTREACH_CAMPAIGN_ADMINS} Answers { yourRole, people: [{ membershipId, name, campaignRole }] }: a campaign's members by name, `
    + 'and to its admins the facility\'s active staff who could be added (campaignRole null); a non-member is sent no one.')),
  r('outreach.campaignStatus','outreach','/api/v1/outreach/registration-cases/campaigns/:campaignId/status',P,false,one('POST','outreach.campaign.write')),
  r('outreach.campaignMembers','outreach','/api/v1/outreach/registration-cases/campaigns/:campaignId/members',GP,false,{GET:['outreach.campaign.read'],POST:['outreach.campaign.write']}),
  r('outreach.cases','outreach','/api/v1/outreach/registration-cases',GP,false,{GET:['outreach.registration.read'],POST:['outreach.registration.write']}),
  // The blue EHR's Outreach export (owner, 13 Nov 2026) records each file it saves; until served it answers 404 or 405, which
  // the page ignores (ehr-blue/departments/outreach/OutreachExport.tsx).
  proposed(r('outreach.caseExports','outreach','/api/v1/outreach/registration-cases/exports',P,false,one('POST','outreach.registration.read'),
    'Body { format: csv|xlsx|docx|pdf, count, campaignId? }. Answers 204 and writes an audit row. The list read '
    + '(outreach.cases GET) takes campaignId, limit (1..500, default 100) and before (a cursor) from hid-system#247, '
    + 'and names the next page in X-Next-Cursor.')),
  r('outreach.case','outreach','/api/v1/outreach/registration-cases/:caseId',G,false,one('GET','outreach.registration.read')),
  r('outreach.linkExisting','outreach','/api/v1/outreach/registration-cases/:caseId/link-existing',P,false,one('POST','outreach.registration.write')),
  // Health checks at an outreach event (outreach-api 0118): proposed until served; a 404 NOT_FOUND or API_ROUTE_NOT_FOUND
  // hides the page's Health checks section.
  proposed(r('outreach.caseScreening','outreach','/api/v1/outreach/registration-cases/:caseId/screening',['GET','PUT'],false,
    { GET: ['outreach.registration.read'], PUT: ['outreach.registration.write'] },
    'Outreach health checks (outreach-api 0118); not served by hid-system main (404). GET answers { screening: null | Screening } '
    + 'with ETag "<version>". PUT takes the whole screening (nulls for what is not recorded) with Idempotency-Key, and If-Match '
    + '"<version>" after the first save: 201 first, 200 after, { screening }. 412 VERSION_CONFLICT, 428 IF_MATCH_REQUIRED, 409 '
    + 'OUTREACH_SCREENING_EXISTS, IDEMPOTENCY_CONFLICT or OUTREACH_REGISTRATION_REDACTED, 422 OUTREACH_SCREENING_OUT_OF_RANGE or '
    + 'OUTREACH_SCREENING_INCOMPLETE, 404 OUTREACH_REGISTRATION_NOT_FOUND. From 0170 GET also answers offers { fields, '
    + 'sensitiveTests }: the health check keys added since 0118 (respiratoryRate, spo2Percent, haemoglobinGDl, '
    + 'haemoglobinMeterLimit, pcvPercent, urineProtein, urineGlucose, cholesterolValue, cholesterolUnit, cholesterolMeterLimit, '
    + 'glucoseMeterLimit), sent only when offered; a key not sent is unchanged. sensitiveTests: the tests on at the '
    + 'facility (all seven unless the owner switched one off there), only for a caller holding outreach.sensitive-test.read.')),
  // Sensitive test results (outreach-api 0171): their own route and permissions. Every test is on for every outreach group
  // and hospital (owner, 17 Dec 2026, DPO signed); the database owner can switch a test off at one facility in an emergency
  // (outreach.sensitive_test_settings). Offered in the screening read's offers.sensitiveTests. Online only on the hospital
  // EHR's site; on Health ID Outreach's own site a save with no signal is kept on the phone until sent.
  proposed(r('outreach.caseSensitiveTests','outreach','/api/v1/outreach/registration-cases/:caseId/sensitive-tests',['GET','PUT'],false,
    { GET: ['outreach.sensitive-test.read'], PUT: ['outreach.sensitive-test.write'] },
    'Sensitive test results (outreach-api 0171); not served by hid-system main (404). GET answers { sensitiveTests: { caseId, '
    + 'version, tests } | null, offers: { sensitiveTests } }: one entry a test recorded (hiv, hbsag, anti_hcv, anti_hav_igm, '
    + 'syphilis, pregnancy, genotype) with its result, consent, tester, who tested and counselled (counsellorName), HIV '
    + 'pre-test counselling and the follow-up of a reactive or positive result; null until any is saved. Only the test '
    + 'and its result are required (owner, 17 Dec 2026; no trained-tester tick). PUT takes { tests } (a test left out stays as it is) with '
    + 'Idempotency-Key, and If-Match "<version>" after the first save: 201 first, 200 after, { sensitiveTests }. 412 '
    + 'VERSION_CONFLICT, 409 OUTREACH_SENSITIVE_TESTS_EXIST, IDEMPOTENCY_CONFLICT or OUTREACH_SENSITIVE_TEST_OFF (a test the '
    + 'owner switched off at the facility), 422 OUTREACH_SENSITIVE_TEST_INCOMPLETE (details name the missing field), '
    + 'OUTREACH_SENSITIVE_TEST_RESULT_INVALID, '
    + 'OUTREACH_SENSITIVE_TESTS_DUPLICATE or OUTREACH_PREGNANCY_TEST_NOT_APPLICABLE.')),
  // Assisted Health ID at an outreach event (outreach-api 0119): proposed until served; each way hides on a 404
  // NOT_FOUND or API_ROUTE_NOT_FOUND of its own route.
  proposed(r('outreach.healthIdStart','outreach','/api/v1/outreach/registration-cases/:caseId/health-id/start',P,false,one('POST','outreach.registration.write'),
    'Assisted Health ID (outreach-api 0119); not served by hid-system main (404). Idempotency-Key; { channel: "email", email } or '
    + '{ channel: "sms" } answers 202 { channel, expiresAt, destinationHint, resendAfterSeconds }.')),
  proposed(r('outreach.healthIdConfirm','outreach','/api/v1/outreach/registration-cases/:caseId/health-id/confirm',P,false,one('POST','outreach.registration.write'),
    'Assisted Health ID (outreach-api 0119); not served by hid-system main (404). Idempotency-Key; { code } (6 digits) answers 201 '
    + '{ healthId, registration }; a replay answers the same.')),
  proposed(r('outreach.healthIdCreateUnverified','outreach','/api/v1/outreach/registration-cases/:caseId/health-id/create-unverified',P,false,
    one('POST','outreach.registration.write'),
    'Unverified Health ID (outreach-api, after 0119); not served by hid-system main (404). Idempotency-Key, body {}; answers 201 '
    + '{ healthId, claimCode, registration }, the claim code this once only.')),
  // Open sign-up on outreach. (owner decisions of 11 November 2026): the public sign-up, a signed-in account's "Start an
  // outreach group", the organiser's team invitations and accepting one.
  proposed(r('enrollment.outreachOrganiserAvailability','enrollment','/api/v1/identity/outreach-organisers/availability',G,true,undefined,
    `${OUTREACH_SIGNUP} Public, never an error: 200 { open, termsVersion }; anything but open: true means not open.`)),
  proposed(r('enrollment.outreachOrganiserStart','enrollment','/api/v1/identity/outreach-organisers',P,true,undefined,
    `${OUTREACH_SIGNUP} Accountless (409 OUTREACH_ORGANISER_REQUIRES_SIGN_OUT when signed in); Origin and Turnstile action `
    + 'outreach-organiser-signup (outreach. hosts only). Body { organiserName, email, phone, groupName, kind (individual|group), '
    + 'registrationNumber?, turnstileAction, turnstileToken }; organiserName 2 to 80 characters. 200 { accepted, challengeId, '
    + 'expiresInSeconds, resendAfterSeconds } and the hid_outreach_signup cookie, the same answer whatever the email\'s account: '
    + 'an email that already has a Health ID login (staff or patient) gets an email saying what to do instead of a code, and '
    + 'no sign-up starts. 422 OUTREACH_ORGANISER_NAME_NOT_ALLOWED, 400 OUTREACH_PHONE_INVALID, 429 '
    + 'OUTREACH_ORGANISER_SIGNUP_RATE_LIMITED, 423 OUTREACH_ORGANISER_SIGNUP_UNAVAILABLE. The page also words 409 '
    + 'OUTREACH_ORGANISER_EMAIL_REGISTERED and OUTREACH_ORGANISER_PATIENT_LOGIN if Identity names them.')),
  proposed(r('enrollment.outreachOrganiserVerify','enrollment','/api/v1/identity/outreach-organisers/verify-email',P,true,undefined,
    `${OUTREACH_SIGNUP} Accountless; the sign-up cookie. Body { challengeId, code (6 digits) }. 200 { verified: true }; 400 `
    + 'OTP_INVALID, 410 OTP_EXPIRED, 429 OTP_ATTEMPTS_EXHAUSTED, 401 OUTREACH_ORGANISER_SIGNUP_SESSION_INVALID.')),
  proposed(r('enrollment.outreachOrganiserActivate','enrollment','/api/v1/identity/outreach-organisers/activate',P,true,undefined,
    `${OUTREACH_SIGNUP} Accountless; the sign-up cookie. Body { termsVersion: '2026-11-01', acceptTerms: true, password (12 `
    + 'to 256) }. Signs the organiser in as a staff sign-in does: 200 { activated, organizationId, facilityId, accountId, '
    + 'organiserStatus: \'active\', label: \'Unverified organiser\', actor, expiresAt }. 409 OUTREACH_ORGANISER_TERMS_REQUIRED '
    + 'when the terms accepted are not the ones Identity holds now (the page asks for a reload). '
    + 'No Health ID check follows: the group\'s campaigns can go live at once (owner decision Q38).')),
  proposed(r('identity.outreachGroupAvailability','identity','/api/v1/identity/outreach-organisers/for-my-account/availability',G,false,undefined,
    `${OUTREACH_SIGNUP} A staff session, no X-Facility-ID: 200 { open, termsVersion }.`)),
  proposed(r('identity.outreachGroupStart','identity','/api/v1/identity/outreach-organisers/for-my-account',P,false,undefined,
    `${OUTREACH_SIGNUP} "Start an outreach group" (owner decision 5): a staff session with CSRF, no X-Facility-ID. Body { `
    + 'groupName, kind, registrationNumber?, phone, termsVersion, acceptTerms: true }. 201 { started, organizationId, '
    + 'facilityId, membershipId, organiserStatus: \'active\', label: \'Unverified organiser\' }: the account becomes the new '
    + 'group\'s organiser beside its hospital roles. 403 OUTREACH_ORGANISER_STAFF_ACCOUNT_REQUIRED, 409 OUTREACH_ORGANISER_ALREADY_RUNNING, '
    + '409 OUTREACH_ORGANISER_TERMS_REQUIRED (terms changed), 409 OUTREACH_ORGANISER_PATIENT_LOGIN (a patient\'s login).')),
  proposed(r('identity.outreachInvitations','identity','/api/v1/identity/outreach-invitations',GP,false,
    { GET: ['outreach.campaign.read'], POST: ['outreach.campaign.write'] },
    `${OUTREACH_SIGNUP} The organiser at the X-Facility-ID outreach group only (403 OUTREACH_ORGANISER_REQUIRED). GET: { `
    + 'members: [{ membershipId, name, email, roleCode, status, joinedAt }], invitations: [{ invitationId, name, email, status, '
    + 'expiresAt, createdAt, acceptedAt }] } (pending invitations only). POST: body { name, email }; 201 { invitationId, '
    + 'expiresAt, deliveryOutcome, replayed: false }. Not replayed: the same person again answers 409 '
    + 'OUTREACH_INVITATION_ALREADY_SENT. 429 OUTREACH_INVITATION_PENDING_LIMIT, 409 OUTREACH_INVITEE_ALREADY_MEMBER, 423 '
    + 'OUTREACH_ORGANISER_SUSPENDED.')),
  proposed(r('enrollment.outreachInvitationAccept','enrollment','/api/v1/identity/outreach-invitations/accept',P,true,undefined,
    `${OUTREACH_SIGNUP} Accountless (409 OUTREACH_INVITATION_REQUIRES_SIGN_OUT when signed in); Origin and Turnstile action `
    + 'outreach-invitation. Body { invitationId, token } (the link only: the email has no code), with password, turnstileAction and '
    + 'turnstileToken. Signs the helper in: 200 { accepted, facilityId, membershipId, roleCode, actor, expiresAt } (no group '
    + 'name). 409 OUTREACH_INVITATION_SIGN_IN_REQUIRED for an email that already has a login, 409 '
    + 'OUTREACH_INVITATION_PATIENT_LOGIN for a patient\'s login.')),
  proposed(r('identity.outreachInvitationSignedInAccept','identity','/api/v1/identity/outreach-invitations/signed-in/accept',P,false,undefined,
    `${OUTREACH_SIGNUP} A signed-in account, no X-Facility-ID. Body { invitationId, token } (the link only). 200 { accepted, `
    + 'facilityId, membershipId, roleCode } (no group name). 403 OUTREACH_INVITATION_WRONG_ACCOUNT, 409 '
    + 'OUTREACH_INVITATION_PATIENT_LOGIN for a patient\'s login.')),

  r('commercial.pricing','commercial','/api/v1/commercial/pricing',G,true),
  r('commercial.demo','commercial','/api/v1/commercial/demo-requests',P,true),
  // Facility billing (docs/BILLING_SPEC.md): proposed, not yet served by hid-system.
  proposed(r('commercial.subscription','commercial','/api/v1/commercial/subscription',G,false,one('GET','billing.subscription.read'))),
  proposed(r('commercial.subscriptionTrial','commercial','/api/v1/commercial/subscription/trial',P,false,one('POST','billing.subscription.manage'))),
  proposed(r('commercial.subscriptionCheckout','commercial','/api/v1/commercial/subscription/checkout',P,false,one('POST','billing.subscription.manage'),
    'Answers a Paystack authorizationUrl; payment is confirmed only by the server (webhook or verify).')),
  proposed(r('commercial.invoices','commercial','/api/v1/commercial/invoices',G,false,one('GET','billing.subscription.read'))),
  // Patient billing release 1 (hid-system BILL-1, 0157-0162, built on docs/POINT_OF_CARE_SPEC.md): payment setup, the
  // price list (the facility's one item master, BILL-7), bills, payments and HMO cover, receipts, outstanding balances
  // and end of day. Every caller treats a 404 that is not a missing record as "not switched on yet". Health ID records
  // payments, never moves money.
  r('commercial.paymentSettings','commercial','/api/v1/commercial/payment-settings',['GET','PUT'],false,
    {GET:['billing.bill.read'],PUT:['billing.settings.manage']}, `${BILL_1} PUT the whole object with expectedVersion (412 `
    + 'VERSION_CONFLICT); a new HMO or till has no id, none is ever deleted (active false). 409 PAY_BEFORE_NOT_AVAILABLE while '
    + 'payBeforeAvailable is false, EMERGENCY_DEFERRAL_REQUIRED, TILL_DAY_OPEN.'),
  r('commercial.catalogueItems','commercial','/api/v1/commercial/catalogue-items',GP,false,
    {GET:['billing.catalogue.read'],POST:['billing.catalogue.manage']}, `${BILL_1} GET ?kind&q (2+, never a Health ID or NIN)`
    + '&active&page: { items, page, pageSize: 50, more }. POST an item (kind drug | lab_test | other, the screen\'s "Service"), '
    + 'with an optional national code (HID-MED, LOINC or HID-LAB), or for a drug or lab test one of this facility\'s own items '
    + '(HID-FACILITY, its id in lower case); 409 NATIONAL_CODE_NOT_FOUND, NATIONAL_CODE_ALREADY_PRICED, '
    + 'CATALOGUE_ITEM_EXISTS, CATALOGUE_LIMIT. No picture yet (imageFileId refused).'),
  r('commercial.catalogueUnpricedCodes','commercial','/api/v1/commercial/catalogue-items/unpriced-codes',G,false,
    one('GET','billing.catalogue.manage'), `${BILL_1} The last 30 days' national codes, and this facility's own items (HID-FACILITY), `
    + 'with no priced item: { items: [{ codeSystem, code, display, count }] }. No patient.'),
  r('commercial.catalogueItem','commercial','/api/v1/commercial/catalogue-items/:itemId',['PATCH'],false,
    one('PATCH','billing.catalogue.manage'), `${BILL_1} Only the changed fields with expectedVersion; kind never changes; `
    + 'withdrawn with active false, never deleted.'),
  r('commercial.bills','commercial','/api/v1/commercial/bills',GP,false,
    {GET:['billing.bill.read'],POST:['billing.bill.create']}, `${BILL_1} GET ?status (or open)&source visit|pharmacy|lab&q (2-60: a `
    + 'bill or receipt number or a name, never a Health ID or NIN)&date&page, 25 per page, audited per patient shown. POST '
    + '{ source, patient: { visitQueueEntryId } | { anonymous: true, name? }, lines }: one bill per visit (merged: true). An '
    + 'anonymous pharmacy bill is a counter sale and takes no prescription-only medicine (422 PRESCRIPTION_REQUIRED); an '
    + 'anonymous lab bill is a walk-in lab bill (counter false, the name only, displayName "Walk-in" with none).'),
  r('commercial.billSummary','commercial','/api/v1/commercial/bills/summary',G,false,one('GET','billing.bill.read'),
    `${BILL_1} ?date (a Lagos day): { date, billedKobo, collectedKobo, waivedKobo, hmoCoveredKobo, outstandingKobo, billCount }. `
    + 'Numbers only, no patient.'),
  r('commercial.bill','commercial','/api/v1/commercial/bills/:billId',G,false,one('GET','billing.bill.read'),
    `${BILL_1} The bill: patient { patientId, displayName, healthIdLast4 } (never the whole Health ID), lines, payments, hmoCovers, `
    + 'deferred, sums, refundDueKobo and coverOverKobo (what a dispensing reversal left collected beyond the total: the '
    + 'patient\'s money first, then waiver or HMO cover; nothing is due while either is above 0).'),
  r('commercial.billLines','commercial','/api/v1/commercial/bills/:billId/lines',P,false,one('POST','billing.bill.create'),
    `${BILL_1} { catalogueItemId, quantity, note?, expectedVersion }. Not on a void bill; on a counter sale, never after its `
    + 'hand-over (409 ALREADY_HANDED_OVER) and never a prescription-only medicine (422 PRESCRIPTION_REQUIRED). A line '
    + 'answers dispensingReversed: the server always takes such a line off the bill (cancelled), paid or not, and what was paid '
    + 'for it is the bill\'s refundDueKobo.'),
  r('commercial.billLineCancel','commercial','/api/v1/commercial/bills/:billId/lines/:lineId/cancel',P,false,
    one('POST','billing.bill.adjust'), `${BILL_1} { reason (8-500), expectedVersion }; 409 LINE_CANCEL_BELOW_PAID.`),
  r('commercial.billPayments','commercial','/api/v1/commercial/bills/:billId/payments',P,false,
    one('POST','billing.payment.record'), `${BILL_1} cash, pos (RRN), transfer (pending_check until a second person confirms), `
    + 'waiver (reason; billing.payment.waive), or hmo (hmoId and approval code: recorded as HMO cover, owed by the HMO, never '
    + 'a payment). 409 OVERPAYMENT, PAYMENT_METHOD_NOT_ACCEPTED, TILL_DAY_NOT_OPEN, BILL_VOID; 403 PAYMENT_AT_CASHIER_ONLY.'),
  r('commercial.billPaymentVoid','commercial','/api/v1/commercial/bills/:billId/payments/:paymentId/void',P,false,
    one('POST','billing.payment.void'), `${BILL_1} { reason (8-500; a refund is "Refund: …") }; 403 SECOND_PERSON_REQUIRED for `
    + 'the person who took it.'),
  r('commercial.billPaymentConfirm','commercial','/api/v1/commercial/bills/:billId/payments/:paymentId/confirm',P,false,
    one('POST','billing.payment.confirm'), `${BILL_1} A transfer arrived: by someone else (SECOND_PERSON_REQUIRED); 409 PAYMENT_NOT_PENDING.`),
  r('commercial.billHmoCoverCancel','commercial','/api/v1/commercial/bills/:billId/hmo-covers/:coverId/cancel',P,false,
    one('POST','billing.payment.void'), `${BILL_1} { reason, expectedVersion }: by someone else; the amount goes back on what the `
    + 'patient owes.'),
  r('commercial.billReceipt','commercial','/api/v1/commercial/bills/:billId/receipt',G,false,
    one('GET','billing.bill.read'), `${BILL_1} ?paymentId: that payment's receipt, else the latest (audited); cancelled true for a `
    + 'voided payment. None for HMO cover (404 RECEIPT_NOT_FOUND).'),
  r('commercial.billDefer','commercial','/api/v1/commercial/bills/:billId/defer',P,false,
    one('POST','billing.bill.defer'), `${BILL_1} { reason: emergency | inpatient (409 DEFERRAL_REASON_NOT_AVAILABLE), note? }.`),
  r('commercial.billPatient','commercial','/api/v1/commercial/bills/:billId/patient',P,false,
    one('POST','billing.bill.create'), `${BILL_1} { healthId } in the body (a patient lookup, audited): puts an anonymous counter `
    + 'sale on that Health ID; only the bill moves. 409 BILL_NOT_A_COUNTER_SALE.'),
  r('commercial.billVoid','commercial','/api/v1/commercial/bills/:billId/void',P,false,
    one('POST','billing.bill.adjust'), `${BILL_1} { reason (8-500), expectedVersion }; 409 BILL_HAS_PAYMENTS.`),
  // Paying online through the facility's own Paystack (BILL-14): built, switched off (404 ONLINE_PAYMENT_NOT_AVAILABLE).
  r('commercial.billOnlinePaymentLinks','commercial','/api/v1/commercial/bills/:billId/online-payment-links',P,false,
    one('POST','billing.payment.record'), `${BILL_1} Switched off everywhere: 404 ONLINE_PAYMENT_NOT_AVAILABLE until legal, the `
    + 'DPO and the owner approve. { amountKobo, email? }: { authorizationUrl, reference, expiresAt }.'),
  r('commercial.outstanding','commercial','/api/v1/commercial/outstanding',G,false,one('GET','billing.report.read'),
    `${BILL_1} ?olderThanDays (0-365)&page: patients who owe, oldest first, { items: [{ patient, bills, dueKobo, oldestDays }], `
    + 'totalDueKobo, nextPage }; audited per patient shown.'),
  r('commercial.hmoReceivables','commercial','/api/v1/commercial/hmo-receivables',G,false,one('GET','billing.report.read'),
    `${BILL_1} What each HMO owes (covers pending a claim): { items: [{ hmoId, hmoName, count, amountKobo, oldestDays }] }.`),
  r('commercial.currentShift','commercial','/api/v1/commercial/shifts/current',G,false,
    one('GET','billing.shift.own'), `${BILL_1} By payment-settings dayCloseBy (the day is a "till day"): { shift: the facility's `
    + 'day, the signed-in cashier\'s own, or with ?tillId= that till\'s, or null; scope }.'),
  r('commercial.shifts','commercial','/api/v1/commercial/shifts',GP,false,
    {GET:['billing.shift.manage'],POST:['billing.shift.own']}, `${BILL_1} GET ?date= or ?status=open (the cashiers' or `
    + 'tills\' overview); POST { openingCashKobo, tillId? } (tillId required when dayCloseBy is till); 409 SHIFT_ALREADY_OPEN.'),
  r('commercial.shiftClose','commercial','/api/v1/commercial/shifts/:shiftId/close',P,false,
    one('POST','billing.shift.own'), `${BILL_1} { countedCashKobo, note (required when the difference is not 0), expectedVersion }. `
    + 'Your own day or till; another cashier\'s needs billing.shift.manage. A closed day never changes.'),

  // The Partner Hub, partner-web on earn. (hid-system EARN-1, contract sections 8 and 9; proposed until hid-system serves
  // them). The three invitation routes are public: the secret is the link's or the code's, then a 30-minute cookie.
  proposed(r('partners.invitationOpen','partners',`${PARTNER_PATH}/invitations/open`,P,true,undefined,
    `${EARN_1} Body { invitationId, token } (the link's fragment) or { email, code (8 digits) }, with turnstileToken and `
    + 'turnstileAction partner-invitation; 200 { invitationId, memberType, memberName, inviterName, email, expiresAt, '
    + 'needsPassword, linkRequired } and a 30-minute acceptance cookie. 404 INVITATION_NOT_FOUND, 410 INVITATION_EXPIRED, '
    + '409 INVITATION_USED, 429 INVITATION_LOCKED. No Idempotency-Key.')),
  proposed(r('partners.invitationAccept','partners',`${PARTNER_PATH}/invitations/accept`,P,true,undefined,
    `${EARN_1} New address only: { password } (at least 12) with the cookie; 200 { accepted: true }, no session. 409 `
    + 'LINK_REQUIRED, INVITATION_USED (a retry after a success), 400 VALIDATION_FAILED (password).')),
  proposed(r('partners.invitationAcceptSignedIn','partners',`${PARTNER_PATH}/invitations/accept-signed-in`,P,true,undefined,
    `${EARN_1} An address an account already uses: { password (that account's), turnstileToken, turnstileAction `
    + 'partner-invitation } with the cookie; 200 { accepted: true }, no session. 401 Invalid credentials, 403 '
    + 'ACCOUNT_NOT_ELIGIBLE, 422 PARENT_NOT_ACTIVE_MASTER.')),
  proposed(r('partners.me','partners',`${PARTNER_PATH}/me`,G,false,one('GET','partner.self.read'),
    `${EARN_1} No agreement needed. { member, reportingMaster: { name } | null, permissions, agreement: { required, `
    + 'currentVersion, acceptedVersion, reason } }.')),
  proposed(r('partners.agreement','partners',`${PARTNER_PATH}/agreement`,G,false,one('GET','partner.agreement.accept'),
    `${EARN_1} No agreement needed. { version, title, effectiveOn, bodyMarkdown, bodySha256 }; 404 NO_ACTIVE_AGREEMENT.`)),
  proposed(r('partners.agreementAccept','partners',`${PARTNER_PATH}/agreement/acceptances`,P,false,
    one('POST','partner.agreement.accept'), `${EARN_1} No agreement needed. ${EARN_WRITE} { version, bodySha256 }; 201 `
    + '{ acceptanceId, version, acceptedAt, replayed }. 409 AGREEMENT_NOT_CURRENT, AGREEMENT_ALREADY_ACCEPTED; 422 '
    + 'AGREEMENT_HASH_MISMATCH.')),
  proposed(r('partners.overview','partners',`${PARTNER_PATH}/overview`,G,false,one('GET','partner.self.read'),
    `${EARN_GATED} { counts, conversionBasisPoints, registrations (6 months), earnings, recentActivity (8) }.`)),
  proposed(r('partners.members','partners',`${PARTNER_PATH}/members`,G,false,one('GET','partner.self.read'),
    `${EARN_GATED} Self, plus a master's direct agents (partner.team.read). Query status, q, page, pageSize.`)),
  proposed(r('partners.member','partners',`${PARTNER_PATH}/members/:memberId`,G,false,undefined,
    `${EARN_GATED} partner.self.read (own) or partner.team.read (an agent). MemberRow with address and finance (own only).`)),
  proposed(r('partners.memberInvite','partners',`${PARTNER_PATH}/members`,P,false,one('POST','partner.team.invite'),
    `${EARN_GATED} ${EARN_WRITE} A master adds a field agent: { fullName, email, phone, state, city, address }; 201 { id, `
    + 'invitationId, invitationSent, replayed }. 409 EMAIL_IN_USE, 422 QA_ADDRESS_REQUIRED, 429 INVITE_LIMIT.')),
  proposed(r('partners.memberUpdate','partners',`${PARTNER_PATH}/members/:memberId`,['PATCH'],false,undefined,
    `${EARN_GATED} partner.self.write (own) or partner.team.write (an agent). ${EARN_VERSIONED} { fullName?, phone?, `
    + 'state?, city?, address? }.')),
  proposed(r('partners.memberInvitationResend','partners',`${PARTNER_PATH}/members/:memberId/invitation`,P,false,
    one('POST','partner.team.invite'), `${EARN_GATED} ${EARN_WRITE} {}; 202 { invitationId, invitationSent, replayed }. `
    + '409 ALREADY_ACCEPTED, 412 VERSION_CONFLICT (the address changed), 429 INVITE_LIMIT.')),
  proposed(r('partners.leads','partners',`${PARTNER_PATH}/leads`,G,false,one('GET','partner.lead.read'),
    `${EARN_GATED} Facilities registered. Query onboardingStatus, categoryId, serviceId, memberId, from, to, q, page, pageSize.`)),
  proposed(r('partners.lead','partners',`${PARTNER_PATH}/leads/:leadId`,G,false,one('GET','partner.lead.read'),
    `${EARN_GATED} LeadRow with statusHistory, commissions (own) and activity.`)),
  proposed(r('partners.leadCreate','partners',`${PARTNER_PATH}/leads`,P,false,one('POST','partner.lead.write'),
    `${EARN_GATED} ${EARN_WRITE} 201 { id, replayed }. 409 POTENTIAL_DUPLICATE; 422 DATE_IN_FUTURE, CATEGORY_INACTIVE, `
    + 'SERVICE_INACTIVE, MEMBER_INACTIVE.')),
  proposed(r('partners.leadUpdate','partners',`${PARTNER_PATH}/leads/:leadId`,['PATCH'],false,one('PATCH','partner.lead.write'),
    `${EARN_GATED} ${EARN_VERSIONED} The create fields, all optional, without memberId. 409 POTENTIAL_DUPLICATE.`)),
  proposed(r('partners.services','partners',`${PARTNER_PATH}/services`,G,false,one('GET','partner.self.read'),
    `${EARN_GATED} { items: [{ id, name, description, productCode }] } (active).`)),
  proposed(r('partners.categories','partners',`${PARTNER_PATH}/categories`,G,false,one('GET','partner.self.read'),
    `${EARN_GATED} { items: [{ id, name }] } (active).`)),
  proposed(r('partners.earnings','partners',`${PARTNER_PATH}/earnings`,G,false,one('GET','partner.earnings.read'),
    `${EARN_GATED} Own commissions. Query earningKind, paymentStatus, from, to, page, pageSize.`)),
  proposed(r('partners.transactions','partners',`${PARTNER_PATH}/transactions`,G,false,one('GET','partner.lead.read'),
    `${EARN_GATED} Transactions on the leads the caller sees. Query from, to, page, pageSize.`)),
  proposed(r('partners.payments','partners',`${PARTNER_PATH}/payments`,G,false,one('GET','partner.earnings.read'),
    `${EARN_GATED} Own payments with their allocations. Query from, to, page, pageSize.`)),
  proposed(r('partners.payment','partners',`${PARTNER_PATH}/payments/:paymentId`,G,false,one('GET','partner.earnings.read'),
    `${EARN_GATED} One own payment.`)),
  proposed(r('partners.teamPerformance','partners',`${PARTNER_PATH}/team-performance`,G,false,one('GET','partner.self.read'),
    `${EARN_GATED} { items: [{ memberId, fullName, memberType, facilities, onboarded, earnedKobo, totalPaidKobo }] }; team `
    + 'rows need partner.team.read.')),
  proposed(r('partners.activity','partners',`${PARTNER_PATH}/activity`,G,false,one('GET','partner.self.read'),
    `${EARN_GATED} Page of events. Query page, pageSize.`)),
  proposed(r('partners.report','partners',`${PARTNER_PATH}/reports/:kind`,G,false,one('GET','partner.report.read'),
    `${EARN_GATED} The seven kinds of contract 9.1: { kind, rows }; 404 REPORT_NOT_FOUND, 422 REPORT_TOO_LARGE (over 10 000 `
    + 'rows). The browser builds the CSV.')),

  r('admin.session','admin','/api/v1/admin/session',G,false,one('GET','platform.admin.access')),
  r('admin.overview','admin','/api/v1/admin/overview',G,false,one('GET','platform.admin.access')),
  // Admin dashboard sections (contract of 11 Nov 2026; monitoring plan of 3 Dec 2026): proposed, built alongside
  // hid-system. Super admin only; every activity read is audited. Before they are served they answer 404, and the
  // overview shows its totals alone; the health snapshot answers 503 not_configured until it is set up.
  proposed({ ...r('admin.overviewActivity','admin','/api/v1/admin/overview/activity',G,false,one('GET','platform.dashboard.read'),
    'days is 7, 30 or 90 (anything else is 400). Names, emails and Health IDs arrive shortened; full values never leave the database. '
    + 'Adds registrationsCompleted, appointmentsBooked, activeAccounts and webVisits (the public site\'s visits from Cloudflare Web '
    + 'Analytics: {state: ok, data: {visits, pageViews, byDay, countries, topPages, referrers, directVisits}} or {state: unavailable, '
    + 'reason}). care.healthRecords, visits, labRequests, prescriptions and migrateAsk.pagesRead, recordsMoved may be null (not measured).'),
    requiredQuery: { GET: ['days'] } }),
  proposed(r('admin.operationsHealth','admin','/api/v1/admin/operations/health',G,false,one('GET','platform.dashboard.read'),
    'One snapshot cached 60 s, read from AWS and Health ID\'s database: alarms, services, errors, messages, abnormalities, events, '
    + 'jobs, database, backups, documentScanning, release, securityScan and cost, each {state: ok, data} or {state: unavailable, '
    + 'reason}. jobs[].state is ok, late, failing or off; documentScanning.pending may be null. Counts only, never a row or an id '
    + '(the rows behind securityScan are admin.securityFindings); 503 not_configured until it is set up.')),
  proposed(r('admin.securityFindings','admin','/api/v1/admin/operations/security-findings',G,false,one('GET','platform.dashboard.read'),
    'Latest daily image rescan findings from the private report: {state: ok, data} or {state: unavailable, reason}. Rows: service, '
    + 'weakness id, severity, package, installed, fixed in, reason code. At most 500, Critical first; stale after 36 h. Platform '
    + 'admins only; audited.')),
  r('admin.controls','admin','/api/v1/admin/controls',GP,false,{GET:['platform.control.read'],POST:['platform.control.manage']},
    'On Novu since P4c controlKey also takes cross_facility_orders_enabled and cross_facility_route_access_enabled.'),
  r('admin.facilities','admin','/api/v1/admin/facilities',G,false,one('GET','platform.facility.read')),
  r('admin.facility','admin','/api/v1/admin/facilities/:facilityId',G,false,one('GET','platform.facility.read'),
    'On staging-novu-ci-20261005 since hid-system #109 the read also answers alertPhoneE164 and alertPhoneUpdatedAt.'),
  r('admin.facilityStatus','admin','/api/v1/admin/facilities/:facilityId/status',P,false,one('POST','platform.facility.manage')),
  // hid-system #109: the phone an emergency-contact alert gives for a facility, and support's opt-out of a recipient.
  proposed(r('admin.facilityAlertPhone','admin','/api/v1/admin/facilities/:facilityId/alert-phone',P,false,
    one('POST','platform.facility.manage'),
    `${EMERGENCY_CONTACTS_NOVU} Body { phone (null clears), reason (8 to 500) }, If-Match with the facility version and `
    + 'Idempotency-Key; answers { facilityId, alertPhoneE164, version, replayed }. 400 ADMIN_INVALID_FACILITY_PHONE.')),
  proposed(r('admin.emergencyContactOptOut','admin','/api/v1/admin/emergency-contacts/opt-out',P,false,
    one('POST','platform.emergency-contact.manage'),
    `${EMERGENCY_CONTACTS_NOVU} Body { channel, destination (5 to 254), reason (8 to 500) } and Idempotency-Key; answers `
    + '{ contacts, patients, replayed }, counts only.')),
  // hid-system main f9dbaf0 (#85, ADR-063): a facility's designation for assisted registration.
  r('admin.facilityAssistedRegistration','admin','/api/v1/admin/facilities/:facilityId/assisted-registration',GP,false,
    {GET:['platform.facility.read'],POST:['platform.facility.manage']},
    'GET answers version 0 without a designation. POST needs step-up, a reason, Idempotency-Key and If-Match (0 creates).'),
  // hid-system A24 (ADR-059, #76): the search terms and the export reason go in the JSON body, out of
  // URLs and access logs. The deprecated GET forms (GET /principals and GET /principals/export) are not
  // registered, so the browser cannot put a name, an email address or a reason in a URL.
  r('admin.principalsSearch','admin','/api/v1/admin/principals/search',P,false,one('POST','platform.principal.read'),
    'Body { query, page, pageSize, status? }; answers as GET /principals did. CSRF; no step-up, reason, If-Match or Idempotency-Key.'),
  { ...r('admin.principalsExport','admin','/api/v1/admin/principals/export',P,false,one('POST','platform.principal.export'),
    'Body { reason, query?, status? }. CSV response; use a dedicated download transport. Requires step-up; at most 5,000 rows.'),
    responseKind: 'download' },
  r('admin.principalStatus','admin','/api/v1/admin/principals/:accountId/status',P,false,one('POST','platform.principal.manage')),
  r('admin.principalRoles','admin','/api/v1/admin/principals/:accountId/platform-roles',P,false,one('POST','platform.role.manage')),
  r('admin.principalRevokeSessions','admin','/api/v1/admin/principals/:accountId/sessions/revoke',P,false,one('POST','platform.session.revoke')),
  r('admin.identityReviews','admin','/api/v1/admin/identity/reviews',G,false,one('GET','platform.identity-review.read')),
  r('admin.audit','admin','/api/v1/admin/audit/events',G,false,one('GET','platform.audit.read')),
  r('admin.services','admin','/api/v1/admin/operations/services',G,false,one('GET','platform.operations.read')),
  r('admin.events','admin','/api/v1/admin/operations/events',G,false,one('GET','platform.operations.read')),
  r('admin.pricing','admin','/api/v1/admin/pricing',G,false,one('GET','platform.pricing.read')),
  r('admin.updateProduct','admin','/api/v1/admin/pricing/products/:productSlug',P,false,one('POST','platform.pricing.manage')),
  r('admin.updatePrice','admin','/api/v1/admin/pricing/products/:productSlug/prices/:context',P,false,one('POST','platform.pricing.manage')),
  r('admin.demoRequests','admin','/api/v1/admin/demo-requests',G,false,one('GET','platform.demo.read')),
  r('admin.demoStatus','admin','/api/v1/admin/demo-requests/:requestId/status',P,false,one('POST','platform.demo.manage')),
  r('admin.organizationApplications','admin','/api/v1/admin/organization-applications',G,false,one('GET','platform.identity-review.read')),
  // Support's review of facilities that signed themselves up (P4, owner decision "alert + daily review").
  proposed(r('admin.selfServiceFacilities','admin','/api/v1/admin/self-service-facilities',G,false,
    one('GET','platform.identity-review.read'),
    `${SELF_SIGN_UP_NOVU} Query state: unreviewed (default; oldest activation first), reviewed (reviewed or released) or all `
    + '(newest first). Answers { items }, at most 200, each with its version and releasedAt, releasedByAccountId and '
    + 'releaseReason; since P4b also reviewGrantsRole, reviewableRoles, grantedRole, verificationMethod, '
    + 'administratorLicenceBody, administratorLicenceNumber, administratorLicenceRecordedAt, memberCount, '
    + 'pendingInvitationCount, probationEndsAt, breakGlassLast7d and deliveryFailuresLastDay.')),
  proposed(r('admin.selfServiceFacilityReview','admin','/api/v1/admin/self-service-facilities/:applicationId/review',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${SELF_SIGN_UP_NOVU} Since P4b it gives the facility full access and signs its administrator out once. Body { note `
    + "(8 to 500), grantedRole ('none', doctor, nurse, lab or pharmacist), verificationMethod (cac_registered_contact, "
    + 'officer_match, regulator_register, in_person or other), administratorLicence? { body, number } (required for a '
    + 'clinical role) } and If-Match with the version; no Idempotency-Key or step-up. Answers { applicationId, reviewedAt, '
    + 'version, grantedRole, sessionsRevoked }. 400 SELF_SERVICE_REVIEW_ROLE_INVALID, _LICENCE_REQUIRED, _LICENCE_INVALID; '
    + '404 SELF_SERVICE_FACILITY_NOT_FOUND; 409 VERSION_CONFLICT, SELF_SERVICE_FACILITY_ALREADY_REVIEWED, '
    + 'SELF_SERVICE_FACILITY_REVIEW_REQUIRES_ACTIVE (facility not active, or the administrator\'s account not active).')),
  // P4b: support changes a reviewed administrator's own clinical access, and ends a facility's first 30 days early.
  proposed(r('admin.selfServiceFacilityAdministratorRole','admin',
    '/api/v1/admin/self-service-facilities/:applicationId/administrator-role',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${STAFF_P4B_NOVU} Body { grantedRole, verificationMethod, administratorLicence?, reason (8 to 500) } and If-Match; `
    + 'answers { applicationId, version, grantedRole, sessionsRevoked }. 409 SELF_SERVICE_ADMINISTRATOR_ROLE_UNCHANGED, '
    + 'SELF_SERVICE_FACILITY_REVIEW_REQUIRES_ACTIVE, VERSION_CONFLICT; the review\'s 400s.')),
  proposed(r('admin.selfServiceFacilityEndProbation','admin',
    '/api/v1/admin/self-service-facilities/:applicationId/end-probation',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${STAFF_P4B_NOVU} Body { reason (8 to 500) } and If-Match; answers { applicationId, version, probationEndedAt }. 409 `
    + 'SELF_SERVICE_PROBATION_ALREADY_ENDED, VERSION_CONFLICT.')),
  // P4b: support's reads of a facility's staff and licences, and of an invitation by the reference its email quotes.
  proposed(r('admin.facilityStaff','admin','/api/v1/admin/facilities/:facilityId/staff',G,false,one('GET','platform.principal.read'),
    `${STAFF_P4B_NOVU} Audited, with or without success. 200 { facility { id, name, selfService { review, `
    + 'organizationType, productCode } | null }, members [...], invitations [...] }, each with full licence numbers, '
    + 'licenceKey, sameLicenceElsewhere, nameMismatch, attestedByName and attestedAt. 404 ADMIN_FACILITY_NOT_FOUND.')),
  // P4c: support's tools for orders between facilities: a facility's summary and listing, and finding and closing an order.
  proposed(r('admin.facilityOrderRouteSummary','admin','/api/v1/admin/facilities/:facilityId/order-route-summary',G,false,
    one('GET','platform.facility.read'),
    `${ORDER_ROUTES_P4C_NOVU} Also platform.admin.access; audited. 200 { facilityId, listed { value, byDefault, reason, setAt }, `
    + 'destination? { receivingTypes: (laboratory | pharmacy)[], review: pending | reviewed | released | governed | '
    + 'legacy } (since item 4, hid-system 0089: the types of its active, approved laboratory or pharmacy products, and its '
    + 'sign-up\'s review; the database\'s summary, which Identity passes through as it is, so any Identity sends it once '
    + '0089 is applied and none before), receivedAcceptedLifetime, receivedPatientsLifetime, '
    + 'counterparts [{ direction: sent | received, facilityId, facilityName, last30Days { <state>: count } }] }: no '
    + 'patient, no order content. 404 ADMIN_FACILITY_NOT_FOUND. With "We can\'t complete this order" (D18, hid-system '
    + '0091) the answer also carries notCompleted { last30Days, soonAfterAcceptance, afterSevenDays, '
    + 'laterReportedWrongPatient, byReason { <reason>: count } } (the orders it accepted and ended as not completed in '
    + 'the last 30 days: counts only; soonAfterAcceptance within 60 minutes of accepting with no accession, '
    + 'afterSevenDays 7 days or more after accepting, laterReportedWrongPatient later reported as accepted for the wrong '
    + 'person; byReason only the reasons that occur) and cannotComplete: true, both left out when they could not be read '
    + '(a schema without 0091); an earlier Identity sends neither.')),
  proposed(r('admin.facilityOrderDestination','admin','/api/v1/admin/facilities/:facilityId/order-destination',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${ORDER_ROUTES_P4C_NOVU} Lists the facility for orders from other facilities, or stops listing it; accepted work is `
    + 'unaffected. Body { listed, reason (8 to 500) }; 200 { facilityId, listed, setAt }. 404 ADMIN_FACILITY_NOT_FOUND '
    + '(also a facility without a laboratory or pharmacy product), 409 ORDER_ROUTE_DESTINATION_UNCHANGED.')),
  { ...proposed(r('admin.orderRoutesFind','admin','/api/v1/admin/order-routes',G,false,one('GET','platform.principal.read'),
    `${ORDER_ROUTES_P4C_NOVU} Audited. Finds by reference only: query reference (8 hexadecimal characters). 200 { items [{ `
    + 'routeId, reference, kind, version, effectiveState, orderingFacilityId, orderingFacilityName, receivingFacilityId, '
    + 'receivingFacilityName, createdAt, acceptedAt, endedAt, endedKind, accessEndsAt?, closable? }] } (accessEndsAt and '
    + 'closable since item 4, hid-system 0089: when the receiving facility\'s access ends, null before acceptance, and '
    + 'whether admin.orderRouteClose would act at the time of the Find; an earlier Identity, or a schema before 0089, omits '
    + 'both), at most 5. 400 '
    + 'ORDER_ROUTE_LOOKUP_INVALID '
    + '(also without a reference); 400 HEALTH_ID_NOT_ACCEPTED_IN_URL for a healthId query, since hid-system #116, before '
    + 'the permission check and with no audit row (a Health ID in an address is kept by access logs and browser history): '
    + 'by Health ID, use admin.orderRoutesSearch. With the wrong-patient report (item 3, hid-system 0088) endedKind may '
    + 'be wrong_patient, and the answer also carries wrongPatientReports: true (as does admin.orderRoutesSearch\'s); an '
    + 'earlier Identity sends no such field. With the late correction (D17, hid-system 0090) each row also carries '
    + 'correction (not_accepted | open | correctable | reported | receiver_released | too_late; receiver_released once the '
    + 'receiving facility was released from Health ID, so it can no longer act), correctableUntil (the deadline for open, '
    + 'correctable and too_late, then already past; null for not_accepted, reported and receiver_released) and '
    + 'wrongPatient { reportedAt, '
    + 'late } | null, and the answer lateCorrection: true (as does admin.orderRoutesSearch\'s); an earlier Identity sends '
    + 'none of these. With "We can\'t complete this order" (D18, hid-system 0091) endedKind may be receiving_unable '
    + '(cancelled, closable false, correction correctable), and the answer also carries cannotComplete: true (as does '
    + 'admin.orderRoutesSearch\'s); an earlier Identity sends no such field.')),
  requiredQuery: { GET: ['reference'] }, forbiddenQuery: { GET: ['healthId'] } },
  proposed(r('admin.orderRoutesSearch','admin','/api/v1/admin/order-routes/search',P,false,one('POST','platform.principal.read'),
    `${ORDER_ROUTES_P4C_NOVU} P4c review: finds orders as admin.orderRoutesFind, with the same permissions, audit row `
    + '(admin.order-routes.find) and answer (at most 5 by reference, 20 by Health ID), from the body { reference } or { '
    + 'healthId } (exactly one), so a Health ID is in no address. 400 ORDER_ROUTE_LOOKUP_INVALID; an unknown field 400 '
    + 'VALIDATION_FAILED.')),
  proposed(r('admin.orderRouteClose','admin','/api/v1/admin/order-routes/:routeId/close',P,false,one('POST','platform.facility.manage'),
    `${ORDER_ROUTES_P4C_NOVU} Closes an order between facilities at once: access ends at both, and both and the patient are `
    + 'told. Body { reason (8 to 500) } and If-Match with the version; 200 { routeId, version, effectiveState }. 404 '
    + 'ORDER_ROUTE_NOT_FOUND, 409 VERSION_CONFLICT, ORDER_ROUTE_ALREADY_CLOSED, 428 IF_MATCH_REQUIRED.')),
  // Item 3 (D11): support's list of wrong-patient reports, and its review of one.
  { ...proposed(r('admin.wrongPatientReports','admin','/api/v1/admin/wrong-patient-reports',G,false,one('GET','platform.facility.read'),
    `${WRONG_PATIENT_NOVU} Also platform.admin.access; audited (admin.wrong-patient-reports.list). Query status (unreviewed: `
    + 'every report not reviewed, flagged first, then oldest; recent: the last 90 days, newest first; at most 200) and '
    + 'facilityId? (the receiving facility that reported). 200 { items [{ reportId, version, routeId, reference, kind, '
    + 'receivingFacility { id, name }, orderingFacility { id, name }, reportedAt, reportedBy { accountId, name }, acceptedBy, '
    + 'sameMember, acceptedWith, acceptedAt, reason, note (support only), noteRemoved, stateBefore, resultsVoided, '
    + 'resultReportsMarked, dispensingReversed, specimensCollected, recordedBy [{ accountId, name }], reporterRecordedWork, '
    + 'flags (something_came_back, reporter_recorded_work, suspected_misuse, other_reason_nothing_recorded), '
    + 'facilityReportsLast30Days, memberReportsLast30Days, review: null | { reviewedAt, reviewedBy, actions, note } }] }: no '
    + 'patient and no order content. 400 WRONG_PATIENT_REPORTS_QUERY_INVALID; 404 ADMIN_FACILITY_NOT_FOUND; 503 '
    + 'ORDER_ROUTES_ADMIN_UNAVAILABLE. With the late correction (D17, hid-system 0090) items also carry late, '
    + 'endedKindBefore, discoveredBy, discoveredOn, reporterLateReportsLast30Days, orderingSenderActive and requiredActions '
    + '(referred_to_dpo, ordering_facility_told, or none: what the review requires), stateBefore may be cancelled, flags '
    + 'may also hold late_correction, patient_prompted and patient_reported_before, and the answer carries '
    + 'lateCorrection: true; an earlier Identity sends none of these.')),
  requiredQuery: { GET: ['status'] } },
  proposed(r('admin.wrongPatientReportReview','admin','/api/v1/admin/wrong-patient-reports/:reportId/review',P,false,
    one('POST','platform.facility.manage'),
    `${WRONG_PATIENT_NOVU} Also platform.admin.access. Marks a report reviewed, once: If-Match with its version and body { `
    + 'actions (one or more of ordering_facility_told, facility_contacted, staff_access_changed, facility_suspended, '
    + 'referred_to_dpo, or exactly [no_further_action]), note (8 to 500), removeNote? (the reporter\'s note becomes '
    + '"Removed by Health ID support at review.") }; no Idempotency-Key. 200 { reportId, version, reviewedAt, actions, '
    + 'noteRemoved }. 400 WRONG_PATIENT_REVIEW_INVALID; 404 WRONG_PATIENT_REPORT_NOT_FOUND; 409 VERSION_CONFLICT, '
    + 'WRONG_PATIENT_REPORT_ALREADY_REVIEWED; 428 IF_MATCH_REQUIRED; 503 ORDER_ROUTES_ADMIN_UNAVAILABLE. With the late '
    + 'correction (D17, hid-system 0090, owner decision D17-6): 400 WRONG_PATIENT_REVIEW_REFERRAL_REQUIRED when a late '
    + 'report\'s requiredActions are not all among the actions (a late report where something had come back, or a '
    + '"pretending" one, needs referred_to_dpo; one where something had come back, unless the ordering facility was '
    + 'released, also ordering_facility_told), with the problem member required naming the missing ones, comma-separated, '
    + 'referred_to_dpo first.')),
  { ...proposed(r('admin.staffInvitationFind','admin','/api/v1/admin/staff-invitations',G,false,one('GET','platform.principal.read'),
    `${STAFF_P4B_NOVU} Query reference (8 hexadecimal characters, any case). 200 { items [{ invitationId, reference, `
    + 'facilityId, facilityName, organizationId, status, roleCode, createdAt, expiresAt }] }, at most 5.')),
  requiredQuery: { GET: ['reference'] } },
  // P4 round 2 (R2): support frees a fraudulent or mistaken sign-up's CAC number and legal name for the real company.
  proposed(r('admin.selfServiceFacilityRelease','admin','/api/v1/admin/self-service-facilities/:applicationId/release',P,false,
    one('POST','platform.facility.manage'),
    `${SELF_SIGN_UP_NOVU} Body { reason (8 to 500), allowRetry? (boolean, default false) } and If-Match with the version; `
    + 'no Idempotency-Key or step-up. Only once every facility of the organization is suspended and the administrator\'s '
    + 'account disabled (409 SELF_SERVICE_FACILITY_RELEASE_REQUIRES_SUSPENSION otherwise). Answers { applicationId, '
    + 'releasedAt, version }. 404 SELF_SERVICE_FACILITY_NOT_FOUND, 409 SELF_SERVICE_FACILITY_ALREADY_RELEASED, 409 '
    + 'VERSION_CONFLICT. Unless allowRetry, its email and network can\'t start a sign-up for the CAC number and product for '
    + '7 days. Since P4b it also withdraws the facility\'s pending invitations, ends the memberships of the staff it '
    + 'added, their patients\' consents and their sessions.')),
  // P4 round 2 (R3, ranked and counted by R16): self-service applications not activated yet.
  proposed(r('admin.selfServiceApplications','admin','/api/v1/admin/self-service-applications',G,false,
    one('GET','platform.identity-review.read'),
    `${SELF_SIGN_UP_NOVU} No query. Answers { total, items }: at most 200 items, those holding their CAC number now first, `
    + 'then verified ones, then the newest; total counts every open one. Each: applicationId, version, productCode, '
    + 'organizationType, cacHint, organizationName (null until verified), administratorName, administratorEmail, status, '
    + 'verificationResult, emailVerified, submittedAt, lapsesAt (submittedAt + 24 h, or submittedAt when opened without a '
    + 'hold) and holdsCac.')),
  // R16: the same list for one CAC number, which goes in the body, out of access logs, as principals/search.
  proposed(r('admin.selfServiceApplicationSearch','admin','/api/v1/admin/self-service-applications/search',P,false,
    one('POST','platform.identity-review.read'),
    `${SELF_SIGN_UP_NOVU} Body { cacRegistrationNumber } (spaces removed, upper case, RC, BN or IT and 4 to 20 digits; 400 `
    + 'VALIDATION_FAILED otherwise). Answers { total, items } as the list, for that CAC number only.')),
  // R15: support lifts the 7-day refusals a rejection or release set for a CAC number and product.
  proposed(r('admin.selfServiceApplicationWaiveRefusal','admin','/api/v1/admin/self-service-applications/waive-refusal',P,
    false,one('POST','platform.facility.manage'),
    `${SELF_SIGN_UP_NOVU} Body { cacRegistrationNumber, productCode, reason (8 to 500) }; no If-Match, Idempotency-Key or `
    + 'step-up. Answers { waived: [{ applicationId, waivedAt, version }] }, one per refusal lifted. 404 '
    + 'SELF_SERVICE_REFUSAL_NOT_FOUND when none is in force.')),
  proposed(r('admin.selfServiceApplicationReject','admin','/api/v1/admin/self-service-applications/:applicationId/reject',P,false,
    one('POST','platform.facility.manage'),
    `${SELF_SIGN_UP_NOVU} Body { reason (8 to 500), allowRetry? (boolean, default false) } and If-Match with the version; `
    + 'no Idempotency-Key or step-up. Answers { applicationId, rejectedAt, version }. 404 SELF_SERVICE_APPLICATION_NOT_FOUND, '
    + '409 VERSION_CONFLICT. Unless allowRetry, its email and network then can\'t start a sign-up for the CAC number and '
    + 'product for 7 days.')),
  // Open sign-up on outreach.: support's "Outreach organisers" list, pausing a group, and rescuing a campaign whose only
  // admin has gone. There is no review route: Health ID does not check a group before its campaigns go live (Q38).
  proposed(r('admin.outreachOrganisers','admin','/api/v1/admin/outreach-organisers',G,false,one('GET','platform.facility.read'),
    `${OUTREACH_SIGNUP} Query status (active|suspended|all), all by default. 200 { organisers: [{ organizationId, `
    + 'facilityId, version, displayName, groupName, kind, registrationNumber, origin, organiserAccountId, organiserName, '
    + 'organiserEmail, phone, status (active|suspended), label (Unverified organiser|Paused), suspendedAt, suspensionReason, '
    + 'createdAt, termsVersion, members, pendingInvitations, campaigns, activeCampaigns }] }.')),
  proposed(r('admin.outreachOrganiserSuspend','admin','/api/v1/admin/outreach-organisers/:organizationId/suspend',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${OUTREACH_SIGNUP} If-Match with the list's version, else 428 OUTREACH_ADMIN_VERSION_REQUIRED. Body { reason (8 to 500) `
    + '}. 200 { organizationId, version, status: \'suspended\', label: \'Paused\', revokedRoles }; the group\'s roles are '
    + 'revoked. 409 OUTREACH_ORGANISER_ALREADY_SUSPENDED or OUTREACH_ORGANISER_VERSION_CONFLICT, 404 OUTREACH_ORGANISER_NOT_FOUND.')),
  proposed(r('admin.outreachCampaignClose','admin','/api/v1/admin/outreach-campaigns/:campaignId/close',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${OUTREACH_SIGNUP} If-Match with the campaign's version (its rowVersion), else 428 OUTREACH_ADMIN_VERSION_REQUIRED. Body `
    + '{ reason (8 to 500) }. 200 { campaignId, status: \'closed\', alreadyClosed }. 404 OUTREACH_CAMPAIGN_NOT_FOUND, 409 '
    + 'OUTREACH_CAMPAIGN_VERSION_CONFLICT.')),
  proposed(r('admin.outreachCampaignAdmins','admin','/api/v1/admin/outreach-campaigns/:campaignId/admins',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${OUTREACH_SIGNUP} Body { membershipId, reason (8 to 500) }. 200 { campaignId, membershipId, role: 'admin' }. 422 `
    + 'OUTREACH_CAMPAIGN_ADMIN_NOT_ELIGIBLE when the person is not an active member of the group.')),
  // Deleting one registered person's details sooner, at their request (the registration notice and organiser terms say
  // they can): find the registration, then delete it (0116 identity.admin_redact_outreach_registration, found with identity.admin_find_outreach_registrations).
  proposed(r('admin.outreachRegistrationSearch','admin','/api/v1/admin/outreach-registrations/search',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${OUTREACH_SIGNUP} A read sent as POST, so a phone number stays out of addresses. Body { organizationId, and `
    + 'temporaryPatientId or phone }. 200 { registrations: [{ caseId, groupName, campaignName, temporaryPatientId, createdAt, '
    + 'redacted }] }: where and when only, never the person\'s name, phone or notes; audited without the phone number. 400 '
    + 'OUTREACH_REGISTRATION_LOOKUP_INVALID.')),
  proposed(r('admin.outreachRegistrationRedact','admin','/api/v1/admin/outreach-registrations/:caseId/redact',P,false,
    one('POST','platform.facility.manage','platform.facility.unlock'),
    `${OUTREACH_SIGNUP} Body { reason (8 to 500) }. 200 { caseId, outcome: 'redacted' }. 409 `
    + 'OUTREACH_REGISTRATION_NOT_REDACTABLE (already deleted, or not found), 422 OUTREACH_REDACTION_INVALID.')),
  r('admin.verifyCac','admin','/api/v1/admin/organization-applications/:applicationId/verify-cac',P,false,one('POST','platform.facility.manage')),
  r('admin.approveApplication','admin','/api/v1/admin/organization-applications/:applicationId/approve',P,false,one('POST','platform.facility.manage','platform.principal.manage','platform.role.manage')),
  r('admin.rejectApplication','admin','/api/v1/admin/organization-applications/:applicationId/reject',P,false,one('POST','platform.facility.manage')),
  r('admin.integrations','admin','/api/v1/admin/integrations',G,false,one('GET','platform.integration.read')),
  r('admin.integration','admin','/api/v1/admin/integrations/:provider',G,false,one('GET','platform.integration.read')),
  r('admin.integrationAudit','admin','/api/v1/admin/integrations/:provider/audit',G,false,one('GET','platform.integration.read')),
  r('admin.integrationEnable','admin','/api/v1/admin/integrations/:provider/enable',P,false,one('POST','platform.integration.manage')),
  r('admin.integrationPause','admin','/api/v1/admin/integrations/:provider/pause',P,false,one('POST','platform.integration.manage')),
  r('admin.integrationConfiguration','admin','/api/v1/admin/integrations/:provider/configuration',P,false,one('POST','platform.integration.manage')),
  r('admin.integrationSelection','admin','/api/v1/admin/integrations/capabilities/:capability/selection',P,false,one('POST','platform.integration.manage')),
  r('admin.integrationFallback','admin','/api/v1/admin/integrations/capabilities/:capability/fallback',P,false,one('POST','platform.integration.manage')),
  r('admin.integrationTest','admin','/api/v1/admin/integrations/:provider/test',P,false,one('POST','platform.integration.test')),
  // Phase 4 Stage 2A platform security (hid-system 7cbbf98, ADR-038).
  r('admin.mfaStatus','admin','/api/v1/admin/mfa',G,false,one('GET','platform.admin.access')),
  r('admin.mfaStepUp','admin','/api/v1/admin/mfa/step-up',P,false,one('POST','platform.admin.access'),
    'TOTP only; server-side assurance lasts 5 minutes.'),
  r('admin.mfaRecoveryCodes','admin','/api/v1/admin/mfa/recovery-codes/regenerate',P,false,one('POST','platform.admin.access'),
    'Requires step-up. Returns new recovery codes once.'),
  r('admin.sessions','admin','/api/v1/admin/sessions',G,false,one('GET','platform.admin.access')),
  r('admin.sessionRevoke','admin','/api/v1/admin/sessions/:sessionId/revoke',P,false,one('POST','platform.admin.access')),
  r('admin.principalSessions','admin','/api/v1/admin/principals/:accountId/sessions',G,false,one('GET','platform.session.revoke')),
  r('admin.principalSessionRevoke','admin','/api/v1/admin/principals/:accountId/sessions/:sessionId/revoke',P,false,
    one('POST','platform.session.revoke')),
  r('admin.approvals','admin','/api/v1/admin/approvals',G,false,undefined,
    'Requires one of platform.role.manage, platform.mfa.reset or platform.audit.read.'),
  r('admin.superAdminRequest','admin','/api/v1/admin/principals/:accountId/super-admin-requests',P,false,
    one('POST','platform.role.manage')),
  r('admin.mfaResetRequest','admin','/api/v1/admin/principals/:accountId/mfa-reset-requests',P,false,
    one('POST','platform.mfa.reset')),
  r('admin.approvalDecision','admin','/api/v1/admin/approvals/:requestId/:decision',P,false,one('POST','platform.admin.access'),
    'decision is approve, reject or cancel. The backend decides who may decide.'),
  // Clinician self sign-up review (hid-system ADR-066, branch claude/clinician-self-signup at fa58e2b, not
  // merged): the verification queue. Step 1 and step 2 are made by two different Super Admins, neither of
  // whom works at the facility; each command needs step-up, If-Match, an Idempotency-Key and a reason.
  r('admin.clinicianApplications','admin','/api/v1/admin/clinician-applications',G,false,one('GET','platform.workforce.manage'),
    'Query state (open by default: the three undecided states, oldest first), cursor and limit (1-50, default 20).'),
  r('admin.clinicianApplication','admin','/api/v1/admin/clinician-applications/:applicationId',G,false,
    one('GET','platform.workforce.manage')),
  r('admin.clinicianApplicationAttest','admin','/api/v1/admin/clinician-applications/:applicationId/attest',P,false,
    one('POST','platform.workforce.manage'),
    'Step 1: the checklist, evidence reference, validity, a live code from the applicant\'s authenticator and a reason.'),
  r('admin.clinicianApplicationApprove','admin','/api/v1/admin/clinician-applications/:applicationId/approve',P,false,
    one('POST','platform.workforce.manage'), 'Step 2, by a Super Admin other than step 1\'s: attaches and grants the role.'),
  r('admin.clinicianApplicationReject','admin','/api/v1/admin/clinician-applications/:applicationId/reject',P,false,
    one('POST','platform.workforce.manage'), 'A decision code the applicant sees and a reason they never see.'),

  // The Partner Hub's administration in the admin console (hid-system EARN-1, contract section 10; proposed until
  // hid-system serves them). Every route also needs platform.admin.access. With PARTNER_HUB_ENABLED off they stay served,
  // except member create and invitation resend for a non-QA member, which answer 503. The contract's one-time import
  // (POST /imports, function 66) is not registered: the owner chose to start fresh (Q-O8 A, 4 Dec), so no screen sends it.
  proposed(r('admin.partnerOverview','admin',`${ADMIN_PARTNERS}/overview`,G,false,PARTNER_READ('GET'),
    `${EARN_1} Query includeQa. { counts, earnings, registrations (6 months), aggregatorPerformance }.`)),
  proposed(r('admin.partnerMembers','admin',`${ADMIN_PARTNERS}/members`,G,false,PARTNER_READ('GET'),EARN_ADMIN_LIST)),
  proposed(r('admin.partnerMember','admin',`${ADMIN_PARTNERS}/members/:memberId`,G,false,PARTNER_READ('GET'),
    `${EARN_1} AdminMemberRow with parentHistory and acceptances.`)),
  proposed(r('admin.partnerMemberCreate','admin',`${ADMIN_PARTNERS}/members`,P,false,PARTNER_MANAGE('POST'),
    `${EARN_1} ${EARN_WRITE} 201 { id, invitationId, invitationSent, replayed }. 409 EMAIL_IN_USE, 422 `
    + 'PARENT_NOT_ACTIVE_MASTER, QA_ADDRESS_REQUIRED, 429 INVITE_LIMIT.')),
  proposed(r('admin.partnerMemberUpdate','admin',`${ADMIN_PARTNERS}/members/:memberId`,['PATCH'],false,PARTNER_MANAGE('PATCH'),
    `${EARN_1} ${EARN_VERSIONED} email only while the member has no account (409 ALREADY_ACCEPTED); status and `
    + 'agentDisposition (409 MASTER_HAS_AGENTS).')),
  proposed(r('admin.partnerInvitationResend','admin',`${ADMIN_PARTNERS}/members/:memberId/invitation`,P,false,
    PARTNER_MANAGE('POST'), `${EARN_1} ${EARN_WRITE} {}; 202 { invitationId, invitationSent, replayed }. 409 ALREADY_ACCEPTED.`)),
  proposed(r('admin.partnerServices','admin',`${ADMIN_PARTNERS}/services`,G,false,PARTNER_READ('GET'),EARN_1)),
  proposed(r('admin.partnerServiceCreate','admin',`${ADMIN_PARTNERS}/services`,P,false,PARTNER_MANAGE('POST'),
    `${EARN_1} ${EARN_WRITE} 409 NAME_IN_USE.`)),
  proposed(r('admin.partnerServiceUpdate','admin',`${ADMIN_PARTNERS}/services/:serviceId`,['PATCH'],false,
    PARTNER_MANAGE('PATCH'), `${EARN_1} ${EARN_VERSIONED}`)),
  proposed(r('admin.partnerCategories','admin',`${ADMIN_PARTNERS}/categories`,G,false,PARTNER_READ('GET'),EARN_1)),
  proposed(r('admin.partnerCategoryCreate','admin',`${ADMIN_PARTNERS}/categories`,P,false,PARTNER_MANAGE('POST'),
    `${EARN_1} ${EARN_WRITE} 409 NAME_IN_USE.`)),
  proposed(r('admin.partnerCategoryUpdate','admin',`${ADMIN_PARTNERS}/categories/:categoryId`,['PATCH'],false,
    PARTNER_MANAGE('PATCH'), `${EARN_1} ${EARN_VERSIONED}`)),
  proposed(r('admin.partnerRules','admin',`${ADMIN_PARTNERS}/commission-rules`,G,false,PARTNER_READ('GET'),
    `${EARN_1} Query memberId, serviceId, ruleScope, status.`)),
  proposed(r('admin.partnerRuleCreate','admin',`${ADMIN_PARTNERS}/commission-rules`,P,false,PARTNER_MANAGE('POST'),
    `${EARN_1} ${EARN_WRITE} 409 RULE_EXISTS; 422 OVERRIDE_REQUIRES_MASTER, RATE_TOTAL_EXCEEDS_100.`)),
  proposed(r('admin.partnerRuleUpdate','admin',`${ADMIN_PARTNERS}/commission-rules/:ruleId`,['PATCH'],false,
    PARTNER_MANAGE('PATCH'), `${EARN_1} ${EARN_VERSIONED} 422 RATE_TOTAL_EXCEEDS_100.`)),
  proposed(r('admin.partnerRuleRevisions','admin',`${ADMIN_PARTNERS}/commission-rules/:ruleId/revisions`,G,false,
    PARTNER_READ('GET'), EARN_1)),
  proposed(r('admin.partnerLeads','admin',`${ADMIN_PARTNERS}/leads`,G,false,PARTNER_READ('GET'),
    earnAdminList('memberId, onboardingStatus, categoryId, serviceId, q, from, to (no status: a lead\'s status is onboardingStatus)'))),
  proposed(r('admin.partnerLead','admin',`${ADMIN_PARTNERS}/leads/:leadId`,G,false,PARTNER_READ('GET'),
    `${EARN_1} AdminLeadRow with statusHistory, duplicateReviews, commissions and activity.`)),
  proposed(r('admin.partnerLeadCreate','admin',`${ADMIN_PARTNERS}/leads`,P,false,PARTNER_MANAGE('POST'),
    `${EARN_1} ${EARN_WRITE} memberId required; duplicateReviewReason (at least 10) to go ahead over POTENTIAL_DUPLICATE.`)),
  proposed(r('admin.partnerLeadUpdate','admin',`${ADMIN_PARTNERS}/leads/:leadId`,['PATCH'],false,PARTNER_MANAGE('PATCH'),
    `${EARN_1} ${EARN_VERSIONED} memberId reassigns (422 QA_SIDE_MISMATCH across sides).`)),
  proposed(r('admin.partnerLeadLink','admin',`${ADMIN_PARTNERS}/leads/:leadId/customer-link`,['PUT'],false,
    PARTNER_MANAGE('PUT'), `${EARN_1} ${EARN_VERSIONED} { organizationId, facilityId?, applicationId? }.`)),
  proposed(r('admin.partnerLeadUnlink','admin',`${ADMIN_PARTNERS}/leads/:leadId/customer-link`,['DELETE'],false,
    PARTNER_MANAGE('DELETE'), `${EARN_1} ${EARN_VERSIONED}`)),
  proposed(r('admin.partnerCommissionPreview','admin',`${ADMIN_PARTNERS}/commission-previews`,P,false,PARTNER_LEDGER('POST'),
    `${EARN_1} Writes nothing, so no Idempotency-Key. { leadId, serviceId, amountKobo, transactionDate }; 200 { rows, `
    + 'totalKobo, previewSha256 }.')),
  proposed(r('admin.partnerTransactions','admin',`${ADMIN_PARTNERS}/transactions`,G,false,PARTNER_READ('GET'),
    earnAdminList('memberId, leadId, serviceId, q, from, to'))),
  proposed(r('admin.partnerTransactionRecord','admin',`${ADMIN_PARTNERS}/transactions`,P,false,PARTNER_LEDGER('POST'),
    `${EARN_1} ${EARN_WRITE} expectedPreviewSha256 from the preview is required; 409 PREVIEW_STALE means preview again.`)),
  proposed(r('admin.partnerCommissions','admin',`${ADMIN_PARTNERS}/commissions`,G,false,PARTNER_READ('GET'),
    earnAdminList('memberId, paymentStatus, from, to'))),
  proposed(r('admin.partnerAdjustmentRecord','admin',`${ADMIN_PARTNERS}/commissions/:commissionId/adjustments`,P,false,
    PARTNER_LEDGER('POST'), `${EARN_1} ${EARN_WRITE} { amountKobo (signed), reason }: a reason under 5 characters is 422 `
    + 'REASON_TOO_SHORT naming reason; 422 ADJUSTMENT_BELOW_ALLOCATED.')),
  proposed(r('admin.partnerPayments','admin',`${ADMIN_PARTNERS}/payments`,G,false,PARTNER_READ('GET'),
    earnAdminList('memberId, q, from, to'))),
  proposed(r('admin.partnerPayment','admin',`${ADMIN_PARTNERS}/payments/:paymentId`,G,false,PARTNER_READ('GET'),EARN_1)),
  proposed(r('admin.partnerPaymentRecord','admin',`${ADMIN_PARTNERS}/payments`,P,false,PARTNER_LEDGER('POST'),
    `${EARN_1} ${EARN_WRITE} FIFO allocation, or commissionIds; 422 PAYMENT_EXCEEDS_OUTSTANDING, COMMISSION_NOT_ELIGIBLE.`)),
  proposed(r('admin.partnerPaymentReverse','admin',`${ADMIN_PARTNERS}/payments/:paymentId/reversal`,P,false,
    PARTNER_LEDGER('POST'), `${EARN_1} ${EARN_WRITE} { reason }: under 10 characters is 422 REASON_TOO_SHORT; 409 `
    + 'PAYMENT_ALREADY_REVERSED.')),
  proposed(r('admin.partnerAgreements','admin',`${ADMIN_PARTNERS}/agreements`,G,false,PARTNER_READ('GET'),EARN_1)),
  proposed(r('admin.partnerAgreementPublish','admin',`${ADMIN_PARTNERS}/agreements`,P,false,PARTNER_MANAGE('POST'),
    `${EARN_1} ${EARN_WRITE} Published inactive. 409 AGREEMENT_VERSION_EXISTS.`)),
  proposed(r('admin.partnerAgreementActivate','admin',`${ADMIN_PARTNERS}/agreements/:version/activate`,P,false,
    PARTNER_MANAGE('POST'), `${EARN_1} ${EARN_WRITE} One way, in sequence order. 409 AGREEMENT_ALREADY_ACTIVE, AGREEMENT_SEQUENCE.`)),
  proposed(r('admin.partnerAcceptances','admin',`${ADMIN_PARTNERS}/acceptances`,G,false,PARTNER_READ('GET'),
    `${EARN_1} Query memberId, version.`)),
  proposed(r('admin.partnerSettings','admin',`${ADMIN_PARTNERS}/settings`,G,false,PARTNER_READ('GET'),EARN_1)),
  proposed(r('admin.partnerSettingsUpdate','admin',`${ADMIN_PARTNERS}/settings`,['PUT'],false,PARTNER_MANAGE('PUT'),
    `${EARN_1} ${EARN_VERSIONED}`)),
  proposed(r('admin.partnerActivity','admin',`${ADMIN_PARTNERS}/activity`,G,false,PARTNER_READ('GET'),
    `${EARN_1} Query memberId, action, from, to.`)),
  proposed(r('admin.partnerReport','admin',`${ADMIN_PARTNERS}/reports/:kind`,G,false,PARTNER_READ('GET'),
    `${EARN_1} The kinds of contract 9.1 over every member; query includeQa.`)),

  r('platform.live','platform','/gateway-health/live',G,true),
  r('platform.ready','platform','/gateway-health/ready',G,true),
]

export const NON_FRONTEND_ENDPOINTS: readonly string[] = [
  '/api/v1/auth/service-session', '/api/v1/identity/service/*',
  '/api/v1/ehr/internal/ocr/*', '/api/v1/lab/work-items/accept-ehr-order',
  '/api/v1/lab/imports/from-ocr', '/api/v1/pharmacy/work-items/accept-ehr-prescription',
  '/api/v1/pharmacy/imports/from-ocr', '/api/v1/notifications/otp',
  '/api/v1/notifications/emergency-contact-alert', '/api/v1/notifications/staff-invitation',
  // The empty, VAPID-signed push Identity's dispatcher asks notification-api to send (B6); the gateway does not route it.
  '/api/v1/notifications/web-push',
  // Paystack's own call to ehr-api (BILL-14, switched off), checked by its signature: never a browser's.
  '/api/v1/commercial/paystack/*',
  // Identity's appointment email (APPT-1, 0156), sent by notification-api for identity-api; the gateway does not route it.
  '/api/v1/notifications/appointment-notice',
  // This admin route exists but always returns INTEGRATION_CREDENTIAL_ROTATION_EXTERNAL.
  '/api/v1/admin/integrations/:provider/credential-reference',
]
const byName = new Map(HID_ENDPOINTS.map(descriptor => [descriptor.name, descriptor]))
export function findEndpoint(name: string): EndpointDescriptor | undefined { return byName.get(name) }
export function endpointsForService(service: HidService): EndpointDescriptor[] {
  return HID_ENDPOINTS.filter(descriptor => descriptor.service === service)
}
export const SERVICES_WITHOUT_CONTRACTS: readonly HidService[] = []
export function hasContracts(service: HidService): boolean {
  return HID_ENDPOINTS.some(descriptor => descriptor.service === service)
}

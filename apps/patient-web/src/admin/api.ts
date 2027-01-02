import { createApiClient, HidApiError, isHidApiError, NO_RETRY, sessionMark, type DownloadResult, type RequestSpec } from '@hid/http'
import { createRegisteredBrowserClient } from '@hid/api'
import { environment } from './env'
import { backendContract, usesNovuBackend } from '../backendContract'
import { eitherAborted } from '../eitherAborted'
import { inRefreshTurn, refreshInTurn, SESSION_QUESTION_TIMEOUT_MS, signOutInTurn, unlessRefused } from '../sessionRefreshTurn'
import { recordServerSessionEnd, recordSessionWindow, reportSessionEnded, serverSessionEnd } from './session-window'
import { announceAdminSessionChange } from './tabs'

export interface AdminActor {
  accountId: string
  subject: string
  displayName: string | null
  email: string | null
  platformRoles: string[]
  platformPermissions: string[]
}
export interface AdminSession { actor: AdminActor }
export interface Page<T> { items: T[]; page: number; pageSize: number; total: number }
/**
 * One page of a cursor-paged list (approvals, demo requests). `nextCursor` is
 * opaque and bound to the list and its filters; null on the last page.
 */
export interface CursorPage<T> { items: T[]; nextCursor: string | null }
export interface Versioned { version: number }
export interface Facility extends Versioned {
  id: string; organizationId: string; organizationName: string; name: string; code: string; status: string
  statusReason: string | null; statusChangedAt: string | null; createdAt: string; membershipCount: number
  /** The phone an emergency-contact alert gives for it, null when not set: Novu's read since hid-system #109 only. */
  alertPhoneE164?: string | null; alertPhoneUpdatedAt?: string | null
  /** QA item 16 (hid-system #433): true for the sealed QA tenant's facility. An Identity before #433 sends none. */
  qa?: boolean
}
/** `POST /admin/facilities/:id/alert-phone` (hid-system #109): the phone as stored, and the facility's new version. */
export interface FacilityAlertPhoneSaved extends Versioned { facilityId: string; alertPhoneE164: string | null; replayed: boolean }
/** `POST /admin/emergency-contacts/opt-out` (hid-system #109): how many contacts and patients, never who. */
export interface EmergencyContactOptOut { contacts: number; patients: number; replayed: boolean }
/**
 * A facility's designation for facility-assisted registration (hid-system main
 * f9dbaf0: #85, ADR-063). Version 0, with `designated` false and every other
 * value null, when it has none; that version creates the first one.
 */
export interface AssistedRegistrationDesignation {
  facilityId: string; designated: boolean; status: 'active' | 'suspended' | null; addressLine: string | null
  town: string | null; lga: string | null; state: string | null; hours: string | null; reason: string | null
  version: number; updatedAt: string | null
}
/** `AssistedRegistrationDesignationDto`: the location patients are shown, and the audited reason. */
export interface AssistedRegistrationDesignationInput {
  status: 'active' | 'suspended'; addressLine?: string; town: string; lga: string; state: string; hours?: string; reason: string
}
export interface AssistedRegistrationSaved { facilityId: string; status: 'active' | 'suspended'; version: number; replayed: boolean }
export interface PrincipalMembership { id: string; facilityId: string; facilityName: string; role: string; appRole: string; active: boolean }
export interface Principal extends Versioned {
  id: string; subject: string; email: string | null; displayName: string | null; status: string; createdAt: string
  platformRoles: string[]; activeSessionCount: number; memberships: PrincipalMembership[]
  /**
   * An active authenticator exists. A display hint: the reset command still
   * decides. Absent from an Identity build before hid-system Stage 4A.
   */
  mfaEnrolled?: boolean
  /** QA item 16 (hid-system #433): true for the sealed QA tenant's login (staff or patient). An Identity before #433 sends none. */
  qa?: boolean
}
export interface IdentityReview extends Versioned {
  id: string; facilityId: string; facilityName: string; maskedNin: string; provider: string; status: string
  candidateCount: number; createdAt: string; updatedAt: string
  /** QA item 16 (hid-system #433): true for the sealed QA tenant's case (one at a QA facility). An Identity before #433 sends none. */
  qa?: boolean
}
export interface AuditEvent {
  sequenceId: string; eventId: string; occurredAt: string; correlationId: string; actorType: string | null
  actorSubject: string | null; facilityId: string | null; action: string; outcome: string; resourceType: string | null
  resourceId: string | null; purposeOfUse: string | null; reason: string | null; sourceSystem: string | null
  /** QA item 16 (hid-system #433): true for the sealed QA tenant's event (at a QA facility or by a QA login). An Identity before #433 sends none. */
  qa?: boolean
}
export interface AuditEventPage { items: AuditEvent[]; nextBeforeSequenceId: string | null }
/** Backend filters for the platform audit (exact matches; dates are ISO instants). */
export interface AuditFilters {
  actor?: string; facilityId?: string; action?: string; correlationId?: string
  outcome?: 'success' | 'denied' | 'failure'; from?: string; to?: string
  /** The audited target, for example `facility`; `resourceId` needs it. */
  resourceType?: string; resourceId?: string
}
/**
 * An outreach group on support's list (open sign-up on outreach., owner decisions of 11 November 2026, and decision Q38:
 * Health ID does not check a group before its campaigns go live): the group, its organiser with the phone they gave,
 * whether it is paused, and what it has done. Its label is "Active", or "Paused".
 */
export interface OutreachOrganiser {
  organizationId: string
  facilityId: string
  /** The group's row version: pausing it sends it back as If-Match. */
  version: number
  displayName: string | null
  groupName: string
  kind: 'individual' | 'group' | string
  registrationNumber: string | null
  organiserName: string | null
  organiserEmail: string | null
  phone: string | null
  status: 'active' | 'suspended' | string
  label?: string
  suspendedAt: string | null
  createdAt: string | null
  termsVersion: string | null
  suspensionReason?: string | null
  campaigns: number
  activeCampaigns: number
  members: number
  pendingInvitations: number
}

/** The answer to a pause: the group's new version and status, and how many roles were taken away. */
export interface OutreachOrganiserChanged {
  organizationId: string
  version: number
  status: string
  label?: string
  revokedRoles?: number
}

/**
 * A registration at an outreach group as support's lookup shows it: where and when, never the person's name, phone or
 * notes. Support finds it from the group and the temporary ID or phone number the person gives.
 */
export interface OutreachRegistrationFound {
  caseId: string
  groupName: string
  campaignName: string | null
  temporaryPatientId: string
  createdAt: string
  /** Already deleted: nothing more to do. */
  redacted?: boolean
}

/** What a lookup matches on: the group, and the temporary ID or the phone number the person gives. */
export type OutreachRegistrationLookup = { organizationId: string } & ({ temporaryPatientId: string } | { phone: string })

export interface PlatformControl extends Versioned { controlKey: string; enabled: boolean; reason: string; updatedAt: string }
export interface CommercialProduct extends Versioned { slug: string; name: string; status: 'active' | 'coming_soon' | 'draft' | 'retired' }
export interface CommercialPrice extends Versioned { product_slug: string; context: string; visibility: 'fixed' | 'starting_from' | 'contact_sales' | 'custom_quote' | 'hidden'; amount_minor: number | null; currency: string; billing_period: string | null; unit: string | null; active: boolean }
export interface PricingCatalog { products: CommercialProduct[]; prices: CommercialPrice[] }
/**
 * Price proposals (docs/GROWTH_DASHBOARD_SPEC.md §4, not served yet): the growth role proposes a change to one
 * price; a different administrator with `platform.pricing.manage` approves (which applies it) or rejects it.
 */
export type PriceProposalStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'superseded'
export interface PriceTerms {
  visibility: CommercialPrice['visibility']; amountMinor: number | null; active: boolean
}
export interface PriceProposal extends Versioned {
  id: string; productSlug: string; context: string; currency: string; billingPeriod: string | null; unit: string | null
  current: PriceTerms; proposed: PriceTerms; priceVersion: number; reason: string
  proposedBy: NamedAccount; proposedAt: string; status: PriceProposalStatus | string
  decidedBy: NamedAccount | null; decidedAt: string | null; decisionNote: string | null
}
export interface PriceProposalList { items: PriceProposal[] }
/** What the growth role sends to propose a change to one price. */
export interface PriceProposalInput extends PriceTerms { productSlug: string; context: string; priceVersion: number; reason: string }

/** Who the Growth page is about: facilities (our customers) or patients. */
export type GrowthAudience = 'facility' | 'patient'
/** Products a facility is onboarded to, as the growth summary counts them. */
export type GrowthProduct = 'ehr' | 'pharmacy' | 'laboratory' | 'migrate' | 'outreach' | string
/**
 * `GET /admin/growth/summary?days=` (GROWTH_DASHBOARD_SPEC.md §1, `platform.growth.read`): totals only, no person. null means
 * the backend cannot measure that figure yet, which the page says instead of showing 0.
 */
export interface GrowthSummary {
  days: ActivityDays; generatedAt: string
  patients: { total: number; newInPeriod: number | null; prevNewInPeriod: number | null }
  staff: { activeMemberships: number; newInPeriod: number | null }
  facilities: Array<{ product: GrowthProduct; onboarded: number; newInPeriod: number | null; prevNewInPeriod: number | null }>
}
/** The steps of each funnel, in order (GROWTH_DASHBOARD_SPEC.md §2). */
export const FUNNEL_STEPS: Readonly<Record<GrowthAudience, ReadonlyArray<{ key: string; title: string }>>> = {
  facility: [
    { key: 'visits', title: 'Visited the website' },
    { key: 'started', title: 'Started sign-up or asked for a demo' },
    { key: 'submitted', title: 'Sent their application' },
    { key: 'verified', title: 'Email and CAC checked' },
    { key: 'approved', title: 'Approved' },
    { key: 'activated', title: 'Registered their first patient' },
  ],
  patient: [
    { key: 'visits', title: 'Visited the website' },
    { key: 'started', title: 'Started creating a Health ID' },
    { key: 'created', title: 'Created their Health ID' },
    { key: 'verified', title: 'Verified their identity' },
    { key: 'activated', title: 'Shared records with a facility' },
  ],
}
/** `GET /admin/growth/funnel?days=&audience=`: how many reached each step, for those who started in the period. */
export interface GrowthFunnel {
  days: ActivityDays; generatedAt: string; audience: GrowthAudience
  steps: Array<{ key: string; count: number | null }>
}
/** `GET /admin/growth/sources?days=&audience=`: where those people came from, first touch. */
export interface GrowthSources {
  days: ActivityDays; generatedAt: string; audience: GrowthAudience
  sources: Array<{ source: string; medium: string | null; campaign: string | null; visits: number | null; started: number; activated: number }>
}
export type DemoStatus = 'new' | 'contacted' | 'qualified' | 'closed'
/**
 * A demo request as `GET /admin/demo-requests` returns it (hid-system demo-requests.service.ts
 * DEMO_PROJECTION). The public site's referrals are demo requests with `sourceSection` 'referral':
 * the facility's type, location and contact are in `message`, the referrer's phone in `contactPhone`.
 */
export interface DemoRequest extends Versioned {
  id: string; contactName: string; contactEmail: string; contactPhone: string | null; contactRole: string | null
  organizationName: string | null; organizationType: string | null; productCode: string; message: string | null
  sourcePage: string | null; sourceSection: string | null; ctaLabel: string | null; status: DemoStatus; createdAt: string
}
export type ApplicationStatus = 'pending_verification' | 'ready_for_review' | 'approved' | 'rejected'
export interface OrganizationApplication extends Versioned {
  applicationId: string; productCode: string; organizationName: string | null; organizationType: string | null
  cacHint: string | null; administratorName: string | null; administratorEmail: string; status: ApplicationStatus | string
  verificationResult: string | null; verifiedOrganizationName: string | null; verifiedEntityType: string | null
  verifiedRegistrationDate: string | null; verifiedAddress: string | null; verifiedRegistryStatus: string | null
  profileCompanyName: string | null; profileEntityType: string | null; profileRegistrationDate: string | null
  profileAddress: string | null; profileRegistryStatus: string | null; profileState: string | null
  fieldSources: Record<string, string | null> | null; createdAt: string; verifiedAt: string | null; reviewedAt: string | null
  /** QA item 16 (hid-system #433): true for the sealed QA tenant's application (a QA facility's, from 0218's marker). An Identity before #433 sends none. */
  qa?: boolean
}
/**
 * Which facility sign-ups to list: the ones support has not checked yet (the default), the ones it has reviewed or
 * released, or both.
 */
export type SelfServiceFacilityState = 'unreviewed' | 'reviewed' | 'all'
/**
 * A facility that signed itself up (P4, Novu only): `GET /admin/self-service-facilities`, one row per activated
 * self-service application, at most 200: the unreviewed ones oldest activation first, the others newest first.
 * `version` is the application's, for the review and the release. `organizationName` is the verified legal name,
 * kept after a release renames the organization. The release fields come with P4 round 2 (absent before it).
 */
export interface SelfServiceFacility extends Versioned {
  applicationId: string; organizationId: string; organizationName: string; facilityId: string; facilityName: string
  facilityLifecycleStatus: string; productCode: string; organizationType: string; cacHint: string
  administratorName: string; administratorEmail: string; administratorAccountId: string | null
  administratorAccountStatus: string | null; activatedAt: string | null; reviewedAt: string | null
  reviewedByAccountId: string | null; reviewNote: string | null
  releasedAt?: string | null; releasedByAccountId?: string | null; releaseReason?: string | null
  /**
   * P4b (absent before it): the administrator's role support's review would give by default (null for 'other'), the
   * roles it may give, and what it gave; how support checked; the licence the administrator entered (full number, for
   * the register check); the facility's staff and invitations; the first 30 days' end; its emergency activations in the
   * last 7 days and invitation emails not delivered in the last day.
   */
  reviewGrantsRole?: string | null; reviewableRoles?: string[]; grantedRole?: string | null; verificationMethod?: string | null
  administratorLicenceBody?: string | null; administratorLicenceNumber?: string | null
  administratorLicenceRecordedAt?: string | null; memberCount?: number | null; pendingInvitationCount?: number | null
  probationEndsAt?: string | null; breakGlassLast7d?: number | null; deliveryFailuresLastDay?: number | null
}
/** How support checked a self-signed-up facility's administrator (P4b SPEC 3.5). */
export type SelfServiceVerificationMethod = 'cac_registered_contact' | 'officer_match' | 'regulator_register' | 'in_person' | 'other'
/** The administrator's own access support gives at review or changes after it: a clinical role, or none (P4b). */
export interface SelfServiceAdministratorAccess {
  grantedRole: 'none' | 'doctor' | 'nurse' | 'lab' | 'pharmacist'
  verificationMethod: SelfServiceVerificationMethod
  /** Required for a clinical role, absent for 'none'. */
  administratorLicence?: { body: string; number: string }
}
/** `POST /admin/self-service-facilities/:applicationId/review`; P4b adds what it granted and the sessions it ended. */
export interface SelfServiceFacilityReviewed extends Versioned { applicationId: string; reviewedAt: string; grantedRole?: string
  sessionsRevoked?: number }
/** `POST …/:applicationId/administrator-role` (P4b). */
export interface SelfServiceAdministratorRoleChanged extends Versioned { applicationId: string; grantedRole: string
  sessionsRevoked: number }
/** `POST …/:applicationId/end-probation` (P4b). */
export interface SelfServiceProbationEnded extends Versioned { applicationId: string; probationEndedAt: string | null }
/** One member or invitation in support's view of a facility's staff (P4b): full licence numbers and who vouched. */
export interface AdminFacilityStaffEntry {
  membershipId?: string; invitationId?: string; reference?: string; accountId: string | null; name: string | null
  email: string | null; roles: string[]; status: string | null; licenceBody: string | null; licenceNumber: string | null
  licenceKey: string | null; sameLicenceElsewhere: number; nameMismatch: boolean; attestedByAccountId: string | null
  attestedByName: string | null; verificationMethod: string | null; attestedAt: string | null; createdAt: string | null
}
/** `GET /admin/facilities/:facilityId/staff` (P4b). */
export interface AdminFacilityStaff {
  facility: { id: string; name: string; selfService: { review: string; organizationType: string | null; productCode: string | null } | null }
  members: AdminFacilityStaffEntry[]
  invitations: AdminFacilityStaffEntry[]
}
/** `GET /admin/staff-invitations?reference=` (P4b): at most 5. */
export interface FoundStaffInvitation {
  invitationId: string; reference: string; facilityId: string; facilityName: string; organizationId: string; status: string
  roleCode: string; createdAt: string | null; expiresAt: string | null
}
/**
 * Orders between facilities (Novu, P4c, SPEC-FINAL §10.4): a facility's summary for support, with no patient and no
 * order content. `listed` says whether it can receive orders from other facilities now, by default (its review
 * method) or as support last set it; the counts per counterpart facility are the last 30 days', by state.
 */
export interface FacilityOrderRouteSummary {
  facilityId: string
  listed: { value: boolean; byDefault: boolean; reason: string | null; setAt: string | null }
  /**
   * Novu since item 4 (hid-system 0089): what the facility is as a destination. `receivingTypes` are the types of its
   * active laboratory or pharmacy products whose application was approved; `review` is its sign-up's review ('pending',
   * 'reviewed' or 'released'), else 'governed' (approved by Health ID support), else 'legacy'. It is the database's own
   * (0089's summary), which Identity passes through as it is: any Identity sends it once 0089 is applied, and none before.
   * Read it only through `summaryDestination`.
   */
  destination?: { receivingTypes: string[]; review: DestinationReview }
  receivedAcceptedLifetime: number
  receivedPatientsLifetime: number
  counterparts: Array<{ direction: 'sent' | 'received' | string; facilityId: string; facilityName: string | null
    last30Days: Record<string, number> }>
  /**
   * D18 (hid-system 0091; absent from an earlier Identity, or from one whose schema has no 0091): the orders this
   * facility accepted and then ended because it couldn't complete them, last 30 days, as counts only (D18-11). Read it
   * only through `notCompletedCounts`.
   */
  notCompleted?: FacilityNotCompletedCounts
  /** D18: `true` from an Identity whose services serve "We can't complete this order"; an earlier one sends none. */
  cannotComplete?: boolean
}
/**
 * A facility's "can't complete" endings in the last 30 days (D18, C32): how many; how many within an hour of accepting
 * with nothing recorded; how many 7 days or more after accepting; how many were later reported as accepted for the wrong
 * person (D18-12); and how many for each reason code that occurred.
 */
export interface FacilityNotCompletedCounts {
  last30Days: number; soonAfterAcceptance: number; afterSevenDays: number; laterReportedWrongPatient: number
  byReason: Record<string, number>
}
/** A facility's sign-up review as a destination (C20's `destination.review`, item 4). */
export type DestinationReview = 'pending' | 'reviewed' | 'released' | 'governed' | 'legacy'
/** `POST /admin/facilities/:facilityId/order-destination`. */
export interface OrderDestinationSet { facilityId: string; listed: boolean; setAt: string | null }
/** One order between facilities, as support finds it by its reference or the patient's Health ID (C21). */
/**
 * Support's lookup (C21). With the wrong-patient report (item 3, hid-system 0088) Identity also answers
 * `wrongPatientReports: true`: a laboratory or pharmacy can then end an order it accepted for the wrong person, and the
 * Close form asks support to have it ended there first. An earlier Identity sends no such field (D15).
 */
export interface FoundOrderRoutes {
  items: FoundOrderRoute[]; wrongPatientReports?: boolean
  /** D17 (hid-system 0090): `true` from an Identity whose services serve the late correction; an earlier one sends none. */
  lateCorrection?: boolean
  /** D18 (hid-system 0091): `true` from an Identity whose services serve "We can't complete this order"; earlier, none. */
  cannotComplete?: boolean
}

export interface FoundOrderRoute extends Versioned {
  routeId: string; reference: string; kind: 'lab_request' | 'prescription' | string; effectiveState: string
  orderingFacilityId: string; orderingFacilityName: string; receivingFacilityId: string; receivingFacilityName: string
  createdAt: string | null; acceptedAt: string | null; endedAt: string | null; endedKind: string | null
  /**
   * Novu since item 4 (hid-system 0089): when the receiving facility's access ends (null before it was accepted), and
   * whether support's Close would act at the time of the Find. An earlier Identity, or a schema before 0089, sends
   * neither.
   */
  accessEndsAt?: string | null
  closable?: boolean
  /**
   * D17 (hid-system 0090; absent from an earlier Identity): what the receiving facility may still do about it
   * (`not_accepted`, `open`: in its window; `correctable`: ended or lapsed, before `correctableUntil`; `reported`;
   * `receiver_released`: the receiving facility was released from Health ID, so it can no longer act; `too_late`), until
   * when (already past for `too_late`; null for `not_accepted`, `reported` and `receiver_released`), and its report, if any.
   */
  correction?: 'not_accepted' | 'open' | 'correctable' | 'reported' | 'receiver_released' | 'too_late' | string
  correctableUntil?: string | null
  wrongPatient?: { reportedAt: string; late: boolean } | null
  /** QA item 16 (hid-system #433): true for the sealed QA tenant's order (between QA facilities). An Identity before #433 sends none. */
  qa?: boolean
}
/** `POST /admin/order-routes/:routeId/close`. */
export interface OrderRouteClosed extends Versioned { routeId: string; effectiveState: string }

/** Who did something, as support's list names them: an account and its display or staff name. */
export interface NamedAccount { accountId: string | null; name: string | null }
/**
 * A laboratory's or pharmacy's report that it accepted an order for someone who was not its patient (item 3, C26): no
 * patient and no order content. `note` is the reporter's, for support only (D7), or the fixed text once support removed
 * it at review (`noteRemoved`). `flags` are, in this order, `something_came_back`, `reporter_recorded_work`,
 * `suspected_misuse` and `other_reason_nothing_recorded`; the 30-day counts are the receiving facility's and the
 * accepting member's (D12).
 */
export interface WrongPatientReport extends Versioned {
  reportId: string; routeId: string; reference: string; kind: 'lab_request' | 'prescription' | string
  receivingFacility: { id: string; name: string | null }; orderingFacility: { id: string; name: string | null }
  reportedAt: string; reportedBy: NamedAccount; acceptedBy: NamedAccount; sameMember: boolean
  acceptedWith: 'health_id' | 'date_of_birth_with_reference' | 'date_of_birth' | string; acceptedAt: string | null
  reason: 'wrong_order_chosen' | 'someone_elses_details' | 'suspected_misuse' | 'other' | string
  note: string; noteRemoved: boolean; stateBefore: 'accepted' | 'completed' | string
  resultsVoided: number; resultReportsMarked: number; dispensingReversed: boolean; specimensCollected: number
  recordedBy: NamedAccount[]; reporterRecordedWork: boolean; flags: string[]
  facilityReportsLast30Days: number; memberReportsLast30Days: number
  review: null | { reviewedAt: string; reviewedBy: NamedAccount; actions: string[]; note: string }
  /**
   * D17 (hid-system 0090; absent from an earlier Identity): whether it was reported after the order had ended (`late`),
   * how the order had ended before (`endedKindBefore`, null when its time had only run out), how and when the reporting
   * facility found out, the reporter's late reports in 30 days, whether the clinician who sent the order is still active
   * at the ordering facility, and what the review requires (`requiredActions`: `referred_to_dpo` and
   * `ordering_facility_told`, in that order, or none). `flags` may then also hold `late_correction`, `patient_prompted`
   * and `patient_reported_before`; `stateBefore` may be `cancelled`.
   */
  late?: boolean; endedKindBefore?: string | null
  discoveredBy?: 'patient' | 'ordering_facility' | 'own_check' | 'support' | 'other' | string | null
  discoveredOn?: string | null; reporterLateReportsLast30Days?: number; orderingSenderActive?: boolean
  requiredActions?: string[]
  /** QA item 16 (hid-system #433): true for the sealed QA tenant's report (an order between QA facilities). An Identity before #433 sends none. */
  qa?: boolean
}
/** Support's list of wrong-patient reports (C26); `lateCorrection: true` from an Identity that serves D17 (CT3). */
export interface WrongPatientReports { items: WrongPatientReport[]; lateCorrection?: boolean }
/** What support records at review (C27): one or more actions, or exactly `no_further_action`. */
export type WrongPatientReviewAction = 'ordering_facility_told' | 'facility_contacted' | 'staff_access_changed'
  | 'facility_suspended' | 'referred_to_dpo' | 'no_further_action'
/** `POST /admin/wrong-patient-reports/:reportId/review`. */
export interface WrongPatientReportReviewed extends Versioned {
  reportId: string; reviewedAt: string; actions: string[]; noteRemoved: boolean
}

/** `POST /admin/self-service-facilities/:applicationId/release`. */
export interface SelfServiceFacilityReleased extends Versioned { applicationId: string; releasedAt: string }
/**
 * A self-service application not activated yet (P4 round 2, Novu only): `GET /admin/self-service-applications`, at
 * most 200: since hid-system's R16, those holding their CAC number now first, then verified ones, then the newest.
 * It holds its CAC number and product until `lapsesAt`, 24 hours from `submittedAt`; one opened without a hold (its
 * email or network had a sign-up for that CAC number and product closed in the last 7 days, R15) holds nothing, and
 * its `lapsesAt` is `submittedAt`. `holdsCac` says whether it holds them now (R16; absent from an Identity before it).
 * `organizationName` is the verified legal name, null until the CAC is verified.
 */
export interface SelfServiceApplication extends Versioned {
  applicationId: string; productCode: string; organizationType: string; cacHint: string; organizationName: string | null
  administratorName: string; administratorEmail: string; status: 'pending_verification' | 'ready_for_review' | string
  verificationResult: string | null; emailVerified: boolean; submittedAt: string; lapsesAt: string; holdsCac?: boolean
}
/**
 * One read of the open applications: `total` counts every open one that matches, beyond the 200 listed (R16; absent
 * from an Identity before it).
 */
export interface SelfServiceApplicationList { total?: number; items: SelfServiceApplication[] }
/** `POST /admin/self-service-applications/:applicationId/reject`. */
export interface SelfServiceApplicationRejected extends Versioned { applicationId: string; rejectedAt: string }
/** The products a facility can sign itself up for, which a refusal is for. */
export type SelfServiceProduct = 'ehr' | 'migrate' | 'laboratory' | 'pharmacy'
/** `POST /admin/self-service-applications/waive-refusal` (R15): one entry per 7-day refusal lifted. */
export interface SelfServiceRefusalsWaived { waived: Array<Versioned & { applicationId: string; waivedAt: string }> }
export interface IntegrationProvider extends Versioned {
  provider: string; name: string; enabled: boolean; health: string; managementMode: string; availableActions: string[]
  capabilities?: string[]; activeCapabilities?: string[]
  operationGates?: Array<{ operation: string; state: string; detail: string }>
  /** Non-secret settings only; the backend filters the stored configuration. */
  configuration?: Record<string, string>
  /** Credential state only; never a credential value. */
  credential?: { state: string; rotationSupported: boolean }
  lastTestedAt?: string | null; lastSuccessfulTestAt?: string | null; lastFailedTestAt?: string | null
}
export interface IntegrationCapability extends Versioned { capability: string; activeProvider: string | null; fallbackProvider: string | null; eligibleProviders: string[] }
export interface IntegrationCatalog { items: IntegrationProvider[]; capabilities: IntegrationCapability[] }
export interface IntegrationEvent {
  eventId: string; action: string; occurredAt: string; actorAccountId: string | null; correlationId: string
  capability: string | null; reason: string | null; outcome: string
}
/** `GET /admin/overview` (hid-system AdminService.overview). */
export interface PlatformOverview {
  registeredPatients: number; facilities: number; verifiedFacilities: number; suspendedFacilities: number
  activeStaffMemberships: number; pendingIdentityReviews: number
}
/** The periods `GET /admin/overview/activity` accepts; any other refuses with 400. */
export type ActivityDays = 7 | 30 | 90
/**
 * `GET /admin/overview/activity?days=` (super admin only, `platform.dashboard.read`; every read is audited).
 * Counts are for the period unless named otherwise; null means the backend cannot measure it yet. Names, emails and
 * Health IDs arrive already shortened ("Ada O.", "a***@gmail.com", "HID-7K…M9"): full values never leave the database.
 */
export interface PlatformActivityBase {
  days: ActivityDays
  generatedAt: string
  people: {
    accounts: number; verifiedPct: number | null; profilesCompletePct: number | null; activeInPeriod: number
    sharedWithFacility: number; accessPins: number; newInPeriod: number; prevNewInPeriod: number
  }
  care: {
    healthRecords: number | null; visits: number | null; labRequests: number | null; prescriptions: number | null
    emergencyAccess: number; outreachSignups: number
  }
  migrateAsk: { pagesRead: number | null; recordsMoved: number | null; questionsAnswered: number | null; answersWithSourcesPct: number | null }
  daily: Array<{ date: string; signups: number; activeAccounts: number }>
  recentSignups: Array<{ name: string; email: string; healthId: string; profilePct: number; status: 'verified' | 'pending' | 'suspended'; createdAt: string }>
  /** `document` is the kind of file only (hid-system#216): no part of its name leaves the database. */
  recentUploads: Array<{ document: UploadKind; patient: string; facility: string; sizeBytes: number; scan: 'clean' | 'pending' | 'refused'; createdAt: string }>
}
/** The activity answer with what the monitoring plan of 3 Dec 2026 adds (ActivityAdditions, below). */
export type PlatformActivity = PlatformActivityBase & ActivityAdditions
/** What `recentUploads[].document` can be. */
export type UploadKind = 'PDF' | 'Image' | 'Word' | 'Document'
/**
 * `GET /admin/operations/health` (super admin only, `platform.dashboard.read`; monitoring plan of 3 Dec 2026): one
 * snapshot of the platform's health, read by the backend from AWS (CloudWatch alarms and metrics, ECS, AWS Backup,
 * Budgets, the release receipts in S3, the daily rescan's SSM status) and from Health ID's own database, cached for 60
 * seconds. Counts and states only: never a row, an id or a correlation id. Each section is on its own `ok` with its
 * data, or `unavailable` with a fixed reason code, so one source that cannot be read leaves the others on screen.
 * parseOperationsHealth keeps only the fields named here. 503 `not_configured` or 404 until the backend serves it.
 */
export type HealthSection<T> = { state: 'ok'; data: T } | { state: 'unavailable'; reason: string }
/** The data a health section carries when it answered. */
type SectionData<S> = S extends HealthSection<infer T> ? T : never
export type AlarmGroup = 'services' | 'database' | 'messages' | 'events' | 'jobs' | 'ocr' | 'documents' | 'edge' | 'other'
export interface HealthAlarms { firingCount: number; okCount: number; firing: Array<{ name: string; group: AlarmGroup; since: string | null }> }
export interface HealthServices { items: Array<{ name: string; running: number; desired: number }> }
export interface HealthErrors {
  windowHours: number; byService: Array<{ service: string; serverErrors: number }>; gatewayErrorRatePct: number | null
}
export interface HealthMessages { failed24h: number; byCode: Array<{ code: string; count: number }> }
/**
 * Handled failures the services logged as `hid.abnormality` in the window (24 hours), by fixed code: the breakdown of
 * the one abnormalities alarm. The same code is logged at most once a minute per running task, so a count is minutes
 * with that failure, not single failures.
 */
export interface HealthAbnormalities { windowHours: number; total: number; byCode: Array<{ code: string; count: number }> }
export interface HealthEvents { pending: number; retrying: number; failedTerminal: number }
/** `off`: the job is switched off (its feature is off, or its service runs no tasks), so it has no alarm to read. */
export type JobState = 'ok' | 'late' | 'failing' | 'off'
export interface HealthJobs { items: Array<{ name: string; lastCompletedAt: string | null; state: JobState }> }
export interface HealthDatabase { cpuPct: number | null; freeStorageGiB: number | null; connections: number | null }
export type BackupState = 'COMPLETED' | 'FAILED' | 'RUNNING' | 'NONE'
export interface HealthBackups { lastJobAt: string | null; lastState: BackupState }
/** `pending` is null when the scanner has not reported how many files wait (not known yet, never zero). */
export interface HealthDocumentScanning { pending: number | null; threatsFound: number; needsPerson: number }
export type ReleaseStatus = 'deployed' | 'failed' | 'rolled_back' | 'in_progress'
export interface ReleaseState { releaseId: string; status: ReleaseStatus; at: string | null }
export interface HealthRelease { backend: ReleaseState | null; website: ReleaseState | null }
export type SecurityScanStatus = 'clean' | 'findings' | 'incomplete' | 'missed'
export interface SecurityScan {
  status: SecurityScanStatus; generatedAt: string | null; scannedCount: number | null; notScannedCount: number | null
  grypeDbBuilt: string | null; approvalsExpireAt: string | null; findingsHigh: number | null; findingsCritical: number | null
}
export interface HealthCost { monthToDateUsd: number | null; budgetUsd: number | null; forecastUsd: number | null }
/**
 * `GET /admin/operations/security-findings` (super admin only, `platform.dashboard.read`; owner decision of 7 Dec 2026):
 * the rows behind the security scan card, from the private report the daily image rescan saves in AWS. Its own route,
 * so the shared health snapshot stays counts only and the overview never reads a row. At most 500 rows, Critical first;
 * `stale` when the daily scan has not reported for more than 36 hours. Nothing beyond the fields named here is kept.
 */
export type SecurityFindingSeverity = 'Critical' | 'High'
export type SecurityFindingFixState = 'fixed' | 'not-fixed' | 'wont-fix' | 'unknown'
export interface SecurityFinding {
  service: string; id: string; severity: SecurityFindingSeverity; package: string | null; packageType: string | null
  installed: string | null; fixedIn: string[]; fixState: SecurityFindingFixState
  /** A fixed code for why the finding is listed; the page says it in words, and an unknown code in general words. */
  reasonCode: string
  /** An advisory on a known https site, or null. */
  advisoryUrl: string | null
}
export interface SecurityFindingsReport {
  generatedAt: string; status: 'clean' | 'findings' | 'incomplete'; stale: boolean
  grypeDbBuilt: string | null; approvalsExpireAt: string | null
  counts: { scanned: number; notScanned: number; high: number; critical: number }
  services: Array<{ service: string; scanned: boolean; notScannedCode: string | null; revision: string | null }>
  findings: SecurityFinding[]
  truncated: boolean; totalFindings: number
}
export interface OperationsHealth {
  generatedAt: string | null
  alarms: HealthSection<HealthAlarms>
  services: HealthSection<HealthServices>
  errors: HealthSection<HealthErrors>
  messages: HealthSection<HealthMessages>
  abnormalities: HealthSection<HealthAbnormalities>
  events: HealthSection<HealthEvents>
  jobs: HealthSection<HealthJobs>
  database: HealthSection<HealthDatabase>
  backups: HealthSection<HealthBackups>
  documentScanning: HealthSection<HealthDocumentScanning>
  release: HealthSection<HealthRelease>
  securityScan: HealthSection<SecurityScan>
  cost: HealthSection<HealthCost>
}
/** The reason a section that is there but cannot be read is given: the card says it could not be read. */
export const UNREADABLE = 'UNREADABLE'

type Json = Record<string, unknown>
const record = (value: unknown): Json | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : null
/** A count: a whole number, not negative. Anything else is not one. */
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
const figure = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null
const when = (value: unknown): string | null => typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null
/** A name as the backend sends it: plain text, short; anything else is not shown. */
const PLAIN_TEXT = /^[\p{L}\p{N}\p{P}\p{Zs}]+$/u
const shortText = (value: unknown, max = 120): string | null => typeof value === 'string' && value.length <= max && PLAIN_TEXT.test(value) ? value : null
const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null => (values as readonly unknown[]).includes(value) ? value as T : null
/** A fixed code (a reason, a safe_code): capitals, digits and underscores only. */
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/
const code = (value: unknown): string | null => typeof value === 'string' && CODE.test(value) ? value : null
/** A message failure or abnormality code, bounded as identity-api bounds it (FAILURE_CODE there). */
export const FAILURE_CODE = /^[A-Z][A-Z0-9_]{1,79}$/
const failureCode = (value: unknown): string | null => typeof value === 'string' && FAILURE_CODE.test(value) ? value : null
/** Codes and their counts, as the messages and abnormalities sections list them; a row that is not one is left out. */
const codeCounts = (value: unknown) => items(value, item => {
  const name = failureCode(item.code)
  const times = count(item.count)
  return name && times !== null ? { code: name, count: times } : null
})
function items<T>(value: unknown, read: (item: Json) => T | null): T[] | null {
  if (!Array.isArray(value)) return null
  return value.flatMap(item => { const json = record(item); const read_ = json ? read(json) : null; return read_ === null ? [] : [read_] })
}

const ALARM_GROUPS: readonly AlarmGroup[] = ['services', 'database', 'messages', 'events', 'jobs', 'ocr', 'documents', 'edge', 'other']
const JOB_STATES: readonly JobState[] = ['ok', 'late', 'failing', 'off']
const BACKUP_STATES: readonly BackupState[] = ['COMPLETED', 'FAILED', 'RUNNING', 'NONE']
const RELEASE_STATUSES: readonly ReleaseStatus[] = ['deployed', 'failed', 'rolled_back', 'in_progress']
const SCAN_STATUSES: readonly SecurityScanStatus[] = ['clean', 'findings', 'incomplete', 'missed']

function release(value: unknown): ReleaseState | null {
  const json = record(value)
  const id = json ? shortText(json.releaseId, 80) : null
  const status = json ? oneOf(RELEASE_STATUSES, json.status) : null
  return json && id && status ? { releaseId: id, status, at: when(json.at) } : null
}

/** Each section's reader: its data, or null when it is not what the contract says (the card says it could not be read). */
const SECTION_READERS: { [K in Exclude<keyof OperationsHealth, 'generatedAt'>]: (data: Json) => SectionData<OperationsHealth[K]> | null } = {
  alarms: data => {
    const firing = items(data.firing, item => {
      const name = shortText(item.name, 255)
      return name ? { name, group: oneOf(ALARM_GROUPS, item.group) ?? 'other', since: when(item.since) } : null
    })
    const firingCount = count(data.firingCount)
    const okCount = count(data.okCount)
    return firing && firingCount !== null && okCount !== null ? { firingCount, okCount, firing } : null
  },
  services: data => {
    const list = items(data.items, item => {
      const name = shortText(item.name, 80)
      const running = count(item.running)
      const desired = count(item.desired)
      return name && running !== null && desired !== null ? { name, running, desired } : null
    })
    return list ? { items: list } : null
  },
  errors: data => {
    const byService = items(data.byService, item => {
      const service = shortText(item.service, 80)
      const serverErrors = count(item.serverErrors)
      return service && serverErrors !== null ? { service, serverErrors } : null
    })
    const windowHours = count(data.windowHours)
    return byService && windowHours !== null ? { windowHours, byService, gatewayErrorRatePct: figure(data.gatewayErrorRatePct) } : null
  },
  messages: data => {
    const byCode = codeCounts(data.byCode)
    const failed24h = count(data.failed24h)
    return byCode && failed24h !== null ? { failed24h, byCode } : null
  },
  abnormalities: data => {
    const byCode = codeCounts(data.byCode)
    const windowHours = count(data.windowHours)
    const total = count(data.total)
    return byCode && windowHours !== null && total !== null ? { windowHours, total, byCode } : null
  },
  events: data => {
    const pending = count(data.pending)
    const retrying = count(data.retrying)
    const failedTerminal = count(data.failedTerminal)
    return pending !== null && retrying !== null && failedTerminal !== null ? { pending, retrying, failedTerminal } : null
  },
  jobs: data => {
    const list = items(data.items, item => {
      const name = shortText(item.name, 80)
      const state = oneOf(JOB_STATES, item.state)
      return name && state ? { name, state, lastCompletedAt: when(item.lastCompletedAt) } : null
    })
    return list ? { items: list } : null
  },
  database: data => ({ cpuPct: figure(data.cpuPct), freeStorageGiB: figure(data.freeStorageGiB), connections: count(data.connections) }),
  backups: data => {
    const lastState = oneOf(BACKUP_STATES, data.lastState)
    return lastState ? { lastState, lastJobAt: when(data.lastJobAt) } : null
  },
  documentScanning: data => {
    // pending may be null (the scanner has not reported it): the other figures still show.
    const pending = data.pending === null ? null : count(data.pending)
    const threatsFound = count(data.threatsFound)
    const needsPerson = count(data.needsPerson)
    return (pending !== null || data.pending === null) && threatsFound !== null && needsPerson !== null ? { pending, threatsFound, needsPerson } : null
  },
  release: data => {
    const backend = release(data.backend)
    const website = release(data.website)
    return backend || website ? { backend, website } : null
  },
  securityScan: data => {
    const status = oneOf(SCAN_STATUSES, data.status)
    return status ? {
      status, generatedAt: when(data.generatedAt), scannedCount: count(data.scannedCount), notScannedCount: count(data.notScannedCount),
      grypeDbBuilt: when(data.grypeDbBuilt), approvalsExpireAt: when(data.approvalsExpireAt), findingsHigh: count(data.findingsHigh),
      findingsCritical: count(data.findingsCritical),
    } : null
  },
  cost: data => ({ monthToDateUsd: figure(data.monthToDateUsd), budgetUsd: figure(data.budgetUsd), forecastUsd: figure(data.forecastUsd) }),
}

function section<T>(value: unknown, read: (data: Json) => T | null): HealthSection<T> {
  const json = record(value)
  if (json?.state === 'unavailable') return { state: 'unavailable', reason: code(json.reason) ?? UNREADABLE }
  const data = json?.state === 'ok' ? record(json.data) : null
  const parsed = data ? read(data) : null
  return parsed === null ? { state: 'unavailable', reason: UNREADABLE } : { state: 'ok', data: parsed }
}

/**
 * The health snapshot, keeping only the contract's fields: a section that is missing or not the contract's shape reads
 * as unavailable (UNREADABLE), never as zero. An answer that is not an object at all is an error (the page says it
 * could not check).
 */
export function parseOperationsHealth(value: unknown): OperationsHealth {
  const json = record(value)
  if (!json) throw new Error('The health snapshot could not be read.')
  const read = <K extends keyof typeof SECTION_READERS>(key: K) =>
    section(json[key], SECTION_READERS[key] as (data: Json) => SectionData<OperationsHealth[K]> | null) as OperationsHealth[K]
  return {
    generatedAt: when(json.generatedAt),
    alarms: read('alarms'), services: read('services'), errors: read('errors'), messages: read('messages'),
    abnormalities: read('abnormalities'), events: read('events'),
    jobs: read('jobs'), database: read('database'), backups: read('backups'), documentScanning: read('documentScanning'),
    release: read('release'), securityScan: read('securityScan'), cost: read('cost'),
  }
}

const REPORT_STATUSES: readonly SecurityFindingsReport['status'][] = ['clean', 'findings', 'incomplete']
const SEVERITIES: readonly SecurityFindingSeverity[] = ['Critical', 'High']
const FIX_STATES: readonly SecurityFindingFixState[] = ['fixed', 'not-fixed', 'wont-fix', 'unknown']
/** The 14 images the daily rescan judges, as identity-api lists them: the 12 release components, the migration image and the token helper. */
const RESCAN_TARGETS: readonly string[] = ['identity-api', 'ehr-api', 'lab-api', 'pharmacy-api', 'ocr-api', 'ocr-worker', 'outreach-api',
  'notification-api', 'notification-worker', 'event-dispatcher', 'gateway', 'support-api', 'database-migration', 'workload-token-agent']
const rescanTarget = (value: unknown): string | null => oneOf(RESCAN_TARGETS, value)
/** A weakness id: a CVE, a GitHub advisory, or another advisory database's id (DLA-1234-1, ALPINE-...). */
const WEAKNESS_ID = /^(CVE-\d{4}-\d{4,7}|GHSA(-[23456789cfghjmpqrvwx]{4}){3}|[A-Z][A-Z0-9]{1,15}-[A-Za-z0-9.:_-]{1,48})$/
const REVISION = /^[0-9a-f]{12}$/
/** Report text that names AWS resources is never kept, whatever else it says. */
const AWS_TEXT = /arn:|rescan-reports|s3:\/\/|amazonaws\.com/i
/** Control and bidirectional formatting characters are never report text, as identity-api checks it (NOT_PLAIN there). */
// eslint-disable-next-line no-control-regex -- the characters refused are the control characters themselves
const NOT_PLAIN = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/
/**
 * A package name or version as the report sends it. Any printable text is one, as on the server: Debian versions
 * (2.41-12+deb13u1, 1.0~rc2) and package names (libstdc++6) carry + and ~, which are not punctuation.
 */
const reportText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value && !NOT_PLAIN.test(value)
    && !AWS_TEXT.test(value) ? value : null
/** The advisory sites a finding may link to: https on these hosts, under these paths, as the daily rescan allows. */
const ADVISORY_SITES: Readonly<Record<string, string>> = {
  'nvd.nist.gov': '/', 'github.com': '/advisories/', 'security-tracker.debian.org': '/', 'ubuntu.com': '/security/',
  'security.alpinelinux.org': '/', 'osv.dev': '/',
}
function advisoryUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 512) return null
  let url: URL
  try { url = new URL(value) } catch { return null }
  const prefix = Object.hasOwn(ADVISORY_SITES, url.hostname) ? ADVISORY_SITES[url.hostname] ?? null : null
  if (url.protocol !== 'https:' || url.username || url.password || url.port || prefix === null || !url.pathname.startsWith(prefix)) return null
  return url.href
}
/** Every row read, or null when any row is not one: security rows are never silently left out. */
function everyRow<T>(value: unknown, read: (item: Json) => T | null): T[] | null {
  if (!Array.isArray(value)) return null
  const rows: T[] = []
  for (const item of value) {
    const json = record(item)
    const row = json ? read(json) : null
    if (row === null) return null
    rows.push(row)
  }
  return rows
}

function securityFinding(item: Json): SecurityFinding | null {
  const service = rescanTarget(item.service)
  const id = typeof item.id === 'string' && WEAKNESS_ID.test(item.id) ? item.id : null
  const severity = oneOf(SEVERITIES, item.severity)
  if (!service || !id || !severity) return null
  const fixedIn = Array.isArray(item.fixedIn) ? item.fixedIn.flatMap(version => { const text = reportText(version, 128); return text ? [text] : [] }).slice(0, 10) : []
  return { service, id, severity, package: reportText(item.package, 214), packageType: reportText(item.packageType, 32),
    installed: reportText(item.installed, 128), fixedIn, fixState: oneOf(FIX_STATES, item.fixState) ?? 'unknown',
    reasonCode: code(item.reasonCode) ?? 'UNKNOWN', advisoryUrl: advisoryUrl(item.advisoryUrl) }
}

function securityFindings(data: Json): SecurityFindingsReport | null {
  const status = oneOf(REPORT_STATUSES, data.status)
  const generatedAt = when(data.generatedAt)
  const counts = record(data.counts)
  const scanned = count(counts?.scanned), notScanned = count(counts?.notScanned), high = count(counts?.high), critical = count(counts?.critical)
  const services = everyRow(data.services, item => {
    const service = rescanTarget(item.service)
    return service && typeof item.scanned === 'boolean' ? { service, scanned: item.scanned, notScannedCode: code(item.notScannedCode),
      revision: typeof item.revision === 'string' && REVISION.test(item.revision) ? item.revision : null } : null
  })
  const findings = everyRow(data.findings, securityFinding)
  const totalFindings = count(data.totalFindings)
  if (!status || !generatedAt || scanned === null || notScanned === null || high === null || critical === null || !services || !findings
    || totalFindings === null || typeof data.stale !== 'boolean' || typeof data.truncated !== 'boolean') return null
  return { generatedAt, status, stale: data.stale, grypeDbBuilt: when(data.grypeDbBuilt), approvalsExpireAt: when(data.approvalsExpireAt),
    counts: { scanned, notScanned, high, critical }, services, findings, truncated: data.truncated, totalFindings }
}

/**
 * The security scan findings, keeping only the contract's fields: an answer that is not the contract's shape, or any
 * row with a severity, weakness id or service that is not one, reads as unavailable (UNREADABLE), never as fewer rows.
 * Text that names an AWS resource is dropped, and an advisory link is kept only on a known https site.
 */
export function parseSecurityFindings(value: unknown): HealthSection<SecurityFindingsReport> {
  return section(value, securityFindings)
}

/** A day's count, as the activity series send them. */
export interface DayCount { day: string; count: number }
export interface DailyTotal { total: number; byDay: DayCount[] }
/**
 * The public website's visits (healthidentitydirectory.com only, from Cloudflare Web Analytics): counts by day, country,
 * page and referring site. No visitor, IP address or cookie: the beacon keeps none.
 */
export interface WebVisits {
  visits: number; pageViews: number
  byDay: Array<{ day: string; visits: number; pageViews: number }>
  countries: Array<{ country: string; visits: number }>
  topPages: Array<{ path: string; pageViews: number }>
  referrers: Array<{ host: string; visits: number }>
  /** Visits with no referring site (typed in, a bookmark, an app): not a row of referrers. */
  directVisits: number
}
/** The fields the monitoring plan (3 Dec 2026) adds to the activity answer, each absent from an Identity before it. */
export interface ActivityAdditions {
  signups?: DailyTotal
  registrationsCompleted?: DailyTotal
  appointmentsBooked?: DailyTotal
  activeAccounts?: { daily: DayCount[] }
  webVisits?: HealthSection<WebVisits>
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const dayCounts = (value: unknown) => items(value, item => {
  const times = count(item.count)
  return typeof item.day === 'string' && DAY.test(item.day) && times !== null ? { day: item.day, count: times } : null
})
function dailyTotal(value: unknown): DailyTotal | undefined {
  const json = record(value)
  const total = json ? count(json.total) : null
  const byDay = json ? dayCounts(json.byDay) ?? [] : null
  return json && total !== null && byDay ? { total, byDay } : undefined
}
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX_SEGMENT = /^[0-9a-f]{16,}$/i
const SIX_DIGITS = /\d{6,}/
/**
 * Whether a path segment looks like an id or a token: a UUID, long hex, six digits or more in a row, or a long run of
 * base64 (20 characters or more that are not words joined by hyphens, as a readable slug is, or that mix capitals and
 * digits). Anything that is not plain URL text counts too.
 */
function idLike(segment: string): boolean {
  if (segment === ':id' || UUID_SEGMENT.test(segment) || HEX_SEGMENT.test(segment) || SIX_DIGITS.test(segment)) return true
  if (!/^[A-Za-z0-9._~-]+$/.test(segment)) return true
  if (segment.length < 20) return false
  return !segment.includes('-') || (/[A-Z]/.test(segment) && /\d/.test(segment))
}
/** A public page's path as the dashboard shows it: no query or hash, and every id-like segment as `:id`. */
export function publicPagePath(path: string): string | null {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 300) return null
  const clean = path.split(/[?#]/, 1)[0] ?? '/'
  return `/${clean.split('/').filter(Boolean).map(segment => idLike(segment) ? ':id' : segment).join('/')}`
}
const HOST = /^[a-z0-9.-]{1,253}$/i
const COUNTRY = /^[A-Z]{2}$/
function webVisits(value: unknown): HealthSection<WebVisits> | undefined {
  if (value === undefined) return undefined
  return section(value, data => {
    const visits = count(data.visits)
    const pageViews = count(data.pageViews)
    const byDay = items(data.byDay, item => {
      const v = count(item.visits)
      const p = count(item.pageViews)
      return typeof item.day === 'string' && DAY.test(item.day) && v !== null && p !== null ? { day: item.day, visits: v, pageViews: p } : null
    })
    const countries = items(data.countries, item => {
      const v = count(item.visits)
      return typeof item.country === 'string' && COUNTRY.test(item.country) && v !== null ? { country: item.country, visits: v } : null
    })
    // Two rows for one page once its ids are hidden are added together.
    const pages = new Map<string, number>()
    for (const item of items(data.topPages, page => {
      const path = typeof page.path === 'string' ? publicPagePath(page.path) : null
      const views = count(page.pageViews)
      return path && views !== null ? { path, pageViews: views } : null
    }) ?? []) pages.set(item.path, (pages.get(item.path) ?? 0) + item.pageViews)
    const referrers = items(data.referrers, item => {
      const v = count(item.visits)
      return typeof item.host === 'string' && HOST.test(item.host) && v !== null ? { host: item.host.toLowerCase(), visits: v } : null
    })
    const directVisits = count(data.directVisits)
    if (visits === null || pageViews === null || !byDay || !countries || !referrers || directVisits === null) return null
    const topPages = [...pages].map(([path, views]) => ({ path, pageViews: views })).sort((a, b) => b.pageViews - a.pageViews)
    return { visits, pageViews, byDay, countries, topPages, referrers, directVisits }
  })
}

const measuredFigures = (json: Json, keys: readonly string[]) => Object.fromEntries(keys.map(key => [key, count(json[key])]))

/**
 * The activity answer as the backend sends it, with the monitoring plan's additions read to their contract: a field
 * that is not its shape is left out (the page then shows what it showed before), never shown half-read.
 */
export function parseActivity(value: unknown): PlatformActivity {
  const json = record(value)
  if (!json) throw new Error('The activity figures could not be read.')
  const base = { ...json } as unknown as PlatformActivity & Json
  for (const key of ['signups', 'registrationsCompleted', 'appointmentsBooked', 'activeAccounts', 'webVisits']) delete base[key]
  // The figures the backend may not measure yet: anything that is not a count reads as null (not measured), never 0.
  const care = record(json.care)
  if (care) base.care = { ...care, ...measuredFigures(care, ['healthRecords', 'visits', 'labRequests', 'prescriptions']) } as PlatformActivity['care']
  const migrateAsk = record(json.migrateAsk)
  if (migrateAsk) base.migrateAsk = { ...migrateAsk, ...measuredFigures(migrateAsk, ['pagesRead', 'recordsMoved']) } as PlatformActivity['migrateAsk']
  const activeDaily = dayCounts(record(json.activeAccounts)?.daily)
  const additions: ActivityAdditions = {
    ...(dailyTotal(json.signups) ? { signups: dailyTotal(json.signups) } : {}),
    ...(dailyTotal(json.registrationsCompleted) ? { registrationsCompleted: dailyTotal(json.registrationsCompleted) } : {}),
    ...(dailyTotal(json.appointmentsBooked) ? { appointmentsBooked: dailyTotal(json.appointmentsBooked) } : {}),
    ...(activeDaily ? { activeAccounts: { daily: activeDaily } } : {}),
    ...(webVisits(json.webVisits) ? { webVisits: webVisits(json.webVisits) } : {}),
  }
  return { ...base, ...additions }
}
export interface DeliveryFailure {
  eventId: string | null; eventType: string | null; producer: string | null; attemptCount: number | null
  errorCode: string | null; errorSummary: string | null; failedAt: string | null
}
export interface ServiceState { service: string; state: string; checkedAt: string; code: string | null }

// Platform security contract: hid-system phase-4-stage-2-backend-security at
// 7cbbf98 (ADR-038), with the Stage 4A contracts (hid-system
// docs/PHASE_4_STAGE_4A_ADMIN_CONTRACTS.md). Field names and values are the backend's.

/** Password accepted: the backend has set an httpOnly MFA challenge cookie. */
export interface PlatformLoginChallenge { status: 'mfa_required' | 'mfa_enrollment_required'; expiresAt: string }
/** An MFA-verified platform session (verify, activate and refresh responses). */
export interface PlatformSessionGrant { actor: AdminActor & { kind?: string; sessionId?: string }; expiresAt: string; idleExpiresAt: string }
/** Returned once, by enrollment start. The secret is never available again. */
export interface MfaEnrollment {
  secret: string; otpauthUri: string; algorithm: 'SHA1'; digits: number; periodSeconds: number; expiresAt: string
}
export interface MfaStatus {
  enrolled: boolean
  factorType: 'totp'
  activatedAt: string | null
  lastUsedAt: string | null
  recoveryCodesRemaining: number
  session: {
    mfaVerifiedAt: string; mfaMethod: 'totp' | 'recovery_code'; stepUpExpiresAt: string | null
    idleExpiresAt: string; absoluteExpiresAt: string
  } | null
}
export interface PlatformSessionInfo {
  sessionId: string; familyId: string; kind: string; authenticationMethod: string; signedInAt: string
  lastRefreshedAt: string; idleExpiresAt: string; absoluteExpiresAt: string; mfaVerifiedAt: string | null
  mfaMethod: string | null; lastStepUpAt: string | null; sourceIp: string | null; current: boolean
}
export interface SessionList { accountId: string; items: PlatformSessionInfo[] }
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired'
export type ApprovalDecision = 'approve' | 'reject' | 'cancel'
export interface ApprovalRequest extends Versioned {
  id: string; action: 'platform_role.grant' | 'mfa.reset'; roleCode: string | null; targetAccountId: string
  targetEmail: string | null; targetDisplayName: string | null; reason: string; status: ApprovalStatus
  requestedBy: string; requestedAt: string; expiresAt: string; decidedBy: string | null; decidedAt: string | null
  decisionReason: string | null; executedAt: string | null
}
export interface ApprovalRequested extends Versioned { requestId: string; status: ApprovalStatus; expiresAt: string; replayed: boolean }
export interface ApprovalDecided extends Versioned {
  requestId: string; status: ApprovalStatus; action: string; targetAccountId: string; executed: boolean; replayed: boolean
}
// Clinician self sign-up review (hid-system ADR-066, branch claude/clinician-self-signup at fa58e2b, not
// merged): ClinicianApplicationAdminService and identity.admin_get_clinician_application (C18). Field names
// and values are the backend's.

export type ClinicianApplicationState = 'awaiting_authenticator' | 'submitted' | 'under_review' | 'approved' | 'rejected'
  | 'withdrawn' | 'expired'
/** `open` lists the three undecided states (not overdue), oldest first; a named state lists newest first. */
export type ClinicianApplicationFilter = 'open' | ClinicianApplicationState
/** The reason shown to the applicant; `identity_not_confirmed` also stops the account applying again. */
export type ClinicianDecisionCode = 'licence_not_verified' | 'licence_not_current' | 'details_mismatch'
  | 'identity_not_confirmed' | 'employment_not_confirmed' | 'facility_not_available' | 'duplicate' | 'existing_account' | 'other'
export interface ClinicianApplicationSummary extends Versioned {
  applicationId: string; state: ClinicianApplicationState | string; submittedAt: string; expiresAt: string
  applicant: { accountId: string; fullName: string; email: string }
  profession: 'doctor' | 'nurse' | string; regulator: { code: string; name: string }
  licenceNumber: string; licenceValidUntil: string
  facility: { id: string; name: string; organizationName: string }
  authenticatorReady: boolean
  step1: { by: { accountId: string; displayName: string | null }; at: string } | null
}
/** Why the caller may not take a step (a display hint: the command checks again). */
export type ClinicianStepRefusal = 'SELF' | 'WORKS_AT_FACILITY' | 'STATE' | 'STEP1_BY_YOU' | 'AUTHENTICATOR_REQUIRED'
  | 'ACCOUNT_INELIGIBLE'
export interface ClinicianStepHint { allowed: boolean; reason: ClinicianStepRefusal | string | null }
export interface ClinicianAttestationChecklist {
  registerChecked: true; licenceCurrentUntilRecorded: true; identityMethod: 'video_call_photo_id' | 'in_person_photo_id'
  identityConfirmed: true; employmentChannel: 'facility_public_phone' | 'in_person_visit'; employmentConfirmed: true
}
export interface ClinicianApplicationDetail extends Omit<ClinicianApplicationSummary, 'facility' | 'step1'> {
  account: { status: string; createdAt: string | null; emailVerifiedAt: string | null; patientAccount: boolean; identityRejection: boolean }
  staff: { id: string; verificationStatus: string; version: number } | null
  authenticator: { enrolled: boolean; factorId: string | null; activatedAt: string | null; enrolledAfterRecovery: boolean }
  otherMemberships: Array<{ facilityName: string; state: string; roles: string[] }>
  facility: {
    id: string; name: string; organizationName: string; lifecycleStatus: string; active: boolean; cacHint: string | null
    orgAdmins: Array<{ displayName: string | null; email: string }>
  }
  attestation: {
    id: string; reviewerAccountId: string; reviewerName: string | null; validUntil: string; evidenceReference: string
    reason: string; recordedAt: string; checklist: Partial<ClinicianAttestationChecklist> | null; factorConfirmedAt: string | null
  } | null
  approval: { by: string; at: string; membershipId: string | null } | null
  decision: { code: ClinicianDecisionCode | string | null; reason: string | null; by: string | null; at: string } | null
  accessState: 'active' | 'lapsed' | 'ended' | 'account_unavailable' | string | null
  rolePermissions: string[]
  flags: {
    sameLicenceKeyOtherAccounts: number; sameLicenceKeyOtherOpenApplications: number; sameLicenceAttestedElsewhere: boolean
    orgAdminNameMatch: boolean; orgAdminEmailDomainMatch: boolean
  }
  callerHints: { attest: ClinicianStepHint; approve: ClinicianStepHint; reject: ClinicianStepHint }
}
/** A3's body. The applicant's code is checked once and never stored; a replay needs no new code. */
export interface ClinicianAttestation {
  validUntil: string; evidenceReference: string; checklist: ClinicianAttestationChecklist; authenticatorCode: string; reason: string
}
export interface ClinicianAttested extends Versioned {
  applicationId: string; state: 'under_review'; attestationId: string; attestedRoles: string[]
  verificationMethod: 'manual_review'; validUntil: string; replayed: boolean
}
export interface ClinicianApproved extends Versioned {
  applicationId: string; state: 'approved'; accountId: string; facilityId: string; membershipId: string; roleCode: string
  attestationId: string; replayed: boolean
}
export interface ClinicianRejected extends Versioned {
  applicationId: string; state: 'rejected'; decisionCode: ClinicianDecisionCode; replayed: boolean
}
type ClinicianApplicationRef = Pick<ClinicianApplicationSummary, 'applicationId' | 'version'>

/** Principal export. Header values are null when the browser may not read them. */
export interface PrincipalExport { blob: Blob; rowCount: number | null; rowLimit: number | null; truncated: boolean | null }

/** The backend's own rejection of a submitted code: never resend that code. */
const keepCodeRejection = (error: HidApiError) => error.code !== 'MFA_INVALID_CODE'

let client: ReturnType<typeof createApiClient> | null = null
function gateway() {
  client ??= createRegisteredBrowserClient(createApiClient({ baseUrl: environment().apiBaseUrl,
    clientId: 'admin-web', sessionMode: 'cookie', csrfCookieName: usesNovuBackend() ? 'hid_access_csrf' : 'hid_access_admin_csrf',
    refreshSession: async ({ renewedSince }) => { await adminApi.refresh({ askFirst: renewedSince }) } }), 'admin-web', { backendContract: backendContract() })
  return client
}

/** How long an audited principal export may take, from the request to the last byte of the file. */
export const PRINCIPAL_EXPORT_TIMEOUT_MS = 60_000

/**
 * Platform sign-in steps whose 401 is an answer to the submitted credential, the session question a refresh judges, and
 * the sign-out, whose 401 may mean only that the access token lapsed (logout, below).
 */
const SIGN_IN_PATHS = ['/api/v1/auth/admin/login', '/api/v1/auth/admin/mfa/', '/api/v1/auth/admin/refresh',
  '/api/v1/auth/login', '/api/v1/auth/logout', '/api/v1/auth/refresh', '/api/v1/auth/session']

async function request<T>(path: string, options: Partial<RequestSpec> = {}): Promise<T> {
  if (!path.startsWith('/api/v1/admin/') && !path.startsWith('/api/v1/auth/')) {
    throw new Error('The admin application can call only its own backend routes.')
  }
  // Platform administration is platform-scoped: the backend binds no facility
  // to admin routes, so admin requests never carry a provider facility context.
  if (Object.keys(options.headers ?? {}).some(name => name.toLowerCase() === 'x-facility-id')) {
    throw new Error('Platform administration requests do not carry a facility.')
  }
  // The workspace this request is sent in. The cookies are the browser's: once that workspace has
  // closed, a repeat would be the request of whoever signs in next, and the refusal says nothing
  // about their session. A read others may join is cancelled, so the next workspace never joins it.
  const sentIn = workspace
  const isRead = (options.method ?? 'GET') === 'GET' && options.dedupe !== false
  const inWorkspace = !path.startsWith('/api/v1/auth/')
  const signal = inWorkspace && isRead ? eitherAborted(options.signal, workspaceReads.signal) : options.signal
  try {
    return await gateway().request<T>({ method: options.method ?? 'GET', path,
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.query ? { query: options.query } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      ...(signal ? { signal } : {}),
      ...(options.retry ? { retry: options.retry } : {}),
      ...(options.responseType ? { responseType: options.responseType } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.dedupe !== undefined ? { dedupe: options.dedupe } : {}),
      refreshOnUnauthorized: error => workspace === sentIn && (options.refreshOnUnauthorized?.(error) ?? true),
      // Judged again as each attempt leaves: the workspace may have closed while the session was restored.
      ...(inWorkspace ? { beforeAttempt: async () => { if (workspace !== sentIn) throw sessionNotRestored() } } : {}),
      auth: options.auth ?? 'required',
    })
  } catch (error) {
    // A protected request still unauthenticated after the client's one refresh,
    // or refused for lacking an MFA-verified platform session, means the server
    // no longer accepts this platform session. The server says whether it
    // expired or was revoked when it can (Stage 4A).
    if (isHidApiError(error) && workspace === sentIn && options.auth !== 'none' && !SIGN_IN_PATHS.some(prefix => path.startsWith(prefix))
      && ((error.status === 401 && SESSION_END_CODES.has(error.code))
        || (error.status === 403 && error.code === 'PLATFORM_SESSION_REQUIRED'))) {
      reportSessionEnded(serverSessionEnd(error.code))
    }
    throw error
  }
}

/** 401 codes meaning the server no longer accepts this platform session. */
const SESSION_END_CODES = new Set(['AUTHENTICATION_REQUIRED', 'PLATFORM_SESSION_EXPIRED', 'PLATFORM_SESSION_REVOKED'])

/**
 * The administrator whose workspace is open, or null while none is (checking,
 * signing in, signed out, ended). Held in memory only. Every admin tab shares the
 * browser's platform cookies, so a refresh can answer for an administrator who
 * signed in from another tab: that has not restored this workspace's session.
 */
let openAccount: string | null = null
/**
 * A workspace ended and no other is being opened yet (no session check or
 * sign-in since). Requests it sent may still be refused with 401 after the
 * browser's cookies came to hold another administrator's session; a refresh
 * then would answer for them and the client would repeat the request, a command
 * included, as them. So none is made until the next workspace is opened.
 */
let workspaceClosed = false
/**
 * A number for each workspace, from the session check or sign-in that opens it until it closes. What was sent in one
 * belongs to it alone: the next one is another, also when the same administrator signs in again.
 */
let workspace = 0
/** Cancels the reads of the workspace that closes. */
let workspaceReads = new AbortController()

function leaveWorkspace(): void {
  workspace += 1
  workspaceReads.abort()
  workspaceReads = new AbortController()
}

export function adminSessionAccount(): string | null {
  return openAccount
}

/** The number of the workspace that is open or being opened, or null while none is. */
export function adminWorkspace(): number | null {
  return workspaceClosed ? null : workspace
}

/** Binds the workspace to `accountId`; with null, opens the way for one (a session check or a sign-in). */
export function setAdminSessionAccount(accountId: string | null): void {
  if (openAccount !== null && openAccount !== accountId) leaveWorkspace()
  openAccount = accountId
  workspaceClosed = false
}

/** The workspace ended: no session is restored for it, or as anyone, until the next one is opened. */
export function closeAdminSession(): void {
  if (!workspaceClosed) leaveWorkspace()
  openAccount = null
  workspaceClosed = true
}

/** The client does not repeat a request whose refresh is refused with this 401. */
function sessionNotRestored(): HidApiError {
  return new HidApiError(401, 'Your platform session has ended. Sign in again to continue.',
    { code: 'AUTHENTICATION_REQUIRED', retryable: false })
}

/** With no readable CSRF cookie there is no safely refreshable Novu session. */
const sessionCanBeRenewed = () => document.cookie.split(';').some(cookie => cookie.trim().startsWith('hid_access_csrf='))

/** How many times a sign-out is sent before it says that it could not finish, as in the staff portal. */
const SIGN_OUT_ATTEMPTS = 3

/**
 * Renews whichever session the browser holds, for a sign-out that was refused: the access token may only have lapsed.
 * The sign-out asks whose it is next. Unlike the workspace's own renewal (`refresh`), it goes on once the pages are
 * left: Sign out was pressed. A 401 means that the browser holds no session any more.
 */
async function renewToSignOut(askFirst: boolean): Promise<void> {
  if (!sessionCanBeRenewed()) throw sessionNotRestored()
  let renewing = sessionMark()
  try {
    await refreshInTurn<unknown>(
      () => request<unknown>('/api/v1/auth/session', { auth: 'optional', dedupe: false, timeoutMs: SESSION_QUESTION_TIMEOUT_MS, retry: NO_RETRY })
        .then(session => session ?? null, unlessRefused),
      () => {
        renewing = sessionMark()
        return request<unknown>('/api/v1/auth/refresh', { method: 'POST', auth: 'optional' })
      }, { askFirst })
  } catch (error) {
    if (!isHidApiError(error) || error.status !== 403 || error.code !== 'CSRF_VALIDATION_FAILED') throw error
    // Without Web Locks another window may have renewed the session while this was on its way: the sign-out asks again.
    if (!sessionCanBeRenewed() || sessionMark() === renewing) throw sessionNotRestored()
  }
}

function grant(value: PlatformSessionGrant): PlatformSessionGrant {
  recordSessionWindow({ idleExpiresAt: value.idleExpiresAt })
  return value
}

/**
 * A sign-in step that answered with a session has set the browser's platform
 * cookies, which every admin tab sends from then on, so the other tabs are told
 * at once rather than when this one opens its workspace.
 */
function signedIn<T extends PlatformSessionGrant>(value: T): T {
  grant(value)
  announceAdminSessionChange()
  return value
}

/** One key per user submission, reused if that submission is retried after step-up. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

const at = (base: string, ...segments: string[]) => [base, ...segments.map(encodeURIComponent)].join('/')

/** Rows per page for paged admin lists (the backend allows up to 100). */
export const PAGE_SIZE = 25
/** Audit events per request (the backend allows up to 200). */
export const AUDIT_PAGE_SIZE = 50
/** Rows per page for the cursor-paged demo-request list (the backend allows up to 100). */
export const CURSOR_PAGE_SIZE = 50

/**
 * An Identity build before hid-system Stage 4A returns `{ items }` without
 * `nextCursor`: its list is the backend's capped first page, with no further page.
 */
async function cursorPage<T>(page: Promise<CursorPage<T>>): Promise<CursorPage<T>> {
  const value = await page
  return { items: value.items, nextCursor: value.nextCursor ?? null }
}

/**
 * An Identity without hid-system ADR-066 has no queue: its 404 names no
 * clinician code (`NOT_FOUND`, with a detail naming the route). It is said as
 * that, never as a missing application or in the router's words.
 */
async function clinicianQueue<T>(read: Promise<T>): Promise<T> {
  try {
    return await read
  } catch (error) {
    if (isHidApiError(error) && error.status === 404 && error.code === 'NOT_FOUND') {
      throw new HidApiError(404, 'The clinician queue is not available from this Identity.',
        { code: 'CLINICIAN_QUEUE_UNAVAILABLE', requestId: error.requestId, retryable: false })
    }
    throw error
  }
}

/**
 * An Identity without facility self sign-up (hid-system main, or Novu before P4), or without its open applications
 * (Novu before P4 round 2), has no such list: its 404 names no code of its own (`NOT_FOUND`, with a detail naming
 * the route). It is said as that, never in the router's words.
 */
async function selfServiceList<T>(read: Promise<T>, unavailable: { code: string; message: string } = {
  code: 'SELF_SERVICE_REVIEW_UNAVAILABLE', message: 'New facility sign-ups are not available from this Identity.' }): Promise<T> {
  try {
    return await read
  } catch (error) {
    if (isHidApiError(error) && error.status === 404 && error.code === 'NOT_FOUND') {
      throw new HidApiError(404, unavailable.message, { code: unavailable.code, requestId: error.requestId, retryable: false })
    }
    throw error
  }
}

/**
 * An Identity without the wrong-patient report (item 3; hid-system main, or Novu before 0088) has no such route: its 404
 * names no code of its own. It is said as that, never as a missing facility or report, so a page can show nothing.
 */
async function wrongPatientRead<T>(read: Promise<T>, message: string): Promise<T> {
  try {
    return await read
  } catch (error) {
    if (isHidApiError(error) && error.status === 404 && (error.code === 'NOT_FOUND' || error.code === 'API_ROUTE_NOT_FOUND')) {
      throw new HidApiError(404, message, { code: 'WRONG_PATIENT_REPORTS_UNAVAILABLE', requestId: error.requestId, retryable: false })
    }
    throw error
  }
}

/** An Identity without open sign-up on outreach. has no such route: its 404 is said as that, never as a missing group. */
async function outreachRead<T>(read: Promise<T>): Promise<T> {
  try {
    return await read
  } catch (error) {
    if (isHidApiError(error) && error.status === 404 && (error.code === 'NOT_FOUND' || error.code === 'API_ROUTE_NOT_FOUND')) {
      throw new HidApiError(404, 'Outreach groups are not available from this Identity yet.',
        { code: 'OUTREACH_ORGANISERS_UNAVAILABLE', requestId: error.requestId, retryable: false })
    }
    throw error
  }
}

/**
 * An Identity without orders between facilities (hid-system main, or Novu before P4c) has no such route: its 404 names
 * no code of its own. It is said as that, never as a missing facility or order.
 */
async function orderRoutesRead<T>(read: Promise<T>, message: string): Promise<T> {
  try {
    return await read
  } catch (error) {
    if (isHidApiError(error) && error.status === 404 && (error.code === 'NOT_FOUND' || error.code === 'API_ROUTE_NOT_FOUND')) {
      throw new HidApiError(404, message, { code: 'ORDER_ROUTES_UNAVAILABLE', requestId: error.requestId, retryable: false })
    }
    throw error
  }
}

export const adminApi = {
  async novuLogin(email: string, password: string, token: string): Promise<void> {
    if (!usesNovuBackend()) throw new Error('Novu authentication requires the configured novu-v1 backend.')
    // In the session turn, as the other portals' sign-ins: a renewal in flight could answer after it, and put the
    // earlier administrator's cookies back over the new ones.
    await inRefreshTurn(() => request('/api/v1/auth/login', { method: 'POST', auth: 'none',
      body: { email, password, turnstileAction: 'admin-login', ...(token ? { turnstileToken: token } : {}) } }))
    announceAdminSessionChange()
  },
  login(email: string, password: string, token: string) {
    return request<PlatformLoginChallenge>('/api/v1/auth/admin/login', { method: 'POST', auth: 'none',
      body: { email, password, turnstileAction: 'admin-login', ...(token ? { turnstileToken: token } : {}) } })
  },
  async verifyMfa(input: { code: string } | { recoveryCode: string }) {
    return signedIn(await request<PlatformSessionGrant>('/api/v1/auth/admin/mfa/verify', { method: 'POST', auth: 'none', body: input }))
  },
  startEnrollment() {
    return request<MfaEnrollment>('/api/v1/auth/admin/mfa/enroll/start', { method: 'POST', auth: 'none' })
  },
  async activateEnrollment(code: string) {
    return signedIn(await request<PlatformSessionGrant & { recoveryCodes: string[] }>(
      '/api/v1/auth/admin/mfa/enroll/activate', { method: 'POST', auth: 'none', body: { code } }))
  },
  /** A read of its own: joined to one an earlier workspace sent, it would take that one's answer. */
  session() { return request<AdminSession>('/api/v1/admin/session', { dedupe: false }) },
  /** `askFirst`: the session was renewed after the refused request was sent, so the server is asked before it is renewed again. */
  async refresh({ askFirst = false }: { readonly askFirst?: boolean } = {}) {
    // With no workspace open, or being opened, nothing is asked or renewed. One opened while this waited its turn may
    // be waiting for it too; what an earlier one sent is refused on its own (request, above).
    const neededStill = () => { if (workspaceClosed) throw sessionNotRestored() }
    neededStill()
    if (usesNovuBackend()) {
      // Treat a first visit as signed out, not as a failed admin/MFA endpoint.
      if (!sessionCanBeRenewed()) throw sessionNotRestored()
      type Restored = { actor: { accountId: string }; expiresAt?: string }
      const startedIn = workspace
      let renewed = false
      // The portal's windows take turns, as in the other portals. Asked under /auth/, whose 401 starts no refresh.
      const value = await refreshInTurn(
        async () => {
          neededStill()
          return request<Restored>('/api/v1/auth/session', { auth: 'optional', dedupe: false, timeoutMs: SESSION_QUESTION_TIMEOUT_MS, retry: NO_RETRY })
            .then(session => typeof session?.actor?.accountId === 'string' ? session : null, unlessRefused)
        },
        async () => {
          neededStill()
          renewed = true
          return request<Restored>('/api/v1/auth/refresh', { method: 'POST', auth: 'optional' })
        }, { askFirst })
      neededStill()
      if (openAccount !== null && value.actor.accountId !== openAccount) {
        // Asked for an earlier workspace, and answered after this one opened: it says nothing about this one's session.
        // A renewal's answer does, whenever it comes, because it brings the cookies it speaks of.
        if (!renewed && workspace !== startedIn) return value
        reportSessionEnded('switched')
        throw sessionNotRestored()
      }
      return value
    }
    let refreshed: PlatformSessionGrant
    try {
      refreshed = await request<PlatformSessionGrant>('/api/v1/auth/admin/refresh', { method: 'POST', auth: 'optional' })
    } catch (error) {
      // The shared client reports the original request's 401 after a failed
      // refresh, so keep the refresh's own reason for the session-end notice.
      if (isHidApiError(error) && error.status === 401) recordServerSessionEnd(serverSessionEnd(error.code))
      throw error
    }
    // A session for another administrator ends this workspace. The refusal is a
    // 401, so the client does not repeat the original request as them.
    if (openAccount !== null && refreshed.actor?.accountId !== openAccount) {
      reportSessionEnded('switched')
      throw sessionNotRestored()
    }
    return grant(refreshed)
  },
  /**
   * Whose staff sign-in the browser holds, permitted here or not; a patient's sign-in is no administrator's. Asked
   * under /auth/, so a lapsed one is refused, not renewed.
   */
  async signedInAccount(): Promise<string | null> {
    const session = await request<{ actor?: { accountId?: string; kind?: string } } | null>('/api/v1/auth/session',
      { auth: 'optional', dedupe: false, timeoutMs: SESSION_QUESTION_TIMEOUT_MS })
    return session?.actor?.kind === 'patient' ? null : session?.actor?.accountId ?? null
  },
  /**
   * Ends the session of `accountId`. Logout ends whichever session the browser's cookies carry, so the server is always
   * asked first whose they are: false, with nothing sent, when they are another person's by now, or when the sign-out
   * is no longer `wanted`. It throws a 401 only when no session is left; one that merely lapsed is renewed, and ended.
   *
   * In the session turn: a renewal in flight would otherwise leave this sign-out refused, and its answer would bring a
   * live session back to a browser that was said to be signed out.
   */
  async logout(accountId: string | null = null, wanted: () => boolean = () => true): Promise<boolean> {
    if (!usesNovuBackend()) {
      if (accountId !== null && (await adminApi.session()).actor.accountId !== accountId || !wanted()) return false
      await request<void>('/api/v1/auth/admin/logout', { method: 'POST' })
      return true
    }
    for (let attempt = 1; ; attempt += 1) {
      const sent = sessionMark()
      let send = true
      try {
        await signOutInTurn(async () => {
          send = (accountId === null || await adminApi.signedInAccount() === accountId) && wanted()
          return send
        }, () => request<void>('/api/v1/auth/logout', { method: 'POST' }), { alwaysAsk: true })
        return send
      } catch (error) {
        if (!isHidApiError(error) || error.status !== 401) throw error
      }
      if (!wanted()) return false
      if (attempt === SIGN_OUT_ATTEMPTS) {
        throw new HidApiError(503, 'The server did not confirm the sign-out.', { code: 'SIGN_OUT_NOT_CONFIRMED', retryable: true })
      }
      await renewToSignOut(sessionMark() !== sent)
    }
  },
  async mfaStatus(signal?: AbortSignal) {
    const status = await request<MfaStatus>('/api/v1/admin/mfa', { signal })
    if (status.session) {
      recordSessionWindow({ idleExpiresAt: status.session.idleExpiresAt, absoluteExpiresAt: status.session.absoluteExpiresAt })
    }
    return status
  },
  stepUp(code: string) {
    return request<{ stepUpExpiresAt: string }>('/api/v1/admin/mfa/step-up', { method: 'POST', body: { code },
      refreshOnUnauthorized: keepCodeRejection })
  },
  regenerateRecoveryCodes() {
    return request<{ recoveryCodes: string[] }>('/api/v1/admin/mfa/recovery-codes/regenerate', { method: 'POST' })
  },
  sessions(signal?: AbortSignal) { return request<SessionList>('/api/v1/admin/sessions', { signal }) },
  revokeOwnSession(sessionId: string) {
    return request<{ sessionId: string; revokedCount: number }>(at('/api/v1/admin/sessions', sessionId, 'revoke'), { method: 'POST' })
  },
  principalSessions(accountId: string, signal?: AbortSignal) {
    return request<SessionList>(at('/api/v1/admin/principals', accountId, 'sessions'), { signal })
  },
  revokePrincipalSession(accountId: string, sessionId: string, input: { reason: string; compromised: boolean }, idempotencyKey: string) {
    return request<{ accountId: string; revokedCount: number; replayed: boolean }>(
      at('/api/v1/admin/principals', accountId, 'sessions', sessionId, 'revoke'),
      { method: 'POST', body: input, headers: { 'Idempotency-Key': idempotencyKey } })
  },
  /**
   * Newest first, one page per call (the backend's default of 50 rows unless
   * `limit` is given); pass the previous page's `nextCursor` with the same
   * status. `limit` and `cursor` are sent only when given, because an Identity
   * build before Stage 4A refuses any parameter but `status`.
   */
  approvals(status: ApprovalStatus | null, page: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
    return cursorPage(request<CursorPage<ApprovalRequest>>('/api/v1/admin/approvals', { signal, query: {
      ...(status ? { status } : {}), ...(page.limit ? { limit: page.limit } : {}),
      ...(page.cursor ? { cursor: page.cursor } : {}) } }))
  },
  requestSuperAdmin(accountId: string, reason: string, idempotencyKey: string) {
    return request<ApprovalRequested>(at('/api/v1/admin/principals', accountId, 'super-admin-requests'),
      { method: 'POST', body: { reason }, headers: { 'Idempotency-Key': idempotencyKey } })
  },
  requestMfaReset(accountId: string, reason: string, idempotencyKey: string) {
    return request<ApprovalRequested>(at('/api/v1/admin/principals', accountId, 'mfa-reset-requests'),
      { method: 'POST', body: { reason }, headers: { 'Idempotency-Key': idempotencyKey } })
  },
  decideApproval(approval: Pick<ApprovalRequest, 'id' | 'version'>, decision: ApprovalDecision, reason: string, idempotencyKey: string) {
    return adminApi.command<ApprovalDecided>(at('/api/v1/admin/approvals', approval.id, decision), { reason },
      { version: approval.version, idempotencyKey })
  },
  async exportPrincipals(input: { reason: string; query?: string; status?: string }, signal?: AbortSignal): Promise<PrincipalExport> {
    // Every export is audited, so a failed export is never repeated automatically. Its terms and the
    // audited reason go in the body, out of URLs and access logs (hid-system A24). The deadline covers the whole file,
    // not only its headers, so an export has longer than an ordinary call to arrive.
    const result = await request<DownloadResult>('/api/v1/admin/principals/export', { method: 'POST', responseType: 'download',
      retry: NO_RETRY, timeoutMs: PRINCIPAL_EXPORT_TIMEOUT_MS, signal, body: { reason: input.reason,
        ...(input.query !== undefined ? { query: input.query } : {}), ...(input.status !== undefined ? { status: input.status } : {}) } })
    const header = (name: string) => result.headers.get(name)
    const count = header('X-HID-Export-Row-Count')
    const limit = header('X-HID-Export-Row-Limit')
    const truncated = header('X-HID-Export-Truncated')
    return { blob: result.blob, rowCount: count === null ? null : Number(count), rowLimit: limit === null ? null : Number(limit),
      truncated: truncated === null ? null : truncated === 'true' }
  },
  overview(signal?: AbortSignal) { return request<PlatformOverview>('/api/v1/admin/overview', { signal }) },
  async activity(days: ActivityDays, signal?: AbortSignal) {
    return parseActivity(await request<unknown>('/api/v1/admin/overview/activity', { signal, query: { days } }))
  },
  async operationsHealth(signal?: AbortSignal) {
    return parseOperationsHealth(await request<unknown>('/api/v1/admin/operations/health', { signal }))
  },
  async securityFindings(signal?: AbortSignal) {
    return parseSecurityFindings(await request<unknown>('/api/v1/admin/operations/security-findings', { signal }))
  },
  controls(signal?: AbortSignal) { return request<PlatformControl[]>('/api/v1/admin/controls', { signal }) },
  facilities(filters: { page?: number; pageSize?: number; status?: string; query?: string } = {}, signal?: AbortSignal) {
    return request<Page<Facility>>('/api/v1/admin/facilities', { signal, query: { page: filters.page ?? 1,
      pageSize: filters.pageSize ?? PAGE_SIZE, status: filters.status, query: filters.query } })
  },
  facility(facilityId: string, signal?: AbortSignal) {
    return request<Facility>(at('/api/v1/admin/facilities', facilityId), { signal })
  },
  assistedRegistration(facilityId: string, signal?: AbortSignal) {
    return request<AssistedRegistrationDesignation>(at('/api/v1/admin/facilities', facilityId, 'assisted-registration'), { signal })
  },
  /**
   * Designates or suspends a facility (hid-system #85, ADR-063): a high-risk command needing step-up, a
   * reason, the submission's key and If-Match with the version read, 0 for the first designation.
   */
  setAssistedRegistration(facilityId: string, input: AssistedRegistrationDesignationInput, version: number, idempotencyKey: string) {
    return adminApi.command<AssistedRegistrationSaved>(at('/api/v1/admin/facilities', facilityId, 'assisted-registration'), input,
      { version, idempotencyKey, creates: true })
  },
  /**
   * The phone an emergency-contact alert gives for a facility (hid-system #109, Novu only), or null to clear it so
   * alerts give Health ID support's. As the status command: If-Match with the facility version, which it bumps,
   * the submission's key and a reason.
   */
  setFacilityAlertPhone(facility: Pick<Facility, 'id' | 'version'>, phone: string | null, reason: string, idempotencyKey: string) {
    return adminApi.command<FacilityAlertPhoneSaved>(at('/api/v1/admin/facilities', facility.id, 'alert-phone'), { phone, reason },
      { version: facility.version, idempotencyKey })
  },
  /**
   * Support stops emergency-access alerts to someone who asked (hid-system #109, Novu only): every patient's
   * contact at that destination is removed. The destination goes in the POST body, never in a URL.
   */
  optOutEmergencyContact(input: { channel: 'email' | 'sms'; destination: string; reason: string }, idempotencyKey: string) {
    return adminApi.command<EmergencyContactOptOut>('/api/v1/admin/emergency-contacts/opt-out', input, { idempotencyKey })
  },
  /**
   * A search term is a name or an email address, so it goes in a POST body, never in a URL that browser
   * history or an access log keeps (hid-system A24). Being a POST, a failed search is not repeated.
   */
  principals(query: string, filters: { page?: number; status?: string } = {}, signal?: AbortSignal) {
    return request<Page<Principal>>('/api/v1/admin/principals/search', { method: 'POST', signal,
      body: { query, page: filters.page ?? 1, pageSize: PAGE_SIZE, ...(filters.status ? { status: filters.status } : {}) } })
  },
  reviews(filters: { page?: number; status?: string } = {}, signal?: AbortSignal) {
    return request<Page<IdentityReview>>('/api/v1/admin/identity/reviews', { signal,
      query: { page: filters.page ?? 1, pageSize: PAGE_SIZE, status: filters.status } })
  },
  audit(filters: AuditFilters = {}, beforeSequenceId?: string, signal?: AbortSignal) {
    return request<AuditEventPage>('/api/v1/admin/audit/events', { signal,
      query: { limit: AUDIT_PAGE_SIZE, ...filters, ...(beforeSequenceId ? { beforeSequenceId } : {}) } })
  },
  services(signal?: AbortSignal) { return request<{ checkedAt: string; services: ServiceState[] }>('/api/v1/admin/operations/services', { signal }) },
  events(signal?: AbortSignal) { return request<{ state: string; code: string | null; metrics: Record<string, number | boolean> | null; failures: DeliveryFailure[] }>('/api/v1/admin/operations/events', { signal }) },
  pricing(signal?: AbortSignal) { return request<PricingCatalog>('/api/v1/admin/pricing', { signal }) },
  /** Waiting price proposals (GROWTH_DASHBOARD_SPEC.md §4); 404 until the backend serves them. */
  priceProposals(signal?: AbortSignal) {
    return request<PriceProposalList>('/api/v1/admin/pricing/proposals', { signal, query: { status: 'pending' } })
  },
  growthSummary(days: ActivityDays, signal?: AbortSignal) {
    return request<GrowthSummary>('/api/v1/admin/growth/summary', { signal, query: { days } })
  },
  growthFunnel(days: ActivityDays, audience: GrowthAudience, signal?: AbortSignal) {
    return request<GrowthFunnel>('/api/v1/admin/growth/funnel', { signal, query: { days, audience } })
  },
  growthSources(days: ActivityDays, audience: GrowthAudience, signal?: AbortSignal) {
    return request<GrowthSources>('/api/v1/admin/growth/sources', { signal, query: { days, audience } })
  },
  /** Newest first, one page per call; pass the previous page's `nextCursor` with the same filters. */
  demos(filters: { status?: DemoStatus; productCode?: string } = {}, page: { cursor?: string; limit?: number } = {},
    signal?: AbortSignal) {
    return cursorPage(request<CursorPage<DemoRequest>>('/api/v1/admin/demo-requests', { signal,
      query: { limit: page.limit ?? CURSOR_PAGE_SIZE, status: filters.status, productCode: filters.productCode,
        ...(page.cursor ? { cursor: page.cursor } : {}) } }))
  },
  applications(status?: ApplicationStatus, signal?: AbortSignal) {
    return request<{ items: OrganizationApplication[] }>('/api/v1/admin/organization-applications', { signal,
      ...(status ? { query: { status } } : {}) })
  },
  verifyApplicationCac(application: Pick<OrganizationApplication, 'applicationId' | 'version'>) {
    return adminApi.command<{ status: string; version: number; state: string; profileState?: string }>(
      at('/api/v1/admin/organization-applications', application.applicationId, 'verify-cac'), {}, { version: application.version })
  },
  approveApplication(application: Pick<OrganizationApplication, 'applicationId' | 'version'>, reason: string,
    existing?: { organizationId: string; facilityId: string }) {
    return adminApi.command<{ organizationId: string; facilityId: string; firstAdminAccountId: string; version: number; organizationReused: boolean }>(
      at('/api/v1/admin/organization-applications', application.applicationId, 'approve'),
      { reason, ...(existing ? { existingOrganizationId: existing.organizationId, existingFacilityId: existing.facilityId } : {}) },
      { version: application.version })
  },
  rejectApplication(application: Pick<OrganizationApplication, 'applicationId' | 'version'>, reason: string) {
    return adminApi.command<{ status: string; version: number }>(
      at('/api/v1/admin/organization-applications', application.applicationId, 'reject'), { reason }, { version: application.version })
  },
  /** Facilities that signed themselves up (P4, Novu only), for support's review within a working day. */
  selfServiceFacilities(state: SelfServiceFacilityState, signal?: AbortSignal) {
    return selfServiceList(request<{ items: SelfServiceFacility[] }>('/api/v1/admin/self-service-facilities',
      { signal, query: { state } }))
  },
  /**
   * Records that support checked a self-signed-up facility, which since P4b gives it full access and signs its
   * administrator out once: a note of 8 to 500 characters, the administrator's own access (a clinical role with the
   * licence support checked, or none) and how support checked, with If-Match with the version listed. Needs
   * platform.facility.manage and platform.facility.unlock. Novu has no step-up or Idempotency-Key here.
   */
  reviewSelfServiceFacility(facility: Pick<SelfServiceFacility, 'applicationId' | 'version'>, note: string,
    access: SelfServiceAdministratorAccess) {
    return adminApi.command<SelfServiceFacilityReviewed>(
      at('/api/v1/admin/self-service-facilities', facility.applicationId, 'review'), { note, ...access },
      { version: facility.version })
  },
  /** Changes a reviewed administrator's own access (P4b): as the review's, with a reason; a new role signs them out. */
  setSelfServiceAdministratorRole(facility: Pick<SelfServiceFacility, 'applicationId' | 'version'>, reason: string,
    access: SelfServiceAdministratorAccess) {
    return adminApi.command<SelfServiceAdministratorRoleChanged>(
      at('/api/v1/admin/self-service-facilities', facility.applicationId, 'administrator-role'), { ...access, reason },
      { version: facility.version })
  },
  /** Ends a reviewed facility's first-30-days limits early (P4b): a reason of 8 to 500 characters. */
  endSelfServiceProbation(facility: Pick<SelfServiceFacility, 'applicationId' | 'version'>, reason: string) {
    return adminApi.command<SelfServiceProbationEnded>(
      at('/api/v1/admin/self-service-facilities', facility.applicationId, 'end-probation'), { reason },
      { version: facility.version })
  },
  /**
   * A facility's staff and invitations with their full licence numbers, who vouched and when (P4b, Novu only).
   * Identity audits every read. An Identity without the route answers 404, said as not available.
   */
  facilityStaff(facilityId: string, signal?: AbortSignal) {
    return selfServiceList(request<AdminFacilityStaff>(at('/api/v1/admin/facilities', facilityId, 'staff'), { signal }),
      { code: 'FACILITY_STAFF_UNAVAILABLE', message: 'Facility staff and licences are not available from this Identity.' })
  },
  /** A facility's orders with other facilities (P4c, Novu only): listing and counts, no patient or order content. */
  facilityOrderRouteSummary(facilityId: string, signal?: AbortSignal) {
    return orderRoutesRead(request<FacilityOrderRouteSummary>(at('/api/v1/admin/facilities', facilityId, 'order-route-summary'), { signal }),
      'Orders between facilities are not available from this Identity.')
  },
  /** Lists a laboratory or pharmacy for orders from other facilities, or stops listing it (P4c): a reason of 8 to 500. */
  setOrderDestination(facilityId: string, listed: boolean, reason: string) {
    return orderRoutesRead(adminApi.command<OrderDestinationSet>(at('/api/v1/admin/facilities', facilityId, 'order-destination'),
      { listed, reason }), 'Orders between facilities are not available from this Identity.')
  },
  /**
   * Finds orders between facilities by their 8-character reference (at most 5) or the patient's Health ID (at most
   * 20), exactly one of them (P4c). Identity audits the lookup. A Health ID goes in the body of `POST
   * …/order-routes/search` (P4c review), never in a URL that an access log keeps; a reference is read with the GET.
   * Being a POST, a failed search by Health ID is not repeated.
   */
  findOrderRoutes(lookup: { reference: string } | { healthId: string }, signal?: AbortSignal) {
    const read = 'healthId' in lookup
      ? request<FoundOrderRoutes>('/api/v1/admin/order-routes/search', { method: 'POST', signal,
        body: { healthId: lookup.healthId } })
      : request<FoundOrderRoutes>('/api/v1/admin/order-routes', { signal, query: { reference: lookup.reference } })
    return orderRoutesRead(read, 'Orders between facilities can’t be found from this Identity.')
  },
  /** Closes an order between facilities at once (P4c): If-Match with its version and a reason of 8 to 500. */
  closeOrderRoute(route: Pick<FoundOrderRoute, 'routeId' | 'version'>, reason: string) {
    return orderRoutesRead(adminApi.command<OrderRouteClosed>(at('/api/v1/admin/order-routes', route.routeId, 'close'), { reason },
      { version: route.version }), 'Orders between facilities can’t be closed from this Identity.')
  },
  /**
   * Reports that a laboratory or pharmacy accepted an order for the wrong person (item 3, C26): `unreviewed` (every one
   * not reviewed, flagged first, then oldest) or `recent` (the last 90 days, newest first), at most 200, optionally
   * only those a facility made. Identity audits each read. An Identity without the route answers 404, said as
   * WRONG_PATIENT_REPORTS_UNAVAILABLE.
   */
  wrongPatientReports(status: 'unreviewed' | 'recent', facilityId?: string, signal?: AbortSignal) {
    return wrongPatientRead(request<WrongPatientReports>('/api/v1/admin/wrong-patient-reports',
      { signal, query: { status, ...(facilityId ? { facilityId } : {}) } }),
    'Wrong-patient reports are not available from this Identity yet.')
  },
  /**
   * Marks a wrong-patient report reviewed, once (item 3, C27): If-Match with its version, one or more actions (or
   * exactly no_further_action), a note of 8 to 500, and whether to remove the reporter's note. No Idempotency-Key.
   */
  reviewWrongPatientReport(report: Pick<WrongPatientReport, 'reportId' | 'version'>,
    body: { actions: WrongPatientReviewAction[]; note: string; removeNote?: boolean }) {
    return wrongPatientRead(adminApi.command<WrongPatientReportReviewed>(at('/api/v1/admin/wrong-patient-reports', report.reportId, 'review'),
      { actions: body.actions, note: body.note, ...(body.removeNote ? { removeNote: true } : {}) }, { version: report.version }),
    'Wrong-patient reports can’t be reviewed from this Identity yet.')
  },
  /** Finds an invitation by the 8-character reference its email quotes (P4b): the reference only, never an email. */
  findStaffInvitations(reference: string, signal?: AbortSignal) {
    return selfServiceList(request<{ items: FoundStaffInvitation[] }>('/api/v1/admin/staff-invitations',
      { signal, query: { reference } }),
    { code: 'STAFF_INVITATION_LOOKUP_UNAVAILABLE', message: 'Invitations can’t be found by reference from this Identity.' })
  },
  /**
   * Releases a fraudulent or mistaken self sign-up (P4 round 2), once its facility is suspended and its
   * administrator disabled: Identity closes the application, unlinks the CAC number, suspends the product and
   * deactivates and renames the organization, so the real company can sign up. A reason of 8 to 500 characters and
   * If-Match with the version listed, as the review; no step-up or Idempotency-Key. Its email and network then can't
   * start a sign-up for the CAC number and product for 7 days, unless `allowRetry` (R15), which is sent only when
   * true, so the body stays `{ reason }` for an Identity before R15.
   */
  releaseSelfServiceFacility(facility: Pick<SelfServiceFacility, 'applicationId' | 'version'>, reason: string,
    allowRetry = false) {
    return adminApi.command<SelfServiceFacilityReleased>(
      at('/api/v1/admin/self-service-facilities', facility.applicationId, 'release'),
      { reason, ...(allowRetry ? { allowRetry: true } : {}) }, { version: facility.version })
  },
  /** Self-service applications not activated yet (P4 round 2, Novu only), those holding their CAC number now first. */
  selfServiceApplications(signal?: AbortSignal) {
    return selfServiceList(request<SelfServiceApplicationList>('/api/v1/admin/self-service-applications', { signal }),
      { code: 'SELF_SERVICE_APPLICATIONS_UNAVAILABLE', message: 'Open sign-up applications are not available from this Identity.' })
  },
  /**
   * The open applications for one CAC number (R16). The number goes in a POST body, out of URLs and access logs, as
   * the principal search does; Identity removes spaces and upper-cases it, and refuses one that is not RC, BN or IT
   * and 4 to 20 digits (400 VALIDATION_FAILED). Being a POST, a failed search is not repeated.
   */
  searchSelfServiceApplications(cacRegistrationNumber: string, signal?: AbortSignal) {
    return selfServiceList(request<SelfServiceApplicationList>('/api/v1/admin/self-service-applications/search',
      { method: 'POST', signal, body: { cacRegistrationNumber } }),
    { code: 'SELF_SERVICE_APPLICATION_SEARCH_UNAVAILABLE', message: 'Open sign-ups can’t be found by CAC number from this Identity.' })
  },
  /**
   * Closes an open self-service application (P4 round 2): a reason of 8 to 500 characters and If-Match with the
   * version listed; no step-up or Idempotency-Key. Its email and network then can't start a sign-up for the CAC number
   * and product for 7 days, unless `allowRetry` (R15: the applicant's own mistake), sent only when true.
   */
  rejectSelfServiceApplication(application: Pick<SelfServiceApplication, 'applicationId' | 'version'>, reason: string,
    allowRetry = false) {
    return adminApi.command<SelfServiceApplicationRejected>(
      at('/api/v1/admin/self-service-applications', application.applicationId, 'reject'),
      { reason, ...(allowRetry ? { allowRetry: true } : {}) }, { version: application.version })
  },
  /**
   * Lifts every 7-day refusal a rejection or release set for a CAC number and product (R15), for a company whose own
   * email or network it refused: the CAC number (spaces removed, upper case), the product and a reason of 8 to 500
   * characters. No version, step-up or Idempotency-Key; 404 SELF_SERVICE_REFUSAL_NOT_FOUND when none is in force.
   */
  waiveSelfServiceRefusals(input: { cacRegistrationNumber: string; productCode: SelfServiceProduct; reason: string }) {
    return adminApi.command<SelfServiceRefusalsWaived>('/api/v1/admin/self-service-applications/waive-refusal', input)
  },
  integrations(signal?: AbortSignal) { return request<IntegrationCatalog>('/api/v1/admin/integrations', { signal }) },
  integrationHistory(provider: string, signal?: AbortSignal) {
    return request<{ items: IntegrationEvent[] }>(at('/api/v1/admin/integrations', provider, 'audit'), { signal })
  },
  configureIntegration(provider: Pick<IntegrationProvider, 'provider' | 'version'>, configuration: Record<string, string>,
    reason: string, idempotencyKey: string) {
    return adminApi.command<{ provider: string; enabled: boolean; configuration: Record<string, string>; version: number; replayed: boolean }>(
      at('/api/v1/admin/integrations', provider.provider, 'configuration'), { configuration, reason },
      { version: provider.version, idempotencyKey })
  },
  /**
   * The clinician verification queue (A1), one page per call: `limit` and
   * `cursor` are sent only when given (the backend's page is 20, at most 50).
   * The query carries no personal data.
   */
  clinicianApplications(state: ClinicianApplicationFilter, page: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
    return clinicianQueue(cursorPage(request<CursorPage<ClinicianApplicationSummary>>('/api/v1/admin/clinician-applications', {
      signal, query: { state, ...(page.limit ? { limit: page.limit } : {}), ...(page.cursor ? { cursor: page.cursor } : {}) } })))
  },
  /** A2: one application with what both steps need, its warnings and the caller's hints. */
  clinicianApplication(applicationId: string, signal?: AbortSignal) {
    return clinicianQueue(request<ClinicianApplicationDetail>(at('/api/v1/admin/clinician-applications', applicationId), { signal }))
  },
  /** A3, step 1: the checklist, the evidence reference, the validity and a live code the applicant reads out. */
  attestClinicianApplication(application: ClinicianApplicationRef, input: ClinicianAttestation, idempotencyKey: string) {
    return adminApi.command<ClinicianAttested>(at('/api/v1/admin/clinician-applications', application.applicationId, 'attest'),
      input, { version: application.version, idempotencyKey })
  },
  /** A4, step 2: only a Super Admin other than step 1's; attaches the account and grants the role step 1 attested. */
  approveClinicianApplication(application: ClinicianApplicationRef, reason: string, idempotencyKey: string) {
    return adminApi.command<ClinicianApproved>(at('/api/v1/admin/clinician-applications', application.applicationId, 'approve'),
      { reason }, { version: application.version, idempotencyKey })
  },
  /** A5: a decision code the applicant sees and a reason they never see. */
  rejectClinicianApplication(application: ClinicianApplicationRef, decisionCode: ClinicianDecisionCode, reason: string,
    idempotencyKey: string) {
    return adminApi.command<ClinicianRejected>(at('/api/v1/admin/clinician-applications', application.applicationId, 'reject'),
      { decisionCode, reason }, { version: application.version, idempotencyKey })
  },
  /**
   * Support's "Outreach organisers" (open sign-up on outreach.): the groups that are running (`active`, the default here),
   * paused, or all. An Identity without the route answers 404, said as OUTREACH_ORGANISERS_UNAVAILABLE.
   */
  outreachOrganisers(status: 'active' | 'suspended' | 'all', signal?: AbortSignal) {
    return outreachRead(request<{ organisers: OutreachOrganiser[] }>('/api/v1/admin/outreach-organisers', { signal, query: { status } }))
  },
  /**
   * Pauses the group: nobody in it can register people or change campaigns. Identity needs the version the list gave
   * (If-Match), else it answers 428 OUTREACH_ADMIN_VERSION_REQUIRED.
   */
  suspendOutreachOrganiser(organiser: Pick<OutreachOrganiser, 'organizationId' | 'version'>, reason: string) {
    return outreachRead(adminApi.command<OutreachOrganiserChanged>(
      at('/api/v1/admin/outreach-organisers', organiser.organizationId, 'suspend'), { reason }, { version: organiser.version }))
  },
  /**
   * Closes a campaign whose only admin has gone, for good. Identity needs the campaign's version (If-Match), which the
   * campaign's page shows with its reference, under "For Health ID support".
   */
  closeOutreachCampaign(campaign: { campaignId: string; version: number }, reason: string) {
    return outreachRead(adminApi.command<{ campaignId: string; status: string; alreadyClosed?: boolean }>(
      at('/api/v1/admin/outreach-campaigns', campaign.campaignId, 'close'), { reason }, { version: campaign.version }))
  },
  /**
   * Finds a registration at an outreach group when the person asks for their details to be deleted sooner: by the group
   * and the temporary ID or phone number they give. Identity answers only where and when (never their details) and
   * records the search in the audit log without the phone number. A POST, so the phone number stays out of addresses
   * and their logs.
   */
  searchOutreachRegistrations(lookup: OutreachRegistrationLookup, signal?: AbortSignal) {
    return outreachRead(request<{ registrations: OutreachRegistrationFound[] }>('/api/v1/admin/outreach-registrations/search',
      { method: 'POST', body: lookup, signal }))
  },
  /**
   * Deletes one person's details from an outreach registration now, at their request, instead of at the yearly sweep
   * (identity.admin_redact_outreach_registration). The reason (8 to 500 characters) is kept in the audit log.
   */
  redactOutreachRegistration(caseId: string, reason: string) {
    return outreachRead(adminApi.command<{ caseId: string; outcome: 'redacted' }>(
      at('/api/v1/admin/outreach-registrations', caseId, 'redact'), { reason }))
  },
  /** Makes an active member of the group a campaign's admin, when its only admin has gone. */
  appointOutreachCampaignAdmin(campaignId: string, membershipId: string, reason: string) {
    return outreachRead(adminApi.command<{ campaignId: string; membershipId: string; role: string }>(
      at('/api/v1/admin/outreach-campaigns', campaignId, 'admins'), { membershipId, reason }))
  },
  /**
   * A governed admin command. Pass the submission's idempotency key so a retry
   * after step-up is the same command, never a second one. `version` goes as
   * If-Match; it is at least 1, or 0 for a command that `creates` its resource
   * (the facility designation, hid-system #85), whose If-Match: 0 is sent too.
   */
  command<T>(path: string, body: unknown, options: { version?: number; idempotencyKey?: string; creates?: boolean } = {}) {
    if (!path.startsWith('/api/v1/admin/')) throw new Error('Admin command route required.')
    if (options.version !== undefined
      && (!Number.isSafeInteger(options.version) || options.version < (options.creates ? 0 : 1))) {
      throw new Error('Reload this item before changing it.')
    }
    return request<T>(path, { method: 'POST', body, headers: {
      ...(options.version !== undefined ? { 'If-Match': `"${options.version}"` } : {}),
      ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
    } })
  },
}

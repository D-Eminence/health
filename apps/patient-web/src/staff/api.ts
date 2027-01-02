import { stagingChatQuestion, parseStagingPatientChat, parseStagingChatHistory, chatQuestion, parsePatientChat,
  parsePatientChatAvailability, parsePatientChatHistory, parsePatientChatCleared } from '@hid/contracts'
import { parseImportedHistory, type ImportedRecordsResponse, type ImportedAttachmentDownload, type ImportedHistoryPage } from '../importedRecords'
import { parseReportedHealthProfile, type ReportedHealthProfile } from '../profileParity'
import { parseAllergyCheck, parseAllergyList, parseRecordedAllergy, type AllergyAcknowledgement, type AllergyCheck, type AllergyList, type AllergySeverity, type RecordedAllergy } from './allergies'
import { parseSameMedicine, type SameMedicineAnswer } from './sameMedicine'
import {
  parseShareInvitationAccepted, parseSharedWithMe, parseStaffShareInvitations,
  type ShareInvitationAccepted, type SharedPatient, type StaffShareInvitationList,
} from '../shareRecords'
import { createApiClient, fallbackMessageForStatus, HidApiError, isConnectionFailure, isHidApiError, NO_RETRY, PLAIN, PlainError, sessionMark, uploadPresignedObject, type ApiClient, type RequestSpec } from '@hid/http'
import { createRegisteredBrowserClient } from '@hid/api'
import { getEnvironment } from './env'
import {
  assertStaffSessionFacility, endsStaffSession, nextStaffSessionChange, noteStaffSessionRefusal, refusedAsPatient, reportStaffSessionEnded,
  reportStaffSessionRead, staffMfaRequired, staffSessionActor, staffSessionGeneration, staffSessionReadyFor, staffSessionSignal,
  untilStaffSessionReady,
} from './session'
import { answersEnded, noteOutreachAccess, noteOutreachAnswered } from './outreachAccess'
import { noteHeard } from '../ehr-blue/departments/outreach/tabMemory'
import { inRefreshTurn, refreshInTurn, SESSION_QUESTION_TIMEOUT_MS, signOutInTurn, unlessRefused } from '../sessionRefreshTurn'
import { eitherAborted } from '../eitherAborted'
import { heldByOtherPortal } from '../sessionChange'
import { staffLoginAction, type StaffProductKey } from '../productHostname'
import { NIN_CHECK_TIMEOUT_MS } from '../ninCheck'
import {
  DOCUMENT_TYPES_NOT_SERVED, DOCUMENT_TYPES_NOT_SERVED_MESSAGE, documentTypesServed, isDocumentType, type DocumentType,
} from '../documentTypes'
import type { LabWithdrawal, WithdrawReason } from './labWithdrawal'
import type { CancelTestsInput, CorrectDetailsInput, DetailsCorrected, FoundRequests, HandedOver, HandOver, HandOverInput, LabCallInput, LabCalls, LabCallSaved, SampleNoGoodAnswer, SampleNoGoodInput, SwapAnswered, SwapAnswerInput, SamplesTaken, TakeSamplesInput, TestsCancelled, WalkInMade, WalkInRequest, WalkInRequestInput, WalkInRow, WalkInTests, WrongPersonEnded, WrongPersonInput } from './labWalkIns'
import { SOURCE_DELETED, isSourceDeletedRefusal, type DocumentDownload, type DocumentLink } from '../documentSource'
import {
  emergencySearchBody, parsePatientSearchAnswer, patientSearchBody,
  type EmergencySearchKeys, type OwnFacilityAccess, type PatientSearchAnswer, type PatientSearchKeys,
} from './patientSearch'

export interface Facility {
  id: string
  membershipId: string
  organizationId: string
  name: string
  code?: string
  roles: string[]
  permissions: string[]
  isPrimary: boolean
  /**
   * Novu since P4b, only at a facility that signed itself up: 'pending' until Health ID support has checked it, then
   * 'reviewed', with the facility's type. Governed and legacy facilities, and an Identity before P4b, send none.
   * Copy only: Identity decides every request (see staffAccess.selfServiceReview).
   */
  selfService?: { review: string; organizationType: string }
  /**
   * QA item 17 (hid-system #433): 'demo' for the sealed demo tenant's facility, 'qa' for the sealed QA tenant's, null for
   * a real one. An Identity before #433, or one whose read failed, sends none: not known, never "real". A label only
   * (testFacility.ts); nothing else reads it, and a 'qa' facility is never treated as a demo one.
   */
  sealed?: 'demo' | 'qa' | null
}

export interface Actor {
  kind?: 'staff' | 'patient'
  id: string
  email?: string
  displayName?: string
  roles: string[]
  permissions: string[]
  facilities: Facility[]
  facility?: Facility
  /**
   * The staff product sites this login can open (hid-system INTERFACE_CONTRACT section 53, owner decision Q97: each
   * staff site for its own job), in the fixed order ehr, lab, pharmacy, migrate, outreach. Worked out by Identity with
   * the sign-in's own rule over all the account's active memberships, so the same on every site: ['outreach'] for a
   * login with no facility yet (Q88), [] for a platform administrator with no membership. Staff actors only; an
   * Identity before Q97 sends none, and then every site is offered as before (productSites.ts sitesThisLoginOpens).
   * Copy only: Identity decides every sign-in and request.
   */
  products?: readonly StaffProductKey[]
}

/**
 * Where the facility a staff session reports comes from (hid-system ADR-046,
 * migration 0080): 'selected', the facility this sign-in chose with
 * POST /auth/facility; 'default', none chosen, so the server's default (the
 * primary facility, else the first by name); 'reselect', the facility chosen
 * earlier is no longer one of the actor's active facilities, so the default is
 * reported instead. An Identity without that contract sends no field. A value
 * not named here (a later contract) is not taken as a choice made: the portal
 * asks (see facilitySelection.ts).
 */
export type FacilitySelection = 'selected' | 'default' | 'reselect'

export interface StaffSession {
  actor: Actor
  expiresAt?: string
  facilitySelection?: FacilitySelection
}

/**
 * Staff sign-in with an authenticator (hid-system #71, ADR-054, migration 0088).
 * The password step answers with the second step Identity asks for, and only an
 * httpOnly challenge cookie the browser sends to /auth/mfa (5 minutes to verify,
 * 10 to set up an authenticator); the session comes from verify, or from
 * activation after a first enrolment. Nothing of a challenge, code or secret is
 * kept outside the step's own state.
 */
export interface StaffLoginChallenge {
  status: 'mfa_required' | 'mfa_enrollment_required'
  expiresAt: string
}

/**
 * What the password step answered: the second step Identity asks for, or, from
 * an Identity before #71, the session itself. The portal accepts either, so
 * Identity and the portal may be deployed in either order.
 */
export type StaffLoginResult =
  | { kind: 'challenge'; challenge: StaffLoginChallenge }
  | { kind: 'session'; session: StaffSession }

/** Reads the password step's answer. Anything else (a later contract's step, say) opens nothing. */
function loginResult(answer: unknown): StaffLoginResult {
  const read = answer as Partial<StaffLoginChallenge> & Partial<StaffSession> | null
  if ((read?.status === 'mfa_required' || read?.status === 'mfa_enrollment_required') && typeof read.expiresAt === 'string') {
    return { kind: 'challenge', challenge: { status: read.status, expiresAt: read.expiresAt } }
  }
  if (typeof read?.actor?.id === 'string') return { kind: 'session', session: read as StaffSession }
  throw new HidApiError(502, 'We couldn’t sign you in just now. Please try again.', { code: 'INVALID_RESPONSE', retryable: false })
}

/** The enrolment code was emailed to the account's address. `expiresAt` is the challenge's, not the code's. */
export interface StaffEnrollmentCodeSent {
  accepted: true
  channel: 'email'
  expiresAt: string
}

/** The new authenticator's secret, which Identity returns this once (enrolment start). */
export interface StaffMfaEnrollment {
  secret: string
  otpauthUri: string
  algorithm: 'SHA1'
  digits: number
  periodSeconds: number
  expiresAt: string
}

/** The session of a first sign-in with the new authenticator, and its recovery codes, shown once. */
export interface StaffMfaActivation extends StaffSession {
  recoveryCodes: string[]
}

/**
 * Why the desk registers a patient without a NIN (hid-system 0130, owner Q106; identity-api
 * dto/register-without-nin.dto.ts NO_NIN_REASONS). Identity lists the ones it takes in `withoutNin.reasons`.
 */
export type NoNinReason = 'nin_service_unavailable' | 'no_nin' | 'not_carried' | 'child' | 'foreign_national'

export interface RegistrationCapabilities {
  nin: { enabled: boolean; state: string; available?: boolean }
  /**
   * hid-system 0130 (ID-2, owner Q106): whether the desk may register a patient without a NIN, and why it may. A
   * backend before 0130 sends no `withoutNin`, and deferred staging sends `{ enabled: false }` alone.
   */
  withoutNin?: { enabled: boolean; phoneRequiredUnlessChild?: boolean; reasons?: string[] }
  newPatientRegistrationRequiresNin: boolean
}

export interface RegistrationCase {
  caseId: string
  status: 'pending_new_identity_approval' | 'review_required' | 'resolved_existing_identity' |
    'linked_existing' | 'approved_new_identity' | 'rejected' | 'cancelled'
  version: number
  /** Left out for whoever isn't shown the possible matches (`candidatesShown`): never read as none. */
  candidateCount?: number
  /** `active` (hid-system #472) is false for one whose record is no longer active: they can't be linked. */
  candidates?: Array<{ patientId: string; fullName: string; dateOfBirth: string | null; active?: boolean }>
  /**
   * hid-system #472, while the case is under review: whether `candidates` holds the possible matches, or they aren't shown to
   * the caller. Read before `candidateCount`. An Identity that doesn't say so can't close a registration either.
   */
  candidatesShown?: boolean
  patient?: { patientId: string; hid: string }
  /** hid-system ID-0: shown as "NIN Verified" or "NIN Not Verified". */
  ninStatus?: 'verified' | 'not_verified'
  /** hid-system 0130: 'none' when the desk registered the patient without a NIN. */
  identityEvidence?: 'nin' | 'none'
  /**
   * hid-system 0177, while the case is under review, for the member who started it and for approvers: whether the caller
   * started it, and the person's name and date of birth as registered (YYYY-MM-DD).
   */
  createdByMe?: boolean
  /** The name of the member who started it, as in the list. */
  createdByName?: string | null
  fullName?: string
  dateOfBirth?: string | null
}

/** Which registrations GET identity/registration-cases lists (SX-10): the caller's own, or every one at the facility. */
export type RegistrationCaseView = 'mine' | 'facility'

/**
 * One registration in GET identity/registration-cases (SX-10): the case as GET :caseId reads it, without its possible
 * matches, with the patient's name and date of birth as registered, whether the caller started it, and the name of the
 * member who started it (hid-system #340).
 */
export interface RegistrationCaseListItem extends Omit<RegistrationCase, 'candidates'> {
  fullName: string
  /** YYYY-MM-DD. */
  dateOfBirth: string | null
  createdAt: string
  updatedAt: string
  createdByMe: boolean
  /**
   * The name of the member who started it (hid-system #340, SX-9's rule: their login's display name, else their staff
   * record's full name). null when Identity has no name for them (the login was deleted, or neither name is set); absent
   * from an Identity that does not send it yet. A name only: nothing else of theirs is sent.
   */
  createdByName?: string | null
}

/** A page of the list, newest first, with the opaque cursor of the next page; null on the last. */
export interface RegistrationCaseList {
  view: RegistrationCaseView
  cases: RegistrationCaseListItem[]
  nextCursor: string | null
}

/** The list's query: `view` always, each filter only when chosen. Never a Health ID, NIN or name. */
export interface RegistrationCaseListQuery {
  view: RegistrationCaseView
  status?: RegistrationCase['status']
  /** 'none': registered without a NIN; 'nin': registered with a NIN (hid-system 0130, ID-2). */
  evidence?: 'none' | 'nin'
  /** 1 to 100; Identity sends 50 when none is given. */
  limit?: number
  cursor?: string
}

/** A row as the page reads it: the fields every row shows, and the ones it is opened and kept by. */
function isRegistrationCaseListItem(item: unknown): item is RegistrationCaseListItem {
  if (!item || typeof item !== 'object') return false
  const row = item as Partial<Record<keyof RegistrationCaseListItem, unknown>>
  return typeof row.caseId === 'string' && typeof row.status === 'string' && typeof row.version === 'number'
    && typeof row.fullName === 'string' && (row.dateOfBirth === null || typeof row.dateOfBirth === 'string')
    && typeof row.createdAt === 'string' && typeof row.updatedAt === 'string' && typeof row.createdByMe === 'boolean'
    // Who started it: a name or null, or left out by an Identity that does not send it yet; never anything else.
    && (row.createdByName === undefined || row.createdByName === null || typeof row.createdByName === 'string')
}

/**
 * The list as sent. An answer in another shape, or with any row in another shape, is an ordinary Error, which the page
 * words with its own fallback, so a half-read list is never shown as the whole of it.
 */
export function parseRegistrationCaseList(value: unknown): RegistrationCaseList {
  const answer = value as Partial<RegistrationCaseList> | null
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.cases) || !answer.cases.every(isRegistrationCaseListItem)
    || (answer.nextCursor !== null && answer.nextCursor !== undefined && typeof answer.nextCursor !== 'string')) {
    throw new Error('The registration list answered in a shape this page does not read.')
  }
  return { view: answer.view === 'facility' ? 'facility' : 'mine', cases: answer.cases, nextCursor: answer.nextCursor ?? null }
}

/**
 * POST identity/registration-cases/without-nin (hid-system 0130, docs/INTERFACE_CONTRACT.md ID-2). The phone and address
 * go together, and are left out only for a child; the existing Health ID only when the patient says they have one.
 */
export interface RegisterWithoutNinInput {
  firstName: string
  lastName: string
  dateOfBirth: string
  gender?: 'female' | 'male' | 'intersex' | 'other' | 'unknown'
  noNinReason: NoNinReason
  phone?: string
  addressLine?: string
  city?: string
  stateCode?: string
  lga?: string
  hasExistingHealthId: boolean
  existingHealthId?: string | null
}

/** Its answer (201): the outcome only, never who might be the same person. */
export interface RegisteredWithoutNin {
  caseId: string
  status: 'approved_new_identity' | 'review_required'
  version: number
  outcome: 'registered' | 'sent_for_review'
  message?: string
  identityEvidence: 'none'
  ninStatus: 'verified' | 'not_verified'
  replayed: boolean
  patient?: { patientId: string; hid: string }
}

/**
 * POST identity/patients/:patientId/nin (hid-system 0138, docs/INTERFACE_CONTRACT.md ID-6 "Verify NIN later"): the answer
 * when the NIN is on the patient's record. It never carries the NIN or anything from the NIN record.
 */
export interface LinkedPatientNin {
  patientId: string
  outcome: 'nin_linked' | 'already_linked'
  ninStatus: 'verified'
  message?: string
  replayed: boolean
}

export interface RegistrationEnrollment {
  patientId: string
  hid: string
  contactVerificationRequired: boolean
  replayed: boolean
}

export type Ownership = 'public' | 'private' | 'faith_based' | 'ngo'
export type CareLevel = 'primary' | 'secondary' | 'tertiary'
export type DepartmentCode = 'general_outpatient' | 'emergency' | 'inpatient' | 'laboratory' | 'pharmacy' | 'maternity'
  | 'pediatrics' | 'radiology' | 'dental' | 'physiotherapy' | 'dialysis' | 'oncology' | 'cardiology' | 'icu' | 'theatre'
export type AdministratorRole = 'owner' | 'medical_director' | 'administrator' | 'other_authorised_representative'

/**
 * A facility's details as Health ID collects them (hid-system 0114, hid-system docs/INTERFACE_CONTRACT.md section 43.1): sent with
 * facility sign-up as `facilityProfile`, and read and saved by Facility setup after activation (facilityProfile). Every field is
 * required (owner: "allow trading name, all fields required"). The operating licence, CAC certificate, proof of address
 * and logo are not collected until the document store and its virus scanner exist, and are not shown at all.
 */
export interface FacilityProfileValues {
  tradingName: string
  ownership: Ownership
  careLevel: CareLevel
  addressLine: string
  city: string
  stateCode: string
  lga: string
  gpsLatitude: number
  gpsLongitude: number
  phone: string
  email: string
  bedCount: number
  operatingHours: string
  emergency24h: boolean
  departments: DepartmentCode[]
  servicesOffered: string
  smohLicenceNumber: string
  hasRegistryId: boolean
  registryId: string | null
  hasNhiaAccreditation: boolean
  nhiaAccreditationNumber: string | null
  medicalDirectorName: string
  medicalDirectorMdcn: string
  expectedStaff: number
  migratingRecords: boolean
  needsInteroperability: boolean
}

/** GET /api/v1/identity/facility-profile (hid-system 0114): the facility's details, null until first given. */
export interface FacilityProfileRead {
  facility: { id: string; name: string; reviewState: string }
  /** 0 while the facility has no profile; the If-Match of the next save. */
  version: number
  profile: (FacilityProfileValues & {
    source: 'self_service_signup' | 'facility_administrator'
    submitterRole: AdministratorRole | null
    submitterPhoneOnRecord: boolean
    /** Null when Identity has no time for it (FacilityProfileView.updatedAt). */
    updatedAt: string | null
    version: number
  }) | null
}

/** POST /api/v1/identity/facility-profile: the new version and the fields that changed (names only, never values). */
export interface FacilityProfileSaved {
  facilityId: string
  version: number
  changedFields: string[]
  replayed: boolean
}

export interface ResolveNinInput {
  nin: string
  firstName: string
  lastName: string
  dateOfBirth: string
  gender?: 'female' | 'male' | 'intersex' | 'other' | 'unknown'
  /**
   * hid-system 0114 (Novu): the desk's contact for the patient, kept by the facility, unverified, never used for sign-in
   * or recovery, and the Health ID the patient says they already have (hid-system docs/INTERFACE_CONTRACT.md section 43.3). The 0114 backend
   * takes them all or none (a partial set is refused) until a follow-up release makes them required; this website
   * always sends every one.
   */
  phone: string
  addressLine: string
  city: string
  stateCode: string
  lga: string
  hasExistingHealthId: boolean
  /** Exactly when hasExistingHealthId: HID- and 6 to 32 of A-H, J-N, P-Z, 2-9. */
  existingHealthId?: string | null
}

/**
 * Facility-assisted registration (hid-system main f9dbaf0: #85, migration 0094,
 * ADR-063). At a participating facility a staff member types the desk code the
 * patient's own phone shows, and the names and date of birth as written on one
 * original photo ID, with five attestations. The answer is verified, a result
 * per field, or a refusal: never the NIN, a record value, the contact or a
 * Health ID. Nothing typed is kept outside the screen's own state.
 */
export const ASSISTED_DOCUMENT_TYPES = ['national_id_card', 'international_passport', 'drivers_licence', 'voters_card'] as const
export type AssistedDocumentType = (typeof ASSISTED_DOCUMENT_TYPES)[number]

export interface AssistedVerificationInput {
  /** As the patient's phone shows it; Identity ignores spaces, hyphens and case. */
  deskCode: string
  method: 'government_photo_id_in_person'
  documentType: AssistedDocumentType
  /** As written on the document; the date of birth only when it shows one. */
  document: { firstName: string; lastName: string; dateOfBirth?: string }
  /** Each must be true; Identity refuses the check otherwise. */
  attestations: {
    patientPresent: true
    originalDocumentSeen: true
    photoMatchesPerson: true
    codeShownOnPatientsOwnDevice: true
    patientConsents: true
  }
}

export interface AssistedVerificationResult { outcome: 'verified' }

/** `ListStaffAccessRequestsDto` statuses: the request's own status. */
export const ACCESS_REQUEST_STATUSES = ['pending', 'approved', 'denied', 'revoked', 'expired'] as const
/** Outcome filters an Identity build with hid-system 0074 also accepts. */
export const ACCESS_OUTCOME_FILTERS = ['active', 'closed'] as const
export type AccessRequestStatus = (typeof ACCESS_REQUEST_STATUSES)[number] | (typeof ACCESS_OUTCOME_FILTERS)[number]

export interface AccessRequest {
  accessRequestId: string
  patientId: string
  scope: 'read_records' | 'write_records'
  purposeOfUse: string
  reason: string
  status: string
  requestedDurationMinutes: number
  requestedAt: string
  approvedAt?: string | null
  deniedAt?: string | null
  deniedReason?: string | null
  /**
   * The outcome of an approval (hid-system 0074): the grant made from the
   * request, its expiry, and an effective status ('active', 'expired',
   * 'closed' by this clinician or 'revoked'; otherwise the request status).
   * Absent from an Identity build before 0074.
   */
  consentGrantId?: string | null
  grantExpiresAt?: string | null
  effectiveStatus?: string
  authorizationMethod?: 'patient_access_pin' | 'patient_approval' | null
}

export interface GrantResult {
  accessRequestId: string
  consentGrantId: string
  patientId: string
  status: string
  expiresAt: string
}

/** `POST /identity/patient-lookup` patient fields (identity.service.ts). */
export interface PatientSummary {
  patientId: string
  hid: string
  fullName?: string
  firstName?: string
  lastName?: string
  dateOfBirth?: string
  gender?: string
  version?: number
}

/**
 * `POST /identity/patient-lookup` answers only an allowed lookup; a refusal is
 * a 403. `consentGrantId` is the grant that authorized it (patient approval,
 * patient PIN or emergency access), which its clinician may close.
 */
export type PatientLookup =
  | { authorization: { decision: 'deny'; expiresAt?: string }; patient?: never }
  | { authorization: { decision: 'allow'; expiresAt?: string; consentGrantId?: string | null; breakGlass?: boolean; scope?: string }; patient: PatientSummary }

/** `POST /identity/consent-status`: what the current grant permits at this facility. */
export interface ConsentStatus {
  patientId: string
  facilityId: string
  purpose: string
  readAllowed: boolean
  writeAllowed: boolean
  expiresAt?: string
}

export function isAllowedPatientLookup(lookup: PatientLookup): lookup is Extract<PatientLookup, { patient: PatientSummary }> {
  return lookup.authorization.decision === 'allow' && !!lookup.patient
}

export interface Page<T> { items: T[]; nextCursor: string | null }

/**
 * One page of an EHR timeline (TimelineQueryDto): its opaque cursor, or none for
 * the first. `fresh` reads after a change: the HTTP client merges identical GETs
 * in flight, and one started before the change would answer with the old rows.
 */
export interface PageRequest { readonly cursor?: string; readonly fresh?: boolean }
/**
 * A record list's page. `includeEnteredInError` (vitals on Novu since EHR-C8b, hid-system 0142) also lists the readings
 * marked entered in error, which the list leaves out by default; a cursor is valid only for the choice it came with.
 */
export interface RecordsRequest extends PageRequest { readonly includeEnteredInError?: boolean }

function pageQuery(page: PageRequest) {
  return { query: { limit: 50, ...(page.cursor ? { cursor: page.cursor } : {}) }, ...(page.fresh ? { dedupe: false } : {}) }
}

/**
 * The request log: one audit event per HTTP call, named by its method and route ("api.get./api/v1/…", resource
 * "http-request"). Each sits beside the action it carried out, which has its own event in words (ehr.encounter.list,
 * identity.authorization.check), so a facility's audit view leaves the routes out (owner, 2026-11-01). They stay
 * recorded on the server.
 *
 * Every request-log action starts 'api.', so that alone names it. The resource does not: the security refusals
 * (security.authorization, security.authorization.denied) are written with resource "http-request" too, and a facility
 * sees those (owner decision, 1 Nov 2026; docs/AUDIT_ACTION_LABELS.md note 8(i)).
 */
export function isRequestLogEvent(event: { readonly action: string; readonly resourceType: string | null }): boolean {
  return event.action.startsWith('api.')
}

/**
 * Whether a lab.result.verify event was a One-person lab self-check (hid-system 0111): its details carry selfCheck: true.
 * Nothing else of the details is kept.
 */
function wasSelfCheck(event: FacilityAuditEvent): boolean {
  if (event.action !== 'lab.result.verify') return false
  const details = (event as { details?: unknown }).details
  return typeof details === 'object' && details !== null && (details as { selfCheck?: unknown }).selfCheck === true
}

/**
 * The page the facility audit read returns: seven fields per event (and, for a self-checked lab result, that mark), the
 * request log left out, the cursor kept.
 */
export function facilityAuditPageFrom(page: FacilityAuditPage): FacilityAuditPage {
  return {
    nextBeforeSequenceId: page.nextBeforeSequenceId,
    items: page.items.filter(event => !isRequestLogEvent(event)).map(event => ({
      sequenceId: event.sequenceId,
      occurredAt: event.occurredAt,
      correlationId: event.correlationId,
      actorType: event.actorType,
      action: event.action,
      outcome: event.outcome,
      resourceType: event.resourceType,
      ...(wasSelfCheck(event) ? { selfCheck: true as const } : {}),
    })),
  }
}

/** Only fields needed for the provider review are retained from the audit response. */
export interface FacilityAuditEvent {
  sequenceId: string
  occurredAt: string
  correlationId: string
  actorType: string
  action: string
  outcome: 'success' | 'denied' | 'failure'
  resourceType: string | null
  /** A lab result checked by the person who entered it (One-person lab); absent otherwise. */
  selfCheck?: true
}

export interface FacilityAuditPage {
  items: FacilityAuditEvent[]
  nextBeforeSequenceId: string | null
}

export interface Encounter {
  id: string
  patientId: string
  facilityId: string
  encounterType: string
  status: string
  startedAt: string
  chiefComplaint: string | null
  rowVersion: number | string
  /**
   * Novu: true on the visit that holds the patient's imported paper records (EHR-C8a refuses to mark it entered in
   * error, 409 IMPORTED_VISIT_NOT_ENTERED_IN_ERROR). Absent from an earlier backend.
   */
  importedPaperRecords?: boolean
}

/**
 * EHR-C5, the one-call consultation (EHR_LIVE_CONTRACT.md "EHR-C5: one-call consultation", hid-system 4c843270
 * CreateConsultationDto): each part is exactly the body of its own route. `vitals` is left out (New consultation takes
 * none), and so is `reuseOpenVisit`: the call always saves on the open visit today (EHR-C1).
 */
export interface ConsultationInput {
  visit: { encounterType: string; status: string; startedAt: string; chiefComplaint: string }
  note?: { noteType: string; title: string; status: string; content: string }
  diagnoses?: Array<{ codeSystem: string; code: string; display: string; clinicalStatus: string; verificationStatus: string }>
}

/**
 * Its `201`: the visit with `reusedOpenVisit` (true when the open visit today was used, which keeps its own complaint),
 * and each part as its own route answers it; `note` and `vitals` are null and `diagnoses` [] when not sent.
 */
export interface ConsultationSaved {
  encounter: Encounter & { reusedOpenVisit: boolean }
  note: ClinicalRecord | null
  vitals: ClinicalRecord | null
  diagnoses: ClinicalRecord[]
}

export type RecordKind = 'clinical-notes' | 'vitals' | 'diagnoses' | 'prescriptions' | 'lab-requests'

export interface ClinicalRecord {
  id: string
  patientId: string
  encounterId: string
  createdAt: string
  [key: string]: unknown
}

export type StatusRecordKind = 'clinical-notes' | 'prescriptions' | 'lab-requests'

/**
 * What became of asking Lab to accept an active lab request once EHR saved it
 * (hid-system #56, lab-requests.service.ts LabHandoff; INTERFACE_CONTRACT.md,
 * "Lab requests"). Lab holds one work item per request, at the version it
 * accepted: `already_accepted` means it holds an earlier version, so this
 * version's change is not in Lab; `failed` carries Lab's status and code, and
 * the request can be sent again; `not_sent` means the actor lacks
 * lab.work-item.accept.
 */
export type LabHandoff =
  | { state: 'accepted' }
  | { state: 'already_accepted'; code: string }
  | { state: 'failed'; status: number; code: string }
  | { state: 'not_sent'; code: string }

/**
 * A record as EHR answers its create or status change. Since hid-system #56 a lab
 * request also carries Lab's work item and `labHandoff`, both null unless the
 * request is active; an earlier EHR sends neither.
 */
export type SavedRecord = ClinicalRecord & { labWorkItem?: unknown; labHandoff?: LabHandoff | null; pharmacyHandoff?: unknown; duplicateMedicines?: unknown }

/**
 * What became of sending a prescription to this hospital's own pharmacy (hid-system 0133, INTERFACE_CONTRACT.md "EHR
 * API: pharmacyHandoff"): on the answer to Activate, an edit or a resume, and to "Send to pharmacy" (own-pharmacy-send).
 * `pending`, or `not_sent` with reason `unavailable`, may be sent again; every other answer may not until the
 * prescription is read again. Read defensively (ehr-blue orders/ownPharmacySend.ts readPharmacyHandoff).
 */
export interface PharmacyHandoff {
  readonly status: 'sent' | 'pending' | 'not_sent'
  readonly reason?: 'no_pharmacy' | 'routed' | 'not_prescriber' | 'changed' | 'superseded' | 'not_allowed' | 'unavailable'
  readonly message: string
}

export type VitalMeasurement = 'systolicMmhg' | 'diastolicMmhg' | 'pulseBpm' | 'temperatureC'
  | 'respiratoryRate' | 'oxygenSaturationPercent' | 'weightKg' | 'heightCm'
export type VitalMeasurements = Partial<Record<VitalMeasurement, number>>

/** An appended correction: its values replace the vital's, which stay as recorded. */
export interface VitalCorrection {
  id: string
  vitalId: string
  correctionNo: number
  replacementValues: VitalMeasurements
  reason: string
  createdAt: string
}

/** EHR UpdateDiagnosisDto: the fields it names, and only those. */
export interface DiagnosisUpdate {
  expectedRowVersion: number
  changeReason: string
  clinicalStatus?: string
  verificationStatus?: string
  notes?: string
}

export interface NoteRevision {
  id: string
  revisionNo: number
  content: string
  changeReason: string
  createdAt: string
}

/** The seven sections of an EHR record summary, in the order EHR names them (INTERFACE_CONTRACT.md, Record summaries). */
export type EmergencySection = 'encounters' | 'notes' | 'vitals' | 'diagnoses' | 'prescriptions' | 'labRequests' | 'documents'

/**
 * GET /ehr/patients/:patientId/emergency-records (hid-system
 * patient-records.service.ts readEmergency): this facility's completed
 * encounters and signed notes, 50 of each; of vitals, diagnoses, prescriptions
 * and lab requests, 100 of each in every status; and 100 documents; but
 * since hid-system #52 only the sections the reader holds the read permission
 * for. `released` names those and `withheld` the others, whose arrays are then
 * empty and mean "not released to this caller", never "no records"; `limits`
 * and `truncated` say, per released section, the most rows it shows and whether
 * more exist. Documents are those whose latest virus scan is clean (status
 * 'available', scanStatus 'clean', mediaType as the scan detected it). Vitals
 * are as first recorded, without corrections, and never shown here. An EHR before
 * #52 sends every section, documents in every status, and one `limit` (100), and
 * none of the four fields. pg sends numeric and bigint columns as strings.
 */
export interface EmergencyRecords {
  encounters: Array<{
    id: string
    facilityId: string
    encounterType: string
    status: 'completed'
    startedAt: string
    endedAt: string | null
  }>
  notes: Array<{
    id: string
    encounterId: string
    facilityId: string
    noteType: string
    title: string
    status: 'signed' | 'amended'
    revisionNo: number
    content: string
    signedAt: string | null
  }>
  diagnoses: Array<{
    id: string
    encounterId: string
    facilityId: string
    codeSystem: string
    code: string
    display: string
    clinicalStatus: string
    verificationStatus: string
    onsetAt: string | null
    abatementAt: string | null
    notes: string | null
  }>
  prescriptions: Array<{
    id: string
    encounterId: string
    facilityId: string
    medicationCodeSystem: string | null
    medicationCode: string | null
    medicationDisplay: string
    doseQuantity: number | string | null
    doseUnit: string | null
    routeCode: string | null
    frequency: string
    instructions: string
    // pg date columns, sent as the instant of midnight where EHR runs (2026-10-11T23:00:00.000Z an hour east of UTC).
    startsOn: string | null
    endsOn: string | null
    status: string
  }>
  labRequests: Array<{
    id: string
    encounterId: string
    facilityId: string
    testCodeSystem: string
    testCode: string
    testDisplay: string
    priority: string
    status: string
    specimenTypeCode: string | null
    clinicalInformation: string | null
    externalOrderReference: string | null
    createdAt: string
  }>
  documents: Array<{
    id: string
    encounterId: string | null
    facilityId: string
    fileName: string
    mediaType: string
    sizeBytes: number | string | null
    classification: string
    status: string
    scanStatus?: string
    createdAt: string
  }>
  // As first recorded: shown nowhere, so not typed further.
  vitals?: Array<Record<string, unknown>>
  released?: EmergencySection[]
  withheld?: EmergencySection[]
  limits?: Partial<Record<EmergencySection, number>>
  truncated?: Partial<Record<EmergencySection, boolean>>
  /** 50 since hid-system #52, 100 before: not any one section's cap. */
  limit?: number
}

/**
 * A clinical document as EHR's list returns it (document.service.ts list):
 * size_bytes is selected as text. Once the backend serves the document types
 * (documentTypes.ts), each also says its type, and one uploaded on a Lab or
 * Pharmacy work item names that work item instead of an encounter (its
 * encounterId is then null). Read the type with documentTypeOf.
 */
export interface DocumentRecord {
  id: string
  patientId: string
  encounterId: string | null
  fileName: string
  mediaType: string
  sizeBytes: number | string
  /**
   * 'initiated' until the upload is completed; since hid-system 0110 'source_deleted' once Migrate's source page was
   * deleted after 7 days (documentSource.ts), when it offers no download. Other values pass through as they come.
   */
  status: 'initiated' | 'source_deleted' | (string & {})
  scanStatus: string
  createdAt: string
  documentType?: string
  labWorkItemId?: string | null
  pharmacyWorkItemId?: string | null
}

/** A document list's answer. With the document types it also answers `documentTypes: true` (an earlier backend, nothing). */
export interface DocumentPage extends Page<DocumentRecord> {
  documentTypes?: boolean
}

/** The Lab or Pharmacy work item a laboratory's or pharmacy's document is kept on (lab and pharmacy staff open no encounters). */
export interface DocumentWorkItem {
  kind: 'lab' | 'pharmacy'
  id: string
}

/** Where a document is kept: exactly one of an encounter, a Lab work item or a Pharmacy work item. */
type DocumentPlace = { encounterId: string } | { labWorkItemId: string } | { pharmacyWorkItemId: string }

function workItemPlace(workItem: DocumentWorkItem): DocumentPlace {
  return workItem.kind === 'lab' ? { labWorkItemId: workItem.id } : { pharmacyWorkItemId: workItem.id }
}

/** Refused here, before any request, while the backend has not said it serves the document types. */
function assertDocumentTypesServed(documentType?: DocumentType): void {
  if (documentTypesServed() === true && (documentType === undefined || isDocumentType(documentType))) return
  throw new HidApiError(400, DOCUMENT_TYPES_NOT_SERVED_MESSAGE, { code: DOCUMENT_TYPES_NOT_SERVED, retryable: false })
}

/**
 * Uploads one file to the EHR's document store, kept at `place`. The upload
 * intent's body is today's eight fields with the encounter, and `documentType`
 * only when one is given, so an upload without one sends exactly what it always
 * has. The file is stored exactly as chosen: its SHA-256 is taken of its exact
 * bytes, and the File itself is the storage PUT's body, never re-encoded.
 */
async function sendDocument(facilityId: string, patientId: string, place: DocumentPlace, file: File, documentType?: DocumentType) {
  // Every step runs only while the session the upload started in is ready: each
  // waits while that session is checked, unconfirmed or away, and the upload is
  // abandoned once it has ended (another account signed in, or signed out), so
  // a document is never completed as the next account. The storage PUT is
  // cancelled with the session. The server's own ownership check is separate.
  const sentIn = staffSessionGeneration()
  const signal = staffSessionSignal()
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const sha256Hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
  await untilStaffSessionReady(sentIn)
  const intent = await client.post<{
    document: { id: string }
    upload: { method: 'PUT'; url: string; requiredHeaders: Record<string, string>; expiresInSeconds: number }
  }>('/api/v1/ehr/documents/upload-intents', {
    patientId, ...place, fileName: file.name, mediaType: file.type, sizeBytes: file.size,
    sha256Hex, classification: 'phi', retentionClass: 'clinical-10y',
    ...(documentType === undefined ? {} : { documentType }),
  }, { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } })
  await untilStaffSessionReady(sentIn)
  await uploadPresignedObject({ url: intent.upload.url, body: file, requiredHeaders: intent.upload.requiredHeaders, signal,
    allowLocalHttp: getEnvironment().name === 'local' })
  await untilStaffSessionReady(sentIn)
  await client.post(`/api/v1/ehr/documents/${encodeURIComponent(intent.document.id)}/complete`, undefined,
    { headers: facilityHeaders(facilityId) })
  return intent.document.id
}

export interface LabWorkItem {
  id: string
  /** Null for somebody who walked in: they have no Health ID here, and no page. */
  patientId: string | null
  version: number
  status: string
  testName?: string
  accessionId?: string | null
  accessionNumber?: string | null
  specimenStatuses?: string[]
  acceptedAt?: string
  /** The request's priority, which Lab sends (routine, urgent, asap, stat). */
  priority?: string | null
  /** Novu since P4c, only on work from an order another facility sent here: the order and its route. */
  orderRoute?: WorkItemOrderRoute
  /**
   * Who the patient is. Novu since P4c on such work while its route allows reading it; with the patient card on this
   * facility's own work (proposed, hid-system 0106) on own work too, while the member may read it. Absent otherwise.
   */
  patient?: OrderRoutePatient
  /** Sent only where nothing is left to do because the laboratory withdrew the result. An earlier backend sends none. */
  withdrawn?: true
  /** Only on a request taken at the laboratory's counter. */
  walkIn?: WalkInRow | null
}

/**
 * A work list's answer. Novu since P4c also says whether orders between facilities are on (`crossFacilityOrders`) and
 * whether work on accepted ones is (`crossFacilityWork`); an earlier backend sends neither.
 */
export interface WorkList<T> extends ReceivingAnswer {
  items: T[]; crossFacilityOrders?: boolean; crossFacilityWork?: boolean
  /**
   * D17 (hid-system 0090): `true`, for a member holding the kind's receive permission, from a backend that lets this
   * facility withdraw what it recorded on an order that has ended ("Correct an order that has ended"). An earlier backend
   * sends no such field.
   */
  lateCorrection?: boolean
  /**
   * D18 (hid-system 0091): `true`, for a member holding the kind's receive permission, from a backend that lets this
   * facility end an order it accepted and can't complete ("We can't complete this order"). An earlier backend sends no
   * such field.
   */
  cannotComplete?: boolean
  /**
   * Q123 A (hid-system #298): the Lagos calendar day ("YYYY-MM-DD") 90 days back. The lab and pharmacy lists hold open
   * work of any age and done work received on or after it. Kept only when it is a real date (`keptSince`); an earlier
   * backend sends no such field.
   */
  since?: string
}

/** A "YYYY-MM-DD" that names a real calendar day ("2026-02-30" does not). */
function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * A work list as answered, with `since` (Q123 A) dropped unless it is a real date: anything else is ignored rather than
 * failing the list, as an earlier backend's answer without it is shown.
 */
function keptSince<T>(list: WorkList<T>): WorkList<T> {
  if (list.since === undefined || isCalendarDay(list.since)) return list
  const { since: _ignored, ...rest } = list
  return rest
}

/**
 * Whether orders of this kind are waiting here (`waiting`: sent here and not yet past their respond-by time, as Incoming
 * lists them) and whether this facility holds any it accepted (`held`: accepted, completed or cancelled, with access not
 * yet ended). Booleans only: no patient, no count, no reference.
 */
export interface RoutesHere { waiting: boolean; held: boolean }

/**
 * What the Lab and Pharmacy work lists and Incoming also say about the working facility, for this service's orders from
 * other facilities. Novu since item 4 (hid-system 0089), only to a member holding the kind's receive permission; an
 * earlier backend sends neither, and either is left out when it could not be read.
 */
export interface ReceivingAnswer {
  /**
   * Whether this facility receives this service's orders from other facilities now (H4, whatever the switches say), so
   * new orders can reach it and be accepted here.
   */
  receives?: boolean
  /** Whether orders already sent here wait, and whether accepted ones are held here, listed or not (owner decision D4). */
  routesHere?: RoutesHere
}

export interface LabSpecimen {
  id: string
  accessionId: string
  specimenIdentifier: string
  specimenType: string
  status: string
  version: number
  /** When it was taken, as recorded; null until then. */
  collectedAt?: string | null
}

export interface LabAccession {
  id: string
  accessionNumber: string
  workItemId: string
  status: string
  specimens: LabSpecimen[]
}

export type LabAbnormalFlag = 'normal' | 'high' | 'low' | 'abnormal' | 'critical_candidate' | 'unknown'

export interface LabResultRevision {
  version: number
  resultType: 'numeric' | 'text'
  numericValue: number | null
  textValue: string | null
  unit: string | null
  referenceRange: string | null
  abnormalFlag: LabAbnormalFlag
  entrySource: 'manual'
  verificationStatus: 'unverified' | 'verified' | 'entered_in_error'
  releaseStatus: 'not_released' | 'verified_not_released' | 'released'
  enteredAt: string
  /** When this revision was released; null until then. Sent since hid-system #51. */
  releasedAt?: string | null
  correctionReason: string | null
  /**
   * One-person lab (owner decision 33.3, hid-system 0111). Lab staff reads only: whether the reader entered this
   * revision, and the typed reason of a self-check (null otherwise). Missing on an older image.
   */
  enteredByYou?: boolean
  selfCheckReason?: string | null
  /** Whether it was checked by the person who entered it; null until checked. Also on released-only reads. */
  checkedBySamePerson?: boolean | null
}

export interface LabResult {
  id: string
  executionId: string
  status: 'entered_unverified' | 'verified_not_released' | 'released' | 'entered_in_error'
  verificationStatus: LabResultRevision['verificationStatus']
  currentVersion: number
  currentReleasedVersion: number | null
  /**
   * On released-only reads: whether a newer version of this released result waits to be checked and released, with nothing
   * of that version (INTERFACE_CONTRACT.md, "The released view of a result"). Missing on an older image: nothing is said.
   */
  correctionPending?: boolean
  revisions: LabResultRevision[]
  /**
   * Whether the reader's own facility works as a one-person lab (hid-system 0111), on Lab staff reads only. Missing on an
   * older image, which is read as off with today's screen.
   */
  onePersonLab?: boolean
  /**
   * Sent once the laboratory has withdrawn the newest version: when, and why where that was recorded, and on Lab staff
   * reads whether the reader did it. The released view then sends no revisions. An earlier backend sends none.
   */
  withdrawal?: LabWithdrawal
}

/** What withdrawing a result answers. `withdrawal` is the first one's where it was withdrawn before (`alreadyWithdrawn`). */
export interface LabResultWithdrawal {
  result: LabResult
  withdrawal: LabWithdrawal & { readonly wasReleased?: boolean }
  alreadyWithdrawn: boolean
}

/**
 * GET /api/v1/lab/ehr-orders/:sourceEhrOrderId/released-results (hid-system #51,
 * lab-executions.service.ts listReleasedForEhrOrder): the Lab work item accepted
 * from one EHR lab request and the released view of each of its results, in
 * execution start order. A result keeps only its released revisions, under their
 * stored version numbers, so a gap is a revision never released; a result with
 * none is left out, so an order with nothing released has no results.
 */
export interface LabOrderReleasedResults {
  workItemId: string
  sourceEhrOrderId: string
  sourceEhrOrderVersion: number
  patientId: string
  acceptedAt: string
  test: { codeSystem: string; code: string; name: string }
  results: LabResult[]
}

export interface LabExecution {
  id: string
  accessionId: string
  specimenId: string
  requestedTestId: string
  test: { codeSystem: string; code: string; name: string }
  patientId: string
  facilityId: string
  status: 'in_progress' | 'completed'
  method: string | null
  startedAt: string
  completedAt: string | null
  version: number
  result: LabResult | null
  /** The facility's One-person lab switch, if Lab ever sends it with the execution (today only the result carries it). */
  onePersonLab?: boolean
}

export type LabResultValue = {
  resultType: 'numeric'
  numericValue: number
  unit?: string
  referenceRange?: string
  abnormalFlag?: LabAbnormalFlag
} | {
  resultType: 'text'
  textValue: string
  unit?: string
  referenceRange?: string
  abnormalFlag?: LabAbnormalFlag
}

/**
 * A Pharmacy work item as hid-system pharmacy.service.ts projectWorkItem() returns it. The prescription details (proposed,
 * hid-system 0107: `priority`, `medication.strength`, `medication.doseForm`, `duration`, `quantityToDispense` and
 * `quantityUnit`) come only on prescriptions written with them; today's backend sends none of them, and every screen
 * then shows what it does today.
 */
export interface PharmacyWorkItem {
  id: string
  patientId: string
  version: number
  acceptedAt: string
  /**
   * The medicine as prescribed, and (proposed 0107) its strength as the prescriber wrote it ("500 mg") and its form:
   * tablet, capsule, liquid, injection, cream, inhaler, drops or other.
   */
  medication: { display: string; strength?: string | null; doseForm?: string | null }
  doseQuantity?: number | null
  doseUnit?: string | null
  routeCode?: string | null
  frequency?: string
  instructions?: string | null
  dispensing?: { id: string; reversed: boolean } | null
  /** The prescription's priority (routine, urgent, asap, stat), as Lab sends a request's (proposed 0107). */
  priority?: string | null
  /** How long the medicine is for: a number of days, weeks or months (proposed 0107). */
  duration?: { value: number; unit: string } | null
  /** How much to hand over, as the prescriber wrote it (proposed 0107). The pharmacist still confirms it. */
  quantityToDispense?: number | null
  quantityUnit?: string | null
  /**
   * The prescription this facility's own EHR sent to Pharmacy: on own work only (pharmacy-api leaves it out of work
   * another facility sent). An id the page never shows; with no `orderRoute` either, the item came from another facility
   * whose card could not be read (pharmacyText.ts changedAfterOf).
   */
  sourceEhrPrescriptionId?: string | null
  /** Novu since P4c, only on work from a prescription another facility sent here. */
  orderRoute?: WorkItemOrderRoute
  /**
   * Who the patient is: on work from another facility (Novu since P4c) and, with the patient card on this facility's own
   * work (proposed, hid-system 0106), on own work too.
   */
  patient?: OrderRoutePatient
  /**
   * Where the item is at Pharmacy, and whether a pharmacist accepted it (hid-system ORD-4, Release B). Kept together, and
   * only for a step and an `acceptedWith` this page knows (pharmacyStepsOf); absent from today's backend, and then every
   * screen shows what it does today. `status: "accepted"` and `acceptedAt` keep their meaning: the pharmacy has it.
   */
  pharmacyStep?: PharmacyStep
  pharmacistAcceptance?: PharmacistAcceptance | null
  /**
   * Present (always true) only on this facility's own item withdrawn by the prescribing team before it was dispensed
   * (hid-system 0133 and ORD-2, pharmacy-api at 06f98040): it changed or was sent elsewhere after Pharmacy got it, so
   * it can be neither accepted nor dispensed (Dispense answers 409 PHARMACY_PRESCRIPTION_NOT_DISPENSABLE). Read only
   * through pharmacyText.ts withdrawnReasonOf.
   */
  withdrawn?: boolean
  /**
   * Why, kept only with `withdrawn: true`: `changed` (the prescribing team put it on hold, cancelled, corrected, edited
   * or resumed it after it was sent) or `sent_elsewhere` (sent to another facility's pharmacy before it was dispensed).
   * A code a page branches on, never shown as sent; pharmacy-api leaves it out (or null) for any other value.
   */
  withdrawnReason?: string | null
  /**
   * Present only on a dispensed item (reversed or not) whose prescription the prescribing team changed after its first
   * dispensing (hid-system 0148, Q132 A): put on hold, cancelled, entered in error, edited or resumed. Read through
   * changedAfterDispensingOf, and said only through pharmacyText.ts changedAfterOf. Absent means nothing to say.
   */
  changedAfterDispensing?: PharmacyChangedAfterDispensing
}

/** hid-system 0148 (Q132 A): the latest change the prescribing team made to a prescription after it was dispensed. */
export type PharmacyChangeAfterDispensing = 'entered_in_error' | 'cancelled' | 'on_hold' | 'edited' | 'resumed'
/**
 * A dispensed item's `changedAfterDispensing` (hid-system 0148): `change` is the latest change, left out when it is one
 * this page does not know; `changedAt` when it was made; `changeCount` how many changes there have been (1 or more).
 */
export interface PharmacyChangedAfterDispensing {
  change?: PharmacyChangeAfterDispensing
  changedAt: string
  changeCount: number
}

/** hid-system ORD-4: a pharmacy work item's step. */
export type PharmacyStep = 'received' | 'accepted' | 'dispensed' | 'dispensing_reversed'
/** hid-system ORD-4: how the item came to be accepted (Accept, its first dispensing, an order route, a hand-off). */
export type PharmacistAcceptedWith = 'accept' | 'dispensing' | 'order_route' | 'hand_off'
export interface PharmacistAcceptance {
  acceptedAt: string
  acceptedByMembershipId: string
  acceptedWith: PharmacistAcceptedWith
}
/** hid-system ORD-4: POST /pharmacy/work-items/:id/accept answers 201 (recorded) or 200 (`alreadyAccepted: true`). */
export interface PharmacyAcceptance {
  workItemId: string
  pharmacyStep?: PharmacyStep
  pharmacistAcceptance?: PharmacistAcceptance | null
  alreadyAccepted: boolean
}

const PHARMACY_STEPS: ReadonlySet<string> = new Set<PharmacyStep>(['received', 'accepted', 'dispensed', 'dispensing_reversed'])
const ACCEPTED_WITH: ReadonlySet<string> = new Set<PharmacistAcceptedWith>(['accept', 'dispensing', 'order_route', 'hand_off'])

const stepsNotRead = () => new HidApiError(502, 'Prescriptions could not be read. Please try again.', { code: 'INVALID_RESPONSE', retryable: false })
const filled = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/**
 * An answer's `pharmacyStep` and `pharmacistAcceptance` by INTERFACE_CONTRACT ORD-4 "Screen change": both kept only for
 * a step and an `acceptedWith` this page knows; both left out (the item reads as today) when the step is absent or
 * either value is one it does not know (a newer pharmacy-api), so one such item never fails the whole list. Only a wrong
 * type is refused, as an unreadable answer: a step that is not a string (null included); next to a known step, an
 * acceptance missing or neither null nor an object; an `acceptedWith` that is not a string; with a known `acceptedWith`,
 * an `acceptedAt` or `acceptedByMembershipId` that is not a non-empty string.
 */
export function pharmacyStepsOf<T extends object>(answer: T): T {
  const { pharmacyStep: step, pharmacistAcceptance: acceptance, ...rest } = answer as T & { pharmacyStep?: unknown; pharmacistAcceptance?: unknown }
  const bare = rest as T
  if (step === undefined) return bare
  if (typeof step !== 'string') throw stepsNotRead()
  if (!PHARMACY_STEPS.has(step)) return bare
  if (acceptance === null) return { ...bare, pharmacyStep: step as PharmacyStep, pharmacistAcceptance: null }
  if (typeof acceptance !== 'object' || Array.isArray(acceptance)) throw stepsNotRead()
  const { acceptedWith, acceptedAt, acceptedByMembershipId } = acceptance as Record<string, unknown>
  if (typeof acceptedWith !== 'string') throw stepsNotRead()
  if (!ACCEPTED_WITH.has(acceptedWith)) return bare
  if (!filled(acceptedAt) || !filled(acceptedByMembershipId)) throw stepsNotRead()
  return { ...bare, pharmacyStep: step as PharmacyStep,
    pharmacistAcceptance: { acceptedAt, acceptedByMembershipId, acceptedWith: acceptedWith as PharmacistAcceptedWith } }
}

const CHANGES_AFTER_DISPENSING: ReadonlySet<string> = new Set<PharmacyChangeAfterDispensing>(['entered_in_error', 'cancelled', 'on_hold', 'edited', 'resumed'])

/**
 * An item's `changedAfterDispensing` by INTERFACE_CONTRACT 0148 (Q132 A), as @hid/api-client reads it. Absent, it is left
 * out (nothing to say). It is a safety notice, so one that can't be read fails the whole list as an unreadable answer,
 * never dropped in silence: a value that is not an object (null or an array included), a `changedAt` that is not a time,
 * a `changeCount` that is not a whole number of 1 or more, or a `change` that is not a string. A `change` this page does
 * not know (a newer pharmacy-api) is left out and the notice is kept, in its general words; other fields are left out.
 */
export function changedAfterDispensingOf<T extends object>(answer: T): T {
  const { changedAfterDispensing: value, ...rest } = answer as T & { changedAfterDispensing?: unknown }
  const bare = rest as T
  if (value === undefined) return bare
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw stepsNotRead()
  const { change, changedAt, changeCount } = value as Record<string, unknown>
  if (!filled(changedAt) || Number.isNaN(Date.parse(changedAt))) throw stepsNotRead()
  if (typeof changeCount !== 'number' || !Number.isSafeInteger(changeCount) || changeCount < 1) throw stepsNotRead()
  if (change !== undefined && typeof change !== 'string') throw stepsNotRead()
  const known = typeof change === 'string' && CHANGES_AFTER_DISPENSING.has(change)
  return { ...bare, changedAfterDispensing: { ...(known ? { change: change as PharmacyChangeAfterDispensing } : {}), changedAt, changeCount } }
}

/**
 * One member of the working facility, past or present, by membership (hid-system SX-9, GET
 * /identity/facility-staff-names). `name` is as records name them (`recordName`), and null for a member whose login was
 * deleted: the screen then says "Former staff member". Names only: no email, role, licence or account id is answered.
 */
export interface FacilityStaffName { membershipId: string; name: string | null; current: boolean }
/** SX-9's answer: the facility's own members, current ones first; `complete` is false when more than 500 were left out. */
export interface FacilityStaffNames { facilityId: string; staff: FacilityStaffName[]; complete: boolean }
/** SX-9 refuses more than 100 ids in one read (400 VALIDATION_FAILED). */
export const FACILITY_STAFF_NAMES_MAX_IDS = 100

const namesNotRead = () => new HidApiError(502, 'Staff names could not be read. Please try again.', { code: 'INVALID_RESPONSE', retryable: false })

/**
 * How a record names a member of staff, by the backend's own rule (identity.staff_record_name, hid-system 0173): by the name
 * they are registered with, and with the name they go by before it where the two differ, so that who did what stays clear
 * after someone changes their name. A backend before 0173 sends no registered name.
 */
function recordName(name: string, registered: unknown): string {
  const [shown, own] = [name.trim(), typeof registered === 'string' ? registered.trim() : '']
  if (!own) return name
  return shown.normalize('NFC') === own.normalize('NFC') ? own : `${shown} (registered as ${own})`
}

/**
 * SX-9's answer as INTERFACE_CONTRACT writes it, `{ facilityId, staff, complete }`. An answer that is not that shape is
 * refused as unreadable; a row that is not `{ membershipId, name (a string or null), current }` is left out, so it is
 * never shown as someone else's name.
 */
export function facilityStaffNamesOf(answer: unknown): FacilityStaffNames {
  const record = answer && typeof answer === 'object' ? answer as Record<string, unknown> : null
  if (!record || typeof record.facilityId !== 'string' || !Array.isArray(record.staff) || typeof record.complete !== 'boolean') throw namesNotRead()
  const staff = record.staff.flatMap((row: unknown): FacilityStaffName[] => {
    const { membershipId, name, registeredName, current } = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>
    return filled(membershipId) && (name === null || filled(name)) && typeof current === 'boolean' ? [{ membershipId, name: name && recordName(name, registeredName), current }] : []
  })
  return { facilityId: record.facilityId, staff, complete: record.complete }
}

/**
 * A Pharmacy work list with each item's steps (pharmacyStepsOf) and changes after dispensing (changedAfterDispensingOf)
 * read; a list in another shape is left as it came.
 */
function pharmacyListOf(list: WorkList<PharmacyWorkItem>): WorkList<PharmacyWorkItem> {
  return Array.isArray(list?.items) ? { ...list, items: list.items.map(item => item && typeof item === 'object'
    ? changedAfterDispensingOf(pharmacyStepsOf(item)) : item) } : list
}

/**
 * Cross-facility orders (Novu, P4c, SPEC-FINAL §10): a clinician sends a lab request or prescription to a laboratory or
 * pharmacy at another facility, confirming in an attestation that names it that the patient agreed. The receiver
 * accepts it with the patient's Health ID or date of birth, works it in its own Lab or Pharmacy, and what it releases
 * or dispenses comes back to the order. Field names and values are the services' (P4c services report §8).
 */
export type OrderRouteKind = 'lab_request' | 'prescription'

/**
 * An order's latest route to another facility, on each row of the EHR's order lists. `effectiveState` is one of
 * sent, accepted, completed, declined, withdrawn, expired or cancelled (a later value is shown as it is); `endedKind`
 * says who or what ended it: since the wrong-patient report (hid-system 0088, item 3) also `wrong_patient`, on a
 * cancelled route (it had been accepted) or a completed one with `endedAt` (something had come back, now withdrawn);
 * since D18 (hid-system 0091) also `receiving_unable`, on a cancelled route: the receiving facility accepted it and could
 * not complete it; `version` is the route's, for its withdrawal.
 */
export interface OrderRouteSummary {
  id: string
  reference: string | null
  kind: OrderRouteKind
  version: number
  effectiveState: string
  receivingFacility: { id: string | null; name: string | null; available: boolean | null }
  createdAt: string | null
  respondBy: string | null
  acceptedAt: string | null
  completedAt: string | null
  endedAt: string | null
  endedKind: string | null
  declineReason: string | null
  acceptLocked: boolean
  resendAllowed: boolean
  /**
   * D17 (hid-system 0090; absent from an earlier backend): the receiving facility's report that it accepted the order for
   * someone who was not the patient, in its window (`late: false`) or after the order had ended (`late: true`), whatever
   * the route's ending; null when there is none. Read only when its type is right (wrongPatientReportOf).
   */
  wrongPatient?: OrderRouteReport | null
  /**
   * D17 (absent from an earlier backend): until when the receiving facility may still withdraw what it recorded on the
   * order (180 days after it accepted it, owner decision D17-2), while it may; null once it can't (reported, or past that
   * date). Read only when its type is right (correctableUntil).
   */
  correctableUntil?: string | null
  /**
   * D18 (hid-system 0091; absent from an earlier EHR): why the receiving facility could not complete an order it
   * accepted, and what it had done, for a route ended `receiving_unable` with no wrong-patient report; null for every
   * other route, and once such a report exists. Read only when its type is right (notCompletedOf).
   */
  notCompleted?: OrderRouteNotCompletedFacts | null
}

/**
 * What the receiving facility said when it ended an order it could not complete (D18, C3/C4's `notCompleted`): its
 * reason code (D18-5's lists), whether a sample was taken there and whether a result was recorded there but never
 * released (both null for a prescription). No value, no patient, no free text.
 */
export interface OrderRouteNotCompletedFacts { reason: string; sampleTaken: boolean | null; resultRecorded: boolean | null }

/** A receiving facility's report that it accepted an order for the wrong person (item 3, and D17's late one). */
export interface OrderRouteReport { reportedAt: string; late: boolean }

/** Who confirmed that the patient agreed, when, and the receiving facility the attestation named. */
export interface OrderRouteAttestationRecord {
  textVersion: string | null
  attestedByName: string | null
  attestedAt: string | null
  receivingFacilityName: string | null
}

/** A result the receiving laboratory released, or marked entered in error, copied back to the order. */
export interface OrderRouteResult {
  resultId: string | null
  resultVersion: number | null
  kind: 'released' | 'entered_in_error' | string | null
  test: { codeSystem: string | null; code: string | null; name: string | null }
  resultType: string | null
  numericValue: string | number | null
  textValue: string | null
  unit: string | null
  referenceRange: string | null
  abnormalFlag: string | null
  revisionKind: string | null
  correctionReason: string | null
  occurredAt: string | null
}

/** A dispensing the receiving pharmacy recorded, or reversed, copied back to the prescription. */
export interface OrderRouteDispensing {
  dispensingId: string | null
  kind: 'dispensed' | 'reversed' | string | null
  medication: { codeSystem: string | null; code: string | null; display: string | null }
  quantityDispensed: string | number | null
  quantityUnit: string | null
  occurredAt: string | null
}

/** One route of an order as the ordering facility reads it: the summary, the attestation and what came back. */
export interface OrderRouteView extends OrderRouteSummary {
  attestation: OrderRouteAttestationRecord
  events: Array<{ type: string | null; side: string | null; occurredAt: string | null; reasonCode: string | null; stateAfter: string | null }>
  results?: OrderRouteResult[]
  dispensings?: OrderRouteDispensing[]
}

/** The current attestation text of a kind, with {patient}, {orderingFacility} and {receivingFacility} to fill. */
export interface OrderRouteAttestation { kind: OrderRouteKind; version: string; text: string }

/** A laboratory or pharmacy at another facility that can receive orders now (the directory, at most 10). */
export interface OrderDestination {
  facilityId: string
  facilityName: string
  organizationName: string | null
  /** The organization's CAC registered office (owner decision Q8). */
  registeredAddress: string | null
  /** Signed itself up and is in its first 30 days after Health ID support's review. */
  newOnHealthId: boolean
}

export interface OrderRouteSent {
  route: OrderRouteSummary
  order: { id: string; status: string; rowVersion: number }
  replayed: boolean
}

/** Who the patient is, once this facility has accepted the order and while it may read it. */
export interface OrderRoutePatient { fullName: string; sex: string | null; dateOfBirth: string | null; healthIdLast4: string | null }

/**
 * An order another facility sent here, waiting to be accepted (Incoming): never the patient, the clinical information,
 * the instructions or the licence number. With orders between facilities off, only the reference, kind, ordering
 * facility and dates come.
 */
export interface IncomingOrderRoute {
  id: string
  reference: string | null
  version: number | null
  effectiveState: string | null
  orderingFacilityName: string | null
  orderer: { name: string | null; licenceBody: string | null; licenceNumber?: string }
  // A lab request.
  test?: { codeSystem: string | null; code: string | null; name: string | null }
  priority?: string | null
  specimenTypeCode?: string | null
  // A prescription.
  medication?: { codeSystem: string | null; code: string | null; display: string | null }
  doseQuantity?: string | number | null
  doseUnit?: string | null
  routeCode?: string | null
  frequency?: string | null
  startsOn?: string | null
  endsOn?: string | null
  prescribedAt?: string | null
  sentAt: string | null
  respondBy: string | null
  acceptLocked: boolean
  /**
   * Wrong tries left before the order locks here: the lower of 5 less the wrong tries that named this order (a Health
   * ID, or a date of birth given with its reference) and 20 less every wrong try. A date of birth alone does not lower
   * the 5 (P4c review).
   */
  attemptsLeft: number | null
}

export interface IncomingOrderRoutes extends ReceivingAnswer {
  items: IncomingOrderRoute[]; crossFacilityOrders: boolean; crossFacilityWork: boolean
}

/** What is shown once an order is accepted: who the patient is, and what the sender wrote. */
export interface OrderRouteAccepted {
  route: { id: string; version: number; effectiveState: string }
  workItemId: string
  patient?: OrderRoutePatient
  clinicalInformation?: string | null
  instructions?: string | null
  orderer: { licenceBody: string | null; licenceNumber: string | null }
  replayed: boolean
}

/** The route of a work item that came from another facility, as the Lab and Pharmacy work lists carry it. */
export interface WorkItemOrderRoute {
  id: string
  reference: string | null
  effectiveState: string
  /** 'work' (may record), 'read' (may only read) or 'none'. */
  access: 'work' | 'read' | 'none' | string
  orderingFacilityName: string | null
  ordererName: string | null
  ordererLicence?: { body: string | null; number: string | null }
  /**
   * The route's version (the wrong-patient report's expectedVersion) and how it ended: null while it is live, else
   * wrong_patient, support, order_changed, entered_in_error, receiving_released or ordering_released, and since D18
   * (hid-system 0091) receiving_unable (this facility could not complete it). Sent only by a backend with the
   * wrong-patient report (hid-system 0088, item 3); without a numeric version a row offers no wrong-patient action.
   */
  version?: number
  endedKind?: string | null
}

export type OrderRouteDeclineReason = 'test_not_offered' | 'medicine_unavailable' | 'cannot_meet_priority' | 'patient_not_seen' | 'other'
export type OrderRouteWithdrawReason = 'sent_in_error' | 'patient_request' | 'other'
/** What happened, as the receiving laboratory or pharmacy reports an order it accepted for the wrong person (item 3, D6). */
export type OrderRouteWrongPatientReason = 'wrong_order_chosen' | 'someone_elses_details' | 'suspected_misuse' | 'other'

/**
 * The answer to a wrong-patient report (item 3, C25): the route as it ended (`cancelled` when it had been accepted,
 * `completed` when something had gone back), and what was withdrawn: Lab's result versions invalidated and those that had
 * come back to the ordering facility, now reported entered in error; whether a dispensing was reversed. A replay (the same
 * key and report) answers the route as it is now and the counts of the first report.
 */
export interface OrderRouteWrongPatientEnded {
  route: { id: string; version: number; effectiveState: string; endedKind: string | null }
  resultsVoided: number
  resultReportsMarked: number
  dispensingReversed: boolean
  replayed: boolean
}

/** Why a receiving laboratory can't complete a lab request it accepted (D18-5, SPEC-FINAL §4.3). */
export type LabCannotCompleteReason = 'test_not_offered' | 'supplies_unavailable' | 'equipment_unavailable' | 'sample_unusable'
  | 'sample_not_obtained' | 'cannot_meet_priority' | 'patient_declined' | 'patient_did_not_return' | 'other'
/** Why a receiving pharmacy can't complete a prescription it accepted (D18-5). Shared codes have their own words by kind. */
export type PharmacyCannotCompleteReason = 'out_of_stock' | 'medicine_unavailable' | 'needs_prescriber_review'
  | 'controlled_requirements' | 'cannot_meet_priority' | 'patient_declined' | 'patient_did_not_return' | 'other'
export type OrderRouteCannotCompleteReason = LabCannotCompleteReason | PharmacyCannotCompleteReason

/**
 * The answer to "We can't complete this order" (D18, C31): the route as the ending left it (`cancelled`,
 * `receiving_unable`; a replay: as it is now), the reason given (a replay: the first ending's), until when this facility
 * may still read it (`readUntil`: the ending's moment when its reads ended at once, else 7 days later) and what it had
 * recorded (Lab; 0 for a prescription). Never the patient or anything clinical.
 */
export interface OrderRouteNotCompleted {
  route: { id: string; version: number; effectiveState: string; endedKind: string | null }
  reason: string
  readUntil: string | null
  specimensCollected: number
  resultsRecorded: number
  criticalCandidates: number
  replayed: boolean
}

/** How the receiving facility found out that it accepted an order for the wrong person (D17, CL11). */
export type OrderRouteDiscoveredBy = 'patient' | 'ordering_facility' | 'own_check' | 'support' | 'other'

/**
 * The receiving facility's own facts about an order it accepted, shown while it may still act on it (D17-8): the test or
 * medicine, who here accepted it and how identity was checked, and what went back to the ordering facility and when (Lab:
 * each result version released; Pharmacy: the dispensing), with whether it has been withdrawn. Never the patient.
 */
export interface CorrectableOrderRouteDetails {
  what: string | null
  acceptedBy: string | null
  acceptedWith: 'health_id' | 'date_of_birth_with_reference' | 'date_of_birth' | string | null
  returned: Array<{ at: string; withdrawn: boolean }>
}

/**
 * An order this facility accepted, found by its exact reference (D17, C30: `POST /{service}/order-routes/correctable`):
 * what may be done about it now (`correction`: `open`, still in item 3's window; `correctable`, ended or lapsed and before
 * `correctableUntil`; `reported`; `too_late`), how it ended, and, while it is open or correctable, `details`. No patient,
 * orderer, work item or value.
 */
export interface CorrectableOrderRoute {
  id: string
  reference: string | null
  kind: OrderRouteKind
  version: number
  effectiveState: string
  orderingFacilityName: string | null
  acceptedAt: string | null
  completedAt: string | null
  endedAt: string | null
  endedKind: string | null
  /** Something went back to the ordering facility (`completedAt` is set), whatever is left of it. */
  returned: boolean
  correction: 'open' | 'correctable' | 'reported' | 'too_late' | string
  correctableUntil: string | null
  wrongPatient: OrderRouteReport | null
  details: CorrectableOrderRouteDetails | null
}

/** The lookup's answer: at most 5 orders, newest acceptance first; `items: []` when none was accepted here. */
export interface CorrectableOrderRoutes { items: CorrectableOrderRoute[]; lateCorrection?: boolean }

/**
 * The answer to a late withdrawal (D17, C29): the route as it is now (`cancelled` or `completed`; an order whose time had
 * only run out now ends `wrong_patient`, one that had ended another way keeps that ending), the ending before
 * (`endedKindBefore`), and what was withdrawn. A replay (the same key and request) answers the first report's counts.
 */
export interface OrderRouteWrongPatientCorrected {
  route: { id: string; version: number; effectiveState: string; endedKind: string | null }
  late: boolean
  endedKindBefore: string | null
  resultsVoided: number
  resultReportsMarked: number
  dispensingReversed: boolean
  correctableUntil: string | null
  replayed: boolean
}

/**
 * One route as the receiving facility reads it (C8, `GET /{service}/order-routes/:routeId`): the Incoming shape, and after
 * acceptance, while the route allows a read, what the sender wrote, the licence number, the patient and the work item.
 */
export interface ReceivedOrderRoute extends IncomingOrderRoute {
  clinicalInformation?: string | null
  instructions?: string | null
  patient?: OrderRoutePatient
  workItemId?: string
}

/**
 * An order sent from the working facility that the receiving laboratory or pharmacy ended as accepted for someone who was
 * not its patient, in the last 30 days (item 3, D10, C28). Only the member who sent it gets it in full, whether or not
 * they may still open the patient's record; `link` is the order's place in the clinical record.
 */
export interface SentWrongPatientOrderRoute {
  routeId: string
  reference: string | null
  kind: OrderRouteKind
  receivingFacility: { id: string | null; name: string | null }
  patient: { name: string | null }
  endedAt: string | null
  /** Result versions that had come back here and are now reported entered in error (0 for a prescription). */
  resultsWithdrawn: number
  dispensingReversed: boolean
  link: { patientId: string; encounterId: string; kind: OrderRouteKind; orderId: string } | null
  /**
   * D17 (hid-system 0090; absent from an earlier backend): when the receiving facility reported it, whether it did so
   * after the order had ended (`late`), and how the order had ended before (`endedKindBefore`, null when it had not).
   * The list then covers reports of the last 30 days whatever the order's ending; a late report on an order that had ended
   * another way keeps that ending in `endedAt`.
   */
  reportedAt?: string
  late?: boolean
  endedKindBefore?: string | null
}

/**
 * The ordering facility's Overview read (C28): every such order the member sent, in full, and every one a colleague sent
 * as a count and its references, never a patient's name (a member's own order is never among them). A member without ehr.order-route.send, or a facility with no
 * such order, gets `{ windowDays: 30, items: [], others: { count: 0, references: [] } }`.
 */
export interface SentWrongPatientOrderRoutes {
  windowDays: number
  items: SentWrongPatientOrderRoute[]
  others: { count: number; references: string[] }
  /** D17: `true` from a backend that serves the late correction (CT3); an earlier one sends no such field. */
  lateCorrection?: boolean
}

export interface OcrJob {
  id: string
  documentId: string
  patientId?: string | null
  status: string
  provider: string
  attemptCount?: number
  maxAttempts?: number
  version: number
  patientConfirmation?: { id: string; patientId: string; version: number; method: string; confirmedAt: string } | null
  lastErrorCode?: string | null
}

export type OcrTargetDomain = 'EHR' | 'LAB' | 'PHARMACY' | 'DOCUMENT_ONLY' | 'UNCLASSIFIED'
export type OcrCandidateType = 'clinical_note' | 'lab_document' | 'historical_medication_evidence' | 'document_only' | 'unclassified'
export interface OcrExtraction {
  id: string
  version: number
  provider: string
  rawText?: string | null
  structuredPayload?: unknown
  confidence?: number | null
}
export interface OcrValidation {
  id: string
  jobId: string
  extractionId: string
  version: number
  disposition: 'validated' | 'rejected'
  targetDomain: OcrTargetDomain
  candidateType: OcrCandidateType
  acceptedFields: Record<string, unknown>
  rejectedFields: Record<string, unknown>[]
  corrections: Record<string, unknown>[]
  reason: string
  reviewedAt: string
}
export interface OcrPublication {
  id: string
  validationId: string
  validationVersion: number
  status: 'pending' | 'processing' | 'published' | 'failed'
  targetDomain: OcrTargetDomain
  targetOperation: string
  targetResourceType?: string | null
  targetResourceId?: string | null
  failureCode?: string | null
  failureSummary?: string | null
  attemptCount?: number
  maxAttempts?: number
}
/** Lab evidence imported from a document (GET /api/v1/lab/imports/:importId), such as an OCR publication made. */
export interface LabImport {
  id: string
  /** Sent on the patient's list (GET /api/v1/lab/imports?patientId=). */
  patientId?: string
  /** accepted, entered_in_error or amended (hid-system lab migration 0017). */
  status: string
  externalLabName?: string | null
  reportedAt?: string | null
  receivedAt?: string | null
  observations: Array<{
    id: string
    ordinal: number
    testCode?: string | null
    testName: string
    value?: string | null
    valueText?: string | null
    unit?: string | null
    referenceRange?: string | null
    abnormalFlag?: string | null
    status?: string
  }>
}
/** Historical medication evidence imported from a document (GET /api/v1/pharmacy/imports/:importId). */
export interface PharmacyImport {
  id: string
  /** Sent on the patient's list (GET /api/v1/pharmacy/imports?patientId=). */
  patientId?: string
  medicationText: string
  strengthText?: string | null
  doseText?: string | null
  frequencyText?: string | null
  historicalContext?: string | null
  createdAt?: string | null
}
/** One page of a patient's imports, newest first; `nextCursor` reads the next page, null at the end. */
export interface ImportsPage<T> { items: T[]; nextCursor: string | null }
/** Imports shown a page at a time. */
export const IMPORTS_PAGE_SIZE = 20

/**
 * A patient's imports list as Lab ({ records, nextCursor }) or Pharmacy ({ items, nextCursor }) answers it, as one page.
 * Only the patient asked about is shown: a record naming anyone else makes the whole answer unreadable.
 */
function importsPage<T extends { id: string; patientId?: string }>(answer: unknown, patientId: string): ImportsPage<T> {
  const value = answer as { items?: unknown; records?: unknown; nextCursor?: unknown } | null
  const list = Array.isArray(value?.records) ? value.records : Array.isArray(value?.items) ? value.items : null
  const cursor = value?.nextCursor
  if (!list || (cursor !== undefined && cursor !== null && typeof cursor !== 'string')
    || list.some(item => !item || typeof item !== 'object' || typeof (item as T).id !== 'string'
      || ((item as T).patientId !== undefined && (item as T).patientId !== patientId))) {
    throw new Error('The imported records answered in a shape this page does not read.')
  }
  return { items: list as T[], nextCursor: typeof cursor === 'string' && cursor ? cursor : null }
}

function importsQuery(patientId: string, cursor?: string) {
  return { patientId, limit: String(IMPORTS_PAGE_SIZE), ...(cursor ? { cursor } : {}) }
}
export interface OcrValidationInput {
  extractionId: string
  validatedPayload: Record<string, unknown>
  disposition: 'validated' | 'rejected'
  targetDomain: OcrTargetDomain
  candidateType: OcrCandidateType
  acceptedFields: Record<string, unknown>
  rejectedFields: Record<string, unknown>[]
  corrections: Record<string, unknown>[]
  reason: string
}

export interface OutreachCampaign {
  id: string
  name: string
  status: string
  services: string[]
  startsAt: string
  /** When it ends, null when no end was given. Outreach sends it on every campaign; an older answer may leave it out. */
  endsAt?: string | null
  rowVersion: number
}

/** A role in an Outreach campaign, as Outreach takes it (hid-system AddCampaignMemberDto). */
export type OutreachCampaignRole = 'enumerator' | 'health_worker' | 'admin'

/**
 * A campaign's people as Outreach answers them from 0111 (hid-system#222): its members by name, and, to its admins,
 * the facility's active staff who could be added (campaignRole null), with the caller's own role. A non-member is
 * sent no one.
 */
export interface OutreachCampaignStaff {
  yourRole: OutreachCampaignRole | null
  people: { membershipId: string; name: string; campaignRole: OutreachCampaignRole | null }[]
}

export interface OutreachCase {
  id: string
  campaignId?: string
  status: string
  createdAt?: string
  fullName?: string
  temporaryPatientId?: string
  ageYears?: number
  sex?: string
  /**
   * The phone number and the notes for the team given when the case was registered, null when none was given. Outreach
   * sends both on every case (outreach.types.ts registrationCase()); a backend without them sends neither key. The page
   * shows the phone masked, and never searches it.
   */
  phone?: string | null
  operationalNotes?: string | null
  rowVersion: number
  /**
   * On the answer to a new registration in a campaign (open sign-up, outreach-api): true when another registration in
   * the same campaign has the same phone number, or the same name and age. A hint only: the registration is saved.
   */
  possibleDuplicate?: boolean
  /** Where the person lives ("Area, town or LGA"), null when none was given; absent from an Outreach before 0118. */
  area?: string | null
  /** Whether health checks are recorded for this registration (0118); absent from an earlier Outreach. */
  hasScreening?: boolean
  /**
   * The Health ID made for this person at outreach (outreach-api 0119), null while none; absent from an earlier Outreach,
   * which makes none. With `healthIdCreatedByOutreach`, whether outreach made it.
   */
  healthId?: string | null
  healthIdCreatedByOutreach?: boolean
}

/** A page of registration cases (outreachCasesPage), with the cursor of the next page; null on the last. */
export interface OutreachCasesPage {
  readonly items: OutreachCase[]
  readonly nextCursor: string | null
}

/** The languages the registration notice is given in; any but English means it was read aloud in that language. */
export type OutreachConsentLanguage = 'en' | 'yo' | 'ha' | 'ig' | 'pcm'
/** How the person agreed: read aloud to them, ticked by them, or agreed by their parent or guardian. */
export type OutreachConsentMethod = 'verbal_read_aloud' | 'self_ticked' | 'guardian'

/**
 * The person's agreement to be registered, sent with a registration at an outreach group (open sign-up; outreach-api
 * CreateRegistrationCaseDto.consent): which notice they were given, in which language, how they agreed, and the
 * guardian's name for anyone under 18. Outreach and the database refuse a registration at an outreach group without it.
 */
export interface OutreachConsent {
  textVersion: string
  language: OutreachConsentLanguage
  method: OutreachConsentMethod
  guardianName?: string
}

/** What a new registration sends, with its consent at an outreach group. */
export interface OutreachCaseInput {
  campaignId?: string
  fullName: string
  sex: string
  ageYears: number
  phone?: string
  operationalNotes?: string
  /** "Area, town or LGA", up to 100 characters (0118). */
  area?: string
  consent?: OutreachConsent
}

/** A blood sugar reading's unit and when it was taken (outreach-api screening, 0118). */
export type OutreachGlucoseUnit = 'mmol/L' | 'mg/dL'
export type OutreachGlucoseTiming = 'fasting' | 'random'
export type OutreachMalariaRdt = 'positive' | 'negative' | 'not_done'
export type OutreachHearing = 'pass' | 'refer' | 'not_done'
export interface OutreachMedicineGiven { name: string; dose?: string | null }
/** A urine dipstick's reading for protein or glucose (outreach-api 0170): negative, trace, + to ++++, or not done. */
export type OutreachUrineDipstick = 'negative' | 'trace' | 'plus1' | 'plus2' | 'plus3' | 'plus4' | 'not_done'
/** A cholesterol reading's unit (outreach-api 0170). */
export type OutreachCholesterolUnit = 'mmol/L' | 'mg/dL'
/** A meter that showed LO or HI instead of a number (0170): below or above its range, never a made-up number. */
export type OutreachMeterLimit = 'below' | 'above'

/**
 * The health checks outreach-api 0170 added, by their keys. Outreach names those it takes in the screening read's
 * `offers.fields`; a key it does not name is never sent (an older Outreach refuses keys it does not know). A key left out
 * of a save means "unchanged": an older page's save never clears them.
 */
export type OutreachScreeningNewField = 'respiratoryRate' | 'spo2Percent' | 'haemoglobinGDl' | 'haemoglobinMeterLimit' | 'pcvPercent'
  | 'urineProtein' | 'urineGlucose' | 'cholesterolValue' | 'cholesterolUnit' | 'cholesterolMeterLimit' | 'glucoseMeterLimit'

/**
 * A registration's health checks as outreach-api 0118 takes them: the whole screening each time, null for anything not
 * recorded. Blood pressure takes both numbers or neither; a blood sugar value takes its unit and timing; referredTo only
 * with referred true.
 */
export interface OutreachScreeningInput {
  bpSystolic: number | null
  bpDiastolic: number | null
  pulseBpm: number | null
  temperatureC: number | null
  weightKg: number | null
  heightCm: number | null
  glucoseValue: number | null
  glucoseUnit: OutreachGlucoseUnit | null
  glucoseTiming: OutreachGlucoseTiming | null
  malariaRdt: OutreachMalariaRdt | null
  hearingLeft: OutreachHearing | null
  hearingRight: OutreachHearing | null
  mainComplaint: string | null
  seenByClinician: boolean | null
  clinicianName: string | null
  outcome: string | null
  medicinesGiven: OutreachMedicineGiven[] | null
  referred: boolean | null
  referredTo: string | null
  /** Breaths a minute, 4 to 100, counted for a full minute (0170). This and the keys below are sent only when offered. */
  respiratoryRate?: number | null
  /** Oxygen saturation, 50 to 100 % (0170). */
  spo2Percent?: number | null
  /** Haemoglobin, 2.0 to 25.0 g/dL (0170); or haemoglobinMeterLimit, never both. */
  haemoglobinGDl?: number | null
  haemoglobinMeterLimit?: OutreachMeterLimit | null
  /** Packed cell volume, 6 to 75 % (0170). */
  pcvPercent?: number | null
  urineProtein?: OutreachUrineDipstick | null
  urineGlucose?: OutreachUrineDipstick | null
  /**
   * Total cholesterol with its unit (mmol/L 1.0 to 20.0, mg/dL 39 to 770), both or neither; or cholesterolMeterLimit
   * instead of a reading, its unit then not needed (0170).
   */
  cholesterolValue?: number | null
  cholesterolUnit?: OutreachCholesterolUnit | null
  cholesterolMeterLimit?: OutreachMeterLimit | null
  /** The blood sugar meter showed LO or HI (0170): instead of glucoseValue, never with it; its timing is still recorded. */
  glucoseMeterLimit?: OutreachMeterLimit | null
}

/**
 * What this Outreach takes, from the screening read (0170 on): the health check fields it added since 0118, and the
 * sensitive tests switched on that this membership may read (outreach.sensitive-test.read; 0171). Absent from an older
 * Outreach: then none of either.
 */
export interface OutreachScreeningOffers {
  fields: string[]
  sensitiveTests?: string[]
}

/** A saved screening: what was sent, and who saved it when, at its version (the ETag the next save sends as If-Match). */
export interface OutreachScreening extends OutreachScreeningInput {
  caseId: string
  version: number
  recordedAt: string
  recordedByMembershipId: string
  updatedAt: string
}

/**
 * A sensitive test's code, as Outreach names those switched on at the facility (offers.sensitiveTests; outreach-api
 * 0171): the HIV, hepatitis B (HBsAg), hepatitis C (anti-HCV), hepatitis A (IgM) and syphilis rapid tests, a urine
 * pregnancy test, and a haemoglobin genotype (owner, 17 Dec 2026: "give genotype its own protected field").
 */
export type OutreachSensitiveTestCode = 'hiv' | 'hbsag' | 'anti_hcv' | 'anti_hav_igm' | 'syphilis' | 'pregnancy' | 'genotype'
/** A rapid test's result (HIV, HBsAg, anti-HCV, anti-HAV IgM, syphilis): never "positive" (0171). */
export type OutreachRapidTestResult = 'non_reactive' | 'reactive' | 'invalid' | 'not_done'
/** A urine pregnancy test's result (0171). */
export type OutreachPregnancyTestResult = 'positive' | 'negative' | 'invalid' | 'not_done'
/** A haemoglobin genotype's result (0171). */
export type OutreachGenotypeResult = 'AA' | 'AS' | 'AC' | 'SS' | 'SC' | 'CC' | 'invalid' | 'not_done'
export type OutreachSensitiveTestResult = OutreachRapidTestResult | OutreachPregnancyTestResult | OutreachGenotypeResult
/** Who agreed to a sensitive test: the person themselves, or their parent or guardian for them. */
export type OutreachSensitiveConsentMethod = 'self' | 'guardian'

/**
 * One sensitive test's result on a registration (outreach-api 0171: one row per registration and test). Only the test
 * and its result are needed: nothing left empty stops a save (the owner's decisions of 17 Dec 2026), so several people
 * can save one registration at once or in turn. `consented` is this test's own agreement, an answer (false when not
 * given: the registration's agreement covers the sensitive tests); with it, `consentMethod` and
 * `consentNoticeVersion`, and `guardianName` when a guardian agreed. `hivPretestCounselled` is for HIV only (null for
 * any other test). A reactive or positive result asks for the result given in person, post-test counselling and where
 * they were referred, each an answer. `testerName` (who did the test) and `counsellorName` (who tested and
 * counselled; may be the tester) are answers too. There is no "trained" tick: trained-tester status is not enforced in
 * the app, because the organisation verifies its testers itself (owner, 17 Dec 2026); `testerTrained` is never sent,
 * and Outreach answers false for it on a result saved without it. A 422 from an older Outreach naming a missing field
 * (OUTREACH_SENSITIVE_TEST_INCOMPLETE) puts it in `details` ({ test, field }), never a value.
 */
export interface OutreachSensitiveTestInput {
  test: OutreachSensitiveTestCode
  result: OutreachSensitiveTestResult
  consented: boolean
  consentMethod: OutreachSensitiveConsentMethod | null
  guardianName: string | null
  hivPretestCounselled: boolean | null
  repeatedAfterInvalid: boolean
  resultGivenInPerson: boolean | null
  posttestCounselled: boolean | null
  referredTo: string | null
  testerName: string | null
  counsellorName: string | null
  /** Never sent by this page (no "trained" tick since the owner's decision of 17 Dec 2026); answered on a saved result. */
  testerTrained?: boolean | null
  consentNoticeVersion: string | null
}

/** What a reactive or positive result's follow-up can still miss, in Outreach's own order (hid-system#447). */
export type OutreachFollowUpField = 'resultGivenInPerson' | 'posttestCounselled' | 'referredTo'

/**
 * A saved sensitive test: what was sent, with its own version and when it was recorded and last changed. An Outreach that
 * serves "Follow-up needed" (hid-system#447) also says whether its follow-up is still to be recorded, and what of it.
 * Answered only: a save carrying either is refused (400), so a save is always built from the fields of the input.
 */
export interface OutreachSensitiveTest extends OutreachSensitiveTestInput {
  version?: number
  recordedAt?: string
  recordedByMembershipId?: string
  updatedAt?: string
  followUpNeeded?: boolean
  followUpMissing?: readonly OutreachFollowUpField[]
}

/**
 * One person on "Follow-up needed" (hid-system#447): someone whose reactive or positive result is saved with its follow-up
 * not recorded yet. It never says which test, the result, or how many. Kept in the page's memory only, never on the device.
 */
export interface OutreachFollowUp {
  readonly caseId: string
  readonly fullName: string
  readonly ageYears: number | null
  readonly phone: string | null
  readonly campaignId: string | null
  /** When the earliest of their unfinished results reached Health ID. */
  readonly waitingSince: string
  readonly missing: readonly OutreachFollowUpField[]
}
/** A page of "Follow-up needed", longest waiting first: `total` counts everyone waiting, `nextCursor` only when more are left. */
export interface OutreachFollowUpPage {
  readonly items: readonly OutreachFollowUp[]
  readonly total: number
  readonly nextCursor?: string
}

/**
 * A registration's sensitive test results (outreach-api 0171): one entry per test recorded, at the set's version (the
 * ETag the next save sends as If-Match). Kept apart from the health checks: read and written only with
 * outreach.sensitive-test.read and .write, only for the tests on at the facility. Never exported, printed or put in a
 * note; kept on a device only on Health ID Outreach's own site, until sent (sensitiveQueue.ts), never on the hospital EHR's.
 */
export interface OutreachSensitiveTests {
  caseId?: string
  version: number
  tests: OutreachSensitiveTest[]
}

/** How the code for an assisted Health ID is sent (0119): email, or a text message (not available yet). */
export type OutreachHealthIdChannel = 'email' | 'sms'

/** The code sent for an assisted Health ID (health-id/start): where it went, masked, and when another may be sent. */
export interface OutreachHealthIdStart {
  channel: OutreachHealthIdChannel
  expiresAt: string
  destinationHint: string
  resendAfterSeconds: number
}

/** The Health ID made at outreach, and the registration, now linked to it (health-id/confirm). */
export interface OutreachHealthIdCreated {
  healthId: string
  registration: OutreachCase
}

/** An unverified Health ID (health-id/create-unverified): with its claim code, answered this once only; null under 18, who get none. */
export interface OutreachUnverifiedHealthId extends OutreachHealthIdCreated {
  claimCode: string | null
}

/**
 * An outreach group's standing with Health ID, from the governance read (open sign-up, outreach-api): 'unverified' for
 * any group that is not paused (Health ID never verifies one, and its campaigns can go live at once: owner decision Q38),
 * 'suspended' (paused by Health ID), 'not_outreach_group' at a hospital's facility, or 'unknown' when it could not be read.
 */
export type OutreachOrganiserStatus = 'not_outreach_group' | 'unverified' | 'suspended' | 'unknown'

/** One of an organiser's team invitations (GET identity/outreach-invitations), newest first. */
export interface OutreachInvitation {
  invitationId: string
  name: string
  email: string
  status: string
  expiresAt: string | null
  createdAt: string | null
  acceptedAt: string | null
}

/** Someone who has joined an organiser's team (GET identity/outreach-invitations `members`). */
export interface OutreachTeamMember {
  membershipId: string
  name: string | null
  email: string | null
  roleCode: string
  status: string
  joinedAt: string | null
}

/**
 * A helper's access to an outreach group ended (POST identity/outreach-team/:membershipId/remove). Asked again for the
 * same person, the same answer and nothing changes. `campaignsHandedOver`: the campaigns only they were running, whose
 * admin the organiser who removed them has become.
 */
export interface OutreachTeamMemberRemoved {
  membershipId: string
  status: string
  endedAt: string | null
  campaignsHandedOver: number
}

/**
 * The answer to an invitation sent (201). Identity does not replay: the same person invited again while one waits is
 * refused with 409 OUTREACH_INVITATION_ALREADY_SENT, so no second email goes.
 */
export interface OutreachInvitationCreated {
  invitationId: string
  expiresAt: string | null
  deliveryOutcome: 'accepted' | 'definitive_failure' | 'unknown'
  replayed: boolean
}

/** "Start an outreach group" for a signed-in account: the new group, whose campaigns can go live at once. */
export interface OutreachGroupStarted {
  started: true
  organizationId: string
  facilityId: string
  membershipId: string
  organiserStatus: 'active'
  label: 'Unverified organiser' | string
}

/** The group details both ways of starting an outreach group send. */
export interface OutreachGroupDetails {
  groupName: string
  kind: 'individual' | 'group'
  registrationNumber?: string
  phone: string
}

export interface OutreachCampaignMember {
  id: string
  campaignId: string
  membershipId: string
  role: 'enumerator' | 'health_worker' | 'admin'
  createdAt: string
}

/** The session that could not be restored after a 401: the browser holds somebody else's sign-in, or none, and that 401 was the answer to it. */
let notRestored: number | null = null

/** The sign-in in this browser (sessionMark) that Health ID last said is `actor`'s. */
let known: { readonly actor: string; readonly mark: string | null } | null = null

/** Whether the browser may hold somebody else's sign-in, or none, instead of that of the person this page is open for (or was, `actor`). */
const maybeNotTheirs = (actor = staffSessionActor()) => actor !== null && (known?.actor !== actor || known.mark !== sessionMark())

/**
 * A request of Outreach. Its page stays open while a session is checked (App `ask`), and what waits there goes by itself.
 * Its reads too: what was typed without signal is read before it is sent, and a refusal of that read is kept as its own.
 */
const outreachCall = (spec: RequestSpec) => /^\/api\/v1\/(?:outreach\/|identity\/outreach-)/.test(spec.path)

/** How long an Outreach request waits to hear whose sign-in the browser holds, another window's renewal before it included. */
const WHOSE_SIGN_IN_TIMEOUT_MS = 20_000

/** An answer about the request itself, not about the session or the connection. */
const refusal = (error: unknown) => isHidApiError(error) && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status)

/** Said when whose sign-in the browser holds isn't known: it waits as with no signal, and isn't tried again by itself. */
const notKnownWhose = () => new HidApiError(408, fallbackMessageForStatus(408), { code: 'REQUEST_TIMEOUT', retryable: false })

/** The answer, or 408 once that time is over. The question goes on by itself, so the next request has its answer. */
function soonEnough<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([answer, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(notKnownWhose()), WHOSE_SIGN_IN_TIMEOUT_MS)
  })]).finally(() => clearTimeout(timer))
}

const transport = createApiClient({
  baseUrl: getEnvironment().apiBaseUrl,
  clientId: 'staff-web',
  sessionMode: 'cookie',
  // Every answer, a refusal too, says what time it is at Health ID: what Outreach keeps on a phone is not cleared by a phone's clock alone.
  onAnswerHeaders: headers => noteHeard(headers.get('Date')),
  refreshSession: async ({ renewedSince }) => {
    const sentIn = staffSessionGeneration()
    try {
      const session = await restoreStaffSession(staffSessionActor(), renewedSince)
      notRestored = null
      reportStaffSessionRead(session, sentIn)
    } catch (error) {
      if (endsStaffSession(error)) notRestored = sentIn
      throw error
    }
  },
})

/**
 * Ties each staff request to the session it was sent in. A protected request
 * still refused with 401 after the client's refresh is reported, naming that
 * session; the provider then asks the server whether it really ended. Sign-in
 * and the session, refresh, sign-out and facility calls under /api/v1/auth/ are
 * left to their callers, which know what a 401 there means.
 */
function reportingSessionEnd(inner: ApiClient): ApiClient {
  const outer: ApiClient = {
    baseUrl: inner.baseUrl,
    async request<T>(spec: RequestSpec): Promise<T> {
      const sentIn = staffSessionGeneration()
      const protectedCall = spec.auth !== 'none' && !spec.path.startsWith('/api/v1/auth/')
      let takeBack = () => {}
      // A protected request goes out only while its session is ready: one made while
      // the session is being checked, could not be confirmed, or the page is away
      // waits, and is never sent if that session ends. Readiness is read again, as
      // it leaves, after every wait. Calls under /api/v1/auth/ are what settles it.
      if (protectedCall) while (!staffSessionReadyFor(sentIn)) await nextStaffSessionChange()
      // The browser held somebody else's sign-in, or none, as this was about to leave: it never left.
      let notSent: unknown = null
      const [mark, whose] = [sessionMark(), staffSessionActor()]
      let given: string | null = null
      const outreach = outreachCall(spec)
      let checked: string | null = null
      const own: RequestSpec = {
        ...spec,
        checkedCsrf: () => checked,
        onResponseHeaders: headers => { given = headers.get('X-CSRF-Token'); spec.onResponseHeaders?.(headers) },
        // A request whose session has since ended, or sent while none is in use (the
        // session-ended screen), is never restored and repeated: by the time its 401
        // arrives the browser may hold the next person's session.
        refreshOnUnauthorized: error => {
          if (error === notSent) return false
          // Heard before the refresh, which shows the group gone and stops this request here.
          const [earlier, unsaid] = [takeBack, noteOutreachAccess(error, spec.headers)]
          takeBack = () => { earlier(); unsaid() }
          return staffSessionGeneration() === sentIn && staffSessionActor() !== null && (spec.refreshOnUnauthorized?.(error) ?? true)
        },
        // It is also cancelled when its session ends, so the next session's identical
        // read never joins it. Calls under /api/v1/auth/ run to completion: an
        // abandoned refresh could leave the browser holding a used refresh token.
        ...(protectedCall ? {
          signal: eitherAborted(spec.signal, staffSessionSignal()),
          // The HTTP client sends some requests again on its own: a read after a
          // backoff, and any request after a refresh. Each attempt waits for its
          // session again as it leaves, so none goes out while the session is
          // being checked, could not be confirmed, or the page is away; nor for a
          // facility found gone meanwhile (see setStaffSessionFacilities).
          beforeAttempt: async () => {
            await spec.beforeAttempt?.(); await untilStaffSessionReady(sentIn)
            // Another sign-in than the one known to be this person's: theirs, renewed by another tab, or the next person's.
            // Health ID is asked first, so nothing they wrote goes out, or is judged, as somebody else.
            for (let asked = 0; outreach && maybeNotTheirs(); asked++) {
              try {
                // Changed at every question: never sent on a guess.
                if (asked === 3) throw sessionEnded()
                reportStaffSessionRead(await soonEnough(restoreStaffSession(staffSessionActor(), true)), sentIn)
              } catch (error) { notSent = error; throw error }
              await untilStaffSessionReady(sentIn)
            }
            checked = outreach && staffSessionActor() !== null ? known?.mark ?? null : null
            assertStaffSessionFacility(spec.headers)
          },
        } : {}),
      }
      const startedAt = Date.now()
      try {
        const answer = await inner.request<T>(own)
        noteOutreachAnswered(spec.headers, startedAt)
        const actor = spec.path.startsWith('/api/v1/auth/') ? (answer as Partial<StaffSession> | undefined)?.actor?.id : undefined
        // Not when another tab's sign-in came in between: which of the two answered isn't known.
        const now = sessionMark()
        if (typeof actor === 'string' && (now === mark || now === given)) known = { actor, mark: now }
        return answer
      } catch (caught) {
        // "Your access to this group has ended", said to a sign-in that isn't this person's (another tab's): it says nothing
        // about them. Their session has ended here, and what they saved waits for them as after any other.
        const notTheirs = answersEnded(caught) && notRestored === sentIn
        if (notTheirs) takeBack()
        // A read names no sign-in, as a write does (checkedCsrf). Refused after another one came in, it may be the next person's
        // answer, and what was typed without signal would keep it as its own.
        const maybeTheNext = outreach && spec.method === 'GET' && refusal(caught) && maybeNotTheirs(whose)
        const error = notTheirs ? sessionEnded(caught as HidApiError) : maybeTheNext ? notKnownWhose() : caught
        noteOutreachAccess(error, spec.headers)
        // Heard on any call, a refresh or session read included: the provider says why once it finds the session ended.
        noteStaffSessionRefusal(error, sentIn)
        // A 403 is reported only when it says the session is a patient's, or one without an
        // authenticator (endsStaffSession); the server is then asked.
        // Not a 401 the call itself names as its answer (a wrong invitation code): the session is fine.
        const answer = isHidApiError(error) && error.status === 401 && spec.refreshOnUnauthorized?.(error) === false
        if (protectedCall && !answer && (endsStaffSession(error) || refusedAsPatient(error))) reportStaffSessionEnded(sentIn)
        throw error
      }
    },
    get: (path, spec) => outer.request({ ...spec, method: 'GET', path }),
    post: (path, body, spec) => outer.request({ ...spec, method: 'POST', path, body }),
  }
  return outer
}

const client = createRegisteredBrowserClient(reportingSessionEnd(transport), 'staff-web')

let refreshing: Promise<StaffSession> | null = null

/**
 * Restores the session once for every caller waiting on it: two refreshes sent
 * together with the same cookie would make the server end the whole session.
 * The portal's other windows take turns with this one (refreshInTurn); one that
 * waited for another first reads the session, which that window has usually
 * restored already, and so does one whose session was renewed since its request
 * was sent (`askFirst`). A read without an answer is passed on, not taken for a
 * refusal. Without the refresh cookie (dropped by the browser at the
 * idle or absolute limit, or cleared by a sign-out elsewhere) the server answers
 * 403 CSRF_VALIDATION_FAILED; with a patient's sign-in in the cookies, which
 * this portal never rotates, 403 SESSION_CLIENT_MISMATCH; for a sign-in made
 * without an authenticator, 403 STAFF_MFA_REQUIRED, having ended it and cleared
 * the cookies (hid-system #71). Nothing can restore the session then, so it is
 * reported as the ended session it is.
 */
function refreshStaffSession(askFirst = false): Promise<StaffSession> {
  refreshing ??= refreshInTurn(
    () => client.get<StaffSession>('/api/v1/auth/session', { auth: 'optional', dedupe: false, timeoutMs: SESSION_QUESTION_TIMEOUT_MS, retry: NO_RETRY })
      .then(session => typeof session?.actor?.id === 'string' ? session : null, unlessRefused),
    () => client.post<StaffSession>('/api/v1/auth/refresh'), { askFirst })
    .catch((error: unknown) => {
      if (isHidApiError(error) && error.status === 403 && error.code === 'CSRF_VALIDATION_FAILED') throw sessionEnded(error)
      if (heldByOtherPortal(error) || staffMfaRequired(error)) throw sessionEnded(error)
      throw error
    })
    .finally(() => { refreshing = null })
  return refreshing
}

function sessionEnded(cause?: HidApiError): HidApiError {
  return new HidApiError(401, 'Your session has ended. Please sign in again.',
    { code: 'AUTHENTICATION_REQUIRED', requestId: cause?.requestId, retryable: false, cause })
}

/** Whether `session` is a staff session of `actorId`. An answer without an actor is no one's. */
function isSessionOf(session: StaffSession | null | undefined, actorId: string): boolean {
  const actor = session?.actor
  return typeof actor?.id === 'string' && actor.kind !== 'patient' && actor.id === actorId
}

/**
 * Restores this tab's session after a 401. A refresh that answers for another
 * account (signed in from another tab, staff or patient) has not restored it: it
 * counts as the 401 of an ended session, so nothing is repeated as that account.
 * A sign-out names the account it started for, which outlives the workspace.
 */
async function restoreStaffSession(actorId = staffSessionActor(), askFirst = false): Promise<StaffSession> {
  const restored = await refreshStaffSession(askFirst)
  if (actorId !== null && !isSessionOf(restored, actorId)) throw sessionEnded()
  return restored
}

/**
 * Runs a call under /api/v1/auth/ that the client does not refresh for. A 401
 * there may only mean the 15-minute access token expired, so the session is
 * restored once and the call repeated. A call from a session that has since
 * ended is never repeated: the cookies the browser holds now belong to the next one.
 */
async function withRestoredSession<T>(call: () => Promise<T>): Promise<T> {
  const sentIn = staffSessionGeneration()
  const sent = sessionMark()
  try { return await call() }
  catch (error) {
    if (!endsStaffSession(error) || staffSessionGeneration() !== sentIn) throw error
    await restoreStaffSession(staffSessionActor(), sessionMark() !== sent)
    if (staffSessionGeneration() !== sentIn) throw error
    return call()
  }
}

/** How many times sign-out restores the session before it reports that it could not finish. */
const SIGN_OUT_ATTEMPTS = 3

/**
 * The sign-out in progress, if any. Signing in waits for it, and for a refresh
 * still in flight: either answer can clear the browser's session cookies, which
 * by then could be the new session's.
 */
let leaving: Promise<unknown> = Promise.resolve()

/**
 * Sends a sign-in step whose answer sets the session cookies (the password step
 * of an Identity before hid-system #71, verify and enrolment activation) once a
 * sign-out in progress and a refresh in flight have answered, and in the
 * session turn, so no other window's refresh answers after it: each of those
 * answers can clear or replace the new session's cookies.
 */
async function settingSession<T>(step: () => Promise<T>): Promise<T> {
  await Promise.all([leaving, refreshing?.catch(() => undefined)])
  return inRefreshTurn(step)
}

function signOut(confirmFirst = false): Promise<void> {
  const signingOut = signOutStaffSession(confirmFirst)
  leaving = signingOut.catch(() => undefined)
  return signingOut
}

/**
 * Ends the session on the server. It resolves only once no session remains:
 * the server confirmed the sign-out, or refused to restore the session at all.
 * A 401 after a refresh the server accepted proves nothing (another refresh in
 * this tab may have rotated the session meanwhile), so the session is restored
 * and the sign-out sent again. A sign-out from a session that has since ended
 * does nothing, so it can never end the next one, and neither does one whose
 * restore finds another account's session in the browser, or one Identity
 * refuses because the browser holds a patient's sign-in: this session is
 * already gone from it.
 */
async function signOutStaffSession(confirmFirst: boolean): Promise<void> {
  const sentIn = staffSessionGeneration()
  // The account this sign-out is for, named now: leaving the workspace clears it.
  const actorId = staffSessionActor()
  // A page with no workspace (an invitation) means whichever session the browser holds, whoever's it is.
  const stillOurs = async () => actorId === null || stillThisAccount(actorId)
  // From a workspace locked while its session is checked, the browser may already
  // hold another account's session (signed in from another tab): logout ends
  // whichever session the cookies carry. The server is asked first. A browser
  // that no longer holds this session has nothing of it to end; one the server
  // cannot answer for is not signed out blindly.
  if (confirmFirst) {
    if (actorId === null) return
    const found = await checkStaffSession(actorId, sentIn)
    if (staffSessionGeneration() !== sentIn || found === 'ended') return
    if (found === 'unknown') throw new PlainError(PLAIN.signOutFailed)
  }
  for (let attempt = 1; ; attempt += 1) {
    try { await signOutInTurn(stillOurs, () => client.post<null>('/api/v1/auth/logout')); return }
    catch (error) {
      // The browser holds a patient's sign-in now, which Identity neither ended nor
      // changed: this session has already left it.
      if (heldByOtherPortal(error)) return
      if (!endsStaffSession(error)) throw error
    }
    if (staffSessionGeneration() !== sentIn) return
    if (attempt === SIGN_OUT_ATTEMPTS) throw new PlainError(PLAIN.signOutFailed)
    try { await restoreStaffSession(actorId) }
    catch (refused) { if (endsStaffSession(refused)) return; throw refused }
    if (staffSessionGeneration() !== sentIn) return
  }
}

/**
 * Whether the browser still holds this account's session. A refused question
 * (a 401 also comes from a server that could not check) is thrown, and handled
 * as a refused sign-out: the session is restored, and its account confirmed,
 * before the sign-out is sent again.
 */
async function stillThisAccount(actorId: string): Promise<boolean> {
  const session = await client.get<StaffSession | null>('/api/v1/auth/session', { auth: 'optional', dedupe: false })
  return isSessionOf(session, actorId)
}

/**
 * What the server says about a session after one of its requests was refused:
 * it has ended, it is still accepted, or the server could not say.
 */
export type StaffSessionCheck = 'ended' | 'alive' | 'unknown'

/** A session check that may also say no answer came for want of a connection (checkStaffSessionReach). */
export type StaffSessionReach = StaffSessionCheck | 'offline'

/**
 * Whether the session `actorId` held in generation `sentIn` has really ended,
 * after a request found it refused. The server is asked directly, restoring the
 * session once if only the access token expired. Cookies that now belong to
 * another account (signed in from another tab, staff or patient) end this one.
 * A question the server could not answer, or an answer without an account,
 * confirms nothing. Once the generation has changed the answer no longer
 * matters, and the session is never restored with cookies that may belong to
 * the next one.
 */
async function checkStaffSession(actorId: string, sentIn: number): Promise<StaffSessionCheck> {
  return await askStaffSession(actorId, sentIn, false) as StaffSessionCheck
}

/**
 * The same question for an outreach workspace (staff/App.tsx), which also says when no answer came because there is no
 * connection ('offline': no network, a timeout, or the browser knows it is offline), so the volunteer can keep
 * working. A refusal (401, 403) or any other answer is never 'offline'. It waits at most 10 seconds and is not
 * repeated: the workspace asks again by itself while there is no signal.
 */
async function checkStaffSessionReach(actorId: string, sentIn: number): Promise<StaffSessionReach> {
  return askStaffSession(actorId, sentIn, true)
}

/** Whether a check got no answer because there is no connection: no network, a timeout, or the browser offline. */
function noSignal(error: unknown): boolean {
  if (isHidApiError(error)) {
    if (error.code === 'REQUEST_CANCELLED') return false
    if (error.code === 'NETWORK_ERROR' || error.code === 'REQUEST_TIMEOUT' || error.status === 0) return true
  } else if (isConnectionFailure(error)) return true
  return typeof navigator !== 'undefined' && navigator.onLine === false && !(isHidApiError(error) && error.status > 0)
}

const REACH_CHECK_TIMEOUT_MS = 10_000

async function askStaffSession(actorId: string, sentIn: number, reach: boolean): Promise<StaffSessionReach> {
  let session: StaffSession
  const asked = sessionMark()
  const offline = (error: unknown) => reach && noSignal(error)
  // A read of its own: one already in flight may have reached the server before the refusal.
  try {
    session = await client.get<StaffSession>('/api/v1/auth/session', reach
      ? { auth: 'optional', dedupe: false, timeoutMs: REACH_CHECK_TIMEOUT_MS, retry: NO_RETRY }
      : { auth: 'optional', dedupe: false })
  }
  catch (error) {
    if (!endsStaffSession(error) || staffSessionGeneration() !== sentIn) return offline(error) && staffSessionGeneration() === sentIn ? 'offline' : 'unknown'
    // Another request may have renewed the session while the question was on its way.
    try { session = await refreshStaffSession(sessionMark() !== asked) }
    catch (refused) { return endsStaffSession(refused) ? 'ended' : offline(refused) ? 'offline' : 'unknown' }
  }
  if (typeof session?.actor?.id !== 'string') return 'unknown'
  if (!isSessionOf(session, actorId)) return 'ended'
  reportStaffSessionRead(session, sentIn)
  return 'alive'
}

function facilityHeaders(facilityId: string, purpose: 'direct-care' | 'emergency' | 'healthcare-operations' = 'direct-care') {
  return { 'X-Facility-ID': facilityId, 'X-Purpose-Of-Use': purpose }
}

function keyHeaders(key?: string) { return { 'Idempotency-Key': key ?? crypto.randomUUID() } }

function patientPath(patientId: string) {
  return `/api/v1/ehr/patients/${encodeURIComponent(patientId)}/encounters`
}

function encounterPath(patientId: string, encounterId: string) {
  return `${patientPath(patientId)}/${encodeURIComponent(encounterId)}`
}

/**
 * The start's answer. hid-system main always sends a code and answers `{ accepted, challengeId, expiresInSeconds,
 * resendAfterSeconds }`. Novu (P4 round 2, R14) also says whether this start sent a new code: with `codeSent` false
 * no email went out (a code was sent less than a minute ago, or the sign-up or its email has had as many codes as
 * Identity sends for now); `challengeId` and `expiresInSeconds` then name the code still in force, and are absent
 * when no code can still be entered; `resendAfterSeconds` is the real wait before a new code, up to about a day.
 */
export interface ProviderEnrollmentStart {
  accepted: true
  codeSent?: boolean
  challengeId?: string
  expiresInSeconds?: number
  resendAfterSeconds?: number
}

/**
 * Whether facility self sign-up is open (Novu, P4). `reason` says why not: 'closed' (switched off or not
 * configured) or 'unavailable' (Identity could not tell, because of a fault: try again shortly). Identity before
 * round 2 answered `{ open: false }` alone, which meant closed.
 */
export interface ProviderEnrollmentAvailability {
  open: boolean
  reason?: string
  /** Novu since P4c, on the open answer: whether orders between facilities are on. */
  crossFacilityOrders?: boolean
}

/**
 * Whether the browser was signed in with a new account's answer. `false`: the account is made, but its first sign-in could not
 * be completed, so there is no session (nor `actor` and `expiresAt`) and they sign in themselves. An Identity before it says nothing: signed in.
 */
interface SignedInOrNot { signedIn?: boolean }

/**
 * Activation sets the administrator's password. On Novu (novu-v1, the
 * production backend; facility self sign-up, P4) it then signs the
 * administrator in, as a staff sign-in does: the session cookies, and the
 * session's `actor` in the answer (owner decision: a password, no
 * authenticator). On hid-system main since #71 it opens a staff MFA enrolment
 * instead, whose proof is the activation itself (`status`
 * 'mfa_enrollment_required', or 'mfa_required' for an account that already
 * has an authenticator), with the challenge cookie and no session.
 */
export interface ProviderEnrollmentActivation extends SignedInOrNot {
  activated: true
  organizationId: string
  facilityId: string
  accountId: string
  status?: StaffLoginChallenge['status']
  actor?: StaffSession['actor']
  expiresAt: string
}

/** Verify's answer; it also sets the enrollment cookie that …/profile and activation read. */
export interface ProviderEnrollmentVerified {
  verified: true
}

/**
 * GET …/provider-enrollments/profile (Novu, P4 round 2, R13): what a confirmed sign-up will register, read before
 * the account exists. `organizationName` is the verified legal name on the CAC record, which the organization and
 * the facility take; `registrationNumber` is the CAC number as the applicant entered it (spaces removed, capitals);
 * the administrator's name and email and the organization type are the ones the account will keep (those sent
 * with the code that was confirmed). Read with the enrollment cookie; it changes nothing.
 */
export interface ProviderEnrollmentProfile {
  organizationName: string
  registrationNumber: string
  productCode: string
  organizationType: string
  administratorName: string
  administratorEmail: string
}

/**
 * How long the browser waits for a start. The start checks the security token
 * with Cloudflare (up to two tries), then looks the CAC up with QoreID (a token
 * and a lookup, each up to 5 s), then sends the email code: more than the
 * client's usual 15 s at worst. The production gateway gives up at 30 s and
 * answers 503 UPSTREAM_UNAVAILABLE, so this only bounds a hung connection.
 */
export const PROVIDER_ENROLLMENT_START_TIMEOUT_MS = 35_000
/**
 * How long outreach waits (health #243 review): the gateway allows 60 s on the Health ID routes and outreach-api answers
 * within about 35 s, so a code sent or confirmed (safe to send again with its key) waits 40 s, and an unverified Health
 * ID, whose claim code is answered once only, 45 s. The health-checks read gives up after 10 s.
 */
const OUTREACH_HEALTH_ID_TIMEOUT_MS = 40_000
const OUTREACH_UNVERIFIED_HEALTH_ID_TIMEOUT_MS = 45_000
const OUTREACH_SCREENING_READ_TIMEOUT_MS = 10_000
/** Outreach may hold a read of "Follow-up needed" for 8 seconds before it says it is busy: its answer is waited for. */
const OUTREACH_FOLLOW_UPS_TIMEOUT_MS = 15_000

export const providerEnrollmentApi = {
  /**
   * Whether facility self sign-up is open (Novu, P4): `{ open }`, with a `reason` when it is not, never an error
   * from Identity. hid-system main has no such route (404). Asked with no retries: the page shows the form unless
   * the answer is a clear no.
   */
  availability: (signal?: AbortSignal) => client.get<ProviderEnrollmentAvailability>(
    '/api/v1/identity/provider-enrollments/availability',
    { auth: 'none', retry: NO_RETRY, timeoutMs: 10_000, ...(signal ? { signal } : {}) }),

  start: (input: {
    productCode: 'ehr' | 'migrate' | 'laboratory' | 'pharmacy'
    organizationType: 'clinic' | 'hospital' | 'laboratory' | 'pharmacy' | 'other'
    cacRegistrationNumber: string
    administratorName: string
    administratorEmail: string
    turnstileToken: string
    /**
     * hid-system 0114 (Novu): the applicant's role and phone and the facility's details (hid-system
     * docs/INTERFACE_CONTRACT.md section 43.2), taken all or none there until a follow-up release makes them required;
     * the sign-up page always sends all
     * three. hid-system main refuses them as unknown fields.
     */
    administratorRole?: string
    administratorPhone?: string
    facilityProfile?: FacilityProfileValues
  }) => client.post<ProviderEnrollmentStart>('/api/v1/identity/provider-enrollments',
    { ...input, turnstileAction: 'provider-enrollment' }, { auth: 'none', timeoutMs: PROVIDER_ENROLLMENT_START_TIMEOUT_MS }),

  // The challenge travels only in the body. The portal reaches the API on its
  // own host (the Worker proxies /api/v1/*), and no enrollment-specific header
  // is needed: verify sets the enrollment cookie, which activation reads.
  verify: (challengeId: string, code: string) =>
    client.post<ProviderEnrollmentVerified>('/api/v1/identity/provider-enrollments/verify',
      { challengeId, code }, { auth: 'none' }),

  /**
   * What the sign-up registers (Novu, P4 round 2), read with the enrollment
   * cookie once the email is confirmed, so the administrator sees whose CAC
   * number it is before any account is made. A same-origin GET: the browser
   * sends the cookie and no Origin, which Identity does not ask for here.
   * hid-system main, and an Identity without the route, answer 404: the page
   * then shows the CAC number alone. Asked with no retries.
   */
  profile: () => client.get<ProviderEnrollmentProfile>('/api/v1/identity/provider-enrollments/profile',
    { auth: 'none', retry: NO_RETRY, timeoutMs: 10_000 }),

  // Activation can sign the new administrator in (Novu), so it takes the session turn as sign-ins do.
  activate: (password: string) => inRefreshTurn(() =>
    client.post<ProviderEnrollmentActivation>('/api/v1/identity/provider-enrollments/activate',
      { password }, { auth: 'none' })),

  /**
   * "This isn't my organization" (Novu, P4b): closes the applicant's own confirmed sign-up, read from the enrollment
   * cookie, ends its codes and frees its CAC number, with no 7-day refusal. No body. 200 { withdrawn: true }, or 401
   * ORGANIZATION_COMPLETION_SESSION_INVALID once the session has gone; hid-system main and an Identity before P4b answer
   * 404. Sent once: a lost answer is not repeated.
   */
  withdraw: () => client.post<{ withdrawn: true }>('/api/v1/identity/provider-enrollments/withdraw', undefined,
    { auth: 'none', retry: NO_RETRY }),
}

/**
 * Whether open sign-up on outreach. is on (identity-api, the control outreach_organiser_signup_enabled, seeded off), and
 * the organiser terms' version the sign-up accepts. Never an error: anything but `{ open: true }` means not open.
 */
export interface OutreachOrganiserAvailability {
  open: boolean
  termsVersion?: string
}

/** The start's answer: the 6-digit code was emailed. Start also sets the sign-up's own cookie, which verify and activate read. */
export interface OutreachOrganiserStart {
  accepted: true
  challengeId: string
  expiresInSeconds?: number
  resendAfterSeconds?: number
}

/** Activation creates the organiser's account and outreach group, and signs them in as a staff sign-in does. */
export interface OutreachOrganiserActivation extends SignedInOrNot {
  activated: true
  organizationId: string
  facilityId: string
  accountId: string
  organiserStatus: 'active'
  label: 'Unverified organiser' | string
  actor?: StaffSession['actor']
  expiresAt: string
}

/** A helper accepted an outreach invitation: the group, and, for a new helper, the session they are signed in with. */
export interface OutreachInvitationAccepted extends SignedInOrNot {
  accepted: true
  facilityId: string
  membershipId?: string
  roleCode: string
  actor?: StaffSession['actor']
  expiresAt?: string
}

/**
 * Open sign-up to run outreach on outreach. (identity-api, owner decisions of 11 November 2026): the organiser's
 * details and phone, a 6-digit code by email, the organiser terms, then a password. Every route answers 423
 * OUTREACH_ORGANISER_SIGNUP_UNAVAILABLE while the control is off, and an Identity without them 404: the page then
 * says sign-up is not open, and offers nothing else. No retries: a lost answer is not sent again by itself.
 */
export const outreachOrganiserApi = {
  availability: (signal?: AbortSignal) => client.get<OutreachOrganiserAvailability>('/api/v1/identity/outreach-organisers/availability',
    { auth: 'none', retry: NO_RETRY, timeoutMs: 10_000, ...(signal ? { signal } : {}) }),
  start: (input: OutreachGroupDetails & { organiserName: string; email: string; turnstileToken?: string }) =>
    client.post<OutreachOrganiserStart>('/api/v1/identity/outreach-organisers',
      { ...input, turnstileAction: 'outreach-organiser-signup' }, { auth: 'none', retry: NO_RETRY, timeoutMs: PROVIDER_ENROLLMENT_START_TIMEOUT_MS }),
  verify: (challengeId: string, code: string) => client.post<{ verified: true }>('/api/v1/identity/outreach-organisers/verify-email',
    { challengeId, code }, { auth: 'none', retry: NO_RETRY }),
  // Activation signs the new organiser in, so it takes the session turn as sign-ins do.
  activate: (input: { termsVersion: string; password: string }) => inRefreshTurn(() =>
    client.post<OutreachOrganiserActivation>('/api/v1/identity/outreach-organisers/activate',
      { termsVersion: input.termsVersion, acceptTerms: true, password: input.password }, { auth: 'none', retry: NO_RETRY })),
  /** A helper without a Health ID login accepts an outreach invitation with its link, sets a password and is signed in. */
  acceptInvitation: (proof: { invitationId: string; token: string }, password: string,
    turnstileToken?: string) => inRefreshTurn(() => client.post<OutreachInvitationAccepted>('/api/v1/identity/outreach-invitations/accept',
    { ...proof, password, turnstileAction: 'outreach-invitation', ...(turnstileToken ? { turnstileToken } : {}) },
    { auth: 'none', retry: NO_RETRY })),
  /**
   * Someone with a staff login accepts with its email and password and the link, in one request, and is signed in (owner,
   * 30 December 2026). A wrong password is answered and counted as at sign-in. An Identity without the route answers 404.
   */
  acceptInvitationWithLogin: (proof: { invitationId: string; token: string }, email: string, password: string,
    turnstileToken?: string) => inRefreshTurn(() => client.post<OutreachInvitationAccepted>('/api/v1/identity/outreach-invitations/accept/with-login',
    { ...proof, email, password, turnstileAction: 'outreach-invitation', ...(turnstileToken ? { turnstileToken } : {}) },
    { auth: 'none', retry: NO_RETRY })),
}

/** What an invitation email's delivery came to: sent, refused by the address, or not confirmed (P4b). */
export type StaffDeliveryOutcome = 'accepted' | 'definitive_failure' | 'unknown' | 'pending'

/**
 * GET /api/v1/identity/facility-settings (hid-system 0111): the facility's One-person lab switch (owner decision 33.3),
 * off until its administrator turns it on, with who last changed it, when and why.
 */
export interface FacilitySettings {
  onePersonLab: { enabled: boolean; changedAt: string | null; changedByName: string | null; reason: string | null }
}

/** The answer to switching One-person lab on or off. */
export interface OnePersonLabChange { enabled: boolean; changedAt: string; settingId: string }

/** A member of a self-signed-up facility (GET …/facility-staff, P4b): licence numbers come as their last 4 characters. */
export interface FacilityStaffMember {
  membershipId: string
  version: number
  accountId: string
  name: string
  email: string
  roles: string[]
  isAdministrator: boolean
  isSelf: boolean
  joinedAt: string | null
  licence: { body: string; numberHint: string | null; vouchedBy: string | null; vouchedAt: string | null; method: string | null } | null
}

/** An invitation of a self-signed-up facility: the waiting ones, and the last 30 days' others (P4b). */
export interface FacilityStaffInvitation {
  invitationId: string
  version: number
  reference: string
  name: string
  email: string
  roleCode: string
  licence: { body: string; numberHint: string | null } | null
  status: 'pending' | 'accepted' | 'revoked' | 'expired' | string
  invitedBy: string | null
  createdAt: string | null
  lastSentAt: string | null
  expiresAt: string | null
  sendCount: number
  deliveryOutcome: StaffDeliveryOutcome | string
  resendAvailableAt: string | null
}

/** The Staff page's one read (P4b SPEC 6.3). */
export interface FacilityStaff {
  facility: {
    id: string
    name: string
    organizationType: string
    reviewState: 'pending' | 'reviewed' | string
    firstThirtyDaysEndAt: string | null
    invitationsOpen: boolean
    deliveryPaused: boolean
  }
  canInvite: boolean
  limits: { pendingInvitations: number; pendingLimit: number; invitationsToday: number; invitationsPerDay: number
    emailsToday: number; emailsPerDay: number }
  inviteOptions: { roles: Array<{ code: string; licenceBody: string | null }>; attestation: { version: string; text: string | null } | null }
  administratorLicence: { body: string; numberHint: string | null; recordedAt: string | null } | null
  administratorLicenceBodies: string[]
  members: FacilityStaffMember[]
  invitations: FacilityStaffInvitation[]
}

/** A role, with its licence (none for a receptionist), as an invitation or a role change sends it. */
export interface StaffRoleChoice {
  role: string
  licenceBody?: string
  licenceNumber?: string
}

export interface StaffInvitationCreated { invitationId: string; version: number; expiresAt: string | null
  deliveryOutcome: StaffDeliveryOutcome | string; replayed: boolean }

/**
 * A self-signed-up facility's own staff (P4b, Novu only): the administrator's Staff page. Every call names the working
 * facility (X-Facility-ID, healthcare operations) and needs workforce.manage there. Invite, remove and change role
 * carry the administrator's password, which Identity checks as a sign-in does; it is never kept here.
 */
export const facilityStaffApi = {
  read: (facilityId: string) => client.get<FacilityStaff>('/api/v1/identity/facility-staff',
    { headers: facilityHeaders(facilityId, 'healthcare-operations'), dedupe: false }),
  /** The pending administrator's own licence, which support checks at review. */
  recordAdministratorLicence: (facilityId: string, licenceBody: string, licenceNumber: string) =>
    client.post<{ licenceBody: string; numberHint: string | null; recordedAt: string | null }>(
      '/api/v1/identity/facility-staff/administrator-licence', { licenceBody, licenceNumber },
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  /** One Idempotency-Key per invitation form, kept for its retries: the same key and request replay, sending nothing. */
  invite: (facilityId: string, input: StaffRoleChoice & { name: string; email: string; currentPassword: string },
    idempotencyKey: string) => client.post<StaffInvitationCreated>('/api/v1/identity/staff-invitations',
    { name: input.name, email: input.email, role: input.role, ...licenceFields(input), attested: true,
      currentPassword: input.currentPassword },
    { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),
  resend: (facilityId: string, invitation: Pick<FacilityStaffInvitation, 'invitationId' | 'version'>) =>
    client.post<{ version: number; expiresAt: string | null; deliveryOutcome: StaffDeliveryOutcome | string }>(
      `/api/v1/identity/staff-invitations/${encodeURIComponent(invitation.invitationId)}/resend`,
      { expectedVersion: invitation.version }, { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  revoke: (facilityId: string, invitation: Pick<FacilityStaffInvitation, 'invitationId' | 'version'>) =>
    client.post<{ version: number; revokedAt: string | null }>(
      `/api/v1/identity/staff-invitations/${encodeURIComponent(invitation.invitationId)}/revoke`,
      { expectedVersion: invitation.version }, { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  end: (facilityId: string, member: Pick<FacilityStaffMember, 'membershipId' | 'version'>, reason: string, currentPassword: string) =>
    client.post<{ version: number; endedAt: string | null; grantsRevoked: number }>(
      `/api/v1/identity/facility-staff/${encodeURIComponent(member.membershipId)}/end`,
      { expectedVersion: member.version, reason, currentPassword },
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  changeRole: (facilityId: string, member: Pick<FacilityStaffMember, 'membershipId' | 'version'>,
    input: StaffRoleChoice & { reason: string; currentPassword: string }) =>
    client.post<{ version: number; roleCode: string }>(
      `/api/v1/identity/facility-staff/${encodeURIComponent(member.membershipId)}/role`,
      { expectedVersion: member.version, role: input.role, ...licenceFields(input), attested: true, reason: input.reason,
        currentPassword: input.currentPassword },
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
}

/** The licence fields of a role: both, or none for a receptionist (Identity refuses a licence there). */
function licenceFields(choice: StaffRoleChoice): { licenceBody?: string; licenceNumber?: string } {
  return choice.licenceBody && choice.licenceNumber ? { licenceBody: choice.licenceBody, licenceNumber: choice.licenceNumber } : {}
}

/** How an invitation is proved: the email link's id and token, or the email address and the 6-digit code it gave. */
export type StaffInvitationProof = { invitationId: string; token: string } | { email: string; code: string }

/**
 * Who the invited email belongs to, as Identity found it once the invitation was proved (P4b SPEC 4.7): 'new' and
 * 'dormant_staff' set a password here; 'existing_staff' accepts signed in on their own site; the others cannot accept.
 */
export type StaffInvitationAccountCase = 'new' | 'dormant_staff' | 'existing_staff' | 'already_member' | 'patient_account'
  | 'unavailable'

export interface StaffInvitationOpened {
  invitationId: string
  facilityName: string
  roleCode: string
  inviterName: string | null
  inviteeName: string
  email: string
  expiresAt: string | null
  accountCase: StaffInvitationAccountCase | string
  linkRequired: boolean
}

export interface StaffInvitationPreview {
  invitationId: string
  facilityId: string
  facilityName: string
  roleCode: string
  inviterName: string | null
  expiresAt: string | null
}

/** Identity's own answer to a wrong code or link: the session is fine, and sending it again would use another of its few tries. */
const keepInvitationRejection = (error: HidApiError) => error.code !== 'STAFF_INVITATION_CODE_INVALID'

/**
 * Joining a facility by invitation (P4b, Novu only). Open and accept are public, on each product site, with no session:
 * open proves the invitation (Turnstile action staff-invitation) and, for a new or dormant account, sets the
 * invitation cookie that accept reads; accept sets the password and issues no session. Existing staff preview and
 * accept signed in on their own site, with no facility named.
 */
export const staffInvitationApi = {
  open: (proof: StaffInvitationProof, turnstileToken: string) =>
    client.post<StaffInvitationOpened>('/api/v1/identity/staff-invitations/open',
      { ...proof, turnstileToken, turnstileAction: 'staff-invitation' }, { auth: 'none', retry: NO_RETRY }),
  accept: (password: string) => client.post<{ accepted: true; facilityName: string; roleCode: string }>(
    '/api/v1/identity/staff-invitations/accept', { password }, { auth: 'none', retry: NO_RETRY }),
  /** The email is the session's own, so a typed proof is the code alone. */
  previewSignedIn: (proof: { invitationId: string; token: string } | { code: string }) =>
    client.post<StaffInvitationPreview>('/api/v1/identity/staff-invitations/signed-in/preview', proof, { refreshOnUnauthorized: keepInvitationRejection }),
  acceptSignedIn: (proof: { invitationId: string; token: string } | { code: string }) =>
    client.post<{ accepted: true; facilityId: string; membershipId: string; facilityName: string; roleCode: string }>(
      '/api/v1/identity/staff-invitations/signed-in/accept', proof, { refreshOnUnauthorized: keepInvitationRejection }),
}

/**
 * Facility billing (docs/BILLING_SPEC.md), scoped to the active facility's organization.
 * Proposed routes: a 404 or 501 means billing is not available yet (see billing.ts).
 */
export const billingApi = {
  subscription: (facilityId: string) => client.get<unknown>('/api/v1/commercial/subscription',
    { headers: { 'X-Facility-ID': facilityId } }),
  startTrial: (facilityId: string, idempotencyKey?: string) => client.post<unknown>('/api/v1/commercial/subscription/trial', {},
    { headers: { 'X-Facility-ID': facilityId, ...keyHeaders(idempotencyKey) } }),
  checkout: (facilityId: string, idempotencyKey?: string) => client.post<unknown>('/api/v1/commercial/subscription/checkout', {},
    { headers: { 'X-Facility-ID': facilityId, ...keyHeaders(idempotencyKey) } }),
  invoices: (facilityId: string) => client.get<unknown>('/api/v1/commercial/invoices',
    { headers: { 'X-Facility-ID': facilityId } }),
  /** The public price catalogue, which hid-system already serves. */
  pricing: () => client.get<unknown>('/api/v1/commercial/pricing', { auth: 'none' }),
}

export const staffApi = {
  login: (email: string, password: string, turnstileToken?: string) =>
    settingSession(() => client.post<unknown>('/api/v1/auth/login', {
      email, password, turnstileToken, turnstileAction: staffLoginAction(window.location.hostname),
    }, { auth: 'none' })).then(loginResult),
  // A read of its own: one still on its way may be about the sign-in the browser held before another tab's.
  session: () => client.get<StaffSession>('/api/v1/auth/session', { auth: 'optional', dedupe: false }),
  refresh: ({ askFirst = false }: { readonly askFirst?: boolean } = {}) => refreshStaffSession(askFirst),
  logout: signOut,
  checkSession: checkStaffSession,
  checkSessionReach: checkStaffSessionReach,
  // The second steps of staff sign-in need no Turnstile token, CSRF token or session: the challenge
  // cookie is their credential. Under /api/v1/auth/ with auth 'none', a 401 there (a wrong code, a
  // spent challenge) is never refreshed and never taken for the end of a session.
  verifyMfa: (proof: { code: string } | { recoveryCode: string }) =>
    settingSession(() => client.post<StaffSession>('/api/v1/auth/mfa/verify', proof, { auth: 'none' })),
  sendEnrollmentCode: () =>
    client.post<StaffEnrollmentCodeSent>('/api/v1/auth/mfa/enroll/email-code', undefined, { auth: 'none' }),
  /** With the emailed code; with none only after provider activation, which is its own proof. */
  startEnrollment: (emailCode?: string) =>
    client.post<StaffMfaEnrollment>('/api/v1/auth/mfa/enroll/start', emailCode === undefined ? {} : { emailCode }, { auth: 'none' }),
  activateEnrollment: (code: string) =>
    settingSession(() => client.post<StaffMfaActivation>('/api/v1/auth/mfa/enroll/activate', { code }, { auth: 'none' })),
  selectFacility: async (facilityId: string) => {
    const sentIn = staffSessionGeneration()
    const actorId = staffSessionActor()
    try {
      const session = await withRestoredSession(() => client.post<StaffSession>('/api/v1/auth/facility', { facilityId }))
      // A switch answered for another account (signed in from another tab) is not this session's to adopt.
      if (actorId !== null && !isSessionOf(session, actorId)) throw sessionEnded()
      return session
    } catch (error) { if (endsStaffSession(error)) reportStaffSessionEnded(sentIn); throw error }
  },

  // The facility's own settings (hid-system 0111): today One-person lab. organization.manage at the facility; a 404 is an
  // image before 0111, and the page then shows nothing of it.
  facilitySettings: (facilityId: string) =>
    client.get<FacilitySettings>('/api/v1/identity/facility-settings',
      { headers: facilityHeaders(facilityId, 'healthcare-operations'), dedupe: false }),
  // The facility's details (hid-system 0114): its administrator (workforce.manage) at a self-signed-up facility only.
  facilityProfile: (facilityId: string) =>
    client.get<FacilityProfileRead>('/api/v1/identity/facility-profile',
      { headers: facilityHeaders(facilityId, 'healthcare-operations'), dedupe: false, retry: NO_RETRY }),
  saveFacilityProfile: (facilityId: string, profile: FacilityProfileValues, version: number, idempotencyKey: string) =>
    client.post<FacilityProfileSaved>('/api/v1/identity/facility-profile', profile,
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), 'If-Match': `"${version}"`, ...keyHeaders(idempotencyKey) } }),
  // The names of the working facility's members by membership (hid-system SX-9): any member active there, no permission
  // beyond membership, read under healthcare operations whatever is sent. Only the ids asked for, 1 to 100 of them.
  facilityStaffNames: (facilityId: string, membershipIds: readonly string[]) => {
    if (membershipIds.length < 1 || membershipIds.length > FACILITY_STAFF_NAMES_MAX_IDS) {
      return Promise.reject(new RangeError(`Ask for 1 to ${FACILITY_STAFF_NAMES_MAX_IDS} staff names at a time.`))
    }
    return client.get<unknown>('/api/v1/identity/facility-staff-names', { query: { membershipIds: membershipIds.join(',') },
      headers: facilityHeaders(facilityId, 'healthcare-operations'), dedupe: false, retry: NO_RETRY }).then(facilityStaffNamesOf)
  },
  setOnePersonLab: (facilityId: string, enabled: boolean, reason: string) =>
    client.post<OnePersonLabChange>('/api/v1/identity/facility-settings/one-person-lab', { enabled, reason },
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),

  facilityAudit: async (facilityId: string, beforeSequenceId?: string): Promise<FacilityAuditPage> => {
    const page = await client.get<FacilityAuditPage>('/api/v1/audit/events', {
      query: { limit: 50, ...(beforeSequenceId ? { beforeSequenceId } : {}) },
      headers: facilityHeaders(facilityId, 'healthcare-operations'),
    })
    return facilityAuditPageFrom(page)
  },

  registrationCapabilities: (facilityId: string) =>
    client.get<RegistrationCapabilities>('/api/v1/identity/registration-capabilities',
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  // A QoreID check where it is switched on (hid-system Q108), which can take longer than the usual 15 s (ninCheck.ts).
  resolveNin: (facilityId: string, input: ResolveNinInput, idempotencyKey: string) =>
    client.post<RegistrationCase>('/api/v1/identity/nin/resolve',
      { ...input, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) }, timeoutMs: NIN_CHECK_TIMEOUT_MS }),
  // hid-system 0130: a patient registered at the desk without a NIN (healthcare operations, one key per request).
  registerWithoutNin: (facilityId: string, input: RegisterWithoutNinInput, idempotencyKey: string) =>
    client.post<RegisteredWithoutNin>('/api/v1/identity/registration-cases/without-nin',
      { ...input, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),
  // hid-system 0138 (ID-6): a NIN checked with QoreID and added to this facility's own patient registered without one. The
  // NIN goes only in the body; a QoreID check can take longer than the usual 15 s (ninCheck.ts), and is never resent here.
  linkPatientNin: (facilityId: string, patientId: string, nin: string, idempotencyKey: string) =>
    client.post<LinkedPatientNin>(`/api/v1/identity/patients/${encodeURIComponent(patientId)}/nin`,
      { nin, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) }, timeoutMs: NIN_CHECK_TIMEOUT_MS }),
  // SX-10: the desk's own registrations (view mine), or every one at the facility for an approver (view facility), a
  // page at a time, newest first. Only the keys Identity takes are sent (it refuses any other), never a Health ID, NIN
  // or name. Each page read is audited, so it is read when asked for, never on a timer.
  listRegistrationCases: async (facilityId: string, query: RegistrationCaseListQuery, signal?: AbortSignal): Promise<RegistrationCaseList> =>
    parseRegistrationCaseList(await client.get<unknown>('/api/v1/identity/registration-cases', {
      query: {
        view: query.view,
        ...(query.status ? { status: query.status } : {}),
        ...(query.evidence ? { evidence: query.evidence } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.cursor ? { cursor: query.cursor } : {}),
      },
      headers: facilityHeaders(facilityId, 'healthcare-operations'), signal, dedupe: false,
    })),
  // From hid-system 0177 on, an approver's read of an undecided registration with a NIN looks again for people who match
  // it: it can answer with more matches, under review and at the next version, than the list or an earlier read said.
  registrationCase: (facilityId: string, caseId: string) =>
    client.get<RegistrationCase>(`/api/v1/identity/registration-cases/${encodeURIComponent(caseId)}`,
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  approveNewRegistration: (facilityId: string, registrationCase: RegistrationCase, reason: string, idempotencyKey: string) =>
    client.post<RegistrationCase>(`/api/v1/identity/registration-cases/${encodeURIComponent(registrationCase.caseId)}/approve-new`,
      { expectedVersion: registrationCase.version, reason, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),
  linkExistingRegistration: (facilityId: string, registrationCase: RegistrationCase, patientId: string, reason: string, idempotencyKey: string) =>
    client.post<RegistrationCase>(`/api/v1/identity/registration-cases/${encodeURIComponent(registrationCase.caseId)}/link-existing`,
      { patientId, expectedVersion: registrationCase.version, reason, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),
  // hid-system #472: an undecided registration with a NIN, ended by an approver without a Health ID. Its NIN can be registered again.
  closeRegistration: (facilityId: string, registrationCase: RegistrationCase, reason: string, idempotencyKey: string) =>
    client.post<RegistrationCase>(`/api/v1/identity/registration-cases/${encodeURIComponent(registrationCase.caseId)}/close`,
      { expectedVersion: registrationCase.version, reason, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),
  enrollRegistration: (facilityId: string, registrationCase: RegistrationCase, email: string, reason: string, idempotencyKey: string) =>
    client.post<RegistrationEnrollment>(`/api/v1/identity/registration-cases/${encodeURIComponent(registrationCase.caseId)}/enroll`,
      { expectedVersion: registrationCase.version, email, reason, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),

  // The in-person check of facility-assisted registration (hid-system #85, ADR-063). Identity records it
  // as healthcare operations. One key per submission: the same key replays the stored outcome, so a
  // retry after a 503 or a lost answer is not charged again.
  assistedVerification: (facilityId: string, input: AssistedVerificationInput, idempotencyKey: string) =>
    client.post<AssistedVerificationResult>('/api/v1/identity/assisted-verifications', input,
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),

  lookupPatient: (facilityId: string, hid: string, purpose: 'direct-care' | 'emergency' = 'direct-care') =>
    client.post<PatientLookup>('/api/v1/identity/patient-lookup', { hid: hid.trim().toUpperCase(), purpose },
      { headers: facilityHeaders(facilityId, purpose) }),
  listAccessRequests: (facilityId: string, status?: AccessRequestStatus) =>
    client.get<AccessRequest[]>('/api/v1/identity/access-requests',
      { ...(status ? { query: { status } } : {}), headers: facilityHeaders(facilityId) }),
  consentStatus: (facilityId: string, patientId: string) =>
    client.post<ConsentStatus>('/api/v1/identity/consent-status', { patientId, purpose: 'direct-care' },
      { headers: facilityHeaders(facilityId) }),
  requestAccess: (facilityId: string, hid: string, scope: 'read_records' | 'write_records', reason: string, durationMinutes: number) =>
    client.post<AccessRequest>('/api/v1/identity/access-requests', { hid: hid.trim().toUpperCase(), scope, reason, durationMinutes },
      { headers: facilityHeaders(facilityId) }),
  // A patient's Access PIN opens their records for 24 hours, to see and add to (owner, 10 Nov 2026): hid-system's
  // database (0122, live since 17 Nov 2026) gives 1440 minutes whatever is asked. The call asks for 60, which Identity
  // accepts (5 to 1440). The website ships only with that backend (config/production-release-dependencies.json pins it),
  // since before 0122 a PIN gave 60 minutes of reading only and the wording here would not be true.
  verifyPin: (facilityId: string, hid: string, pin: string) =>
    client.post<GrantResult>('/api/v1/identity/standard-access/pin', { hid: hid.trim().toUpperCase(), pin, durationMinutes: 60 },
      { headers: facilityHeaders(facilityId) }),
  breakGlass: (facilityId: string, hid: string, reason: string) =>
    client.post<GrantResult>('/api/v1/identity/break-glass', { hid: hid.trim().toUpperCase(), reason, durationMinutes: 30 },
      { headers: facilityHeaders(facilityId, 'emergency') }),
  // Break-glass for a card of this member's own emergency search (ID-5, 0132): the card's matchRef stands for the patient,
  // never with a Health ID. The rest of the request, and the answer, are today's.
  breakGlassByMatchRef: (facilityId: string, matchRef: string, reason: string) =>
    client.post<GrantResult>('/api/v1/identity/break-glass', { matchRef, reason, durationMinutes: 30 },
      { headers: facilityHeaders(facilityId, 'emergency') }),
  // Staff patient search (0132): the keys in the body, never in an address; cards carry a matchRef, never a Health ID.
  searchPatients: async (facilityId: string, keys: PatientSearchKeys): Promise<PatientSearchAnswer> =>
    parsePatientSearchAnswer(await client.post<unknown>('/api/v1/identity/patient-search', patientSearchBody(keys),
      { headers: facilityHeaders(facilityId, 'direct-care') })),
  // Emergency search (0132, ID-3b): exact name and date of birth, with the reason typed first; at most 5 cards.
  emergencySearchPatients: async (facilityId: string, keys: EmergencySearchKeys): Promise<PatientSearchAnswer> =>
    parsePatientSearchAnswer(await client.post<unknown>('/api/v1/identity/patient-search/emergency', emergencySearchBody(keys),
      { headers: facilityHeaders(facilityId, 'emergency') })),
  // Open this facility's own patient for 24 hours without a PIN (0131): doctors, nurses and clinicians. Exactly one of the
  // Health ID (in the body) or the patient id.
  openOwnFacilityPatient: (facilityId: string, patient: { hid: string } | { patientId: string }) =>
    client.post<OwnFacilityAccess>('/api/v1/identity/own-facility-access',
      'hid' in patient ? { hid: patient.hid.trim().toUpperCase() } : { patientId: patient.patientId },
      { headers: facilityHeaders(facilityId, 'direct-care') }),
  closeGrant: (facilityId: string, grantId: string, reason: string) =>
    client.post<GrantResult>(`/api/v1/identity/consent-grants/${encodeURIComponent(grantId)}/close`, { reason },
      { headers: facilityHeaders(facilityId) }),
  // The clinician's side of patient sharing (hid-1.0 parity B4, hid-system 0095 on Novu; contract S1 to S3): direct care
  // at the selected facility, identity.consent.write. A backend before 0095, or with sharing off, answers 404.
  sharedWithMe: async (facilityId: string, signal?: AbortSignal): Promise<SharedPatient[]> =>
    parseSharedWithMe(await client.get<unknown>('/api/v1/identity/shared-with-me',
      { headers: facilityHeaders(facilityId, 'direct-care'), signal, dedupe: false })),
  staffShareInvitations: async (facilityId: string, signal?: AbortSignal): Promise<StaffShareInvitationList> =>
    parseStaffShareInvitations(await client.get<unknown>('/api/v1/identity/share-invitations',
      { headers: facilityHeaders(facilityId, 'direct-care'), signal, dedupe: false })),
  // No body; the client adds the CSRF token. The patient must then confirm before the record opens.
  acceptShareInvitation: async (facilityId: string, invitationId: string): Promise<ShareInvitationAccepted> =>
    parseShareInvitationAccepted(await client.post<unknown>(
      `/api/v1/identity/share-invitations/${encodeURIComponent(invitationId)}/accept`, undefined,
      { headers: facilityHeaders(facilityId, 'direct-care') })),

  encounters: (facilityId: string, patientId: string, page: PageRequest = {}) =>
    client.get<Page<Encounter>>(patientPath(patientId), { ...pageQuery(page), headers: facilityHeaders(facilityId) }),
  // One encounter, read afresh: the documented one may be on a page not shown.
  encounter: (facilityId: string, patientId: string, encounterId: string) =>
    client.get<Encounter>(encounterPath(patientId, encounterId), { headers: facilityHeaders(facilityId), dedupe: false }),
  // The chart summary (EHR-C4, hid-system 4c843270): one call for what the chart opens with, direct care at the selected
  // facility, never cached (the EHR answers no-store). Passed through unparsed: the patient page reads it
  // (ehr-blue/clinical/patients/chartSummary.ts). An EHR before EHR-C4 answers 404, and the page reads today's lists.
  chartSummary: (facilityId: string, patientId: string, signal?: AbortSignal) =>
    client.get<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chart-summary`,
      { headers: facilityHeaders(facilityId, 'direct-care'), signal, dedupe: false }),
  patientChat: async (facilityId:string,patientId:string,question:string,signal?:AbortSignal) =>
    parseStagingPatientChat(await client.post<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chat`,
      {question:stagingChatQuestion(question)},{headers:facilityHeaders(facilityId),signal,timeoutMs:65_000})),
  patientChatHistory: async (facilityId:string,patientId:string,signal?:AbortSignal) =>
    parseStagingChatHistory(await client.get<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chat/history`,
      {headers:facilityHeaders(facilityId),signal,dedupe:false})),
  clearPatientChatHistory: (facilityId:string,patientId:string,signal?:AbortSignal) =>
    client.request<{cleared:true}>({method:'DELETE',path:`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chat/history`,
      headers:facilityHeaders(facilityId),signal}),
  // Staff record chat as hid-system main serves it (ADR-069, 0101): direct care only, one patient at the selected
  // facility, the asking member's own history. `/chat/sources/...` is not served, so a source is not opened.
  recordChatAvailability: async (facilityId: string, patientId: string, signal?: AbortSignal) =>
    parsePatientChatAvailability(await client.get<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chat/availability`,
      { headers: facilityHeaders(facilityId, 'direct-care'), signal, dedupe: false })),
  // One question. The key makes a retry of the same question answer the stored reply; the service's own deadline
  // is 25 seconds, so the client waits a little longer than that.
  recordChat: async (facilityId: string, patientId: string, question: string,
    ask: { noticeVersion: string; idempotencyKey: string; maxQuestionLength?: number }, signal?: AbortSignal) =>
    parsePatientChat(await client.post<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chat`,
      { question: chatQuestion(question, ask.maxQuestionLength ?? 1000), noticeVersion: ask.noticeVersion },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), 'Idempotency-Key': ask.idempotencyKey }, signal, timeoutMs: 35_000 })),
  recordChatHistory: async (facilityId: string, patientId: string, signal?: AbortSignal) =>
    parsePatientChatHistory(await client.get<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chat/history`,
      { headers: facilityHeaders(facilityId, 'direct-care'), signal, dedupe: false })),
  clearRecordChatHistory: async (facilityId: string, patientId: string, signal?: AbortSignal) =>
    parsePatientChatCleared(await client.request<unknown>({ method: 'DELETE',
      path: `/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chat/history`,
      headers: facilityHeaders(facilityId, 'direct-care'), signal })),
  patientChatSource: (facilityId:string,patientId:string,kind:string,id:string,signal?:AbortSignal) =>
    client.get<Record<string,unknown>>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/chat/sources/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`,
      {headers:facilityHeaders(facilityId),signal,dedupe:false}),
  // Imported legacy medical history as hid-system main serves it (#94, ADR-067): direct care only, at the selected
  // facility, a page at a time; `shared: false` with no record until the patient shares.
  importedHistory: async (facilityId: string, patientId: string, cursor: string | null, signal?: AbortSignal): Promise<ImportedHistoryPage> =>
    parseImportedHistory(await client.get<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/imported-history`,
      { headers: facilityHeaders(facilityId, 'direct-care'), signal, dedupe: false, ...(cursor ? { query: { cursor } } : {}) }), true),
  importedRecords: (facilityId: string, patientId: string, purpose: 'direct-care' | 'emergency', signal?: AbortSignal) =>
    client.get<ImportedRecordsResponse>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/imported-records`,
      { headers: facilityHeaders(facilityId, purpose), signal, dedupe: false }),
  importedAttachment: (facilityId: string, patientId: string, fileId: string, purpose: 'direct-care' | 'emergency', signal?: AbortSignal) =>
    client.get<ImportedAttachmentDownload>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/imported-attachments/${encodeURIComponent(fileId)}/download`,
      { headers: facilityHeaders(facilityId, purpose), signal, dedupe: false }),
  // What the patient entered about their health (hid-1.0 parity B3, hid-system 0094; 404 from a backend before it): read
  // as the chart's other reads are, at the selected facility for direct care, and audited as a view of the record.
  reportedHealthProfile: async (facilityId: string, patientId: string, signal?: AbortSignal): Promise<ReportedHealthProfile | null> =>
    parseReportedHealthProfile(await client.get<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/reported-health-profile`,
      { headers: facilityHeaders(facilityId, 'direct-care'), signal, dedupe: false })),
  // Allergies (hid-system 0124; 404 from a backend before it, which the chart takes as "not offered": the patient-reported
  // text is shown from reportedHealthProfile instead and nothing can be added). Direct care, at the selected facility.
  allergies: async (facilityId: string, patientId: string, signal?: AbortSignal): Promise<AllergyList> =>
    parseAllergyList(await client.get<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/allergies`,
      { headers: facilityHeaders(facilityId, 'direct-care'), signal, dedupe: false })),
  addAllergy: async (facilityId: string, patientId: string,
    input: { substance: string; reaction?: string; severity: AllergySeverity }, idempotencyKey?: string): Promise<RecordedAllergy | null> =>
    parseRecordedAllergy(await client.post<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/allergies`, input,
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } })),
  markAllergyEnteredInError: async (facilityId: string, patientId: string, allergyId: string,
    input: { expectedRowVersion: number; reason: string }): Promise<RecordedAllergy | null> =>
    parseRecordedAllergy(await client.post<unknown>(
      `/api/v1/ehr/patients/${encodeURIComponent(patientId)}/allergies/${encodeURIComponent(allergyId)}/entered-in-error`, input,
      { headers: facilityHeaders(facilityId, 'direct-care') })),
  // The prescribing form's check before it saves (0124); 404 before 0124, when the form saves without it.
  allergyCheck: async (facilityId: string, patientId: string, input: { medicationDisplay: string; medicationCode?: string }): Promise<AllergyCheck> =>
    parseAllergyCheck(await client.post<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/allergy-check`, input,
      { headers: facilityHeaders(facilityId, 'direct-care') })),
  // The prescribing form's same-medicine check (ORD-10 phase 1): a warning, never a block.
  duplicateMedicineCheck: async (facilityId: string, patientId: string, medicationDisplay: string): Promise<SameMedicineAnswer> =>
    parseSameMedicine(await client.post<unknown>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/duplicate-medicine-check`,
      { medicationDisplay }, { headers: facilityHeaders(facilityId, 'direct-care') })),
  emergencyRecords: (facilityId: string, patientId: string) =>
    client.get<EmergencyRecords>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/emergency-records`,
      { headers: facilityHeaders(facilityId, 'emergency') }),
  createEncounter: (facilityId: string, patientId: string, input: { encounterType: string; status: string; startedAt: string; chiefComplaint: string }, idempotencyKey?: string) =>
    client.post<Encounter>(patientPath(patientId), input,
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  // EHR-C5: the visit, its note and its diagnoses in one call, all or nothing (403 CONSENT_REQUIRED, 409
  // IDEMPOTENCY_KEY_REUSED and the parts' own refusals; nothing is saved on any of them). A backend before it answers 404.
  // The caller keeps one key per consultation, so pressing again after no answer replays the same save.
  createConsultation: (facilityId: string, patientId: string, input: ConsultationInput, idempotencyKey: string) =>
    client.post<ConsultationSaved>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/consultations`, input,
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  updateEncounter: (facilityId: string, patientId: string, encounterId: string,
    input: { expectedRowVersion: number; changeReason: string; status: string; endedAt?: string }) =>
    client.request<Encounter>({ method: 'PATCH', path: encounterPath(patientId, encounterId), body: input,
      headers: facilityHeaders(facilityId) }),
  // Novu since P4c a lab request or prescription page also says whether orders between facilities are on; with the
  // wrong-patient report (item 3, hid-system 0088) it also answers wrongPatientReports: true, and with the late correction
  // (D17, hid-system 0090) lateCorrection: true (an earlier backend, nothing).
  records: (facilityId: string, patientId: string, encounterId: string, kind: RecordKind, page: RecordsRequest = {}) => {
    const request = pageQuery(page)
    const query = page.includeEnteredInError ? { ...request.query, includeEnteredInError: 'true' } : request.query
    return client.get<Page<ClinicalRecord> & { crossFacilityOrders?: boolean; wrongPatientReports?: boolean; lateCorrection?: boolean }>(`${encounterPath(patientId, encounterId)}/${kind}`, { ...request, query, headers: facilityHeaders(facilityId) })
  },
  createRecord: (facilityId: string, patientId: string, encounterId: string, kind: RecordKind, input: object, idempotencyKey?: string) =>
    client.post<SavedRecord>(`${encounterPath(patientId, encounterId)}/${kind}`, input,
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  // A status PATCH: diagnoses have no status field, and vitals are corrected (correctVital) or marked entered in error
  // (markVitalEnteredInError), never patched here. A prescription's Activate or
  // Resume after an allergy warning (0124) also carries allergyAcknowledgement; leave it out otherwise.
  updateRecord: (facilityId: string, patientId: string, encounterId: string, kind: StatusRecordKind,
    recordId: string, input: { expectedRowVersion: number; changeReason: string; status: string; allergyAcknowledgement?: AllergyAcknowledgement }) =>
    client.request<SavedRecord>({ method: 'PATCH',
      path: `${encounterPath(patientId, encounterId)}/${kind}/${encodeURIComponent(recordId)}`,
      body: input, headers: facilityHeaders(facilityId) }),
  updateDiagnosis: (facilityId: string, patientId: string, encounterId: string, diagnosisId: string,
    input: DiagnosisUpdate) =>
    client.request<ClinicalRecord>({ method: 'PATCH',
      path: `${encounterPath(patientId, encounterId)}/diagnoses/${encodeURIComponent(diagnosisId)}`,
      body: input, headers: facilityHeaders(facilityId) }),
  vitalCorrections: (facilityId: string, patientId: string, encounterId: string, vitalId: string) =>
    client.get<VitalCorrection[]>(`${encounterPath(patientId, encounterId)}/vitals/${encodeURIComponent(vitalId)}/corrections`,
      { headers: facilityHeaders(facilityId) }),
  // EHR-C8b (Novu, hid-system 0142): withdraws one whole reading for good, at the version read, with the reason the
  // route requires (3 to 500 characters). Its body is exactly these three; no Idempotency-Key (the row version guards
  // it). 409 VITAL_ALREADY_ENTERED_IN_ERROR, 412 VERSION_CONFLICT, 404 VITAL_NOT_FOUND, 503 VITALS_STATUS_UNAVAILABLE.
  markVitalEnteredInError: (facilityId: string, patientId: string, encounterId: string, vitalId: string,
    input: { expectedRowVersion: number; changeReason: string }) =>
    client.request<ClinicalRecord>({ method: 'PATCH',
      path: `${encounterPath(patientId, encounterId)}/vitals/${encodeURIComponent(vitalId)}`,
      body: { expectedRowVersion: input.expectedRowVersion, status: 'entered_in_error', changeReason: input.changeReason },
      headers: facilityHeaders(facilityId) }),
  correctVital: (facilityId: string, patientId: string, encounterId: string, vitalId: string,
    input: { expectedRowVersion: number; changeReason: string; replacementValues: VitalMeasurements }, idempotencyKey?: string) =>
    client.post<VitalCorrection>(`${encounterPath(patientId, encounterId)}/vitals/${encodeURIComponent(vitalId)}/corrections`, input,
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  // Sends an active prescription to this facility's Pharmacy at the version read. Besides the EHR's own refusals (412,
  // 409 PRESCRIPTION_NOT_ELIGIBLE, PRESCRIPTION_ROUTED), the EHR passes Pharmacy's on unchanged, among them, from
  // hid-system 0100, its check of the prescription: 404 PRESCRIPTION_SOURCE_NOT_FOUND, 409 PRESCRIPTION_SOURCE_NOT_ACTIVE
  // or PRESCRIPTION_SOURCE_VERSION_MISMATCH, 422 PRESCRIPTION_SOURCE_MISMATCH. Both callers (Clinical.tsx and the blue
  // OrderPage.tsx, through words.ts prescriptionChanged) read the prescription again and say these in words.
  acceptPrescription: (facilityId: string, patientId: string, encounterId: string,
    prescriptionId: string, expectedRowVersion: number, reason: string, idempotencyKey?: string, allergyAcknowledgement?: AllergyAcknowledgement) =>
    client.post<unknown>(`${encounterPath(patientId, encounterId)}/prescriptions/${encodeURIComponent(prescriptionId)}/pharmacy-work-item`,
      { expectedRowVersion, reason, ...(allergyAcknowledgement
        ? { allergyAcknowledgement: { reason: allergyAcknowledgement.reason, warningToken: allergyAcknowledgement.warningToken } } : {}) },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  // "Send to pharmacy" for the prescriber (hid-system 0133): sends their active prescription to this hospital's own
  // pharmacy at the version read, or tries a pending send again. No Idempotency-Key: sending twice sends once. The
  // allergy acknowledgement goes only after the EHR's allergy warning (0117). Answers `{ pharmacyHandoff }`.
  ownPharmacySend: (facilityId: string, patientId: string, encounterId: string, prescriptionId: string,
    expectedRowVersion: number, allergyAcknowledgement?: AllergyAcknowledgement | null) =>
    client.post<{ pharmacyHandoff?: unknown }>(`${encounterPath(patientId, encounterId)}/prescriptions/${encodeURIComponent(prescriptionId)}/own-pharmacy-send`,
      { expectedRowVersion, ...(allergyAcknowledgement
        ? { allergyAcknowledgement: { reason: allergyAcknowledgement.reason, warningToken: allergyAcknowledgement.warningToken } } : {}) },
      { headers: facilityHeaders(facilityId) }),
  // Sends (or sends again) a saved active lab request to Lab at the version read
  // (hid-system #56). The body is exactly SendLabRequestToLabDto; the caller keeps
  // one key per attempt, so pressing again after no answer is the same send.
  sendLabRequestToLab: (facilityId: string, patientId: string, encounterId: string, requestId: string,
    expectedRowVersion: number, idempotencyKey?: string) =>
    client.post<unknown>(`${encounterPath(patientId, encounterId)}/lab-requests/${encodeURIComponent(requestId)}/lab-work-item`,
      { expectedRowVersion }, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  noteRevisions: (facilityId: string, patientId: string, encounterId: string, noteId: string) =>
    client.get<NoteRevision[]>(`${encounterPath(patientId, encounterId)}/clinical-notes/${encodeURIComponent(noteId)}/revisions`,
      { headers: facilityHeaders(facilityId) }),
  addNoteRevision: (facilityId: string, patientId: string, encounterId: string, noteId: string,
    input: { expectedRowVersion: number; changeReason: string; content: string }, idempotencyKey?: string) =>
    client.post<NoteRevision>(`${encounterPath(patientId, encounterId)}/clinical-notes/${encodeURIComponent(noteId)}/revisions`, input,
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  documents: (facilityId: string, patientId: string, encounterId: string) =>
    client.get<DocumentPage>('/api/v1/ehr/documents', {
      query: { patientId, encounterId }, headers: facilityHeaders(facilityId),
    }),
  // The documents kept on one Lab or Pharmacy work item (lab.document.read or
  // pharmacy.document.read). Read only once the backend has said it serves the
  // document types; before then it is refused here and nothing is sent.
  async workItemDocuments(facilityId: string, patientId: string, workItem: DocumentWorkItem) {
    assertDocumentTypesServed()
    return client.get<DocumentPage>('/api/v1/ehr/documents', {
      query: { patientId, ...workItemPlace(workItem) }, headers: facilityHeaders(facilityId),
    })
  },
  // A signed storage link valid for expiresInSeconds (s3-storage.provider.ts createDownload). Since hid-system 0110 a
  // document whose source page was deleted after 7 days answers 410 DOCUMENT_SOURCE_DELETED: that is no failure but
  // an outcome of its own (documentSource.ts), which every caller says in its own sentence. Any other refusal is thrown.
  async documentDownload(facilityId: string, documentId: string): Promise<DocumentDownload> {
    try {
      return await client.get<DocumentLink>(`/api/v1/ehr/documents/${encodeURIComponent(documentId)}/download`,
        { headers: facilityHeaders(facilityId) })
    } catch (caught) {
      if (isSourceDeletedRefusal(caught)) return SOURCE_DELETED
      throw caught
    }
  },
  // Without a type, exactly today's upload. A type is sent only when given, and
  // only once the backend has said it serves the types; before then it is
  // refused here and nothing is sent.
  async uploadDocument(facilityId: string, patientId: string, encounterId: string, file: File, documentType?: DocumentType) {
    if (documentType !== undefined) assertDocumentTypesServed(documentType)
    return sendDocument(facilityId, patientId, { encounterId }, file, documentType)
  },
  // A laboratory's or pharmacy's upload, kept on its Lab or Pharmacy work item
  // instead of an encounter (lab.document.write or pharmacy.document.write),
  // with its type. Refused here, and nothing sent, until the backend serves it.
  async uploadWorkItemDocument(facilityId: string, patientId: string, workItem: DocumentWorkItem, file: File, documentType: DocumentType) {
    assertDocumentTypesServed(documentType)
    return sendDocument(facilityId, patientId, workItemPlace(workItem), file, documentType)
  },

  labWorkItems: (facilityId: string) =>
    client.get<WorkList<LabWorkItem>>('/api/v1/lab/work-items', { headers: facilityHeaders(facilityId) }).then(keptSince),
  /**
   * One request by its sample number, of any age. A backend without this answers its whole list, so what came back is
   * checked: only the request with that number is taken, and `searched` is false where the answer holds any other.
   */
  labWorkItemBySampleNumber: async (facilityId: string, sampleNumber: string): Promise<{ item: LabWorkItem | null; searched: boolean }> => {
    const accessionNumber = sampleNumber.trim().toUpperCase()
    const { items } = await client.get<WorkList<LabWorkItem>>('/api/v1/lab/work-items', { query: { accessionNumber }, headers: facilityHeaders(facilityId) })
    return { item: items.find(item => item.accessionNumber === accessionNumber) ?? null, searched: items.every(item => item.accessionNumber === accessionNumber) }
  },
  /** One test, also where the work list doesn't go back so far. */
  labWorkItem: (facilityId: string, id: string, signal?: AbortSignal) =>
    client.get<LabWorkItem>(`/api/v1/lab/work-items/${encodeURIComponent(id)}`, { headers: facilityHeaders(facilityId), signal, dedupe: false }),
  /** The tests this laboratory takes from people who walk in. 404: walk-ins aren't open here. Searched by a test's name only. */
  labWalkInTests: (facilityId: string, q: string, signal?: AbortSignal) =>
    client.get<WalkInTests>('/api/v1/lab/walk-in-tests', { headers: facilityHeaders(facilityId), signal, dedupe: false, ...(q ? { query: { q } } : {}) }),
  /** One request of somebody who walked in: its tests and its bill, all saved or nothing. The same key again answers the first. */
  takeLabWalkIn: (facilityId: string, request: WalkInRequestInput, key: string) =>
    client.post<WalkInMade>('/api/v1/lab/walk-in-requests', request, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  labWalkInRequest: (facilityId: string, requestId: string, signal?: AbortSignal) =>
    client.get<WalkInRequest>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}`, { headers: facilityHeaders(facilityId), signal, dedupe: false }),
  /** Requests by their number, a phone number or at least three letters of a name, however old: what is looked for is never in the address. */
  findLabWalkIns: (facilityId: string, q: string, page: number, signal?: AbortSignal) =>
    client.post<FoundRequests>('/api/v1/lab/walk-in-requests/search', { q, page }, { headers: { ...facilityHeaders(facilityId), ...keyHeaders() }, signal }),
  /** What was written down wrongly about a walk-in, or what they agreed to now. The same key again answers how things stand now. */
  correctLabWalkIn: (facilityId: string, requestId: string, input: CorrectDetailsInput, key: string) =>
    client.post<DetailsCorrected>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/details`, input, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  /** Tests of a walk-in's request that won't be done, all cancelled or none. The same key again answers how things stand now. */
  cancelLabWalkInTests: (facilityId: string, requestId: string, input: CancelTestsInput, key: string) =>
    client.post<TestsCancelled>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/cancel`, input, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  /** A walk-in's whole request was made for the wrong person: each of its tests is ended, and each result taken back. The same key again answers how things stand now. */
  endLabWalkInForWrongPerson: (facilityId: string, requestId: string, input: WrongPersonInput, key: string) =>
    client.post<WrongPersonEnded>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/wrong-person`, input, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  /** The samples of a walk-in's ticked tests, all saved or none. The same key again answers how things stand now. */
  takeLabWalkInSamples: (facilityId: string, requestId: string, samples: TakeSamplesInput, key: string) =>
    client.post<SamplesTaken>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/collect`, samples, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  /** A walk-in's sample can't be used: from now on nothing can be entered on it, and a new one is needed. */
  labWalkInSampleNoGood: (facilityId: string, requestId: string, input: SampleNoGoodInput, key: string) =>
    client.post<SampleNoGoodAnswer>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/sample-no-good`, input, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  /** Whether a walk-in's sample could be someone else's. The same key again answers how things stand now. */
  answerLabSwap: (facilityId: string, requestId: string, input: SwapAnswerInput, key: string) =>
    client.post<SwapAnswered>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/swap-answers`, input, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  /** Who must be called about a test: a critical result, one that changed or was taken back, a new sample. */
  labCalls: (facilityId: string, signal?: AbortSignal) =>
    client.get<LabCalls>('/api/v1/lab/critical-calls', { headers: facilityHeaders(facilityId), signal, dedupe: false }),
  /** One call, try or message about a request, or a call handed on. The same key again answers how things stand now. */
  saveLabCall: (facilityId: string, requestId: string, input: LabCallInput, key: string) =>
    client.post<LabCallSaved>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/contacts`, input, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  /** One result given out on paper or as a file, or several on one paper: written down first, and answered with what to print. */
  handOverLabResult: (facilityId: string, requestId: string, input: HandOverInput, key: string) =>
    client.post<HandedOver>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/hand-overs`, input, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  /** A file went to a wrong number or address. */
  labHandOverWentWrong: (facilityId: string, requestId: string, handOverId: string, reason: string, key: string) =>
    client.post<HandOver>(`/api/v1/lab/walk-in-requests/${encodeURIComponent(requestId)}/hand-overs/${encodeURIComponent(handOverId)}/wrong-address`, { reason }, { headers: { ...facilityHeaders(facilityId), ...keyHeaders(key) } }),
  createLabAccession: (facilityId: string, workItemId: string, specimenType: string, reason: string) =>
    client.post<LabAccession>(`/api/v1/lab/work-items/${encodeURIComponent(workItemId)}/accession`,
      { requirements: [{ specimenType }], reason },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  // Read afresh like the Lab result reads below: a failed specimen step re-reads it to confirm access.
  labAccession: (facilityId: string, accessionId: string) =>
    client.get<LabAccession>(`/api/v1/lab/accessions/${encodeURIComponent(accessionId)}`,
      { headers: facilityHeaders(facilityId), dedupe: false }),
  /** One step of a sample. The time goes by Lab's clock, never this device's, which may be wrong: only one somebody typed is sent (`takenAt`). */
  transitionSpecimen: (facilityId: string, accessionId: string, specimen: LabSpecimen, action: 'collect' | 'receive' | 'reject', detail: string, takenAt?: string) =>
    client.post<LabSpecimen>(`/api/v1/lab/accessions/${encodeURIComponent(accessionId)}/specimens/${encodeURIComponent(specimen.id)}/${action}`,
      action === 'collect' ? { expectedVersion: specimen.version, ...(takenAt ? { collectedAt: takenAt } : {}), notes: detail } :
        action === 'receive' ? { expectedVersion: specimen.version, condition: detail } :
          { expectedVersion: specimen.version, reason: detail },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  // Lab result reads are never merged with an identical read already in flight: the
  // Laboratory page re-reads them to confirm access, and that needs a request of its own.
  labExecutions: (facilityId: string, specimenId: string) =>
    client.get<{ items: LabExecution[] }>(`/api/v1/lab/specimens/${encodeURIComponent(specimenId)}/executions`,
      { headers: facilityHeaders(facilityId), dedupe: false }),
  startLabExecution: (facilityId: string, specimen: LabSpecimen, reason: string, method?: string) =>
    client.post<LabExecution>(`/api/v1/lab/specimens/${encodeURIComponent(specimen.id)}/executions`,
      { expectedSpecimenVersion: specimen.version, startedAt: new Date().toISOString(), reason,
        ...(method?.trim() ? { method: method.trim() } : {}) },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  completeLabExecution: (facilityId: string, execution: LabExecution, notes?: string) =>
    client.post<LabExecution>(`/api/v1/lab/executions/${encodeURIComponent(execution.id)}/complete`,
      { expectedVersion: execution.version, completedAt: new Date().toISOString(),
        ...(notes?.trim() ? { notes: notes.trim() } : {}) },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  enterLabResult: (facilityId: string, execution: LabExecution, value: LabResultValue) =>
    client.post<LabResult>(`/api/v1/lab/executions/${encodeURIComponent(execution.id)}/results`,
      { expectedExecutionVersion: execution.version, ...value },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  correctLabResult: (facilityId: string, execution: LabExecution, result: LabResult, value: LabResultValue,
    reason: string, revisionKind: 'correction' | 'amendment') =>
    client.post<LabResult>(`/api/v1/lab/executions/${encodeURIComponent(execution.id)}/results/${encodeURIComponent(result.id)}/corrections`,
      { expectedExecutionVersion: execution.version, expectedResultVersion: result.currentVersion,
        ...value, reason, revisionKind },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  // A self-check (One-person lab, hid-system 0111) sends selfCheck: true with the reason exactly as typed. An image
  // before 0111 refuses the field, so it is sent only when the result read says onePersonLab: true.
  // `counter`: what the checker of a walk-in's result says too: whether it needs a doctor now, and the details of the person they looked at.
  verifyLabResult: (facilityId: string, result: LabResult, reason: string, { selfCheck, counter }: { selfCheck?: true; counter?: { critical: boolean; detailsVersion: number } } = {}) =>
    client.post<LabResult>(`/api/v1/lab/results/${encodeURIComponent(result.id)}/verify`,
      { expectedResultVersion: result.currentVersion, occurredAt: new Date().toISOString(), reason,
        ...(selfCheck && result.onePersonLab === true ? { selfCheck: true } : {}), ...counter },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  releaseLabResult: (facilityId: string, result: LabResult, reason: string) =>
    client.post<LabResult>(`/api/v1/lab/results/${encodeURIComponent(result.id)}/release`,
      { expectedResultVersion: result.currentVersion, occurredAt: new Date().toISOString(), reason },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  // The body is exactly the version read and the reason. The key is the caller's, so a press repeated after no answer sends
  // the same one and withdraws nothing twice. `critical` of a walk-in's result that nobody had checked.
  withdrawLabResult: (facilityId: string, result: Pick<LabResult, 'id' | 'currentVersion'>, reason: WithdrawReason, idempotencyKey: string, critical?: boolean) =>
    client.post<LabResultWithdrawal>(`/api/v1/lab/results/${encodeURIComponent(result.id)}/withdraw`,
      { expectedResultVersion: result.currentVersion, reason, ...(critical === undefined ? {} : { critical }) },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  labResultHistory: (facilityId: string, resultId: string) =>
    client.get<LabResult>(`/api/v1/lab/results/${encodeURIComponent(resultId)}/history`,
      { headers: facilityHeaders(facilityId), dedupe: false }),
  // The released results of the Lab work item accepted from one EHR lab request
  // (hid-system #51). Each read is audited, so it is made only when asked for, and
  // never merged with one in flight. Lab allows it under an active emergency grant.
  labReleasedResultsForOrder: (facilityId: string, labRequestId: string, purpose: 'direct-care' | 'emergency' = 'direct-care') =>
    client.get<LabOrderReleasedResults>(`/api/v1/lab/ehr-orders/${encodeURIComponent(labRequestId)}/released-results`,
      { headers: facilityHeaders(facilityId, purpose), dedupe: false }),
  pharmacyWorkItems: (facilityId: string) =>
    client.get<WorkList<PharmacyWorkItem>>('/api/v1/pharmacy/work-items', { headers: facilityHeaders(facilityId) }).then(keptSince).then(pharmacyListOf),
  // A pharmacist takes the item on (hid-system ORD-4): the body is exactly the item's version, with no reason. The key is
  // the caller's, so a retry of the same press sends the same one and records nothing twice.
  acceptPharmacyWorkItem: (facilityId: string, item: Pick<PharmacyWorkItem, 'id' | 'version'>, idempotencyKey: string) =>
    client.post<PharmacyAcceptance>(`/api/v1/pharmacy/work-items/${encodeURIComponent(item.id)}/accept`,
      { expectedWorkItemVersion: item.version },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }).then(pharmacyStepsOf),
  dispense: (facilityId: string, item: PharmacyWorkItem, quantityDispensed: number, quantityUnit: string, reason: string) =>
    client.post<unknown>(`/api/v1/pharmacy/work-items/${encodeURIComponent(item.id)}/dispensings`,
      { expectedWorkItemVersion: item.version, quantityDispensed, quantityUnit, reason },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  reverseDispensing: (facilityId: string, dispensingId: string, expectedDispensingVersion: number, reason: string) =>
    client.post<unknown>(`/api/v1/pharmacy/dispensings/${encodeURIComponent(dispensingId)}/reversals`,
      { expectedDispensingVersion, reason },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  dispensing: (facilityId: string, dispensingId: string) =>
    client.get<{ id: string; version: number }>(`/api/v1/pharmacy/dispensings/${encodeURIComponent(dispensingId)}`,
      { headers: facilityHeaders(facilityId) }),

  findOcrJob: (facilityId: string, documentId: string) =>
    client.get<{ job: OcrJob | null }>('/api/v1/ocr/jobs', { query: { documentId }, headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  ocrJob: (facilityId: string, jobId: string) =>
    client.get<OcrJob>(`/api/v1/ocr/jobs/${encodeURIComponent(jobId)}`,
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  // OCR makes a new job for a document only for a new Idempotency-Key, and only when the newest reader has not read it
  // yet; otherwise it answers with the job it has. A caller that may send the same request again holds the key.
  createOcrJob: (facilityId: string, documentId: string, patientId: string, idempotencyKey?: string) =>
    client.post<OcrJob>('/api/v1/ocr/jobs', { documentId, patientId, provider: 'textract', purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),
  ocrExtractions: (facilityId: string, jobId: string) =>
    client.get<{ items: OcrExtraction[] }>(`/api/v1/ocr/jobs/${encodeURIComponent(jobId)}/extractions`,
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  ocrValidations: (facilityId: string, jobId: string) =>
    client.get<{ items: OcrValidation[] }>(`/api/v1/ocr/jobs/${encodeURIComponent(jobId)}/validations`,
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  validateOcrJob: (facilityId: string, job: OcrJob, input: OcrValidationInput) =>
    client.post<OcrJob & { validationId: string; validationVersion: number }>(`/api/v1/ocr/jobs/${encodeURIComponent(job.id)}/validation`,
      { ...input, expectedVersion: job.version, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders() } }),
  confirmOcrPatient: (facilityId: string, job: OcrJob, patientId: string, reason: string, idempotencyKey?: string) =>
    client.post<{ id: string; jobId: string; patientId: string; version: number }>(`/api/v1/ocr/jobs/${encodeURIComponent(job.id)}/patient-confirmation`,
      { patientId, expectedJobVersion: job.version, method: 'source_document', reason, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),
  ocrPublications: (facilityId: string, validationId: string) =>
    client.get<{ items: OcrPublication[] }>(`/api/v1/ocr/validations/${encodeURIComponent(validationId)}/publications`,
      { headers: facilityHeaders(facilityId) }),
  // OCR resumes a publication its owning service could not take only when the request
  // that started it is sent again with the same key, so the caller holds the key.
  publishOcrValidation: (facilityId: string, validation: OcrValidation, patientConfirmationId: string,
    targetOperation: 'create_imported_clinical_note' | 'create_imported_lab_evidence' | 'create_imported_medication_evidence' | 'retain_validated_document',
    idempotencyKey: string) =>
    client.post<OcrPublication>(`/api/v1/ocr/validations/${encodeURIComponent(validation.id)}/publications`,
      { validationVersion: validation.version, patientConfirmationId, targetOperation, purpose: 'direct-care' },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders(idempotencyKey) } }),
  retryOcrJob: (facilityId: string, job: OcrJob, reason: string) =>
    client.post<OcrJob>(`/api/v1/ocr/jobs/${encodeURIComponent(job.id)}/retry`,
      { expectedVersion: job.version, reason, purpose: 'healthcare-operations' },
      { headers: facilityHeaders(facilityId, 'healthcare-operations') }),
  // What a Lab or Pharmacy publication made, read from the domain that owns it.
  labImport: (facilityId: string, importId: string) =>
    client.get<LabImport>(`/api/v1/lab/imports/${encodeURIComponent(importId)}`, { headers: facilityHeaders(facilityId) }),
  pharmacyImport: (facilityId: string, importId: string) =>
    client.get<PharmacyImport>(`/api/v1/pharmacy/imports/${encodeURIComponent(importId)}`, { headers: facilityHeaders(facilityId) }),
  // A patient's imports from paper, newest first, a page at a time (lab.import.read, pharmacy.import.read). Each page
  // read is audited by its service, so a read is never merged with one in flight.
  labImports: (facilityId: string, patientId: string, cursor?: string, signal?: AbortSignal) =>
    client.get<unknown>('/api/v1/lab/imports', { query: importsQuery(patientId, cursor), headers: facilityHeaders(facilityId), signal, dedupe: false })
      .then(answer => importsPage<LabImport>(answer, patientId)),
  pharmacyImports: (facilityId: string, patientId: string, cursor?: string, signal?: AbortSignal) =>
    client.get<unknown>('/api/v1/pharmacy/imports', { query: importsQuery(patientId, cursor), headers: facilityHeaders(facilityId), signal, dedupe: false })
      .then(answer => importsPage<PharmacyImport>(answer, patientId)),

  outreachCampaigns: (facilityId: string) =>
    client.get<OutreachCampaign[]>('/api/v1/outreach/registration-cases/campaigns', { headers: facilityHeaders(facilityId) }),
  outreachCampaignMembers: (facilityId: string, campaignId: string) =>
    client.get<OutreachCampaignMember[]>(`/api/v1/outreach/registration-cases/campaigns/${encodeURIComponent(campaignId)}/members`,
      { headers: facilityHeaders(facilityId) }),
  /**
   * How campaigns are managed: from 0111 (hid-system#222) `{ rule: 'campaign_admins' }`, a campaign's own admins open,
   * close and staff it. An older Outreach answers 404, and the page then offers no campaign management. With open
   * sign-up it also says where an outreach group stands with Health ID (`organiserStatus`); an earlier one says nothing.
   */
  outreachCampaignGovernance: (facilityId: string) =>
    client.get<{ rule: string; organiserStatus?: OutreachOrganiserStatus }>('/api/v1/outreach/registration-cases/campaigns/governance', { headers: facilityHeaders(facilityId) }),
  outreachCampaignStaff: (facilityId: string, campaignId: string) =>
    client.get<OutreachCampaignStaff>(`/api/v1/outreach/registration-cases/campaigns/${encodeURIComponent(campaignId)}/staff`,
      { headers: facilityHeaders(facilityId) }),
  // Campaign writes take no Idempotency-Key, so the client never sends one again by itself: a lost answer is read back
  // from the list. The creator becomes the campaign's first admin.
  createOutreachCampaign: (facilityId: string, input: { name: string; services: string[]; startsAt: string; endsAt?: string }) =>
    client.post<OutreachCampaign>('/api/v1/outreach/registration-cases/campaigns', input, { headers: facilityHeaders(facilityId) }),
  /** Opens or closes a campaign, against the version it was read at (412 VERSION_CONFLICT when it changed since). */
  setOutreachCampaignStatus: (facilityId: string, campaign: Pick<OutreachCampaign, 'id' | 'rowVersion'>, status: 'active' | 'closed', reason: string) =>
    client.post<OutreachCampaign>(`/api/v1/outreach/registration-cases/campaigns/${encodeURIComponent(campaign.id)}/status`, { status, reason },
      { headers: { ...facilityHeaders(facilityId), 'If-Match': `"${campaign.rowVersion}"` } }),
  addOutreachCampaignMember: (facilityId: string, campaignId: string, input: { membershipId: string; role: OutreachCampaignRole }) =>
    client.post<OutreachCampaignMember>(`/api/v1/outreach/registration-cases/campaigns/${encodeURIComponent(campaignId)}/members`, input,
      { headers: facilityHeaders(facilityId) }),
  outreachCases: (facilityId: string) =>
    client.get<OutreachCase[]>('/api/v1/outreach/registration-cases', { headers: facilityHeaders(facilityId) }),
  /**
   * One page of registration cases, for an export (hid-system#247): up to `limit` (1 to 500), older than the cursor
   * `before`, of one campaign when `campaignId` is given. The answer is the list's own array; X-Next-Cursor, when sent,
   * names the next page. An Outreach before paging ignores the query and sends its newest 100 with no cursor. Without
   * `limit` (the Outreach list's first read) nothing but `campaignId` is asked: the request is the list's own, the newest
   * 100, and a paging Outreach still says whether more are left.
   */
  outreachCasesPage: async (facilityId: string, query: { campaignId?: string; limit?: number; before?: string }): Promise<OutreachCasesPage> => {
    let cursor: string | null = null
    const items = await client.get<unknown>('/api/v1/outreach/registration-cases', {
      headers: facilityHeaders(facilityId), query: { limit: query.limit, campaignId: query.campaignId, before: query.before }, dedupe: false,
      onResponseHeaders: headers => { cursor = headers.get('X-Next-Cursor')?.trim() || null },
    })
    if (!Array.isArray(items) || items.some(item => !item || typeof item !== 'object' || typeof (item as OutreachCase).id !== 'string')) {
      throw new Error('The registrations answered in a shape this page does not read.')
    }
    return { items: items as OutreachCase[], nextCursor: cursor }
  },
  /**
   * Records that registrations were exported (an audit row; Outreach answers 204). Sent after the file is saved, and never
   * waited on: an Outreach without the route answers 404 or 405.
   */
  recordOutreachExport: (facilityId: string, input: { format: 'csv' | 'xlsx' | 'docx' | 'pdf'; count: number; campaignId?: string }) =>
    client.post<void>('/api/v1/outreach/registration-cases/exports', input, { headers: facilityHeaders(facilityId) }),
  linkExistingOutreachCase: (facilityId: string, registrationCase: OutreachCase, canonicalPatientId: string, reason: string) =>
    client.post<OutreachCase>(`/api/v1/outreach/registration-cases/${encodeURIComponent(registrationCase.id)}/link-existing`,
      { canonicalPatientId, expectedVersion: registrationCase.rowVersion, reason },
      { headers: { ...facilityHeaders(facilityId), ...keyHeaders() } }),
  // Outreach answers a command sent again (its localCommandId is also its Idempotency-Key)
  // with the case it made, so the caller names the command and resends it for the same case.
  createOutreachCase: (facilityId: string, input: OutreachCaseInput,
    command: { localCommandId: string; temporaryPatientId: string }) =>
    client.post<OutreachCase>('/api/v1/outreach/registration-cases', { ...input, ...command },
      { headers: { ...facilityHeaders(facilityId), 'Idempotency-Key': command.localCommandId } }),

  /**
   * Corrects a registration's saved age (outreach-api 0180, proposed): the registration with the new age, or 409
   * OUTREACH_AGE_CHANGED when the saved age is no longer the one the page showed (`expectedAgeYears`). The guardian's name
   * goes with it when someone of 18 or over becomes under 18 at an outreach group. The caller holds the Idempotency-Key,
   * the same on a retry of that attempt. An Outreach without the route answers 404 NOT_FOUND or API_ROUTE_NOT_FOUND.
   */
  correctOutreachAge: (facilityId: string, caseId: string, input: { ageYears: number; expectedAgeYears: number; guardianName?: string }, idempotencyKey: string) =>
    client.request<OutreachCase>({ method: 'PATCH', path: `/api/v1/outreach/registration-cases/${encodeURIComponent(caseId)}/age`, body: input,
      headers: { ...facilityHeaders(facilityId), 'Idempotency-Key': idempotencyKey } }),

  /**
   * A registration's health checks (outreach-api 0118, proposed): `{ screening: null }` until any are saved. An Outreach
   * without the route answers 404 NOT_FOUND or API_ROUTE_NOT_FOUND, and the page then shows no Health checks section.
   */
  outreachScreening: (facilityId: string, caseId: string, signal?: AbortSignal) =>
    client.get<{ screening: OutreachScreening | null; offers?: OutreachScreeningOffers }>(`/api/v1/outreach/registration-cases/${encodeURIComponent(caseId)}/screening`,
      // Tried once for 10 s: a case opened with no signal says so quickly, and Try again is on the page.
      { headers: facilityHeaders(facilityId), signal, dedupe: false, retry: NO_RETRY, timeoutMs: OUTREACH_SCREENING_READ_TIMEOUT_MS }),
  /**
   * Saves the whole screening: 201 the first time (no If-Match), 200 after, against the version read (If-Match, 412
   * VERSION_CONFLICT when it changed since). The caller holds the Idempotency-Key, one per save attempt and the same on a
   * retry of that attempt.
   */
  saveOutreachScreening: (facilityId: string, caseId: string, input: OutreachScreeningInput,
    write: { idempotencyKey: string; version?: number }) =>
    client.request<{ screening: OutreachScreening }>({ method: 'PUT',
      path: `/api/v1/outreach/registration-cases/${encodeURIComponent(caseId)}/screening`, body: input,
      headers: { ...facilityHeaders(facilityId), 'Idempotency-Key': write.idempotencyKey,
        ...(write.version !== undefined ? { 'If-Match': `"${write.version}"` } : {}) } }),

  /**
   * A registration's sensitive test results (outreach-api 0171): `{ sensitiveTests: { version, tests } | null, offers }`,
   * null until any is saved. Read only with outreach.sensitive-test.read, and only where Outreach offers sensitive tests
   * (the screening read's `offers.sensitiveTests`). Tried once, never kept: with no signal the hospital EHR's page says to
   * use paper, and Health ID Outreach's own site keeps a save on the phone until sent (sensitiveQueue.ts).
   */
  outreachSensitiveTests: (facilityId: string, caseId: string, signal?: AbortSignal) =>
    client.get<{ sensitiveTests: OutreachSensitiveTests | null; offers?: { sensitiveTests?: string[] } }>(`/api/v1/outreach/registration-cases/${encodeURIComponent(caseId)}/sensitive-tests`,
      { headers: facilityHeaders(facilityId), signal, dedupe: false, retry: NO_RETRY, timeoutMs: OUTREACH_SCREENING_READ_TIMEOUT_MS }),
  /**
   * Saves the tests this save records or changes, each once (a stored test left out stays as it is: a result is never
   * deleted, only changed or made not_done): 201 the first time (no If-Match; 409 OUTREACH_SENSITIVE_TESTS_EXIST when
   * someone saved first), 200 after, against the set's version read (412 VERSION_CONFLICT when it changed since). The
   * caller holds the Idempotency-Key, one per save attempt and the same on a retry of that attempt. A result for a test
   * switched off at the facility is refused (OUTREACH_SENSITIVE_TEST_OFF).
   */
  saveOutreachSensitiveTests: (facilityId: string, caseId: string, tests: readonly OutreachSensitiveTestInput[],
    write: { idempotencyKey: string; version?: number | null }) =>
    client.request<{ sensitiveTests: OutreachSensitiveTests }>({ method: 'PUT',
      path: `/api/v1/outreach/registration-cases/${encodeURIComponent(caseId)}/sensitive-tests`, body: { tests },
      headers: { ...facilityHeaders(facilityId), 'Idempotency-Key': write.idempotencyKey,
        ...(write.version !== undefined && write.version !== null ? { 'If-Match': `"${write.version}"` } : {}) } }),
  /**
   * "Follow-up needed" (hid-system#447): the people whose sensitive result still has its follow-up to be recorded, longest
   * waiting first, a page at a time, or one campaign's. Read with outreach.sensitive-test.read, only when a person opens the
   * list or asks for it again, and tried once: trying again after a 503 is left to them. An Outreach before it answers 404.
   */
  outreachFollowUps: async (facilityId: string, query: { campaignId?: string; limit?: number; before?: string } = {}, signal?: AbortSignal): Promise<OutreachFollowUpPage> => {
    const page = await client.get<OutreachFollowUpPage>('/api/v1/outreach/sensitive-follow-ups', {
      headers: facilityHeaders(facilityId), query: { campaignId: query.campaignId, limit: query.limit, before: query.before }, signal, dedupe: false,
      retry: NO_RETRY, timeoutMs: OUTREACH_FOLLOW_UPS_TIMEOUT_MS })
    if (!Array.isArray(page?.items) || page.items.some(item => !item || typeof item.caseId !== 'string')) {
      throw new Error('The follow-up list answered in a shape this page does not read.')
    }
    return page
  },

  /**
   * Assisted Health ID (outreach-api 0119, proposed; each way ships on its own): a code sent to the email the person gives
   * (or by text message, not available yet), then confirmed; or, with no email or phone, an unverified Health ID with a
   * claim code. Never sent again by itself: the caller holds the key, a new one for each code sent, each confirmation and
   * each unverified Health ID, and the same on a retry of that attempt.
   */
  startOutreachHealthId: (facilityId: string, caseId: string, body: { channel: 'email'; email: string } | { channel: 'sms' }, idempotencyKey: string) =>
    client.post<OutreachHealthIdStart>(`/api/v1/outreach/registration-cases/${encodeURIComponent(caseId)}/health-id/start`, body,
      { headers: { ...facilityHeaders(facilityId), 'Idempotency-Key': idempotencyKey }, retry: NO_RETRY, timeoutMs: OUTREACH_HEALTH_ID_TIMEOUT_MS }),
  confirmOutreachHealthId: (facilityId: string, caseId: string, code: string, idempotencyKey: string) =>
    client.post<OutreachHealthIdCreated>(`/api/v1/outreach/registration-cases/${encodeURIComponent(caseId)}/health-id/confirm`, { code },
      { headers: { ...facilityHeaders(facilityId), 'Idempotency-Key': idempotencyKey }, retry: NO_RETRY, timeoutMs: OUTREACH_HEALTH_ID_TIMEOUT_MS }),
  createUnverifiedOutreachHealthId: (facilityId: string, caseId: string, idempotencyKey: string) =>
    client.post<OutreachUnverifiedHealthId>(`/api/v1/outreach/registration-cases/${encodeURIComponent(caseId)}/health-id/create-unverified`, {},
      // Its claim code is answered this once only, so the website waits longer than outreach-api does (about 35 s).
      { headers: { ...facilityHeaders(facilityId), 'Idempotency-Key': idempotencyKey }, retry: NO_RETRY, timeoutMs: OUTREACH_UNVERIFIED_HEALTH_ID_TIMEOUT_MS }),

  /*
   * An outreach group's team (open sign-up, identity-api): the organiser invites helpers by email, each as an outreach
   * volunteer. Identity answers only the organiser at the group (403
   * OUTREACH_ORGANISER_REQUIRED otherwise); an Identity without the routes answers 404.
   */
  outreachInvitations: (facilityId: string) =>
    client.get<{ members?: OutreachTeamMember[]; invitations: OutreachInvitation[] }>('/api/v1/identity/outreach-invitations', { headers: facilityHeaders(facilityId) }),
  /**
   * Never sent again by itself (NO_RETRY). Identity does not replay an invitation: the same person sent again while one
   * waits (say, after a lost answer) is refused with 409 OUTREACH_INVITATION_ALREADY_SENT and no second email goes.
   * Identity ignores the Idempotency-Key header this sends on this route.
   */
  createOutreachInvitation: (facilityId: string, input: { name: string; email: string }, idempotencyKey: string) =>
    client.post<OutreachInvitationCreated>('/api/v1/identity/outreach-invitations', input,
      { headers: { ...facilityHeaders(facilityId), 'Idempotency-Key': idempotencyKey }, retry: NO_RETRY }),
  /**
   * Ends a helper's access to the group (owner, 29 December 2026): the organiser only, with no password, as inviting
   * needs none and the person can be invited again. An Identity without the route answers 404 with no code of its own.
   */
  removeOutreachTeamMember: (facilityId: string, membershipId: string) =>
    client.post<OutreachTeamMemberRemoved>(`/api/v1/identity/outreach-team/${encodeURIComponent(membershipId)}/remove`, {},
      { headers: facilityHeaders(facilityId), retry: NO_RETRY }),

  /**
   * Cancels an invitation nobody has accepted yet: its link stops working. Sent once (NO_RETRY). 404
   * OUTREACH_INVITATION_NOT_FOUND when it isn't waiting any more (accepted, cancelled or expired).
   */
  cancelOutreachInvitation: (facilityId: string, invitationId: string) =>
    client.post<{ revoked: true; invitationId: string }>(`/api/v1/identity/outreach-invitations/${encodeURIComponent(invitationId)}/revoke`, {},
      { headers: facilityHeaders(facilityId), retry: NO_RETRY }),

  /**
   * "Start an outreach group" (owner decision 5 of 11 November 2026): the signed-in account starts its own outreach group
   * with the same login and becomes its organiser, keeping every role it has at a hospital. No facility: the account
   * does not belong to the new group yet. Whether it is open: `{ open, termsVersion }`, never an error.
   */
  outreachGroupAvailability: () =>
    client.get<OutreachOrganiserAvailability>('/api/v1/identity/outreach-organisers/for-my-account/availability', { retry: NO_RETRY, timeoutMs: 10_000 }),
  startOutreachGroup: (input: OutreachGroupDetails & { termsVersion: string; acceptTerms: true }) =>
    client.post<OutreachGroupStarted>('/api/v1/identity/outreach-organisers/for-my-account', input, { retry: NO_RETRY }),
  /**
   * The browser's signed-in account accepts an outreach invitation with its link (the email carries no code). The page is
   * outside the workspace, where a protected request would wait for a session nobody opens: so this one doesn't
   * (`auth: 'none'`; the cookies and the CSRF header go with it as ever), and an expired one is restored here, once. A 401
   * says that the session has ended, and the refused refresh has then cleared its cookies.
   */
  acceptOutreachInvitationSignedIn: (proof: { invitationId: string; token: string }) => withRestoredSession(() =>
    client.post<OutreachInvitationAccepted>('/api/v1/identity/outreach-invitations/signed-in/accept', proof, { auth: 'none', retry: NO_RETRY })),
}

/** The EHR path of an order's routes. */
function orderRoutesPath(patientId: string, encounterId: string, kind: OrderRouteKind, orderId: string) {
  return `${encounterPath(patientId, encounterId)}/${kind === 'lab_request' ? 'lab-requests' : 'prescriptions'}/${encodeURIComponent(orderId)}/order-routes`
}

/** The service that receives a kind of order: Lab for lab requests, Pharmacy for prescriptions. */
export type ReceivingService = 'lab' | 'pharmacy'

/**
 * Orders between facilities (Novu, P4c). Every call is direct care at the working facility (X-Purpose-Of-Use:
 * direct-care); EHR refuses any other purpose. hid-system main, and a Novu before P4c, answer each route 404, which
 * the pages read as "not available yet". Writes are sent once; each caller keeps its own Idempotency-Key for a retry.
 */
export const orderRoutesApi = {
  /** The directory (60 searches an hour per member): never retried, so a failure costs one search at most. */
  destinations: (facilityId: string, kind: 'laboratory' | 'pharmacy', query: string, signal?: AbortSignal) =>
    client.get<{ items: OrderDestination[] }>('/api/v1/identity/order-destinations', {
      query: { kind, query }, headers: facilityHeaders(facilityId, 'direct-care'), retry: NO_RETRY, dedupe: false,
      ...(signal ? { signal } : {}) }),
  /** The current attestation text of a kind, read afresh each time the send form opens (each read is audited). */
  attestation: (facilityId: string, kind: OrderRouteKind) =>
    client.get<OrderRouteAttestation>('/api/v1/ehr/order-route-attestation',
      { query: { kind }, headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false }),
  // A draft prescription sent after an allergy warning (0124) also carries allergyAcknowledgement; a lab request never does.
  send: (facilityId: string, patientId: string, encounterId: string, kind: OrderRouteKind, orderId: string,
    input: { expectedRowVersion: number; receivingFacilityId: string; attestationTextVersion: string; allergyAcknowledgement?: AllergyAcknowledgement }, idempotencyKey: string) =>
    client.post<OrderRouteSent>(orderRoutesPath(patientId, encounterId, kind, orderId),
      { expectedRowVersion: input.expectedRowVersion, receivingFacilityId: input.receivingFacilityId, patientAgreed: true,
        attestationTextVersion: input.attestationTextVersion,
        ...(kind === 'prescription' && input.allergyAcknowledgement
          ? { allergyAcknowledgement: { reason: input.allergyAcknowledgement.reason, warningToken: input.allergyAcknowledgement.warningToken } } : {}) },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /** An order's routes, newest first, with the attestation and what came back. Audited: read only when asked. */
  routes: (facilityId: string, patientId: string, encounterId: string, kind: OrderRouteKind, orderId: string) =>
    client.get<{ items: OrderRouteView[] }>(orderRoutesPath(patientId, encounterId, kind, orderId),
      { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false }),
  withdraw: (facilityId: string, patientId: string, encounterId: string, kind: OrderRouteKind, orderId: string,
    route: Pick<OrderRouteSummary, 'id' | 'version'>, reason: OrderRouteWithdrawReason) =>
    client.post<{ route: OrderRouteSummary }>(
      `${orderRoutesPath(patientId, encounterId, kind, orderId)}/${encodeURIComponent(route.id)}/withdraw`,
      { expectedVersion: route.version, reason }, { headers: facilityHeaders(facilityId, 'direct-care') }),
  /**
   * Orders other facilities sent here, waiting to be accepted; a Health ID finds one patient's. The Health ID goes in
   * the body of `POST …/order-routes/search` (P4c review), never in an address, which gateway access logs keep with the
   * request line; the list's GET is read without it. Every read is audited, so callers still send a Health ID only when
   * the person asks (IncomingOrders: Find or Refresh, never the timer or focus).
   */
  incoming: (facilityId: string, service: ReceivingService, healthId?: string) => healthId
    ? client.post<IncomingOrderRoutes>(`/api/v1/${service}/order-routes/search`, { view: 'incoming', healthId },
      { headers: facilityHeaders(facilityId, 'direct-care') })
    : client.get<IncomingOrderRoutes>(`/api/v1/${service}/order-routes`, {
      query: { view: 'incoming' }, headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false }),
  /**
   * Accepts an order with the patient's identifier. `reference`, sent only when given, is the order's 8-character
   * reference the patient reads in their app: with a date of birth it names the order, so a wrong date counts towards
   * this order's five tries; another order's reference is refused (409 ORDER_ROUTE_REFERENCE_MISMATCH) and counts nothing.
   */
  accept: (facilityId: string, service: ReceivingService, route: { id: string; version: number },
    patientIdentifier: { kind: 'health_id' | 'date_of_birth'; value: string }, reason: string | undefined, idempotencyKey: string,
    reference?: string) =>
    client.post<OrderRouteAccepted>(`/api/v1/${service}/order-routes/${encodeURIComponent(route.id)}/accept`,
      { expectedVersion: route.version, patientIdentifier, ...(service === 'pharmacy' ? { reason } : {}),
        ...(reference ? { reference } : {}) },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  decline: (facilityId: string, service: ReceivingService, route: { id: string; version: number }, reason: OrderRouteDeclineReason) =>
    client.post<{ route: { id: string; version: number; effectiveState: string } }>(
      `/api/v1/${service}/order-routes/${encodeURIComponent(route.id)}/decline`,
      { expectedVersion: route.version, reason }, { headers: facilityHeaders(facilityId, 'direct-care') }),
  /**
   * One route as this facility reads it (C8), read again when the wrong-patient report answered 412 (something was
   * returned or changed since its version was read). Audited, so read only then.
   */
  get: (facilityId: string, service: ReceivingService, routeId: string) =>
    client.get<ReceivedOrderRoute>(`/api/v1/${service}/order-routes/${encodeURIComponent(routeId)}`,
      { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false }),
  /**
   * The receiving laboratory or pharmacy reports that it accepted the order for someone who was not its patient (item 3,
   * C25): the order ends at once, and every result or dispensing it sent back is withdrawn, in one step. The caller keeps
   * one Idempotency-Key per report (the same report sent again after no answer is a replay); the note, trimmed, is for
   * Health ID support only. A backend without the route answers 404 (the caller says it is not available yet).
   */
  reportWrongPatient: (facilityId: string, service: ReceivingService, route: { id: string; version: number },
    input: { reason: OrderRouteWrongPatientReason; note: string }, idempotencyKey: string) =>
    client.post<OrderRouteWrongPatientEnded>(`/api/v1/${service}/order-routes/${encodeURIComponent(route.id)}/wrong-patient`,
      { expectedVersion: route.version, reason: input.reason, note: input.note },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /**
   * The receiving laboratory or pharmacy ends an order it accepted and can't complete (D18, C31), with one reason of its
   * kind's list and the statement that the person it accepted the order for was the order's patient
   * (`confirmedPatient: true`); a laboratory also says, when it has, that it phoned the ordering facility about a
   * possibly critical value (`criticalValueTold: true`, sent only then; a pharmacy never sends it, its service refuses
   * it). The caller keeps one Idempotency-Key per identical request (the same request sent again after no answer is a
   * replay). A backend without the route answers 404 (the caller says it is not available yet).
   */
  cannotComplete: (facilityId: string, service: ReceivingService, route: { id: string; version: number },
    input: { reason: OrderRouteCannotCompleteReason; confirmedPatient: true; criticalValueTold?: boolean }, idempotencyKey: string) =>
    client.post<OrderRouteNotCompleted>(`/api/v1/${service}/order-routes/${encodeURIComponent(route.id)}/cannot-complete`,
      { expectedVersion: route.version, reason: input.reason, confirmedPatient: true,
        ...(service === 'lab' && input.criticalValueTold === true ? { criticalValueTold: true } : {}) },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /**
   * Finds an order this facility accepted by its exact 8-character reference (D17, C30), to withdraw what it recorded on
   * it after it has ended. A POST, so the reference (also an acceptance factor) stays out of request lines that gateways
   * log. Audited: read only when asked. `{ items: [] }` when none was accepted here; a backend without the route answers
   * 404 (the caller says it is not available yet).
   */
  findCorrectable: (facilityId: string, service: ReceivingService, reference: string) =>
    client.post<CorrectableOrderRoutes>(`/api/v1/${service}/order-routes/correctable`, { reference },
      { headers: facilityHeaders(facilityId, 'direct-care') }),
  /**
   * The receiving laboratory or pharmacy withdraws what it recorded on an order it accepted for someone who was not its
   * patient, after the order has ended (D17, C29): every result it recorded is marked entered in error, or the dispensing
   * reversed, in one step. The caller keeps one Idempotency-Key per request (the same request sent again after no answer
   * is a replay); the note, trimmed, is for Health ID support only.
   */
  correctWrongPatient: (facilityId: string, service: ReceivingService, route: { id: string; version: number },
    input: { reason: OrderRouteWrongPatientReason; discoveredBy: OrderRouteDiscoveredBy; discoveredOn: string; note: string },
    idempotencyKey: string) =>
    client.post<OrderRouteWrongPatientCorrected>(
      `/api/v1/${service}/order-routes/${encodeURIComponent(route.id)}/wrong-patient-correction`,
      { expectedVersion: route.version, reason: input.reason, discoveredBy: input.discoveredBy, discoveredOn: input.discoveredOn,
        note: input.note },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /**
   * Orders sent from this facility that the receiver ended as accepted for the wrong person in the last 30 days (item 3,
   * D10, C28), for the Overview: read once when it opens, by a member holding ehr.order-route.send. Audited. A backend
   * without the route answers 404, and the Overview then shows nothing.
   */
  sentWrongPatient: (facilityId: string) =>
    client.get<SentWrongPatientOrderRoutes>('/api/v1/ehr/order-routes/wrong-patient',
      { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false }),
}

/**
 * The waiting list (hid-system 0135, EHR-C7, INTERFACE_CONTRACT.md): this facility's patients checked in today and
 * where each is. Front desk, nurses, clinicians and doctors (ehr.encounter.read and ehr.encounter.write); direct care
 * only. No Health ID in any address, query, body or answer: a patient is checked in by a search card's `matchRef`, or by
 * the id of a patient already this facility's own, in the body.
 */
export const VISIT_QUEUE_STAGES = ['waiting', 'triage', 'ready', 'with_clinician', 'finished', 'left', 'cancelled'] as const
export type VisitQueueStage = (typeof VISIT_QUEUE_STAGES)[number]

export interface VisitQueueCard {
  entryId: string
  patientId: string
  fullName: string
  sex: string | null
  dateOfBirth: string | null
  healthIdLast4: string
  stage: VisitQueueStage
  triageLevel: number | null
  assignedMembershipId: string | null
  checkInBasis: 'search' | 'own-facility' | 'appointment'
  checkedInAt: string
  checkInDay: string
  stageChangedAt: string
  closedAt: string | null
  rowVersion: number
  chartBlocked: boolean
  /** hid-system 0145 (ID-7): an unknown patient's record ("Unknown patient U-0007" as fullName). Absent before 0145. */
  recordKind?: 'standard' | 'unknown'
  /** hid-system 0145 (ID-7): the date of birth is an estimate (an unknown patient's age). Absent before 0145. */
  dateOfBirthEstimated?: boolean
  /**
   * hid-system ED-1 (0168): the open or decided emergency department record of the row, or null (also null on a database
   * without 0168, and always null while ED_BOARD_ENABLED is off: the row is then an ordinary waiting-list row, and a
   * change to it also closes its ED record). Absent before ED-1. The row then shows "Emergency department" and links to
   * the board.
   */
  edAttendanceId?: string | null
}

export interface VisitQueueList { items: VisitQueueCard[]; hasMore: boolean; limit: number }
export interface VisitQueueCheckIn { outcome: 'checked_in' | 'already_on_list'; entry: VisitQueueCard }
export type VisitQueueCheckInBy = { matchRef: string } | { patientId: string }
/** At least one change; null clears the triage level or the person who will see the patient. */
export interface VisitQueueChange {
  stage?: VisitQueueStage
  triageLevel?: number | null
  assignedMembershipId?: string | null
}

export const visitQueueApi = {
  list: (facilityId: string, includeClosedToday = false) =>
    client.get<VisitQueueList>('/api/v1/ehr/visit-queue',
      { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false,
        ...(includeClosedToday ? { query: { includeClosedToday: true } } : {}) }),
  checkIn: (facilityId: string, patient: VisitQueueCheckInBy) =>
    client.post<VisitQueueCheckIn>('/api/v1/ehr/visit-queue/check-in',
      'matchRef' in patient ? { matchRef: patient.matchRef } : { patientId: patient.patientId },
      { headers: facilityHeaders(facilityId, 'direct-care') }),
  update: (facilityId: string, entry: Pick<VisitQueueCard, 'entryId' | 'rowVersion'>, change: VisitQueueChange) =>
    client.request<VisitQueueCard>({ method: 'PATCH', path: `/api/v1/ehr/visit-queue/${encodeURIComponent(entry.entryId)}`,
      body: { expectedRowVersion: entry.rowVersion, ...change }, headers: facilityHeaders(facilityId, 'direct-care') }),
}

/**
 * The emergency department board (hid-system ED-1, migrations 0168 and 0169, Release D; INTERFACE_CONTRACT.md "ED-1"),
 * built on claude/sprint-emergency-backend and not live: an ehr-api before it answers 404, and while the service flag
 * ED_BOARD_ENABLED is off every route answers 503 ED_BOARD_NOT_AVAILABLE. An emergency department patient is a row of the
 * waiting list plus an ED record, so the stage, triage level and who sees the patient are the waiting list's own fields
 * (0135). Direct care at the X-Facility-ID facility; an arrival from an emergency search's matchRef sends emergency. No
 * Health ID or NIN in any path, query, body or answer: patients by UUID, ED records by UUID, new arrivals by a search
 * card's matchRef. Every write sends an Idempotency-Key the caller keeps per request body.
 */
export const ED_ARRIVAL_MODES = ['walk_in', 'ambulance', 'brought_by_public', 'police', 'referred', 'other'] as const
export type EdArrivalMode = (typeof ED_ARRIVAL_MODES)[number]
export const ED_OUTCOMES = ['discharged', 'admit_requested', 'referred_out', 'sent_to_outpatients', 'left_before_seen',
  'left_against_advice', 'died'] as const
export type EdOutcome = (typeof ED_OUTCOMES)[number]
export type EdColumn = 'waiting' | 'being_seen' | 'disposition' | 'closed'
export type EdStatus = 'open' | 'decided' | 'closed'
export type EdOpenStage = 'waiting' | 'triage' | 'ready' | 'with_clinician'

export interface EdDisposition {
  outcome: EdOutcome
  decidedAt: string
  decidedByMembershipId: string | null
  admitToDepartmentCode: string | null
  admittingMembershipId: string | null
  referredToFacilityName: string | null
}

/** One patient on the board (route 2's card, every answer's `attendance`). */
export interface EdCard {
  attendanceId: string
  entryId: string
  patientId: string
  /** "Unknown patient U-0007" for an unknown record (0145); the real name once it is identified. */
  fullName: string
  recordKind: 'standard' | 'unknown'
  unknownLabel: string | null
  sex: string | null
  dateOfBirth: string | null
  dateOfBirthEstimated: boolean
  healthIdLast4: string | null
  chartBlocked: boolean
  arrivalBasis: 'search' | 'own-facility' | 'emergency'
  arrivalMode: EdArrivalMode
  arrivedAt: string
  minutesInDepartment: number
  column: EdColumn
  stage: VisitQueueStage
  triageLevel: number | null
  triagedAt: string | null
  triagedByMembershipId: string | null
  /** Null with complaintHidden for a member without ehr.ed.triage (the front desk). */
  presentingComplaint: string | null
  complaintHidden: boolean
  assignedMembershipId: string | null
  encounterId: string | null
  status: EdStatus
  disposition: EdDisposition | null
  leftAt: string | null
  rowVersion: number
}

export interface EdBoard {
  items: EdCard[]
  counts: { waiting: number; beingSeen: number; disposition: number }
  hasMore: boolean
  limit: number
}

export type EdHistoryKind = 'arrived' | 'moved_from_waiting_list' | 'triaged' | 'moved' | 'visit_linked' | 'disposition'
  | 'disposition_changed' | 'left' | 'cancelled' | 'closed_on_waiting_list'

export interface EdHistoryEvent {
  kind: EdHistoryKind
  at: string
  byMembershipId: string | null
  fromStage: VisitQueueStage | null
  toStage: VisitQueueStage | null
  triageLevel: number | null
  outcome: EdOutcome | null
  reason: string | null
  complaintChanged: boolean
}

export interface EdRecord { attendance: EdCard; history: EdHistoryEvent[] }
export interface EdWritten { attendance: EdCard; replayed: boolean }
export interface EdArrived extends EdWritten { outcome: 'arrived' | 'moved_from_waiting_list' | 'already_on_board' }

/** Route 1's body: exactly one patient (a search card's matchRef, or this facility's own patient's id). */
export interface EdArrivalInput {
  arrivalMode: EdArrivalMode
  arrivedAt?: string
  triageLevel?: number
  presentingComplaint?: string
}
export type EdArrivalPatient = { matchRef: string; emergency?: boolean } | { patientId: string }

export interface EdDispositionInput {
  outcome: EdOutcome
  admitToDepartmentCode?: string
  admittingMembershipId?: string
  referredToFacilityName?: string
  reason?: string
}

function attendancePath(attendanceId: string, action?: string) {
  return `/api/v1/ehr/ed-attendances/${encodeURIComponent(attendanceId)}${action ? `/${action}` : ''}`
}

export const edBoardApi = {
  /** Route 2: this facility's open and decided records (with the flag, also those that left the department today, Lagos day). */
  board: (facilityId: string, includeClosedToday = false) =>
    client.get<EdBoard>('/api/v1/ehr/ed-board', { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false,
      ...(includeClosedToday ? { query: { includeClosedToday: true } } : {}) }),
  /** Route 3: one record and its history (never the complaint's text in the history). */
  record: (facilityId: string, attendanceId: string) =>
    client.get<EdRecord>(attendancePath(attendanceId), { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false }),
  /**
   * Route 1: put a patient on the board. An emergency search's matchRef (Q-ED-3 A) is sent as emergency, every other
   * arrival as direct care. The triage fields are sent only when given.
   */
  arrive: (facilityId: string, patient: EdArrivalPatient, input: EdArrivalInput, idempotencyKey: string) =>
    client.post<EdArrived>('/api/v1/ehr/ed-attendances',
      { ...('matchRef' in patient ? { matchRef: patient.matchRef } : { patientId: patient.patientId }), ...input },
      { headers: { ...facilityHeaders(facilityId, 'matchRef' in patient && patient.emergency ? 'emergency' : 'direct-care'),
        ...keyHeaders(idempotencyKey) } }),
  /** Route 4: the triage level, and the complaint (null clears it; left out keeps it). */
  triage: (facilityId: string, card: Pick<EdCard, 'attendanceId' | 'rowVersion'>,
    input: { triageLevel: number; presentingComplaint?: string | null }, idempotencyKey: string) =>
    client.post<EdWritten>(attendancePath(card.attendanceId, 'triage'), { expectedRowVersion: card.rowVersion, ...input },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /** Route 5: the stage and who sees the patient ("Start care" sends with_clinician and the member's own membership). */
  move: (facilityId: string, card: Pick<EdCard, 'attendanceId' | 'rowVersion'>,
    input: { stage?: EdOpenStage; assignedMembershipId?: string | null }, idempotencyKey: string) =>
    client.post<EdWritten>(attendancePath(card.attendanceId, 'move'), { expectedRowVersion: card.rowVersion, ...input },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /** Route 6: link the patient's emergency visit (EHR-C1) to the record. Reads no clinical content. */
  linkVisit: (facilityId: string, card: Pick<EdCard, 'attendanceId' | 'rowVersion'>, encounterId: string, idempotencyKey: string) =>
    client.post<EdWritten>(attendancePath(card.attendanceId, 'visit'), { expectedRowVersion: card.rowVersion, encounterId },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /** Route 7: where the patient goes next; a change of decision carries a reason. */
  disposition: (facilityId: string, card: Pick<EdCard, 'attendanceId' | 'rowVersion'>, input: EdDispositionInput, idempotencyKey: string) =>
    client.post<EdWritten>(attendancePath(card.attendanceId, 'disposition'), { expectedRowVersion: card.rowVersion, ...input },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /** Route 8: "Left the department" ("Handed over to the ward" for an admission request). */
  leave: (facilityId: string, card: Pick<EdCard, 'attendanceId' | 'rowVersion'>, idempotencyKey: string) =>
    client.post<EdWritten>(attendancePath(card.attendanceId, 'leave'), { expectedRowVersion: card.rowVersion },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /** Route 9: an arrival made in error, with a reason. The record is kept. */
  cancel: (facilityId: string, card: Pick<EdCard, 'attendanceId' | 'rowVersion'>, reason: string, idempotencyKey: string) =>
    client.post<EdWritten>(attendancePath(card.attendanceId, 'cancel'), { expectedRowVersion: card.rowVersion, reason },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
  /**
   * EHR-C1's emergency visit for the patient open in the chart, reusing the open visit today (`reuseOpenVisit`), for
   * route 6. Only after the chart opened under the usual access; the board itself gives none.
   */
  emergencyVisit: (facilityId: string, patientId: string, startedAt: string, idempotencyKey: string) =>
    client.post<Encounter>(patientPath(patientId),
      { encounterType: 'emergency', status: 'in_progress', startedAt, chiefComplaint: 'Emergency department attendance', reuseOpenVisit: true },
      { headers: { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) } }),
}

/**
 * An unknown patient's record (hid-system ID-7, 0145): made at the desk for a person who cannot say who they are, then
 * put on the board by its patientId (this facility's own patient). `hid` is in this answer only, for the wristband.
 */
export const UNKNOWN_PATIENT_REASONS = ['unconscious', 'confused', 'unaccompanied_child', 'cannot_communicate', 'other'] as const
export type UnknownPatientReason = (typeof UNKNOWN_PATIENT_REASONS)[number]
export interface UnknownPatientInput {
  gender: 'female' | 'male' | 'intersex' | 'other' | 'unknown'
  estimatedAgeYears?: number
  unknownReason: UnknownPatientReason
  arrivalNote?: string
}
export interface UnknownPatientMade {
  patientId: string
  recordKind: 'unknown'
  label: string
  displayName: string
  sex: string | null
  dateOfBirth: string | null
  dateOfBirthEstimated: boolean
  hid: string
  replayed: boolean
}

export const unknownPatientApi = {
  create: (facilityId: string, input: UnknownPatientInput, idempotencyKey: string) =>
    client.post<UnknownPatientMade>('/api/v1/identity/unknown-patients', { ...input, purpose: 'healthcare-operations' },
      { headers: { ...facilityHeaders(facilityId, 'healthcare-operations'), ...keyHeaders(idempotencyKey) } }),
}

/**
 * "Ordered by me" (hid-system 0143, MY-1, INTERFACE_CONTRACT.md): the lab requests and prescriptions the signed-in
 * member created at the working facility, newest first, each with its own laboratory or pharmacy progress (ORD-3's
 * `ownProgress`) and, when it was read, its order route summary. Direct care only. No patient goes in the address or
 * the query, and no full Health ID comes back: a row's patient card has the last 4 characters only. An order whose
 * patient the member can no longer open is not listed; it is counted in `hiddenCount` (a lower bound when
 * `hiddenCountComplete` is false). A page can hold fewer rows than asked for, or none, while `nextCursor` is still set.
 */
export type MyOrderKind = 'lab_request' | 'prescription'
export type MyOrdersKindFilter = 'all' | 'lab' | 'prescription'

export interface MyOrderPatient {
  patientId: string
  fullName: string
  sex: string | null
  dateOfBirth: string | null
  healthIdLast4: string | null
}

export interface MyOrder {
  kind: MyOrderKind
  orderId: string
  encounterId: string
  patient: MyOrderPatient
  /** The stored test or medicine name. */
  display: string
  status: string
  priority: string | null
  createdAt: string
  updatedAt: string
  /** ORD-3's shape, read leniently by the page (ehr-blue/clinical/consult/orders/progress.ts). */
  ownProgress?: unknown
  /** The order route summary: null when there is none; left out when it could not be read. */
  orderRoute?: unknown
}

export interface MyOrdersPage {
  items: MyOrder[]
  hiddenCount: number
  hiddenCountComplete: boolean
  /** The day the list actually starts from (YYYY-MM-DD, Lagos), or '' when the answer did not say. */
  since: string
  nextCursor: string | null
}

export interface MyOrdersQuery {
  kind?: MyOrdersKindFilter
  /** true sends state=open: draft, active and on hold orders only. */
  openOnly?: boolean
  /** YYYY-MM-DD, a Lagos day, today or earlier and at most 2 years back. */
  since?: string
  limit?: number
  cursor?: string
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** One row as the page may use it, or null for a row without its ids. */
function readMyOrder(value: unknown): MyOrder | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const patient = item.patient && typeof item.patient === 'object' ? item.patient as Record<string, unknown> : null
  const orderId = stringOrNull(item.orderId)
  const encounterId = stringOrNull(item.encounterId)
  const patientId = stringOrNull(patient?.patientId)
  if (!orderId || !encounterId || !patient || !patientId) return null
  if (item.kind !== 'lab_request' && item.kind !== 'prescription') return null
  const healthIdLast4 = stringOrNull(patient.healthIdLast4)
  return {
    kind: item.kind,
    orderId,
    encounterId,
    patient: {
      patientId,
      fullName: typeof patient.fullName === 'string' ? patient.fullName : '',
      sex: stringOrNull(patient.sex),
      dateOfBirth: stringOrNull(patient.dateOfBirth),
      // Never more than its last 4 characters, whatever came back.
      healthIdLast4: healthIdLast4 ? healthIdLast4.slice(-4) : null,
    },
    display: typeof item.display === 'string' ? item.display : '',
    status: typeof item.status === 'string' ? item.status : '',
    priority: stringOrNull(item.priority),
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
    ...(Object.hasOwn(item, 'ownProgress') ? { ownProgress: item.ownProgress } : {}),
    ...(Object.hasOwn(item, 'orderRoute') ? { orderRoute: item.orderRoute } : {}),
  }
}

/** The answer read defensively: rows without their ids are dropped, and the hidden count is a whole number from 0. */
export function readMyOrdersPage(value: unknown): MyOrdersPage {
  const answer = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const items = Array.isArray(answer.items) ? answer.items.map(readMyOrder).filter((item): item is MyOrder => item !== null) : []
  const hidden = typeof answer.hiddenCount === 'number' && Number.isFinite(answer.hiddenCount) ? Math.max(0, Math.floor(answer.hiddenCount)) : 0
  return {
    items,
    hiddenCount: hidden,
    // Only an answer that says it is not complete is taken as a lower bound.
    hiddenCountComplete: answer.hiddenCountComplete !== false,
    since: typeof answer.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(answer.since) ? answer.since : '',
    nextCursor: stringOrNull(answer.nextCursor),
  }
}

export const myOrdersApi = {
  /** Read on opening the page and on the member's own action only: each read is audited per patient shown. */
  list: (facilityId: string, request: MyOrdersQuery = {}) => {
    const query: Record<string, string | number> = {}
    if (request.kind && request.kind !== 'all') query.kind = request.kind
    if (request.openOnly) query.state = 'open'
    if (request.since) query.since = request.since
    if (request.limit !== undefined) query.limit = request.limit
    if (request.cursor) query.cursor = request.cursor
    return client.get<unknown>('/api/v1/ehr/my-orders', {
      headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false, ...(Object.keys(query).length > 0 ? { query } : {}),
    }).then(readMyOrdersPage)
  },
}


/**
 * Appointments (hid-system APPT-1, migrations 0155 and 0156, backend release H; INTERFACE_CONTRACT.md "APPT-1"): this facility's
 * bookings, with check-in to the waiting list. Front desk, clinicians and doctors book and change them; nurses see them.
 * Direct care only, at the X-Facility-ID facility. Every write carries an Idempotency-Key, made once per form and reused
 * when the same form is sent again. No Health ID or NIN in any address, query, body or answer: a patient is booked by a
 * search card's `matchRef` or by the id of a patient already this facility's own, both in the body.
 *
 * An ehr-api before 0155 answers 404, and while the service flag APPOINTMENTS_ENABLED is off every route answers 503
 * APPOINTMENTS_NOT_AVAILABLE: the pages then say appointments are not available yet. So every read here is sent once
 * (NO_RETRY): the client's read retry counts a 503 as worth trying again, which with the flag off would send each read
 * three times and log each one as an error in ehr-api. A read that fails for another reason offers Refresh or Try again.
 */
export const APPOINTMENT_STATUSES = ['booked', 'checked_in', 'cancelled', 'no_show'] as const
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number]
export const APPOINTMENT_VISIT_TYPES = ['new_visit', 'follow_up', 'results_review', 'antenatal', 'procedure', 'other'] as const
export type AppointmentVisitType = (typeof APPOINTMENT_VISIT_TYPES)[number]

/** The staff card (every staff answer). Never a whole Health ID: its last 4 characters only. */
export interface AppointmentCard {
  appointmentId: string
  patientId: string
  fullName: string
  sex: string | null
  dateOfBirth: string | null
  healthIdLast4: string
  chartBlocked: boolean
  departmentCode: string
  clinicId: string | null
  clinicName: string | null
  clinicianMembershipId: string | null
  startsAt: string
  endsAt: string
  lengthMinutes: number
  /** The Lagos calendar day of startsAt (YYYY-MM-DD). */
  appointmentDay: string
  visitType: AppointmentVisitType
  reason: string | null
  status: AppointmentStatus
  bookingBasis: 'search' | 'own-facility'
  visitQueueEntryId: string | null
  bookedAt: string
  bookedByMembershipId: string
  statusChangedAt: string
  reminderSentAt: string | null
  rowVersion: number
}

export type AppointmentHistoryKind = 'booked' | 'rescheduled' | 'cancelled' | 'no_show' | 'no_show_undone' | 'checked_in'
export interface AppointmentHistoryEntry {
  kind: AppointmentHistoryKind
  at: string
  byMembershipId: string | null
  fromStartsAt: string | null
  toStartsAt: string | null
  fromClinicianMembershipId: string | null
  toClinicianMembershipId: string | null
  reason: string | null
}

export interface AppointmentClinic {
  clinicId: string
  name: string
  departmentCode: string
  defaultLengthMinutes: number | null
  active: boolean
  rowVersion: number
}

export interface AppointmentList { items: AppointmentCard[]; nextCursor: string | null }
export interface AppointmentRead { appointment: AppointmentCard; history: AppointmentHistoryEntry[] }
export interface AppointmentSaved { appointment: AppointmentCard; replayed: boolean }
export interface AppointmentCheckIn { outcome: 'checked_in' | 'already_on_list'; appointment: AppointmentCard; entry: VisitQueueCard; replayed: boolean }
export interface AppointmentSettings { defaultLengthMinutes: number; rowVersion: number }
export interface AppointmentCallListItem {
  appointmentId: string
  startsAt: string
  clinicName: string | null
  clinicianMembershipId: string | null
  fullName: string
  healthIdLast4: string
  /** E.164, the phone this facility recorded for the patient; null when it recorded none. */
  phone: string | null
  /** Only the phone this facility recorded (Q-APPT-7 A): 'facility_contact', or null with no phone. */
  phoneSource: 'facility_contact' | null
}

export interface AppointmentListQuery {
  day: string
  clinicId?: string
  clinicianMembershipId?: string
  statuses?: readonly AppointmentStatus[]
  cursor?: string
  limit?: number
  /** Cancels the read: a newer one (another day, clinic or status) takes its place. */
  signal?: AbortSignal
}

/** A booking: exactly one of matchRef (a search card, 10 minutes) or patientId (this facility's own patient). */
export type AppointmentPatient = { matchRef: string } | { patientId: string }
export interface AppointmentBooking {
  departmentCode: string
  clinicId?: string
  clinicianMembershipId?: string
  /** ISO UTC, on a 5-minute step. */
  startsAt: string
  lengthMinutes?: number
  visitType: AppointmentVisitType
  reason?: string
}
export interface AppointmentReschedule {
  startsAt: string
  lengthMinutes?: number
  /** null removes the clinician; left out keeps them. */
  clinicianMembershipId?: string | null
  reason: string
}
export interface AppointmentClinicChange { name?: string; defaultLengthMinutes?: number | null; active?: boolean }

const appointmentPath = (appointmentId: string, action?: string) =>
  `/api/v1/ehr/appointments/${encodeURIComponent(appointmentId)}${action ? `/${action}` : ''}`

function directCareWrite(facilityId: string, idempotencyKey: string) {
  return { ...facilityHeaders(facilityId, 'direct-care'), ...keyHeaders(idempotencyKey) }
}

export const appointmentsApi = {
  list: (facilityId: string, query: AppointmentListQuery) =>
    client.get<AppointmentList>('/api/v1/ehr/appointments', {
      headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false, retry: NO_RETRY, ...(query.signal ? { signal: query.signal } : {}),
      query: {
        day: query.day,
        ...(query.clinicId ? { clinicId: query.clinicId } : {}),
        ...(query.clinicianMembershipId ? { clinicianMembershipId: query.clinicianMembershipId } : {}),
        ...(query.statuses && query.statuses.length > 0 ? { status: query.statuses.join(',') } : {}),
        ...(query.cursor ? { cursor: query.cursor } : {}),
        ...(query.limit ? { limit: query.limit } : {}),
      },
    }),
  /** `signal` cancels the read: a newer one (Refresh, or the read after a change) takes its place. */
  read: (facilityId: string, appointmentId: string, signal?: AbortSignal) =>
    client.get<AppointmentRead>(appointmentPath(appointmentId), {
      headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false, retry: NO_RETRY, ...(signal ? { signal } : {}) }),
  forPatient: (facilityId: string, patientId: string) =>
    client.get<{ items: AppointmentCard[] }>(`/api/v1/ehr/patients/${encodeURIComponent(patientId)}/appointments`,
      { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false, retry: NO_RETRY }),
  book: (facilityId: string, patient: AppointmentPatient, booking: AppointmentBooking, idempotencyKey: string) =>
    client.post<AppointmentSaved>('/api/v1/ehr/appointments',
      { ...('matchRef' in patient ? { matchRef: patient.matchRef } : { patientId: patient.patientId }), ...booking },
      { headers: directCareWrite(facilityId, idempotencyKey) }),
  reschedule: (facilityId: string, card: Pick<AppointmentCard, 'appointmentId' | 'rowVersion'>, change: AppointmentReschedule, idempotencyKey: string) =>
    client.post<AppointmentSaved>(appointmentPath(card.appointmentId, 'reschedule'), { expectedRowVersion: card.rowVersion, ...change },
      { headers: directCareWrite(facilityId, idempotencyKey) }),
  cancel: (facilityId: string, card: Pick<AppointmentCard, 'appointmentId' | 'rowVersion'>, reason: string, idempotencyKey: string) =>
    client.post<AppointmentSaved>(appointmentPath(card.appointmentId, 'cancel'), { expectedRowVersion: card.rowVersion, reason },
      { headers: directCareWrite(facilityId, idempotencyKey) }),
  noShow: (facilityId: string, card: Pick<AppointmentCard, 'appointmentId' | 'rowVersion'>, idempotencyKey: string) =>
    client.post<AppointmentSaved>(appointmentPath(card.appointmentId, 'no-show'), { expectedRowVersion: card.rowVersion },
      { headers: directCareWrite(facilityId, idempotencyKey) }),
  /** Q-APPT-6 A: the appointment is the basis on its own day; `matchRef` (a fresh search) when the server asks for one. */
  checkIn: (facilityId: string, card: Pick<AppointmentCard, 'appointmentId' | 'rowVersion'>, idempotencyKey: string, matchRef?: string) =>
    client.post<AppointmentCheckIn>(appointmentPath(card.appointmentId, 'check-in'),
      { expectedRowVersion: card.rowVersion, identityConfirmed: true, ...(matchRef ? { matchRef } : {}) },
      { headers: directCareWrite(facilityId, idempotencyKey) }),
  bookableStaff: (facilityId: string) =>
    client.get<{ items: Array<{ membershipId: string }> }>('/api/v1/ehr/appointments/bookable-staff',
      { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false, retry: NO_RETRY }),
  clinics: (facilityId: string, includeInactive = false, signal?: AbortSignal) =>
    client.get<{ items: AppointmentClinic[] }>('/api/v1/ehr/appointment-clinics',
      { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false, retry: NO_RETRY, ...(signal ? { signal } : {}),
        ...(includeInactive ? { query: { includeInactive: true } } : {}) }),
  createClinic: (facilityId: string, clinic: { name: string; departmentCode: string; defaultLengthMinutes?: number }, idempotencyKey: string) =>
    client.post<{ clinic: AppointmentClinic; replayed: boolean }>('/api/v1/ehr/appointment-clinics', clinic,
      { headers: directCareWrite(facilityId, idempotencyKey) }),
  updateClinic: (facilityId: string, clinic: Pick<AppointmentClinic, 'clinicId' | 'rowVersion'>, change: AppointmentClinicChange, idempotencyKey: string) =>
    client.request<{ clinic: AppointmentClinic; replayed: boolean }>({ method: 'PATCH',
      path: `/api/v1/ehr/appointment-clinics/${encodeURIComponent(clinic.clinicId)}`,
      body: { expectedRowVersion: clinic.rowVersion, ...change }, headers: directCareWrite(facilityId, idempotencyKey) }),
  settings: (facilityId: string) =>
    client.get<AppointmentSettings>('/api/v1/ehr/appointment-settings',
      { headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false, retry: NO_RETRY }),
  saveSettings: (facilityId: string, current: Pick<AppointmentSettings, 'rowVersion'>, defaultLengthMinutes: number, idempotencyKey: string) =>
    client.request<AppointmentSettings & { replayed?: boolean }>({ method: 'PATCH', path: '/api/v1/ehr/appointment-settings',
      body: { expectedRowVersion: current.rowVersion, defaultLengthMinutes }, headers: directCareWrite(facilityId, idempotencyKey) }),
  /** The printable call list (identity-api, which holds the contact key): booked appointments that day, with the phone. */
  callList: (facilityId: string, query: { day: string; clinicId?: string; clinicianMembershipId?: string; signal?: AbortSignal }) =>
    client.get<{ items: AppointmentCallListItem[] }>('/api/v1/identity/appointment-call-list', {
      headers: facilityHeaders(facilityId, 'direct-care'), dedupe: false, retry: NO_RETRY, ...(query.signal ? { signal: query.signal } : {}),
      query: { day: query.day, ...(query.clinicId ? { clinicId: query.clinicId } : {}),
        ...(query.clinicianMembershipId ? { clinicianMembershipId: query.clinicianMembershipId } : {}) },
    }),
}

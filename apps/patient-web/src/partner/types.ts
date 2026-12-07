/**
 * The Partner Hub's answers as partner-web reads them (hid-system EARN-1, docs/PARTNER_HUB_CONTRACT.md sections 8 and
 * 9). Money is integer kobo, days are Lagos `YYYY-MM-DD`, instants ISO 8601 UTC. No patient data: a lead is a facility
 * a partner registered, never a patient.
 */

export type Kobo = number
export type Day = string
export type Instant = string

export interface Rate { commissionType: 'percentage' | 'fixed'; commissionValue: number }
export type InvitationStatus = 'pending' | 'accepted' | 'cancelled' | 'expired' | 'locked' | 'none'
export type OnboardingStatus = 'new' | 'contacted' | 'in_progress' | 'onboarded' | 'not_interested'
export type PaymentStatus = 'unpaid' | 'partially_paid' | 'paid'
export type MemberType = 'master' | 'field'

export interface PartnerEvent {
  id: string; createdAt: Instant; action: string; entityType: string; entityId: string | null
  actorKind: 'platform' | 'partner' | 'system'; actorLabel: string; scopeKind: 'team' | 'finance'
  details: Record<string, string | number | boolean | null>
}

export interface MemberRow {
  id: string; fullName: string; email: string; phone: string; memberType: MemberType; parentMemberId: string | null
  status: 'active' | 'inactive'; state: string; city: string; joinedOn: Day; facilities: number; onboarded: number
  earnedKobo: Kobo; invitationStatus: InvitationStatus; agreementAccepted: boolean; rowVersion: number
}
export interface MemberDetail extends MemberRow {
  address: string
  finance: { earnedKobo: Kobo; paidKobo: Kobo; outstandingKobo: Kobo } | null
}

export interface LeadRow {
  id: string; name: string; categoryId: string; categoryName: string; contactPerson: string; contactEmail: string | null
  contactPhone: string; state: string; city: string; address: string; memberId: string; memberName: string
  onboardingStatus: OnboardingStatus; registeredOn: Day; notes: string; serviceIds: string[]; linkedToCustomer: boolean
  rowVersion: number; createdAt: Instant; updatedAt: Instant
}

/**
 * A facility's name where it can belong to another network now. After a field agent moves to another master, the old
 * master's network keeps the totals of what it earned on the agent's facilities, but not the facility's name (the
 * owner's and coordinator's E4 decision, #258 comment 7480712086, 7 Dec: data minimisation). The contract does not
 * name the field yet (hid-system feature/earn1-e4-contract and -e5-contract still send the name): this side reads a
 * null, missing or blank name as such a moved facility and shows it as moved, never as a blank. The admin console
 * always gets the name.
 */
export type LeadNameOrMoved = string | null

export interface EarningRow {
  commissionId: string; transactionId: string; transactionDate: Day; leadId: string; leadName: LeadNameOrMoved; serviceId: string
  serviceName: string; earningKind: 'direct' | 'override'; rate: Rate; originalKobo: Kobo; adjustmentsKobo: Kobo
  earnedKobo: Kobo; allocatedKobo: Kobo; outstandingKobo: Kobo; paymentStatus: PaymentStatus; createdAt: Instant
}

export interface LeadDetail extends LeadRow {
  statusHistory: { fromStatus: OnboardingStatus | null; toStatus: OnboardingStatus; changedAt: Instant }[]
  commissions: EarningRow[]
  activity: PartnerEvent[]
}

export interface TransactionRow {
  id: string; transactionDate: Day; leadId: string; leadName: LeadNameOrMoved; serviceId: string; serviceName: string
  memberId: string; description: string; amountKobo: Kobo; reference: string | null
}

export interface PaymentRow {
  id: string; paymentDate: Day; amountKobo: Kobo; paymentMethod: string; reference: string | null; reversed: boolean
  allocations: { commissionId: string; transactionDate: Day; leadName: LeadNameOrMoved; serviceName: string
    earningKind: 'direct' | 'override'; amountKobo: Kobo }[]
}

export interface Page<T> { items: T[]; page: number; pageSize: number; total: number }

/** `GET /me` (function 8): the partner's own member, the master's name for an agent, the codes and the agreement state. */
export interface PartnerMe {
  member: { id: string; fullName: string; email: string; phone: string; memberType: MemberType; state: string; city: string
    address: string; joinedOn: Day; rowVersion: number }
  reportingMaster: { name: string } | null
  permissions: string[]
  agreement: { required: boolean; currentVersion: string | null; acceptedVersion: string | null
    reason: 'NO_ACTIVE_AGREEMENT' | 'NOT_ACCEPTED' | null }
}

export interface PartnerAgreement { version: string; title: string; effectiveOn: Day; bodyMarkdown: string; bodySha256: string }
export interface AgreementAccepted { acceptanceId: string; version: string; acceptedAt: Instant; replayed: boolean }

export interface PartnerOverview {
  counts: { facilities: number; onboarded: number; inProgress: number; teamMembers: number | null }
  conversionBasisPoints: number
  registrations: { month: string; count: number }[]
  earnings: { directKobo: Kobo; overrideKobo: Kobo; outstandingKobo: Kobo }
  recentActivity: PartnerEvent[]
}

export interface TeamPerformanceRow {
  memberId: string; fullName: string; memberType: MemberType; facilities: number; onboarded: number; earnedKobo: Kobo
  totalPaidKobo: Kobo | null
}

export interface ServiceItem { id: string; name: string; description: string; productCode: string }
export interface CategoryItem { id: string; name: string }

/** A master's new agent (`POST /members`) and the answer: whether the invitation email went. */
export interface AgentInput { fullName: string; email: string; phone: string; state: string; city: string; address: string }
export interface AgentInvited { id: string; invitationId: string; invitationSent: boolean; replayed: boolean }
export interface InvitationResent { invitationId: string; invitationSent: boolean; replayed: boolean }
export type MemberChanges = Partial<Pick<MemberDetail, 'fullName' | 'phone' | 'state' | 'city' | 'address'>>

export interface LeadInput {
  name: string; categoryId: string; contactPerson: string; contactEmail?: string; contactPhone: string; state: string
  city: string; address?: string; memberId?: string; onboardingStatus?: OnboardingStatus; registeredOn: Day; notes?: string
  serviceIds: string[]
}

/** The seven report kinds of contract 9.1. */
export const REPORT_KINDS = ['aggregator-list', 'aggregator-performance', 'facility-registrations', 'onboarding-conversions',
  'commission-earnings', 'recorded-payments', 'outstanding-balances'] as const
export type ReportKind = (typeof REPORT_KINDS)[number]
export interface ReportAnswer { kind: ReportKind; rows: Record<string, string | number | boolean | null>[] }

/** Section 8.2: what an opened invitation says. `needsPassword` is `!linkRequired`. */
export interface InvitationOpened {
  invitationId: string; memberType: MemberType; memberName: string; inviterName: string; email: string
  expiresAt: Instant; needsPassword: boolean; linkRequired: boolean
}
export type InvitationProof = { invitationId: string; token: string } | { email: string; code: string }

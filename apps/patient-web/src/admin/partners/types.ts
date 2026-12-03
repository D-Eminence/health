import type {
  Day, EarningRow, Instant, Kobo, LeadDetail, LeadRow, MemberRow, MemberType, OnboardingStatus, PartnerEvent, PaymentRow,
  Rate, ReportKind, TransactionRow,
} from '../../partner/types'

/**
 * The Partner Hub's admin answers (hid-system EARN-1, docs/PARTNER_HUB_CONTRACT.md section 10), built on the partner
 * shapes partner-web reads (section 9). Money is integer kobo, days are Lagos `YYYY-MM-DD`, instants ISO 8601 UTC.
 */

export type { Day, EarningRow, Instant, Kobo, MemberType, OnboardingStatus, PartnerEvent, Rate, ReportKind }

export interface Finance { earnedKobo: Kobo; paidKobo: Kobo; outstandingKobo: Kobo }

export interface AdminMemberRow extends MemberRow {
  address: string; notes: string; isQa: boolean; accountLinked: boolean; createdAt: Instant; finance: Finance
}
export interface AdminMemberDetail extends AdminMemberRow {
  parentHistory: { parentMemberId: string | null; validFrom: Day }[]
  acceptances: { version: string; acceptedAt: Instant }[]
}

export interface AdminLeadRow extends LeadRow {
  organizationId: string | null; facilityId: string | null; organizationApplicationId: string | null
  linkedAt: Instant | null; identityNameMatch: boolean
}
export interface AdminLeadDetail extends AdminLeadRow {
  statusHistory: LeadDetail['statusHistory']
  duplicateReviews: { matchedLeadId: string; reason: string; reviewedAt: Instant }[]
  commissions: EarningRow[]
  activity: PartnerEvent[]
}

export interface RuleRow {
  id: string; memberId: string; memberName: string; serviceId: string; serviceName: string; ruleScope: 'direct' | 'override'
  commissionType: Rate['commissionType']; commissionValue: number; effectiveFrom: Day; status: 'active' | 'inactive'
  rowVersion: number
}
export interface RuleRevision {
  revision: number; before: Record<string, unknown> | null; after: Record<string, unknown> | null
  changedByAccountId: string | null; createdAt: Instant
}

export interface AdminTransactionRow extends TransactionRow {
  notes: string; source: 'manual' | 'import'; recordedByAccountId: string | null; previewSha256: string | null
  createdAt: Instant
  commissions: { id: string; memberId: string; earningKind: 'direct' | 'override'; commissionAmountKobo: Kobo }[]
}
export interface AdminCommissionRow extends EarningRow { memberId: string; memberName: string }

export interface AdminPaymentRow extends PaymentRow {
  memberId: string; memberName: string; notes: string; source: 'manual' | 'import'; recordedByAccountId: string | null
  createdAt: Instant; reversal: { reason: string; reversedByAccountId: string; createdAt: Instant } | null
}

export interface PreviewRow {
  memberId: string; memberName: string; earningKind: 'direct' | 'override'; commissionType: Rate['commissionType']
  commissionValue: number; commissionAmountKobo: Kobo
}
export interface CommissionPreview { rows: PreviewRow[]; totalKobo: Kobo; previewSha256: string }

export interface AdminService {
  id: string; name: string; description: string; productCode: string | null; commissionType: Rate['commissionType'] | null
  defaultCommissionValue: number | null; status: 'active' | 'inactive'; rowVersion: number
}
export interface AdminCategory { id: string; name: string; status: 'active' | 'inactive'; rowVersion: number }

export interface AgreementVersion {
  version: string; sequence: number; title: string; effectiveOn: Day; bodySha256: string; requiresReacceptance: boolean
  isActive: boolean; publishedAt: Instant
}
export interface AgreementList { items: AgreementVersion[]; currentVersion: string | null }
export interface Acceptance {
  id: string; memberId: string; memberName: string; version: string; bodySha256: string; acceptedAt: Instant
  memberTypeAtAcceptance: MemberType; reportingMasterMemberId: string | null
}

export interface PartnerSettings {
  organizationName: string; supportEmail: string; currency: string; agreementRequired: boolean; rowVersion: number
  updatedAt: Instant
}

export interface AdminEvent extends PartnerEvent { actorAccountId: string | null; scopeMemberId: string | null; correlationId: string | null }

export interface AdminOverview {
  counts: { masters: number; fieldAgents: number; activeMembers: number; facilities: number; onboarded: number }
  earnings: Finance
  registrations: { month: string; count: number }[]
  aggregatorPerformance: { memberId: string; fullName: string; memberType: MemberType; facilities: number; onboarded: number
    earnedKobo: Kobo }[]
}

/** POST `/members` (function 33). `isQa` is never sent from here: a new member is a real partner. */
export interface MemberCreate {
  fullName: string; email: string; phone: string; memberType: MemberType; parentMemberId?: string; state: string; city: string
  address: string; notes?: string; initialRule?: { serviceId: string; directPercentBasisPoints: number }
}
export interface MemberCreated { id: string; invitationId: string; invitationSent: boolean; replayed: boolean }
export type AgentDisposition = { action: 'reassign'; masterId: string } | { action: 'independent' }
export interface MemberUpdate {
  fullName?: string; email?: string; phone?: string; state?: string; city?: string; address?: string; notes?: string
  parentMemberId?: string | null; status?: 'active' | 'inactive'; agentDisposition?: AgentDisposition
}
export interface InvitationResent { invitationId: string; invitationSent: boolean; replayed: boolean }

export interface LeadSave {
  name?: string; categoryId?: string; contactPerson?: string; contactEmail?: string; contactPhone?: string; state?: string
  city?: string; address?: string; memberId?: string; onboardingStatus?: OnboardingStatus; registeredOn?: Day; notes?: string
  serviceIds?: string[]; duplicateReviewReason?: string
}

export interface TransactionInput {
  leadId: string; serviceId: string; description: string; amountKobo: Kobo; transactionDate: Day; reference?: string
  notes?: string; expectedPreviewSha256: string
}
export interface TransactionRecorded {
  id: string; commissions: { id: string; memberId: string; earningKind: 'direct' | 'override'; commissionAmountKobo: Kobo }[]
  replayed: boolean
}
export interface AdjustmentRecorded { id: string; commissionId: string; earnedKobo: Kobo; outstandingKobo: Kobo; replayed: boolean }
export interface PaymentInput {
  memberId: string; amountKobo: Kobo; paymentDate: Day; paymentMethod: string; reference?: string; notes?: string
  commissionIds?: string[]
}
export interface PaymentRecorded { id: string; allocations: { commissionId: string; amountKobo: Kobo }[]; replayed: boolean }

export interface AgreementInput { version: string; title: string; effectiveOn: Day; bodyMarkdown: string; requiresReacceptance: boolean }

/** Section 15.2's answer. */
export interface ImportAnswer {
  imported: Record<'categories' | 'services' | 'members' | 'leads' | 'rules' | 'transactions' | 'commissions' | 'adjustments'
    | 'payments' | 'allocations' | 'events', number>
  totals: { memberId: string; earnedKobo: Kobo; paidKobo: Kobo; outstandingKobo: Kobo; facilities: number; onboarded: number }[]
  agentsUnderInactiveMaster: string[]
  replayed: boolean
}

/** The filters admin lists share (section 10): test accounts are left out unless asked for. */
export type ListFilters = {
  includeQa?: boolean; memberId?: string; status?: string; q?: string; from?: string; to?: string; page?: number; pageSize?: number
}

export type { PaymentRow }

import { partnerHubRequest } from '../api'
import type { Page } from '../../partner/types'
import type {
  Acceptance, AdjustmentRecorded, AdminCategory, AdminCommissionRow, AdminEvent, AdminLeadDetail, AdminLeadRow,
  AdminMemberDetail, AdminMemberRow, AdminOverview, AdminPaymentRow, AdminService, AdminTransactionRow, AgreementInput,
  AgreementList, CommissionPreview, ImportAnswer, InvitationResent, LeadSave, ListFilters, MemberCreate, MemberCreated,
  MemberUpdate, PartnerSettings, PaymentInput, PaymentRecorded, ReportKind, RuleRevision, RuleRow, TransactionInput,
  TransactionRecorded,
} from './types'

/**
 * The admin console's client for the Partner Hub (hid-system EARN-1, docs/PARTNER_HUB_CONTRACT.md section 10), on the
 * console's own registered client (HidApp `admin-web`, service `admin`). Every route needs `platform.admin.access`
 * and one of the partner codes of section 4.2; the backend decides, the pages only hide what an account can't do.
 *
 * Every 503 on these paths reaches the browser as the gateway's `UPSTREAM_UNAVAILABLE`, whatever identity-api answered,
 * so the pages branch on the status, never on the code (section 3, "Through the gateway").
 */

const BASE = '/api/v1/admin/partners'
const at = (...segments: string[]) => [BASE, ...segments.map(encodeURIComponent)].join('/')

/** Rows per page for the hub's admin lists (the contract allows up to 200). */
export const PARTNER_PAGE_SIZE = 25

type Query = Readonly<Record<string, string | number | boolean | null | undefined>>
const read = <T>(path: string, query?: Query, signal?: AbortSignal) => partnerHubRequest<T>('GET', path, { query, signal })
/** The list filters as the query: `includeQa` only when asked for (the contract's default leaves test accounts out). */
const listQuery = (filters: ListFilters & Query): Query => ({
  ...filters, includeQa: filters.includeQa ? true : undefined, page: filters.page ?? 1, pageSize: filters.pageSize ?? PARTNER_PAGE_SIZE,
})
interface Write { key: string; version?: number }

export const partnerAdminApi = {
  overview(includeQa: boolean, signal?: AbortSignal) {
    return read<AdminOverview>(at('overview'), { includeQa: includeQa || undefined }, signal)
  },

  members(filters: ListFilters, signal?: AbortSignal) {
    return read<Page<AdminMemberRow>>(at('members'), listQuery(filters), signal)
  },
  member(memberId: string, signal?: AbortSignal) { return read<AdminMemberDetail>(at('members', memberId), undefined, signal) },
  createMember(body: MemberCreate, write: Write) {
    return partnerHubRequest<MemberCreated>('POST', at('members'), { body, idempotencyKey: write.key })
  },
  updateMember(memberId: string, body: MemberUpdate, write: Write) {
    return partnerHubRequest<AdminMemberRow>('PATCH', at('members', memberId), { body, idempotencyKey: write.key, version: write.version })
  },
  resendInvitation(memberId: string, write: Write) {
    return partnerHubRequest<InvitationResent>('POST', at('members', memberId, 'invitation'), { body: {}, idempotencyKey: write.key })
  },

  services(signal?: AbortSignal) { return read<{ items: AdminService[] }>(at('services'), undefined, signal) },
  saveService(service: { id?: string; rowVersion?: number }, body: Omit<AdminService, 'id' | 'rowVersion'>, write: Write) {
    return service.id
      ? partnerHubRequest<AdminService>('PATCH', at('services', service.id), { body, idempotencyKey: write.key, version: service.rowVersion })
      : partnerHubRequest<AdminService>('POST', at('services'), { body, idempotencyKey: write.key })
  },
  categories(signal?: AbortSignal) { return read<{ items: AdminCategory[] }>(at('categories'), undefined, signal) },
  saveCategory(category: { id?: string; rowVersion?: number }, body: Pick<AdminCategory, 'name' | 'status'>, write: Write) {
    return category.id
      ? partnerHubRequest<AdminCategory>('PATCH', at('categories', category.id), { body, idempotencyKey: write.key, version: category.rowVersion })
      : partnerHubRequest<AdminCategory>('POST', at('categories'), { body, idempotencyKey: write.key })
  },

  rules(filters: { memberId?: string; serviceId?: string; ruleScope?: string; status?: string; page?: number }, signal?: AbortSignal) {
    return read<Page<RuleRow>>(at('commission-rules'), { ...filters, page: filters.page ?? 1, pageSize: PARTNER_PAGE_SIZE }, signal)
  },
  createRule(body: Pick<RuleRow, 'memberId' | 'serviceId' | 'ruleScope' | 'commissionType' | 'commissionValue' | 'effectiveFrom' | 'status'>, write: Write) {
    return partnerHubRequest<RuleRow>('POST', at('commission-rules'), { body, idempotencyKey: write.key })
  },
  updateRule(rule: RuleRow, body: Partial<Pick<RuleRow, 'commissionType' | 'commissionValue' | 'effectiveFrom' | 'status'>>, write: Write) {
    return partnerHubRequest<RuleRow>('PATCH', at('commission-rules', rule.id), { body, idempotencyKey: write.key, version: rule.rowVersion })
  },
  ruleRevisions(ruleId: string, signal?: AbortSignal) {
    return read<{ items: RuleRevision[] }>(at('commission-rules', ruleId, 'revisions'), undefined, signal)
  },

  /** Section 10's common filters only; `status` is a facility's progress (its `onboardingStatus`). */
  leads(filters: ListFilters, signal?: AbortSignal) {
    return read<Page<AdminLeadRow>>(at('leads'), listQuery(filters), signal)
  },
  lead(leadId: string, signal?: AbortSignal) { return read<AdminLeadDetail>(at('leads', leadId), undefined, signal) },
  createLead(body: LeadSave & { memberId: string }, write: Write) {
    return partnerHubRequest<{ id: string; identityNameMatch: boolean; replayed: boolean }>('POST', at('leads'), { body, idempotencyKey: write.key })
  },
  updateLead(lead: AdminLeadRow, body: LeadSave, write: Write) {
    return partnerHubRequest<AdminLeadRow>('PATCH', at('leads', lead.id), { body, idempotencyKey: write.key, version: lead.rowVersion })
  },
  linkLead(lead: AdminLeadRow, body: { organizationId: string; facilityId?: string; applicationId?: string }, write: Write) {
    return partnerHubRequest<AdminLeadRow>('PUT', at('leads', lead.id, 'customer-link'), { body, idempotencyKey: write.key, version: lead.rowVersion })
  },
  unlinkLead(lead: AdminLeadRow, write: Write) {
    return partnerHubRequest<AdminLeadRow>('DELETE', at('leads', lead.id, 'customer-link'), { idempotencyKey: write.key, version: lead.rowVersion })
  },

  /** Writes nothing, so it takes no Idempotency-Key (section 7). */
  previewCommission(body: { leadId: string; serviceId: string; amountKobo: number; transactionDate: string }) {
    return partnerHubRequest<CommissionPreview>('POST', at('commission-previews'), { body })
  },
  transactions(filters: ListFilters, signal?: AbortSignal) {
    return read<Page<AdminTransactionRow>>(at('transactions'), listQuery(filters), signal)
  },
  recordTransaction(body: TransactionInput, write: Write) {
    return partnerHubRequest<TransactionRecorded>('POST', at('transactions'), { body, idempotencyKey: write.key })
  },
  commissions(filters: ListFilters & { paymentStatus?: string }, signal?: AbortSignal) {
    return read<Page<AdminCommissionRow>>(at('commissions'), listQuery(filters), signal)
  },
  adjustCommission(commissionId: string, body: { amountKobo: number; reason: string }, write: Write) {
    return partnerHubRequest<AdjustmentRecorded>('POST', at('commissions', commissionId, 'adjustments'), { body, idempotencyKey: write.key })
  },

  payments(filters: ListFilters, signal?: AbortSignal) {
    return read<Page<AdminPaymentRow>>(at('payments'), listQuery(filters), signal)
  },
  payment(paymentId: string, signal?: AbortSignal) { return read<AdminPaymentRow>(at('payments', paymentId), undefined, signal) },
  recordPayment(body: PaymentInput, write: Write) {
    return partnerHubRequest<PaymentRecorded>('POST', at('payments'), { body, idempotencyKey: write.key })
  },
  reversePayment(paymentId: string, reason: string, write: Write) {
    return partnerHubRequest<{ paymentId: string; reversedAt: string; replayed: boolean }>('POST', at('payments', paymentId, 'reversal'),
      { body: { reason }, idempotencyKey: write.key })
  },

  agreements(signal?: AbortSignal) { return read<AgreementList>(at('agreements'), undefined, signal) },
  publishAgreement(body: AgreementInput, write: Write) {
    return partnerHubRequest<{ version: string; sequence: number; bodySha256: string; isActive: false; replayed: boolean }>('POST',
      at('agreements'), { body, idempotencyKey: write.key })
  },
  activateAgreement(version: string, write: Write) {
    return partnerHubRequest<{ version: string; sequence: number; isActive: true; replayed: boolean }>('POST',
      at('agreements', version, 'activate'), { body: {}, idempotencyKey: write.key })
  },
  acceptances(filters: { memberId?: string; version?: string; page?: number }, signal?: AbortSignal) {
    return read<Page<Acceptance>>(at('acceptances'), { ...filters, page: filters.page ?? 1, pageSize: PARTNER_PAGE_SIZE }, signal)
  },

  settings(signal?: AbortSignal) { return read<PartnerSettings>(at('settings'), undefined, signal) },
  updateSettings(settings: PartnerSettings, body: Pick<PartnerSettings, 'organizationName' | 'supportEmail' | 'agreementRequired'>, write: Write) {
    return partnerHubRequest<PartnerSettings>('PUT', at('settings'), { body, idempotencyKey: write.key, version: settings.rowVersion })
  },

  activity(filters: ListFilters & { action?: string }, signal?: AbortSignal) {
    return read<Page<AdminEvent>>(at('activity'), { ...filters, page: filters.page ?? 1, pageSize: filters.pageSize ?? PARTNER_PAGE_SIZE }, signal)
  },
  report(kind: ReportKind, filters: Query, signal?: AbortSignal) {
    return read<{ kind: ReportKind; rows: Record<string, string | number | boolean | null>[] }>(at('reports', kind), filters, signal)
  },
  /** The one-time import (section 15): the document the import script wrote, with its hash. */
  importHub(body: { documentSha256: string; document: unknown }, write: Write) {
    return partnerHubRequest<ImportAnswer>('POST', at('imports'), { body, idempotencyKey: write.key })
  },
}

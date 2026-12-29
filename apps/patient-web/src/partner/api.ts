import { createRegisteredBrowserClient } from '@hid/api'
import { createApiClient, isHidApiError, NO_RETRY, type ApiClient, type QueryValue, type RequestSpec } from '@hid/http'
import { getEnvironment } from '../env'
import { inRefreshTurn, refreshInTurn } from '../sessionRefreshTurn'
import type {
  AgentInput, AgentInvited, AgreementAccepted, CategoryItem, EarningRow, InvitationOpened, InvitationProof, InvitationResent,
  LeadDetail, LeadInput, LeadRow, MemberChanges, MemberDetail, MemberRow, Page, PartnerAgreement, PartnerEvent, PartnerMe,
  PartnerOverview, PaymentRow, ReportAnswer, ReportKind, ServiceItem, TeamPerformanceRow, TransactionRow,
} from './types'

/**
 * partner-web's client (hid-system EARN-1, docs/PARTNER_HUB_CONTRACT.md sections 3, 7 to 9): the HidApp `partner-web`,
 * cookie sessions on earn., password sign-in and code recovery only (no second factor, no facility). Only the Partner
 * Hub's routes and the auth routes are called; the registry and the boundaries refuse anything else before it is sent.
 *
 * Every 503 on these paths reaches the browser as the gateway's `UPSTREAM_UNAVAILABLE`, whatever identity-api answered
 * (`PARTNER_UNAVAILABLE`: the flag off, the schema missing, a database failure), so the screens branch on the status,
 * never on the code (section 3, "Through the gateway").
 */

const PARTNER = '/api/v1/commercial/partner'
const INVITATIONS = `${PARTNER}/invitations`

/** What the session check answers on earn. (contract 4.5): the session body, with the partner's own block. */
export interface PartnerSessionBody {
  actor?: {
    accountId?: string; displayName?: string | null; email?: string | null; products?: string[]
    partner?: { memberId: string; memberType: 'master' | 'field'; permissions: string[]; agreementAccepted: boolean; isQa: boolean }
  }
  expiresAt?: string
}

/**
 * What a request's refusal means for the whole hub, as the session hears it: the hub is closed (503, or 423 while the
 * provider portals are switched off), the agreement must be accepted first (428 `PARTNER_AGREEMENT_REQUIRED`, never
 * `IF_MATCH_REQUIRED`, which shares the status), the partner's access ended (401 `PARTNER_NOT_ACTIVE`), or the session
 * itself ended (any other 401 after the client's one refresh).
 */
export type PartnerSignal = 'closed' | 'agreement' | 'not-active' | 'signed-out'

const listeners = new Set<(signal: PartnerSignal) => void>()

/** Hears every signal until the returned function is called. */
export function onPartnerSignal(listener: (signal: PartnerSignal) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function emit(signal: PartnerSignal) {
  for (const listener of [...listeners]) listener(signal)
}

/** Whether the Partner Hub is not available: any 503 (the gateway's `UPSTREAM_UNAVAILABLE`), whatever its code. */
export function isHubUnavailable(error: unknown): boolean {
  return isHidApiError(error) && error.status === 503
}

/** The signal a refused request carries for the whole hub, or null when the refusal is the page's own to show. */
export function signalOf(error: unknown): PartnerSignal | null {
  if (!isHidApiError(error)) return null
  if (error.status === 503 || error.status === 423) return 'closed'
  if (error.status === 428 && error.code === 'PARTNER_AGREEMENT_REQUIRED') return 'agreement'
  if (error.status === 401) return error.code === 'PARTNER_NOT_ACTIVE' ? 'not-active' : 'signed-out'
  return null
}

let client: ApiClient | null = null
function gateway(): ApiClient {
  client ??= createRegisteredBrowserClient(createApiClient({
    baseUrl: getEnvironment().apiBaseUrl,
    clientId: 'partner-web',
    sessionMode: 'cookie',
    refreshSession: async () => { await partnerApi.refresh() },
  }), 'partner-web')
  return client
}

async function request<T>(spec: RequestSpec): Promise<T> {
  if (!spec.path.startsWith(`${PARTNER}/`) && !spec.path.startsWith('/api/v1/auth/')) {
    throw new Error('The Partner Hub can call only its own routes and sign-in.')
  }
  try {
    // A 503 here means the hub is not open: retrying it only keeps the page waiting.
    return await gateway().request<T>({ retry: NO_RETRY, ...spec })
  } catch (error) {
    // The invitation and sign-in routes are public: their refusals are their own page's to say.
    if (spec.auth !== 'none' && spec.path.startsWith(`${PARTNER}/`) && !spec.path.startsWith(INVITATIONS)) {
      const signal = signalOf(error)
      if (signal) emit(signal)
    }
    throw error
  }
}

const get = <T>(path: string, query?: Readonly<Record<string, QueryValue>>) =>
  request<T>({ method: 'GET', path, ...(query ? { query } : {}) })

/** A write's Idempotency-Key (`^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$`): one per change, kept across its retries. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

/** How a write is sent: its Idempotency-Key, and for PATCH the row's version as If-Match (contract section 7). */
export interface WriteOptions { readonly key: string; readonly version?: number }

function write<T>(method: 'POST' | 'PATCH', path: string, body: unknown, { key, version }: WriteOptions): Promise<T> {
  return request<T>({ method, path, body, headers: {
    'Idempotency-Key': key,
    ...(version !== undefined ? { 'If-Match': `"${version}"` } : {}),
  } })
}

const id = (value: string) => encodeURIComponent(value)

/** List filters as the routes take them: empty values are left out by the client. */
export type ListQuery = Readonly<Record<string, QueryValue>>

export const partnerApi = {
  /** Password sign-in on earn. (Turnstile action `partner-login`), in the same turn as any refresh in another tab. */
  login(email: string, password: string, turnstileToken: string | null) {
    return inRefreshTurn(() => request<PartnerSessionBody>({ method: 'POST', path: '/api/v1/auth/login', auth: 'none', body: {
      email, password, ...(turnstileToken ? { turnstileToken } : {}), turnstileAction: 'partner-login',
    } }))
  },
  /** The session the cookies carry; a 401 is the caller's to judge (it may refresh). */
  session() {
    return request<PartnerSessionBody>({ method: 'GET', path: '/api/v1/auth/session', auth: 'optional', reportUnauthorized: false })
  },
  /** Restores the session once, taking turns with other tabs; `PARTNER_NOT_ACTIVE` here ends the partner's access. */
  async refresh() {
    try {
      return await refreshInTurn(async () => {
        try { return await partnerApi.session() } catch { return null }
      }, () => request<PartnerSessionBody>({ method: 'POST', path: '/api/v1/auth/refresh', auth: 'optional' }))
    } catch (error) {
      if (isHidApiError(error) && error.status === 401 && error.code === 'PARTNER_NOT_ACTIVE') emit('not-active')
      throw error
    }
  },
  logout() {
    return inRefreshTurn(() => request<unknown>({ method: 'POST', path: '/api/v1/auth/logout', auth: 'optional' }))
  },

  // Section 8: invitations. Public: the link's or the code's secret, then a 30-minute cookie. No Idempotency-Key.
  openInvitation(proof: InvitationProof, turnstileToken: string | null) {
    return request<InvitationOpened>({ method: 'POST', path: `${INVITATIONS}/open`, auth: 'none', body: {
      ...proof, ...(turnstileToken ? { turnstileToken } : {}), turnstileAction: 'partner-invitation',
    } })
  },
  acceptInvitation(password: string) {
    return request<{ accepted: true }>({ method: 'POST', path: `${INVITATIONS}/accept`, auth: 'none', body: { password } })
  },
  acceptInvitationSignedIn(password: string, turnstileToken: string | null) {
    return request<{ accepted: true }>({ method: 'POST', path: `${INVITATIONS}/accept-signed-in`, auth: 'none', body: {
      password, ...(turnstileToken ? { turnstileToken } : {}), turnstileAction: 'partner-invitation',
    } })
  },

  // Section 9: the partner's own hub. /me, /agreement and its acceptance need no agreement.
  me: () => get<PartnerMe>(`${PARTNER}/me`),
  agreement: () => get<PartnerAgreement>(`${PARTNER}/agreement`),
  acceptAgreement: (agreement: Pick<PartnerAgreement, 'version' | 'bodySha256'>, key: string) =>
    write<AgreementAccepted>('POST', `${PARTNER}/agreement/acceptances`,
      { version: agreement.version, bodySha256: agreement.bodySha256 }, { key }),
  overview: () => get<PartnerOverview>(`${PARTNER}/overview`),
  members: (query: ListQuery = {}) => get<Page<MemberRow>>(`${PARTNER}/members`, query),
  member: (memberId: string) => get<MemberDetail>(`${PARTNER}/members/${id(memberId)}`),
  inviteAgent: (agent: AgentInput, key: string) => write<AgentInvited>('POST', `${PARTNER}/members`, agent, { key }),
  updateMember: (memberId: string, changes: MemberChanges, options: WriteOptions & { version: number }) =>
    write<MemberDetail>('PATCH', `${PARTNER}/members/${id(memberId)}`, changes, options),
  resendInvitation: (memberId: string, key: string) =>
    write<InvitationResent>('POST', `${PARTNER}/members/${id(memberId)}/invitation`, {}, { key }),
  leads: (query: ListQuery = {}) => get<Page<LeadRow>>(`${PARTNER}/leads`, query),
  lead: (leadId: string) => get<LeadDetail>(`${PARTNER}/leads/${id(leadId)}`),
  createLead: (lead: LeadInput, key: string) => write<{ id: string; replayed: boolean }>('POST', `${PARTNER}/leads`, lead, { key }),
  updateLead: (leadId: string, changes: Partial<Omit<LeadInput, 'memberId'>>, options: WriteOptions & { version: number }) =>
    write<LeadRow>('PATCH', `${PARTNER}/leads/${id(leadId)}`, changes, options),
  services: () => get<{ items: ServiceItem[] }>(`${PARTNER}/services`),
  categories: () => get<{ items: CategoryItem[] }>(`${PARTNER}/categories`),
  earnings: (query: ListQuery = {}) => get<Page<EarningRow>>(`${PARTNER}/earnings`, query),
  transactions: (query: ListQuery = {}) => get<Page<TransactionRow>>(`${PARTNER}/transactions`, query),
  payments: (query: ListQuery = {}) => get<Page<PaymentRow>>(`${PARTNER}/payments`, query),
  payment: (paymentId: string) => get<PaymentRow>(`${PARTNER}/payments/${id(paymentId)}`),
  teamPerformance: () => get<{ items: TeamPerformanceRow[] }>(`${PARTNER}/team-performance`),
  activity: (query: ListQuery = {}) => get<Page<PartnerEvent>>(`${PARTNER}/activity`, query),
  report: (kind: ReportKind, query: ListQuery = {}) => get<ReportAnswer>(`${PARTNER}/reports/${id(kind)}`, query),
}

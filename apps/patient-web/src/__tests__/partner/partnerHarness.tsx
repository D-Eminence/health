import { render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { expect, vi } from 'vitest'

/**
 * The Partner Hub (partner-web, hid-system EARN-1) against a stubbed gateway, with bodies shaped as the contract's
 * examples (docs/PARTNER_HUB_CONTRACT.md sections 4.5, 8 and 9). Every partner, facility and address is fictional.
 * Each test file mocks `../../env` and `../../Turnstile` itself (a mock is hoisted only in its own file).
 */

export const PARTNER = '/api/v1/commercial/partner'
export const SESSION = 'GET /api/v1/auth/session'
export const LOGIN = 'POST /api/v1/auth/login'
export const REFRESH = 'POST /api/v1/auth/refresh'
export const LOGOUT = 'POST /api/v1/auth/logout'
export const ME = `GET ${PARTNER}/me`

export const MASTER_ID = '5a7e0000-0000-4000-8000-000000000001'
export const AGENT_ID = '5a7e0000-0000-4000-8000-000000000002'
export const NEW_AGENT_ID = '5a7e0000-0000-4000-8000-000000000003'
export const INVITATION_ID = '5a7e0000-0000-4000-8000-0000000000a1'

export const MASTER_CODES = ['partner.self.read', 'partner.self.write', 'partner.agreement.accept', 'partner.lead.read',
  'partner.lead.write', 'partner.earnings.read', 'partner.report.read', 'partner.team.read', 'partner.team.invite', 'partner.team.write']
export const FIELD_CODES = MASTER_CODES.filter(code => !code.startsWith('partner.team.'))

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
export const problem = (status: number, code: string, detail: string, extra: Record<string, unknown> = {}) =>
  json({ type: 'about:blank', title: detail, status, code, detail, ...extra }, status)
/** Every 503 on the hub's routes, as the gateway sends it whatever identity-api said (contract section 3). */
export const hubUnavailable = () => problem(503, 'UPSTREAM_UNAVAILABLE', 'The service is temporarily unavailable.')

/** `GET /auth/session` on earn. (contract 4.5). */
export function session(memberType: 'master' | 'field' = 'master') {
  return json({ actor: { accountId: 'acc-1', displayName: 'Partner One', email: 'partner@example.test', products: ['partner'],
    partner: { memberId: memberType === 'master' ? MASTER_ID : AGENT_ID, memberType, permissions: memberType === 'master' ? MASTER_CODES : FIELD_CODES,
      agreementAccepted: true, isQa: false } }, expiresAt: '2026-12-03T20:00:00Z' })
}

/** `GET /me` (contract section 9, function 8). */
export function meBody(memberType: 'master' | 'field' = 'master', agreement: Partial<{ required: boolean; reason: string | null }> = {}) {
  const master = memberType === 'master'
  return {
    member: { id: master ? MASTER_ID : AGENT_ID, fullName: master ? 'Partner One' : 'Agent Two', email: master ? 'partner@example.test' : 'agent2@example.test',
      phone: '+2348000000001', memberType, state: 'Lagos', city: 'Ikeja', address: '1 Example Street', joinedOn: '2026-11-01', rowVersion: 3 },
    reportingMaster: master ? null : { name: 'Partner One' },
    permissions: master ? MASTER_CODES : FIELD_CODES,
    agreement: { required: false, currentVersion: '1.0', acceptedVersion: '1.0', reason: null, ...agreement },
  }
}

export const OVERVIEW = {
  counts: { facilities: 4, onboarded: 1, inProgress: 2, teamMembers: 1 }, conversionBasisPoints: 2500,
  registrations: [{ month: '2026-07', count: 0 }, { month: '2026-08', count: 1 }, { month: '2026-09', count: 0 },
    { month: '2026-10', count: 1 }, { month: '2026-11', count: 2 }, { month: '2026-12', count: 0 }],
  earnings: { directKobo: 1250000, overrideKobo: 50000, outstandingKobo: 700000 },
  recentActivity: [],
}

export const AGENT_ROW = {
  id: AGENT_ID, fullName: 'Agent Two', email: 'agent2@example.test', phone: '+2348000000002', memberType: 'field',
  parentMemberId: MASTER_ID, status: 'active', state: 'Lagos', city: 'Yaba', joinedOn: '2026-11-10', facilities: 2, onboarded: 0,
  earnedKobo: 0, invitationStatus: 'pending', agreementAccepted: false, rowVersion: 2,
}

export type Answer = Response | ((call: Call) => Response)
export interface Call { method: string; path: string; search: string; body: unknown; headers: Headers }

/**
 * A stubbed gateway: each "METHOD path" answers in turn (the last answer repeats). Anything unlisted is a 404, and the
 * overview and team performance answer the fixtures above unless a test says otherwise.
 */
export function serve(routes: Record<string, Answer[]>): Call[] {
  const calls: Call[] = []
  const used: Record<string, number> = {}
  const defaults: Record<string, Answer[]> = {
    [SESSION]: [session()], [ME]: [json(meBody())], [LOGOUT]: [json({ signedOut: true })],
    [`GET ${PARTNER}/overview`]: [json(OVERVIEW)], [`GET ${PARTNER}/team-performance`]: [json({ items: [] })],
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const target = new URL(url)
    const method = String(init.method ?? 'GET')
    const call: Call = { method, path: target.pathname, search: target.search, body: init.body ? JSON.parse(String(init.body)) : null,
      headers: new Headers(init.headers) }
    calls.push(call)
    const key = `${method} ${target.pathname}`
    const answers = routes[key] ?? defaults[key]
    if (!answers?.length) return problem(404, 'NOT_FOUND', `Cannot ${key}`)
    const at = Math.min(used[key] ?? 0, answers.length - 1)
    used[key] = (used[key] ?? 0) + 1
    const answer = answers[at]!
    return typeof answer === 'function' ? answer(call) : answer.clone()
  }))
  return calls
}

export const sentTo = (calls: readonly Call[], method: string, path: string) => calls.filter(call => call.method === method && call.path === path)

function Address() {
  const { pathname, search } = useLocation()
  return <span data-testid="address" hidden>{pathname + search}</span>
}
export const address = () => screen.getByTestId('address').textContent

/** partner-web at `path`, as the earn. host opens it. */
export async function openHub(path = '/') {
  const { App } = await import('../../partner/App')
  return render(<MemoryRouter initialEntries={[path]}><Address /><App /></MemoryRouter>)
}

/**
 * The house rules for what a partner reads: never the word for what an account may do, never "unverified", no code
 * (PARTNER_..., UPSTREAM_...), and no internal id.
 */
export function expectPlainWords(container: HTMLElement = document.body) {
  // What the page shows: the test's own record of the address is not on screen.
  const shown = container.cloneNode(true) as HTMLElement
  shown.querySelector('[data-testid="address"]')?.remove()
  const text = shown.textContent ?? ''
  expect(text).not.toMatch(/permission/i)
  expect(text).not.toMatch(/unverified/i)
  expect(text).not.toMatch(/\b[A-Z]{2,}(?:_[A-Z]+)+\b/)
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { AdminActor } from '../api'
import AGREEMENT_V1_0 from '../../__tests__/partner/fixtures/agreement-v1.0.md?raw'

/**
 * The admin console's Partner Hub pages (hid-system EARN-1, docs/PARTNER_HUB_CONTRACT.md 4.2, 10 and 11): listed only
 * for the partner codes, the quiet "not open yet" state on any 503, the ops email's deep link, and defect 13 (the
 * dialog after an administrator adds or edits a partner or resends an invitation). Fictional data only.
 */
vi.mock('../env', () => ({ environment: () => ({ name: 'local', turnstileSiteKey: null, apiBaseUrl: 'https://gateway.example.test' }) }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ type: 'about:blank', title: 'Refused', status, detail: 'Refused.', code, ...extra }),
    { status, headers: { 'Content-Type': 'application/problem+json' } })
const actor = (permissions: string[]): AdminActor => ({ accountId: 'admin-1', subject: 'staff:1', displayName: 'Ada',
  email: 'ada@example.test', platformRoles: [], platformPermissions: permissions })

const PARTNER_ADMIN = ['platform.admin.access', 'platform.partner.read', 'platform.partner.manage']
const PARTNER_FINANCE = ['platform.admin.access', 'platform.partner.read', 'platform.partner.ledger']
const SUPPORT = ['platform.admin.access', 'platform.principal.read', 'platform.session.revoke']
const BASE = '/api/v1/admin/partners'

const MASTER_ID = '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e01'
const AGENT_ID = '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e02'
const NEW_ID = '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e03'
const OTHER_MASTER_ID = '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e05'
const finance = (earned: number, paid: number) => ({ earnedKobo: earned, paidKobo: paid, outstandingKobo: earned - paid })
const MASTER = { id: MASTER_ID, fullName: 'Partner One', email: 'partner@example.test', phone: '+2348000000001', memberType: 'master',
  parentMemberId: null, status: 'active', state: 'Lagos', city: 'Ikeja', joinedOn: '2026-11-01', facilities: 3, onboarded: 1,
  earnedKobo: 1_250_000, invitationStatus: 'accepted', agreementAccepted: true, rowVersion: 2, address: '1 Example Street', notes: '',
  isQa: false, accountLinked: true, createdAt: '2026-11-01T09:00:00.000Z', finance: finance(1_250_000, 500_000) }
const AGENT = { ...MASTER, id: AGENT_ID, fullName: 'Agent Two', email: 'agent2@example.test', phone: '+2348000000002', memberType: 'field',
  parentMemberId: MASTER_ID, facilities: 1, onboarded: 0, earnedKobo: 0, invitationStatus: 'pending', agreementAccepted: false,
  rowVersion: 4, accountLinked: false, finance: finance(0, 0) }
const DETAIL = { ...AGENT, parentHistory: [{ parentMemberId: MASTER_ID, validFrom: '2026-11-02' }], acceptances: [] }
const page = <T,>(items: T[]) => ({ items, page: 1, pageSize: 25, total: items.length })

interface Call { path: string; search: string; method: string; body: unknown; ifMatch: string | null; key: string | null }
type Answer = (call: Call) => Response | undefined

function serve(permissions: string[], answer: Answer = () => undefined) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const target = new URL(url)
    const headers = new Headers(init.headers)
    const call = { path: target.pathname, search: target.search, method: String(init.method ?? 'GET'),
      body: init.body ? JSON.parse(String(init.body)) as unknown : null, ifMatch: headers.get('If-Match'), key: headers.get('Idempotency-Key') }
    calls.push(call)
    if (target.pathname === '/api/v1/admin/session') return json({ actor: actor(permissions), expiresAt: '2026-12-03T20:00:00Z' })
    const special = answer(call)
    if (special) return special
    if (call.path === `${BASE}/members` && call.method === 'GET') return json(page([MASTER, AGENT]))
    if (call.path === `${BASE}/members/${AGENT_ID}` && call.method === 'GET') return json(DETAIL)
    if (call.path === `${BASE}/commission-rules`) return json(page([]))
    if (call.path === `${BASE}/services`) return json({ items: [] })
    return problem(404, 'NOT_FOUND')
  }))
  return calls
}

async function openAt(path: string) {
  const { App } = await import('../App')
  render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/admin/*" element={<App />} /></Routes></MemoryRouter>)
}

/** The owner's rules: no "permission", no "unverified", no problem code and no uuid on screen. */
function expectPlainScreen() {
  const text = document.body.textContent ?? ''
  expect(text).not.toMatch(/permission|unverified|Reference:/i)
  expect(text).not.toMatch(/\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b/)
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  expect(text).not.toMatch(/[\u2013\u2014]/)
}

beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1'); vi.resetModules() })
afterEach(() => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules()
  document.cookie = 'hid_access_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('Partner Hub admin: who sees it', () => {
  it('is listed for each of the three partner codes, and not for support or on the main backend', async () => {
    const { visibleNavigation } = await import('../navigation')
    const partnerTitles = (permissions: string[]) => visibleNavigation(actor(permissions))
      .filter(section => section.title === 'Partners').flatMap(section => section.items.map(item => item.title))
    for (const code of ['platform.partner.read', 'platform.partner.manage', 'platform.partner.ledger']) {
      expect(partnerTitles(['platform.admin.access', code])).toContain('Partners')
    }
    expect(partnerTitles(['platform.admin.access', 'platform.partner.read'])).toEqual(['Partner overview', 'Partners', 'Partner facilities',
      'Sales', 'Commissions', 'Payments to partners', 'Services and rates', 'Partner agreement', 'Partner reports', 'Partner activity',
      'Partner Hub settings'])
    expect(partnerTitles(SUPPORT)).toEqual([])
    expect(partnerTitles(['platform.admin.access', 'platform.facility.read', 'platform.facility.manage'])).toEqual([])
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'main-v1')
    expect(partnerTitles(PARTNER_ADMIN)).toEqual([])
  })

  it('shows the Partners group in the sidebar for a partner administrator, and nothing of it to support', async () => {
    serve(PARTNER_ADMIN, call => call.path === `${BASE}/overview` ? problem(503, 'UPSTREAM_UNAVAILABLE') : undefined)
    await openAt('/admin/partners/overview')
    expect((await screen.findAllByRole('link', { name: 'Partners' })).length).toBeGreaterThan(0)
    vi.unstubAllGlobals(); document.body.innerHTML = ''; vi.resetModules()
    serve(SUPPORT)
    await openAt('/admin/partners/members')
    expect(await screen.findByText('You can’t open Partners')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Partner overview' })).toBeNull()
  })

  it('shows the Partners group and the Growth page to an account that holds both', async () => {
    const both = [...PARTNER_ADMIN, 'platform.growth.read']
    const { visibleNavigation } = await import('../navigation')
    const titles = visibleNavigation(actor(both)).flatMap(section => section.items.map(item => item.title))
    expect(titles).toContain('Growth')
    expect(titles).toContain('Partner overview')
    serve(both)
    await openAt('/admin/growth')
    expect(await screen.findByRole('heading', { level: 1, name: 'Growth' })).toBeTruthy()
    vi.unstubAllGlobals(); document.body.innerHTML = ''; vi.resetModules()
    serve(both)
    await openAt('/admin/partners/members')
    expect(await screen.findByRole('heading', { level: 1, name: 'Partners' })).toBeTruthy()
  })

  it('lets a finance administrator read partners but not add or edit them', async () => {
    serve(PARTNER_FINANCE)
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Agent Two' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit details' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Resend invitation' })).toBeNull()
  })
})

describe('Partner Hub admin: not open yet', () => {
  it.each([
    ['overview', `${BASE}/overview`, 'UPSTREAM_UNAVAILABLE'],
    ['members', `${BASE}/members`, 'UPSTREAM_UNAVAILABLE'],
    ['commissions', `${BASE}/commissions`, 'PARTNER_UNAVAILABLE'],
    ['agreements', `${BASE}/agreements`, 'UPSTREAM_UNAVAILABLE'],
  ])('shows the quiet state on a 503 from %s, whatever its code', async (area, path, code) => {
    serve([...PARTNER_ADMIN, 'platform.partner.ledger'], call => call.path === path ? problem(503, code, { correlationId: 'corr-1' }) : undefined)
    await openAt(`/admin/partners/${area}`)
    expect(await screen.findByText('Partner Hub not open yet')).toBeTruthy()
    expect(screen.getByText('The Partner Hub is not available right now. Try again later.')).toBeTruthy()
    expect(screen.queryByText('Couldn’t load this')).toBeNull()
    // Nothing to add or record while it is closed.
    expect(screen.queryByRole('button', { name: /Add partner|Publish new version/ })).toBeNull()
    expectPlainScreen()
  })

  it('reads an Identity without the hub’s routes the same way, without trying again', async () => {
    const calls = serve(PARTNER_ADMIN, call => call.path === `${BASE}/overview` ? problem(404, 'API_ROUTE_NOT_FOUND') : undefined)
    await openAt('/admin/partners/overview')
    expect(await screen.findByText('Partner Hub not open yet')).toBeTruthy()
    expect(calls.filter(call => call.path === `${BASE}/overview`)).toHaveLength(1)
  })

  it('does not retry a 503 read: the state shows at once', async () => {
    const calls = serve(PARTNER_ADMIN, call => call.path === `${BASE}/members` ? problem(503, 'UPSTREAM_UNAVAILABLE') : undefined)
    await openAt('/admin/partners/members')
    expect(await screen.findByText('Partner Hub not open yet')).toBeTruthy()
    expect(calls.filter(call => call.path === `${BASE}/members`)).toHaveLength(1)
  })
})

describe('Partner Hub admin: partners', () => {
  it('lists partners without test accounts unless asked, in plain words', async () => {
    const calls = serve(PARTNER_ADMIN)
    await openAt('/admin/partners/members')
    const row = (await screen.findByText('Agent Two', { selector: 'strong' })).closest('tr')!
    expect(within(row).getByText('Field agent')).toBeTruthy()
    expect(within(row).getByText('Invitation sent')).toBeTruthy()
    expect(within(row).getByText('Agreement not accepted yet')).toBeTruthy()
    expect(calls.find(call => call.path === `${BASE}/members`)?.search).not.toContain('includeQa')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show test accounts' }))
    await waitFor(() => expect(calls.some(call => call.path === `${BASE}/members` && call.search.includes('includeQa=true'))).toBe(true))
    expectPlainScreen()
  })

  it('opens a partner from the ops email’s link', async () => {
    serve(PARTNER_ADMIN)
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Agent Two' })).toBeTruthy()
    expect(await screen.findByRole('link', { name: 'Partner One' })).toBeTruthy()
    expect(screen.getByText('No agreement accepted yet.')).toBeTruthy()
    expectPlainScreen()
  })

  it('confirms a new partner in a dialog naming where the invitation went (defect 13)', async () => {
    const calls = serve(PARTNER_ADMIN, call => call.path === `${BASE}/members` && call.method === 'POST'
      ? json({ id: NEW_ID, invitationId: '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e04', invitationSent: true, replayed: false }, 201) : undefined)
    await openAt('/admin/partners/members')
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }))
    const form = await screen.findByRole('dialog', { name: 'Add partner' })
    fireEvent.change(within(form).getByLabelText('Full name'), { target: { value: 'Partner Three' } })
    fireEvent.change(within(form).getByLabelText('Email'), { target: { value: 'partner3@example.test' } })
    fireEvent.change(within(form).getByLabelText('Phone number'), { target: { value: '+2348000000003' } })
    fireEvent.change(within(form).getByLabelText('State'), { target: { value: 'Oyo' } })
    fireEvent.change(within(form).getByLabelText('City or town'), { target: { value: 'Ibadan' } })
    fireEvent.change(within(form).getByLabelText('Kind of partner'), { target: { value: 'field' } })
    fireEvent.change(await within(form).findByLabelText('Team'), { target: { value: MASTER_ID } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Add and send invitation' })) })
    const done = await screen.findByRole('dialog', { name: 'Partner added' })
    expect(done.textContent).toContain('We sent an invitation to partner3@example.test.')
    const create = calls.find(call => call.path === `${BASE}/members` && call.method === 'POST')!
    expect(create.body).toEqual({ fullName: 'Partner Three', email: 'partner3@example.test', phone: '+2348000000003', state: 'Oyo',
      city: 'Ibadan', address: '', memberType: 'field', parentMemberId: MASTER_ID })
    expect(create.key).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/)
    fireEvent.click(within(done).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog', { name: 'Partner added' })).toBeNull()
    expectPlainScreen()
  })

  it('says when the invitation email did not go, and resends it from the same dialog', async () => {
    const calls = serve(PARTNER_ADMIN, call => {
      if (call.path === `${BASE}/members` && call.method === 'POST') return json({ id: NEW_ID, invitationId: 'inv-1', invitationSent: false, replayed: false }, 201)
      if (call.path === `${BASE}/members/${NEW_ID}/invitation`) return json({ invitationId: 'inv-2', invitationSent: true, replayed: false }, 202)
      return undefined
    })
    await openAt('/admin/partners/members')
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }))
    const form = await screen.findByRole('dialog', { name: 'Add partner' })
    for (const [label, value] of [['Full name', 'Partner Three'], ['Email', 'partner3@example.test'], ['Phone number', '+2348000000003'],
      ['State', 'Oyo'], ['City or town', 'Ibadan']] as const) fireEvent.change(within(form).getByLabelText(label), { target: { value } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Add and send invitation' })) })
    const done = await screen.findByRole('dialog', { name: 'Partner added' })
    expect(done.textContent).toContain('the invitation email could not be sent')
    await act(async () => { fireEvent.click(within(done).getByRole('button', { name: 'Resend invitation' })) })
    expect((await screen.findByRole('dialog', { name: 'Invitation sent' })).textContent).toContain('We sent a new invitation to partner3@example.test.')
    const resend = calls.find(call => call.path === `${BASE}/members/${NEW_ID}/invitation`)!
    expect(resend.method).toBe('POST')
    expect(resend.body).toEqual({})
    expect(resend.key).toBeTruthy()
  })

  it('saves an edit with If-Match and confirms it in a dialog (defect 13)', async () => {
    const calls = serve(PARTNER_ADMIN, call => call.path === `${BASE}/members/${AGENT_ID}` && call.method === 'PATCH'
      ? json({ ...AGENT, phone: '+2348000000009', rowVersion: 5 }) : undefined)
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }))
    const form = await screen.findByRole('dialog', { name: 'Edit Agent Two' })
    fireEvent.change(within(form).getByLabelText('Phone number'), { target: { value: '+2348000000009' } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })) })
    expect((await screen.findByRole('dialog', { name: 'Changes saved' })).textContent).toContain('Agent Two’s details are saved.')
    const patch = calls.find(call => call.method === 'PATCH')!
    expect(patch.ifMatch).toBe('"4"')
    expect(patch.key).toBeTruthy()
    expect(patch.body).toEqual({ phone: '+2348000000009' })
  })

  it('resends an invitation and confirms it in a dialog (defect 13)', async () => {
    const calls = serve(PARTNER_ADMIN, call => call.path === `${BASE}/members/${AGENT_ID}/invitation`
      ? json({ invitationId: 'inv-3', invitationSent: true, replayed: false }, 202) : undefined)
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    const resend = await screen.findByRole('button', { name: 'Resend invitation' })
    await act(async () => { fireEvent.click(resend) })
    expect((await screen.findByRole('dialog', { name: 'Invitation sent' })).textContent).toContain('agent2@example.test')
    expect(calls.find(call => call.path.endsWith('/invitation'))?.key).toBeTruthy()
    expectPlainScreen()
  })

  it('says why a field agent’s invitation can’t be resent while their master is not active, without speaking of sides', async () => {
    serve(PARTNER_ADMIN, call => call.path === `${BASE}/members/${AGENT_ID}/invitation` ? problem(422, 'PARENT_NOT_ACTIVE_MASTER') : undefined)
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    const resend = await screen.findByRole('button', { name: 'Resend invitation' })
    await act(async () => { fireEvent.click(resend) })
    expect(await screen.findByText(/This field agent’s master partner is not active, so the invitation can’t be sent\./)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/test master partner/)
    expectPlainScreen()
  })

  it('says an address already in use under the email, in plain words', async () => {
    serve(PARTNER_ADMIN, call => call.path === `${BASE}/members` && call.method === 'POST'
      ? problem(409, 'EMAIL_IN_USE', { errors: [{ field: 'email', messages: ['email in use'] }] }) : undefined)
    await openAt('/admin/partners/members')
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }))
    const form = await screen.findByRole('dialog', { name: 'Add partner' })
    for (const [label, value] of [['Full name', 'Partner Three'], ['Email', 'partner@example.test'], ['Phone number', '+2348000000003'],
      ['State', 'Oyo'], ['City or town', 'Ibadan']] as const) fireEvent.change(within(form).getByLabelText(label), { target: { value } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Add and send invitation' })) })
    expect(await within(form).findByText('Another partner already uses this email address.')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Partner added' })).toBeNull()
    expectPlainScreen()
  })

  it('says the hub is not open when adding a partner answers 503, and adds nothing', async () => {
    serve(PARTNER_ADMIN, call => call.path === `${BASE}/members` && call.method === 'POST' ? problem(503, 'UPSTREAM_UNAVAILABLE') : undefined)
    await openAt('/admin/partners/members')
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }))
    const form = await screen.findByRole('dialog', { name: 'Add partner' })
    for (const [label, value] of [['Full name', 'Partner Three'], ['Email', 'partner3@example.test'], ['Phone number', '+2348000000003'],
      ['State', 'Oyo'], ['City or town', 'Ibadan']] as const) fireEvent.change(within(form).getByLabelText(label), { target: { value } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Add and send invitation' })) })
    expect(await within(form).findByText('The Partner Hub is not available right now. Try again later.')).toBeTruthy()
    expectPlainScreen()
  })
})

describe('Partner Hub admin: agreement and settings', () => {
  const VERSIONS = { currentVersion: null, items: [{ version: '1.0', sequence: 1, title: 'Health ID partner agreement',
    effectiveOn: '2026-12-01', bodySha256: 'c'.repeat(64), requiresReacceptance: false, isActive: false, publishedAt: '2026-11-30T09:00:00.000Z' }] }

  it('activates a version with an Idempotency-Key, after saying what it does', async () => {
    const calls = serve(PARTNER_ADMIN, call => {
      if (call.path === `${BASE}/agreements`) return json(VERSIONS)
      if (call.path === `${BASE}/acceptances`) return json(page([]))
      if (call.path === `${BASE}/agreements/1.0/activate`) return json({ version: '1.0', sequence: 1, isActive: true, replayed: false })
      return undefined
    })
    await openAt('/admin/partners/agreements')
    expect(await screen.findByText('No version is active yet, so no partner can get past the agreement page.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Activate version 1.0' }))
    const dialog = await screen.findByRole('dialog', { name: 'Activate version 1.0?' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Activate' })) })
    expect(await screen.findByText('Version 1.0 is active.')).toBeTruthy()
    const activate = calls.find(call => call.path.endsWith('/activate'))!
    expect(activate.method).toBe('POST')
    expect(activate.key).toBeTruthy()
    expectPlainScreen()
  })

  it('previews agreement v1.0 as seeded exactly as partners see it', async () => {
    serve(PARTNER_ADMIN, call => {
      if (call.path === `${BASE}/agreements`) return json(VERSIONS)
      if (call.path === `${BASE}/acceptances`) return json(page([]))
      return undefined
    })
    await openAt('/admin/partners/agreements')
    await screen.findByText('No version is active yet, so no partner can get past the agreement page.')
    fireEvent.click(screen.getByRole('button', { name: 'Publish new version' }))
    const dialog = await screen.findByRole('dialog', { name: 'Publish a new version' })
    fireEvent.change(within(dialog).getByLabelText('The agreement'), { target: { value: AGREEMENT_V1_0 } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show how partners see it' }))
    expect(within(dialog).getByRole('heading', { level: 3 }).textContent).toBe('HEALTH ID AGGREGATOR PARTICIPATION AGREEMENT')
    const clauses = within(dialog).getAllByRole('heading', { level: 4 })
    expect(clauses).toHaveLength(16)
    expect(clauses[0]!.textContent).toBe('1. Purpose of the Agreement')
    expect(within(dialog).getByText('[Full Registered Legal Name of Health ID Operating Entity]').tagName).toBe('STRONG')
    expect(within(dialog).getByText('Version:').closest('p')!.querySelectorAll('br')).toHaveLength(2)
    expect(within(dialog).getByText(/^3\.1\. Aggregators participate/).tagName).toBe('P')
    expect(within(dialog).getByText('Aggregator Name:').closest('p')!.textContent).toBe('Aggregator Name: [Automatically populated]')
  })

  it('saves the settings with If-Match', async () => {
    const SETTINGS = { organizationName: 'Health ID Partner Hub', supportEmail: 'partners@example.test', currency: 'NGN',
      agreementRequired: true, rowVersion: 3, updatedAt: '2026-11-30T09:00:00.000Z' }
    const calls = serve(PARTNER_ADMIN, call => call.path === `${BASE}/settings`
      ? json(call.method === 'PUT' ? { ...SETTINGS, supportEmail: 'help@example.test', rowVersion: 4 } : SETTINGS) : undefined)
    await openAt('/admin/partners/settings')
    expect(await screen.findByText('Naira')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit settings' })
    fireEvent.change(within(dialog).getByLabelText('Support email'), { target: { value: 'help@example.test' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save settings' })) })
    expect(await screen.findByText('The settings are saved.')).toBeTruthy()
    const put = calls.find(call => call.method === 'PUT')!
    expect(put.ifMatch).toBe('"3"')
    expect(put.body).toEqual({ organizationName: 'Health ID Partner Hub', supportEmail: 'help@example.test', agreementRequired: true })
  })

  it('offers no import of the earlier hub, even with both the ledger and the manage codes (Q-O8 A: start fresh)', async () => {
    const SETTINGS = { organizationName: 'Health ID Partner Hub', supportEmail: 'partners@example.test', currency: 'NGN',
      agreementRequired: true, rowVersion: 3, updatedAt: '2026-11-30T09:00:00.000Z' }
    const calls = serve([...PARTNER_ADMIN, 'platform.partner.ledger'], call => call.path === `${BASE}/settings` ? json(SETTINGS) : undefined)
    await openAt('/admin/partners/settings')
    expect(await screen.findByText('Naira')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit settings' })).toBeTruthy()
    expect(screen.queryByText(/earlier hub|import/i)).toBeNull()
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Load/ })).toBeNull()
    expect(calls.some(call => call.path.startsWith(`${BASE}/imports`))).toBe(false)
    const { visibleNavigation } = await import('../navigation')
    const settings = visibleNavigation(actor([...PARTNER_ADMIN, 'platform.partner.ledger'])).flatMap(section => section.items)
      .find(item => item.path === '/admin/partners/settings')
    expect(settings?.description).toBe('The hub’s name, support email and agreement.')
    expectPlainScreen()
  })
})

describe('Partner Hub admin: review follow-ups', () => {
  const SUPER = [...PARTNER_ADMIN, 'platform.partner.ledger', 'platform.facility.read']
  const LEAD_ID = '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e10'
  const FACILITY_ID = '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e11'
  const ORGANIZATION_ID = '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e12'
  const LEAD = { id: LEAD_ID, name: 'Clinic One', categoryId: '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e13', categoryName: 'Hospital',
    contactPerson: 'Contact One', contactEmail: null, contactPhone: '+2348000000010', state: 'Lagos', city: 'Ikeja', address: '',
    memberId: MASTER_ID, memberName: 'Partner One', onboardingStatus: 'in_progress', registeredOn: '2026-11-10', notes: '',
    serviceIds: [], linkedToCustomer: false, rowVersion: 6, createdAt: '2026-11-10T09:00:00.000Z', updatedAt: '2026-11-10T09:00:00.000Z',
    organizationId: null, facilityId: null, organizationApplicationId: null, linkedAt: null, identityNameMatch: true,
    statusHistory: [], duplicateReviews: [], commissions: [], activity: [] }
  const FACILITY = { id: FACILITY_ID, organizationId: ORGANIZATION_ID, organizationName: 'Clinic One Group', name: 'Clinic One Ikeja',
    code: 'FAC-1', status: 'active', statusReason: null, statusChangedAt: null, createdAt: '2026-10-01T09:00:00.000Z', membershipCount: 3, version: 1 }
  const leadRoutes = (call: Call) => {
    if (call.path === `${BASE}/leads/${LEAD_ID}` && call.method === 'GET') return json(LEAD)
    if (call.path === `${BASE}/leads/${LEAD_ID}/customer-link`) return json({ ...LEAD, linkedToCustomer: true, rowVersion: 7 })
    if (call.path === '/api/v1/admin/facilities') return json(page([FACILITY]))
    if (call.path === `${BASE}/leads`) return json(page([LEAD]))
    return undefined
  }

  it('offers Link only to an account that can search Health ID’s facilities, and says so plainly to a partner administrator', async () => {
    const calls = serve(PARTNER_ADMIN, leadRoutes)
    await openAt(`/admin/partners/facilities/${LEAD_ID}`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Clinic One' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Link to Health ID customer' })).toBeNull()
    expect(screen.getByText(/needs a search of Health ID’s facilities, which your roles don’t\s+include/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(calls.some(call => call.path === '/api/v1/admin/facilities')).toBe(false)
    expectPlainScreen()
  })

  it('links a facility found by name for an account that can search them, with If-Match (contract section 10)', async () => {
    const calls = serve(SUPER, leadRoutes)
    await openAt(`/admin/partners/facilities/${LEAD_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Link to Health ID customer' }))
    const dialog = await screen.findByRole('dialog', { name: 'Link Clinic One' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Search' })) })
    fireEvent.click(await within(dialog).findByRole('radio'))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Link' })) })
    expect(await screen.findByText('Clinic One is linked to Clinic One Ikeja.')).toBeTruthy()
    const link = calls.find(call => call.path === `${BASE}/leads/${LEAD_ID}/customer-link`)!
    expect(link.method).toBe('PUT')
    expect(link.body).toEqual({ organizationId: ORGANIZATION_ID, facilityId: FACILITY_ID })
    expect(link.ifMatch).toBe('"6"')
    expect(link.key).toBeTruthy()
  })

  it('moves a real partner’s facility only to another real partner (contract 6.4, Q-R6)', async () => {
    const QA_MASTER = { ...MASTER, id: OTHER_MASTER_ID, fullName: 'Test Master', isQa: true }
    serve(PARTNER_ADMIN, call => {
      if (call.path === `${BASE}/members` && call.method === 'GET') return json(page([MASTER, QA_MASTER, AGENT]))
      if (call.path === `${BASE}/categories`) return json({ items: [] })
      return leadRoutes(call)
    })
    await openAt(`/admin/partners/facilities/${LEAD_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const form = await screen.findByRole('dialog', { name: 'Edit Clinic One' })
    const partnerNames = () => within(within(form).getByLabelText('Partner')).getAllByRole('option').map(option => option.textContent)
    await waitFor(() => expect(partnerNames()).toEqual(['Choose a partner', 'Partner One', 'Agent Two']))
  })

  it('moves a test partner’s facility only to another test partner', async () => {
    const QA_MASTER = { ...MASTER, id: OTHER_MASTER_ID, fullName: 'Test Master', isQa: true }
    serve(PARTNER_ADMIN, call => {
      if (call.path === `${BASE}/members` && call.method === 'GET') return json(page([MASTER, QA_MASTER, AGENT]))
      if (call.path === `${BASE}/categories`) return json({ items: [] })
      if (call.path === `${BASE}/leads/${LEAD_ID}` && call.method === 'GET') {
        return json({ ...LEAD, memberId: OTHER_MASTER_ID, memberName: 'Test Master' })
      }
      return leadRoutes(call)
    })
    await openAt(`/admin/partners/facilities/${LEAD_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const form = await screen.findByRole('dialog', { name: 'Edit Clinic One' })
    const partnerNames = () => within(within(form).getByLabelText('Partner')).getAllByRole('option').map(option => option.textContent)
    await waitFor(() => expect(partnerNames()).toEqual(['Choose a partner', 'Test Master']))
  })

  it('sends the facilities’ progress filter as onboardingStatus, never status (contract 6.4, admin_leads_list)', async () => {
    const calls = serve(PARTNER_ADMIN, leadRoutes)
    await openAt('/admin/partners/facilities')
    fireEvent.change(await screen.findByLabelText('Progress'), { target: { value: 'onboarded' } })
    const leadReads = () => calls.filter(call => call.path === `${BASE}/leads`).map(call => new URLSearchParams(call.search))
    await waitFor(() => expect(leadReads().some(query => query.get('onboardingStatus') === 'onboarded')).toBe(true))
    expect(leadReads().every(query => !query.has('status'))).toBe(true)
  })

  it('sends no progress filter for a progress the address names that is not one', async () => {
    const calls = serve(PARTNER_ADMIN, leadRoutes)
    await openAt('/admin/partners/facilities?progress=bogus')
    await waitFor(() => expect(calls.some(call => call.path === `${BASE}/leads`)).toBe(true))
    const reads = calls.filter(call => call.path === `${BASE}/leads`).map(call => new URLSearchParams(call.search))
    expect(reads.every(query => !query.has('onboardingStatus') && !query.has('status'))).toBe(true)
    expect((screen.getByLabelText('Progress') as HTMLSelectElement).value).toBe('')
    expect((screen.getByRole('option', { name: 'Any' }) as HTMLOptionElement).selected).toBe(true)
  })

  it('offers and names a test field agent’s own master in the team pickers, and no real master', async () => {
    const QA_MASTER = { ...MASTER, fullName: 'Test Master', isQa: true }
    const QA_AGENT = { ...DETAIL, fullName: 'Test Agent', isQa: true }
    const REAL_MASTER = { ...MASTER, id: OTHER_MASTER_ID, fullName: 'Real Master' }
    const calls = serve(PARTNER_ADMIN, call => {
      if (call.path === `${BASE}/members` && call.method === 'GET') {
        return json(page(call.search.includes('includeQa=true') ? [QA_MASTER, REAL_MASTER, { ...AGENT, fullName: 'Test Agent', isQa: true }] : []))
      }
      if (call.path === `${BASE}/members/${AGENT_ID}` && call.method === 'GET') return json(QA_AGENT)
      return undefined
    })
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }))
    const form = await screen.findByRole('dialog', { name: 'Edit Test Agent' })
    const team = within(form).getByLabelText('Team') as HTMLSelectElement
    await waitFor(() => expect(within(team).getByRole('option', { name: 'Test Master' })).toBeTruthy())
    expect(team.value).toBe(MASTER_ID)
    expect(within(team).queryByRole('option', { name: /not active/ })).toBeNull()
    expect(within(team).queryByRole('option', { name: 'Real Master' })).toBeNull()
    const pickerReads = calls.filter(call => call.path === `${BASE}/members` && call.search.includes('status=active'))
    expect(pickerReads.length).toBeGreaterThan(0)
    expect(pickerReads.every(call => call.search.includes('includeQa=true'))).toBe(true)
  })

  it('closes an edit with nothing changed without sending anything or saying it saved', async () => {
    const calls = serve(PARTNER_ADMIN)
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }))
    const form = await screen.findByRole('dialog', { name: 'Edit Agent Two' })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })) })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit Agent Two' })).toBeNull())
    expect(screen.queryByRole('dialog', { name: 'Changes saved' })).toBeNull()
    expect(calls.some(call => call.method === 'PATCH')).toBe(false)
  })

  it('says a check made here in its own words, before anything is sent', async () => {
    const SERVICE = { id: '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e14', name: 'Hospital records', description: '', productCode: null,
      commissionType: 'percentage', defaultCommissionValue: 1000, status: 'active', rowVersion: 1 }
    const calls = serve(PARTNER_ADMIN, call => call.path === `${BASE}/services` ? json({ items: [SERVICE] }) : undefined)
    await openAt('/admin/partners/members')
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }))
    const form = await screen.findByRole('dialog', { name: 'Add partner' })
    for (const [label, value] of [['Full name', 'Partner Three'], ['Email', 'partner3@example.test'], ['Phone number', '+2348000000003'],
      ['State', 'Oyo'], ['City or town', 'Ibadan']] as const) fireEvent.change(within(form).getByLabelText(label), { target: { value } })
    fireEvent.change(await within(form).findByLabelText('Service'), { target: { value: SERVICE.id } })
    fireEvent.change(within(form).getByLabelText('Rate on their own facilities (%)'), { target: { value: '150' } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Add and send invitation' })) })
    expect(await within(form).findByText('Enter the rate as a percentage from 0 to 100, for example 10 or 12.5.')).toBeTruthy()
    expect(calls.some(call => call.path === `${BASE}/members` && call.method === 'POST')).toBe(false)
  })

  it('reads the partner codes from one list: the console’s navigation', async () => {
    const ui = await import('../partners/ui') as Record<string, unknown>
    expect(ui.PARTNER_CODES).toBeUndefined()
    const { PARTNER_ADMIN_PERMISSIONS } = await import('../navigation')
    expect([...PARTNER_ADMIN_PERMISSIONS]).toEqual(['platform.partner.read', 'platform.partner.manage', 'platform.partner.ledger'])
  })
})

describe('Partner Hub admin: test partners (contract 5.2, Ola’s answer 2)', () => {
  const QA_MASTER = { ...MASTER, id: OTHER_MASTER_ID, fullName: 'Test Master', email: 'earn@example.test', isQa: true }
  const created = (call: Call) => call.path === `${BASE}/members` && call.method === 'POST'
    ? json({ id: NEW_ID, invitationId: '6a1f0c2e-1b2d-4c3e-8f40-5a6b7c8d9e04', invitationSent: true, replayed: false }, 201) : undefined
  const withMasters = (answer: Answer = () => undefined): Answer => call =>
    call.path === `${BASE}/members` && call.method === 'GET' && call.search.includes('status=active')
      ? json(page([MASTER, QA_MASTER, AGENT])) : answer(call)

  async function openAddPartner() {
    await openAt('/admin/partners/members')
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }))
    const form = await screen.findByRole('dialog', { name: 'Add partner' })
    for (const [label, value] of [['Full name', 'Partner Three'], ['Email', 'partner3@example.test'], ['Phone number', '+2348000000003'],
      ['State', 'Oyo'], ['City or town', 'Ibadan']] as const) fireEvent.change(within(form).getByLabelText(label), { target: { value } })
    return form
  }
  const send = async (form: HTMLElement) => {
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Add and send invitation' })) })
  }
  const postOf = (calls: Call[]) => calls.find(call => call.path === `${BASE}/members` && call.method === 'POST')
  const teamNames = (form: HTMLElement) => within(within(form).getByLabelText('Team')).getAllByRole('option').map(option => option.textContent)

  it('adds a test master partner with isQa when Test partner is ticked; off by default, a real one sends none', async () => {
    const calls = serve(PARTNER_ADMIN, created)
    const form = await openAddPartner()
    const test = within(form).getByRole('checkbox', { name: 'Test partner' }) as HTMLInputElement
    expect(test.checked).toBe(false)
    expect(form.textContent).toContain('A test partner needs one of the test team’s email addresses')
    fireEvent.click(test)
    await send(form)
    await screen.findByRole('dialog', { name: 'Partner added' })
    expect(postOf(calls)?.body).toEqual({ fullName: 'Partner Three', email: 'partner3@example.test', phone: '+2348000000003',
      state: 'Oyo', city: 'Ibadan', address: '', memberType: 'master', isQa: true })
    expectPlainScreen()
  })

  it('sends no isQa for a real partner', async () => {
    const calls = serve(PARTNER_ADMIN, created)
    await send(await openAddPartner())
    await screen.findByRole('dialog', { name: 'Partner added' })
    expect(postOf(calls)?.body).not.toHaveProperty('isQa')
  })

  it('offers a real field agent only real masters, and takes a field agent’s side from the master chosen', async () => {
    const calls = serve(PARTNER_ADMIN, withMasters(created))
    const form = await openAddPartner()
    fireEvent.change(within(form).getByLabelText('Kind of partner'), { target: { value: 'field' } })
    await waitFor(() => expect(teamNames(form)).toEqual(['Works on their own', 'Partner One']))
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Test partner' }))
    await waitFor(() => expect(teamNames(form)).toEqual(['Works on their own', 'Test Master']))
    expect(within(form).getByText('A test field agent works for a test master partner, or on their own.')).toBeTruthy()
    fireEvent.change(within(form).getByLabelText('Team'), { target: { value: OTHER_MASTER_ID } })
    // In a master's team the side is the master's: the choice is not offered.
    expect(within(form).queryByRole('checkbox', { name: 'Test partner' })).toBeNull()
    await send(form)
    await screen.findByRole('dialog', { name: 'Partner added' })
    expect(postOf(calls)?.body).toEqual({ fullName: 'Partner Three', email: 'partner3@example.test', phone: '+2348000000003',
      state: 'Oyo', city: 'Ibadan', address: '', memberType: 'field', parentMemberId: OTHER_MASTER_ID, isQa: true })
  })

  it('sends no isQa for a field agent in a real master’s team', async () => {
    const calls = serve(PARTNER_ADMIN, withMasters(created))
    const form = await openAddPartner()
    fireEvent.change(within(form).getByLabelText('Kind of partner'), { target: { value: 'field' } })
    await waitFor(() => expect(teamNames(form)).toContain('Partner One'))
    fireEvent.change(within(form).getByLabelText('Team'), { target: { value: MASTER_ID } })
    expect(within(form).queryByRole('checkbox', { name: 'Test partner' })).toBeNull()
    await send(form)
    await screen.findByRole('dialog', { name: 'Partner added' })
    expect(postOf(calls)?.body).toEqual({ fullName: 'Partner Three', email: 'partner3@example.test', phone: '+2348000000003',
      state: 'Oyo', city: 'Ibadan', address: '', memberType: 'field', parentMemberId: MASTER_ID })
  })

  it('offers a real field agent no test master when editing their team', async () => {
    serve(PARTNER_ADMIN, withMasters())
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }))
    const form = await screen.findByRole('dialog', { name: 'Edit Agent Two' })
    await waitFor(() => expect(teamNames(form)).toEqual(['Works on their own', 'Partner One']))
  })

  it('moves a real master’s field agents only to another real master', async () => {
    const OTHER_REAL = { ...MASTER, id: NEW_ID, fullName: 'Partner Four' }
    serve(PARTNER_ADMIN, call => {
      if (call.path === `${BASE}/members` && call.method === 'GET' && call.search.includes('status=active')) {
        return json(page([MASTER, QA_MASTER, OTHER_REAL, AGENT]))
      }
      if (call.path === `${BASE}/members/${MASTER_ID}` && call.method === 'GET') return json({ ...MASTER, parentHistory: [], acceptances: [] })
      return undefined
    })
    await openAt(`/admin/partners/members/${MASTER_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }))
    const form = await screen.findByRole('dialog', { name: 'Edit Partner One' })
    fireEvent.change(within(form).getByLabelText('Access'), { target: { value: 'inactive' } })
    const next = await within(form).findByLabelText('New master partner')
    await waitFor(() => expect(within(next).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Choose a master partner', 'Partner Four']))
  })

  it('says in plain words, under the email, that a test partner needs a test address', async () => {
    serve(PARTNER_ADMIN, call => call.path === `${BASE}/members` && call.method === 'POST'
      ? problem(422, 'QA_ADDRESS_REQUIRED') : undefined)
    const form = await openAddPartner()
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Test partner' }))
    await send(form)
    // The same code answers an edit of a test partner's email, so the words offer nothing that only fits adding one.
    expect(await within(form).findByText('A test partner needs one of the test team’s email addresses.')).toBeTruthy()
    expect(form.textContent).not.toContain('add a real partner')
    expectPlainScreen()
  })

  it('says a master on the other side in plain words', async () => {
    serve(PARTNER_ADMIN, call => call.path === `${BASE}/members` && call.method === 'POST'
      ? problem(422, 'PARENT_NOT_ACTIVE_MASTER') : undefined)
    const form = await openAddPartner()
    await send(form)
    expect(await within(form).findByText(/A test field agent works for a test master partner, and a real one for a real master partner\./))
      .toBeTruthy()
    expectPlainScreen()
  })
})

describe('Partner Hub admin: notes take up to 2,000 characters (contract 5.2)', () => {
  it('lets the notes for a new partner run to 2,000 characters', async () => {
    serve(PARTNER_ADMIN)
    await openAt('/admin/partners/members')
    fireEvent.click(await screen.findByRole('button', { name: 'Add partner' }))
    const form = await screen.findByRole('dialog', { name: 'Add partner' })
    expect((within(form).getByLabelText(/Notes for Health ID/) as HTMLTextAreaElement).maxLength).toBe(2000)
  })

  it('lets a partner’s notes run to 2,000 characters when editing', async () => {
    serve(PARTNER_ADMIN)
    await openAt(`/admin/partners/members/${AGENT_ID}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }))
    const form = await screen.findByRole('dialog', { name: 'Edit Agent Two' })
    expect((within(form).getByLabelText(/Notes for Health ID/) as HTMLTextAreaElement).maxLength).toBe(2000)
  })

  it('lets a facility’s notes run to 2,000 characters (contract 5.3)', async () => {
    serve(PARTNER_ADMIN, call => call.path === `${BASE}/categories` || call.path === `${BASE}/leads` ? json(page([])) : undefined)
    await openAt('/admin/partners/facilities')
    fireEvent.click(await screen.findByRole('button', { name: 'Register facility' }))
    const form = await screen.findByRole('dialog', { name: 'Register a facility' })
    expect((within(form).getByLabelText(/Notes/) as HTMLTextAreaElement).maxLength).toBe(2000)
  })
})

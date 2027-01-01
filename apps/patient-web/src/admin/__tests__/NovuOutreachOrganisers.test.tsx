import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { AdminActor } from '../api'

/**
 * "Outreach organisers" (open sign-up on outreach., owner decisions of 11 November 2026): support's list of groups, with
 * no check before a group's campaigns go live and no review action (decision Q38), pausing a group with a reason,
 * rescuing a campaign whose admin has gone. No limits and no billing (decisions 2 and 6). Fictional data only.
 */
vi.mock('../env', () => ({ environment: () => ({ name: 'local', turnstileSiteKey: null, apiBaseUrl: 'https://gateway.example.test' }) }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const actor = (permissions: string[]): AdminActor => ({ accountId: 'admin-1', subject: 'staff:1', displayName: 'Ada',
  email: 'ada@example.test', platformRoles: [], platformPermissions: permissions })
const SUPPORT = ['platform.admin.access', 'platform.facility.read', 'platform.facility.unlock', 'platform.facility.manage']
const ORG = '0e7c0000-0000-4000-8000-0000000000aa'
const CAMPAIGN = '0e7c0000-0000-4000-8000-0000000000bb'
const MEMBER = '0e7c0000-0000-4000-8000-0000000000cc'
const GROUP = { organizationId: ORG, facilityId: '0e7c0000-0000-4000-8000-000000000001', version: 4, displayName: null, groupName: 'Ajegunle Health Volunteers',
  kind: 'group', registrationNumber: 'IT123456', organiserName: 'Funke Ade', organiserEmail: 'funke@example.test', phone: '+2348012345678',
  status: 'active', label: 'Unverified organiser', suspendedAt: null, suspensionReason: null, createdAt: '2026-11-11T08:00:00.000Z',
  termsVersion: '2026-11-01', campaigns: 1, activeCampaigns: 0, members: 2, pendingInvitations: 1 }

const CASE = '0e7c0000-0000-4000-8000-0000000000dd'
const FOUND = { caseId: CASE, groupName: 'Ajegunle Health Volunteers', campaignName: 'Ajegunle health week', temporaryPatientId: 'tmp_7f3a9c21',
  createdAt: '2026-11-11T09:00:00.000Z', redacted: false }

interface Call { path: string; search: string; method: string; body: unknown; ifMatch: string | null }
const problem = (status: number, code: string, detail: string) => json({ status, code, detail }, status)

function serve(permissions: string[], organisers: unknown[] = [GROUP], answer?: (path: string) => Response | undefined) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const target = new URL(url)
    const ifMatch = new Headers(init.headers).get('If-Match')
    calls.push({ path: target.pathname, search: target.search, method: String(init.method), body: init.body ? JSON.parse(String(init.body)) : null, ifMatch })
    if (target.pathname === '/api/v1/admin/session') return json({ actor: actor(permissions), expiresAt: '2026-11-11T20:00:00Z' })
    const special = answer?.(target.pathname)
    if (special) return special
    if (target.pathname === '/api/v1/admin/outreach-organisers') return json({ organisers })
    // As identity-api: pause and close need the version (If-Match), else 428. There is no review route.
    if (/\/(suspend|close)$/.test(target.pathname) && !ifMatch) return problem(428, 'OUTREACH_ADMIN_VERSION_REQUIRED', 'Reload the list, then try again.')
    if (target.pathname.endsWith('/suspend')) return json({ organizationId: ORG, version: 5, status: 'suspended', label: 'Paused', revokedRoles: 2 })
    if (target.pathname.endsWith('/close')) return json({ campaignId: CAMPAIGN, status: 'closed', alreadyClosed: false })
    if (target.pathname.endsWith('/admins')) return json({ campaignId: CAMPAIGN, membershipId: MEMBER, role: 'admin' })
    if (target.pathname === '/api/v1/admin/outreach-registrations/search') return json({ registrations: [FOUND] })
    if (target.pathname === `/api/v1/admin/outreach-registrations/${CASE}/redact`) return json({ caseId: CASE, outcome: 'redacted' })
    return json({ status: 404, code: 'NOT_FOUND', detail: `Cannot ${String(init.method)} ${target.pathname}` }, 404)
  }))
  return calls
}

async function openAt(path: string) {
  const { App } = await import('../App')
  render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/admin/*" element={<App />} /></Routes></MemoryRouter>)
}

beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1'); vi.resetModules() })
afterEach(() => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules()
  document.cookie = 'hid_access_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

describe('Outreach organisers', () => {
  it('lists the running groups as unverified organisers, with the organiser’s phone, no check and no limits', async () => {
    const calls = serve(SUPPORT)
    await openAt('/admin/outreach-organisers')
    const row = (await screen.findByText('Ajegunle Health Volunteers', { selector: 'td strong' })).closest('tr')!
    expect(within(row).getByText('Funke Ade')).toBeTruthy()
    expect(within(row).getByText('0801 234 5678')).toBeTruthy()
    expect(within(row).getByText('Active')).toBeTruthy()
    expect(within(row).getByText('CAC or IT number IT123456 (not checked)')).toBeTruthy()
    expect(within(row).getByText('1 invitation waiting')).toBeTruthy()
    expect(row.textContent).not.toContain('undefined')
    expect(calls.find(call => call.path === '/api/v1/admin/outreach-organisers')?.search).toBe('?status=active')
    expect(screen.getByRole('heading', { level: 1, name: 'Outreach organisers' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Mark checked/ })).toBeNull()
    expect(document.body.textContent).not.toMatch(/to check|Mark checked|Checked by Health ID|same working day/)
    expect(document.body.textContent).not.toMatch(/raise|limit|per day|₦/i)
    expect(calls.some(call => call.path.endsWith('/review'))).toBe(false)
  })

  it('lists paused groups with when and why, and offers no pause for them', async () => {
    const calls = serve(SUPPORT, [{ ...GROUP, status: 'suspended', label: 'Paused', suspendedAt: '2026-11-11T09:00:00.000Z',
      suspensionReason: 'Collecting phone numbers for a raffle' }])
    await openAt('/admin/outreach-organisers?view=suspended')
    const row = (await screen.findByText('Ajegunle Health Volunteers', { selector: 'td strong' })).closest('tr')!
    expect(within(row).getByText('Paused')).toBeTruthy()
    expect(within(row).getByText('Collecting phone numbers for a raffle')).toBeTruthy()
    expect(within(row).queryByText('Pause group')).toBeNull()
    expect(calls.find(call => call.path === '/api/v1/admin/outreach-organisers')?.search).toBe('?status=suspended')
  })

  it('says a version conflict in plain words', async () => {
    serve(SUPPORT, [GROUP], path => path.endsWith('/suspend')
      ? problem(409, 'OUTREACH_ORGANISER_VERSION_CONFLICT', 'Someone else changed this outreach group just now.') : undefined)
    await openAt('/admin/outreach-organisers')
    await screen.findByText('Ajegunle Health Volunteers', { selector: 'td strong' })
    fireEvent.click(screen.getByText('Pause group', { selector: 'summary' }))
    const row = screen.getByText('Ajegunle Health Volunteers', { selector: 'td strong' }).closest('tr')!
    fireEvent.change(within(row).getByLabelText('Why'), { target: { value: 'Collecting phone numbers for a raffle' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pause Ajegunle Health Volunteers' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pause group' })) })
    expect((await screen.findByRole('alert')).textContent).toContain('Someone else changed this outreach group just now. Refresh the list and try again.')
  })

  it('offers no pause without both platform.facility.manage and platform.facility.unlock', async () => {
    serve(['platform.admin.access', 'platform.facility.read', 'platform.facility.unlock'])
    await openAt('/admin/outreach-organisers')
    await screen.findByText('Ajegunle Health Volunteers', { selector: 'td strong' })
    expect(screen.queryByText('Pause group')).toBeNull()
    expect(screen.getByText(/needs platform.facility.manage and platform.facility.unlock/)).toBeTruthy()
  })

  it('pauses a group only with a reason of 8 characters or more and a confirmation', async () => {
    const calls = serve(SUPPORT)
    await openAt('/admin/outreach-organisers')
    await screen.findByText('Ajegunle Health Volunteers', { selector: 'td strong' })
    fireEvent.click(screen.getByText('Pause group', { selector: 'summary' }))
    const pause = screen.getByRole('button', { name: 'Pause group' }) as HTMLButtonElement
    expect(pause.disabled).toBe(true)
    const row = screen.getByText('Ajegunle Health Volunteers', { selector: 'td strong' }).closest('tr')!
    fireEvent.change(within(row).getByLabelText('Why'), { target: { value: 'Collecting phone numbers for a raffle' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pause Ajegunle Health Volunteers' }))
    await act(async () => { fireEvent.click(pause) })
    await waitFor(() => expect(calls.some(call => call.path.endsWith('/suspend'))).toBe(true))
    expect(calls.find(call => call.path.endsWith('/suspend'))!.body).toEqual({ reason: 'Collecting phone numbers for a raffle' })
    expect(calls.find(call => call.path.endsWith('/suspend'))!.ifMatch).toBe('"4"')
    expect(await screen.findByText(/is paused\. Nobody in it can register people/)).toBeTruthy()
  })

  it('closes a campaign whose admin has gone, or makes a member its admin, with a reason', async () => {
    const calls = serve(SUPPORT)
    await openAt('/admin/outreach-organisers')
    const rescue = await screen.findByRole('region', { name: 'A campaign has lost its admin' })
    // What to do before closing one, the same words as its own admin reads.
    const closing = document.getElementById(within(rescue).getByRole('button', { name: 'Close campaign' }).getAttribute('aria-describedby') ?? '')
    expect(closing?.textContent).toContain('Ask everyone first to open Outreach with signal and wait until nothing is waiting to be sent. After closing, nobody can be registered in this campaign, and volunteers can’t change results that are saved. Counselling and referral can still be recorded.')
    fireEvent.change(within(rescue).getByLabelText('Campaign reference'), { target: { value: CAMPAIGN } })
    await act(async () => { fireEvent.click(within(rescue).getByRole('button', { name: 'Close campaign' })) })
    expect(within(rescue).getByRole('alert').textContent).toMatch(/its version and a reason of 8 to 500 characters/)
    fireEvent.change(within(rescue).getByLabelText('Why'), { target: { value: 'The only admin left the group' } })
    await act(async () => { fireEvent.click(within(rescue).getByRole('button', { name: 'Close campaign' })) })
    expect(calls.some(call => call.path.endsWith('/close'))).toBe(false)
    // What was typed stays in the box: "2,5" is never version 25, and a number too long is never cut to another one.
    const version = within(rescue).getByLabelText('Campaign version (to close it)') as HTMLInputElement
    for (const typed of ['2,5', '2.5', '1 2', '7 or 8', '0', '12345678901', 'x']) {
      fireEvent.change(version, { target: { value: typed } })
      await act(async () => { fireEvent.click(within(rescue).getByRole('button', { name: 'Close campaign' })) })
      expect(version.value, typed).toBe(typed)
      expect(within(rescue).getByRole('alert').textContent, typed).toBe('Enter the campaign’s version as it is on the campaign’s page: a whole number, with no comma, point or space.')
    }
    expect(calls.some(call => call.path.endsWith('/close'))).toBe(false)
    // Copied with the word in front of it, it is still one number.
    fireEvent.change(version, { target: { value: 'Version 7' } })
    await act(async () => { fireEvent.click(within(rescue).getByRole('button', { name: 'Close campaign' })) })
    await waitFor(() => expect(calls.some(call => call.path === `/api/v1/admin/outreach-campaigns/${CAMPAIGN}/close`)).toBe(true))
    expect(calls.find(call => call.path.endsWith('/close'))!.ifMatch).toBe('"7"')
    expect(calls.find(call => call.path.endsWith('/close'))!.body).toEqual({ reason: 'The only admin left the group' })
    fireEvent.change(within(rescue).getByLabelText('Member reference (to make them admin)'), { target: { value: MEMBER } })
    fireEvent.change(within(rescue).getByLabelText('Why'), { target: { value: 'The only admin left the group' } })
    await act(async () => { fireEvent.click(within(rescue).getByRole('button', { name: 'Make admin' })) })
    await waitFor(() => expect(calls.some(call => call.path === `/api/v1/admin/outreach-campaigns/${CAMPAIGN}/admins`)).toBe(true))
    expect(calls.find(call => call.path.endsWith('/admins'))!.body).toEqual({ membershipId: MEMBER, reason: 'The only admin left the group' })
  })

  it('finds a registration from the group and the person’s phone, and deletes their details with a reason', async () => {
    const calls = serve(SUPPORT)
    await openAt('/admin/outreach-organisers')
    const panel = await screen.findByRole('region', { name: 'Someone asks for their details to be deleted' })
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Find registration' })) })
    expect(within(panel).getByRole('alert').textContent).toMatch(/Choose the group/)
    expect(calls.some(call => call.path.endsWith('/search'))).toBe(false)
    fireEvent.change(within(panel).getByLabelText('Outreach group'), { target: { value: ORG } })
    fireEvent.change(within(panel).getByLabelText('Temporary ID or phone number'), { target: { value: '0803 123 4567' } })
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Find registration' })) })
    // A POST, so the phone number is not in the address.
    const search = calls.find(call => call.path === '/api/v1/admin/outreach-registrations/search')!
    expect(search.method).toBe('POST')
    expect(search.search).toBe('')
    expect(search.body).toEqual({ organizationId: ORG, phone: '0803 123 4567' })
    const row = (await within(panel).findByText('tmp_7f3a9c21')).closest('tr')!
    expect(within(row).getByText('Ajegunle health week')).toBeTruthy()
    fireEvent.click(within(row).getByText('Delete this person’s details', { selector: 'summary' }))
    const remove = within(row).getByRole('button', { name: 'Delete details' }) as HTMLButtonElement
    expect(remove.disabled).toBe(true)
    fireEvent.change(within(row).getByLabelText('Why'), { target: { value: 'The person asked by phone on 11 November' } })
    fireEvent.click(within(row).getByRole('checkbox', { name: /Delete these details for good/ }))
    await act(async () => { fireEvent.click(remove) })
    await waitFor(() => expect(calls.some(call => call.path === `/api/v1/admin/outreach-registrations/${CASE}/redact`)).toBe(true))
    expect(calls.find(call => call.path.endsWith('/redact'))!.body).toEqual({ reason: 'The person asked by phone on 11 November' })
    expect(await screen.findByText('The details registered as tmp_7f3a9c21 are deleted.')).toBeTruthy()
    expect(within(row).getByText('Details deleted')).toBeTruthy()
  })

  it('searches by temporary ID, and says plainly when the details were already deleted (409)', async () => {
    const calls = serve(SUPPORT, [GROUP], path => path.endsWith('/redact')
      ? problem(409, 'OUTREACH_REGISTRATION_NOT_REDACTABLE', 'Already deleted.') : undefined)
    await openAt('/admin/outreach-organisers')
    const panel = await screen.findByRole('region', { name: 'Someone asks for their details to be deleted' })
    fireEvent.change(within(panel).getByLabelText('Outreach group'), { target: { value: ORG } })
    fireEvent.change(within(panel).getByLabelText('Temporary ID or phone number'), { target: { value: 'tmp_7f3a9c21' } })
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Find registration' })) })
    expect(calls.find(call => call.path.endsWith('/search'))!.body).toEqual({ organizationId: ORG, temporaryPatientId: 'tmp_7f3a9c21' })
    const row = (await within(panel).findByText('tmp_7f3a9c21')).closest('tr')!
    fireEvent.click(within(row).getByText('Delete this person’s details', { selector: 'summary' }))
    fireEvent.change(within(row).getByLabelText('Why'), { target: { value: 'The person asked by phone on 11 November' } })
    fireEvent.click(within(row).getByRole('checkbox', { name: /Delete these details for good/ }))
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Delete details' })) })
    expect((await within(row).findByRole('alert')).textContent).toMatch(/deleted already, or the registration was not found/)
  })

  it('offers no deletion without both platform.facility.manage and platform.facility.unlock', async () => {
    serve(['platform.admin.access', 'platform.facility.read', 'platform.facility.unlock'])
    await openAt('/admin/outreach-organisers')
    await screen.findByText('Ajegunle Health Volunteers', { selector: 'td strong' })
    expect(screen.queryByRole('region', { name: 'Someone asks for their details to be deleted' })).toBeNull()
  })

  it('says plainly when this Identity has no outreach groups yet (404)', async () => {
    serve(SUPPORT, [], path => path === '/api/v1/admin/outreach-organisers' ? json({ status: 404, code: 'NOT_FOUND', detail: 'x' }, 404) : undefined)
    await openAt('/admin/outreach-organisers')
    expect(await screen.findByText(/not available from this Identity yet/)).toBeTruthy()
  })

  it('is listed under Organizations for platform.facility.read, and never on main', async () => {
    const { visibleNavigation, NAVIGATION_ITEMS, isServed } = await import('../navigation')
    const titles = visibleNavigation(actor(['platform.admin.access', 'platform.facility.read']))
      .find(section => section.title === 'Organizations')?.items.map(item => item.title) ?? []
    expect(titles).toContain('Outreach organisers')
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'main-v1')
    expect(isServed(NAVIGATION_ITEMS.find(item => item.path === '/admin/outreach-organisers')!)).toBe(false)
  })
})

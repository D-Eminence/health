import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

/*
 * An organiser ended someone's access to an outreach group (401 OUTREACH_MEMBERSHIP_ENDED, contract 48.9): their session goes
 * on, the group is gone from it, and what they saved on this phone waits. The page they land on says why it isn't sent and
 * what to do, never to sign in again. Fictional data only.
 */
vi.mock('../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: false }))
vi.mock('./env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('./clinicianApplicationApi', () => ({ clinicianApplicationApi: { availability: () => Promise.resolve({ open: false }) } }))
class TabChannel extends EventTarget {
  constructor(readonly name: string) { super() }
  postMessage() { /* no other tab here */ }
  close() { /* nothing open */ }
}
beforeEach(() => { vi.stubGlobal('BroadcastChannel', TabChannel); sessionStorage.clear() })
afterEach(async () => {
  cleanup()
  const queue = await import('../ehr-blue/departments/outreach/offlineQueue')
  queue.setOutreachQueueStore(null)
  vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules()
})

const WORDS = 'Your access to this group has ended. What is saved on this phone is not sent yet. Ask the organiser for a new invitation: after you accept it, it is sent by itself. After 14 days it can be deleted from this phone. Then it is gone.'
const HOSPITAL = { id: 'facility-1', membershipId: 'member-1', organizationId: 'org-1', name: 'Demo General', roles: ['clinician'], permissions: ['identity.patient.read'], isPrimary: true }
const GROUP = { id: '0e7c0000-0000-4000-8000-000000000001', membershipId: 'member-2', organizationId: 'org-2', name: 'Demo Health Volunteers', roles: ['outreach_volunteer'],
  permissions: ['outreach.registration.read', 'outreach.registration.write'], isPrimary: false }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** A server where the group's access ends when `member` turns false. */
function serve(code: string, left: readonly unknown[] = [HOSPITAL]) {
  const world = { member: true, posts: 0 }
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(url))
    if (pathname === '/api/v1/auth/session' || pathname === '/api/v1/auth/refresh') {
      const facilities = (world.member ? [GROUP, HOSPITAL] : left) as (typeof HOSPITAL)[]
      return json({ actor: { kind: 'staff', id: 'staff-1', email: 'demo@example.test', displayName: 'Demo Volunteer', roles: [], permissions: [], facilities, facility: facilities[0] },
        expiresAt: '2027-11-14T18:00:00.000Z', facilitySelection: 'selected' })
    }
    if (pathname.startsWith('/api/v1/outreach')) {
      if (init?.method === 'POST') world.posts++
      if (!world.member) return json({ status: 401, code, detail: 'x' }, 401)
    }
    return json([])
  }))
  return world
}
async function open(entries: readonly { readonly facilityId: string; readonly accountId: string }[], path = '/provider') {
  const queue = await import('../ehr-blue/departments/outreach/offlineQueue')
  const store = queue.memoryQueueStore()
  for (const [index, entry] of entries.entries()) await store.put({ localCommandId: `cmd-${index}`, temporaryPatientId: `tmp-${index}`, savedAt: new Date().toISOString(), state: 'waiting',
    input: { fullName: 'Demo Person', sex: 'female', ageYears: 30 }, ...entry })
  queue.setOutreachQueueStore(store)
  const { App } = await import('./App')
  render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/provider/*" element={<App />} /></Routes></MemoryRouter>)
  await screen.findByRole('button', { name: 'Sign out' })
  return { queue, store }
}
const tick = (ms = 50) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })

describe('someone whose access to an outreach group was ended', () => {
  it('reads why what they saved isn’t sent; it stays on the phone, waiting, and the request is not made for ever', async () => {
    const world = serve('OUTREACH_MEMBERSHIP_ENDED')
    const { queue, store } = await open([{ facilityId: GROUP.id, accountId: 'staff-1' }])
    expect(screen.queryByText(WORDS)).toBeNull()
    world.member = false
    let waiting: unknown
    await act(async () => { waiting = await queue.sendWaitingOutreachEntriesFor('staff-1') })
    expect(waiting).toBe(1)
    expect(await screen.findByText(WORDS)).toBeTruthy()
    expect(screen.getByText(WORDS).getAttribute('role')).toBe('alert')
    expect(document.body.textContent).not.toMatch(/sign in again/i)
    expect(await store.list()).toMatchObject([{ localCommandId: 'cmd-0', state: 'waiting' }])
    expect(world.posts).toBeLessThanOrEqual(2)
  })

  it('says it on the page of someone with no other facility too', async () => {
    const world = serve('OUTREACH_MEMBERSHIP_ENDED', [])
    const { queue } = await open([{ facilityId: GROUP.id, accountId: 'staff-1' }])
    world.member = false
    await act(async () => { await queue.sendWaitingOutreachEntriesFor('staff-1') })
    await waitFor(() => expect(screen.getByText(WORDS)).toBeTruthy())
  })

  it('says nothing where nothing of theirs for that group is kept here, whoever else’s is', async () => {
    const world = serve('OUTREACH_MEMBERSHIP_ENDED')
    await open([{ facilityId: GROUP.id, accountId: 'staff-2' }, { facilityId: HOSPITAL.id, accountId: 'staff-1' }])
    world.member = false
    const { staffApi } = await import('./api')
    await act(async () => { await staffApi.outreachCampaigns(GROUP.id).catch(() => undefined) })
    await tick()
    expect(screen.queryByText(WORDS)).toBeNull()
  })

  it.each(['/provider', '/provider/outreach'])('says how much went from this phone past its 14 days, until it is read: %s, at a hospital with no Outreach', async path => {
    serve('OUTREACH_MEMBERSHIP_ENDED').member = false
    const { clearedFor, noteCleared } = await import('../ehr-blue/departments/outreach/tabMemory')
    noteCleared('staff-1', 'registrations')
    noteCleared('staff-1', 'sensitive')
    await open([], path)
    const note = await screen.findByRole('note', { name: 'Removed from this device' })
    expect(note.textContent).toContain('Health ID never took these in the 14 days they can stay on this device: 1 registration and sensitive results for 1 person. If you have them on paper, record them again.')
    fireEvent.click(screen.getByRole('button', { name: 'OK, I’ve read this' }))
    expect(screen.queryByRole('note', { name: 'Removed from this device' })).toBeNull()
    expect(clearedFor('staff-1')).toBeNull()
  })

  it('today’s 401 says nothing of this, and signing out forgets the group', async () => {
    const world = serve('AUTHENTICATION_REQUIRED')
    const { queue } = await open([{ facilityId: GROUP.id, accountId: 'staff-1' }])
    world.member = false
    await act(async () => { await queue.sendWaitingOutreachEntriesFor('staff-1') })
    await tick()
    expect(screen.queryByText(WORDS)).toBeNull()
    expect(Object.keys(sessionStorage).filter(key => key.includes('access-ended'))).toEqual([])
  })

  it('the group’s id kept for this tab is forgotten on sign-out', async () => {
    const world = serve('OUTREACH_MEMBERSHIP_ENDED')
    await open([])
    world.member = false
    const { staffApi } = await import('./api')
    await act(async () => { await staffApi.outreachCampaigns(GROUP.id).catch(() => undefined) })
    expect(Object.keys(sessionStorage).filter(key => key.includes('access-ended'))).toHaveLength(1)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Sign out' })) })
    await waitFor(() => expect(Object.keys(sessionStorage).filter(key => key.includes('access-ended'))).toEqual([]))
  })
})

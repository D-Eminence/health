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
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', Date: new Date().toUTCString() } })

const sessionOf = (id: string, facilities: readonly (typeof HOSPITAL)[] = [HOSPITAL]) => json({
  actor: { kind: 'staff', id, email: 'demo@example.test', displayName: 'Demo Volunteer', roles: [], permissions: [], facilities, facility: facilities[0] },
  expiresAt: '2027-11-14T18:00:00.000Z', facilitySelection: 'selected' })

/** A server where the group's access ends when `member` turns false. `held`: what it says of the sign-in the browser holds by then. */
function serve(code: string, left: readonly unknown[] = [HOSPITAL]) {
  const world: { member: boolean; posts: number; held?: (path: string) => Response } = { member: true, posts: 0 }
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(url))
    if (pathname === '/api/v1/auth/session' || pathname === '/api/v1/auth/refresh') {
      if (world.held) return world.held(pathname)
      const facilities = (world.member ? [GROUP, HOSPITAL] : left) as (typeof HOSPITAL)[]
      return sessionOf('staff-1', facilities)
    }
    if (pathname.startsWith('/api/v1/outreach')) {
      if (init?.method === 'POST') world.posts++
      if (!world.member) return json({ status: 401, code, detail: 'x' }, 401)
    }
    return json([])
  }))
  return world
}
async function open(entries: readonly { readonly facilityId: string; readonly accountId: string; readonly savedAt?: string }[], path = '/provider') {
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
  it('what they saved goes after its 14 days, by Health ID\u2019s own time, once a second answer an hour later says so', async () => {
    localStorage.clear()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      serve('OUTREACH_MEMBERSHIP_ENDED').member = false
      const { store } = await open([{ facilityId: GROUP.id, accountId: 'staff-1', savedAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString() }])
      await tick()
      expect(await store.list()).toHaveLength(1)
      vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000)
      const { staffApi } = await import('./api')
      const { staffSessionGeneration } = await import('./session')
      await act(async () => { await staffApi.checkSession('staff-1', staffSessionGeneration()) })
      const { clearEndedOutreach } = await import('../ehr-blue/departments/outreach/offlineQueue')
      await act(async () => { await clearEndedOutreach() })
      expect(await store.list()).toEqual([])
    } finally { vi.useRealTimers(); localStorage.clear() }
  })

  it('what they saved goes after 14 days on the sign-in page, though they opened the app only once without the group', async () => {
    localStorage.clear()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const first = Date.now()
      serve('OUTREACH_MEMBERSHIP_ENDED').member = false
      const { store } = await open([{ facilityId: GROUP.id, accountId: 'staff-1', savedAt: new Date(first - 24 * 60 * 60 * 1000).toISOString() }])
      await tick()
      vi.stubGlobal('fetch', vi.fn(async () => json({ status: 401, code: 'AUTHENTICATION_REQUIRED', detail: 'x' }, 401)))
      const signIn = async (day: number) => {
        cleanup(); vi.resetModules(); vi.setSystemTime(first + day * 24 * 60 * 60 * 1000)
        ;(await import('../ehr-blue/departments/outreach/offlineQueue')).setOutreachQueueStore(store)
        const { App } = await import('./App')
        render(<MemoryRouter initialEntries={['/provider']}><Routes><Route path="/provider/*" element={<App />} /></Routes></MemoryRouter>)
        await tick(300)
      }
      await signIn(13)
      expect(await store.list()).toHaveLength(1)
      await signIn(15)
      expect(await store.list()).toEqual([])
    } finally { vi.useRealTimers(); localStorage.clear() }
  })

  it('the sign-in page hears what time it is at Health ID too, from the answer that nobody is signed in', async () => {
    localStorage.clear()
    vi.stubGlobal('fetch', vi.fn(async () => json({ status: 401, code: 'AUTHENTICATION_REQUIRED', detail: 'x' }, 401)))
    const { staffApi } = await import('./api')
    await staffApi.session().catch(() => undefined)
    const { clockRight } = await import('../ehr-blue/departments/outreach/tabMemory')
    expect([clockRight(Date.now()), clockRight(Date.now() + 2 * 24 * 60 * 60 * 1000)]).toEqual([true, false])
    localStorage.clear()
  })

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

  // One phone, two people: somebody else signed in in another tab, and their access to the same group had been ended.
  describe.each([
    ['someone else', () => sessionOf('staff-2')],
    ['nobody', (path: string) => (path.endsWith('refresh') ? json({ status: 403, code: 'CSRF_VALIDATION_FAILED', detail: 'x' }, 403) : json({ status: 401, code: 'AUTHENTICATION_REQUIRED', detail: 'x' }, 401))],
  ] as const)('while the browser holds the sign-in of %s', (_who, held) => {
    it('the answer says nothing about this person: nothing is said or remembered, and what they saved past its 14 days stays', async () => {
      localStorage.clear()
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const world = serve('OUTREACH_MEMBERSHIP_ENDED')
        const { queue, store } = await open([{ facilityId: GROUP.id, accountId: 'staff-1', savedAt: new Date(Date.now() - 13 * 24 * 60 * 60 * 1000).toISOString() }])
        await tick()
        vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000)
        world.member = false
        world.held = held
        const { staffSessionReadyFor, staffSessionGeneration } = await import('./session')
        expect(staffSessionReadyFor(staffSessionGeneration())).toBe(true)
        const before = world.posts
        await act(async () => { await queue.sweepOutreachQueue('staff-1', [GROUP.id, HOSPITAL.id]) })
        expect(world.posts).toBeGreaterThan(before)
        expect(await store.list()).toMatchObject([{ localCommandId: 'cmd-0', state: 'waiting' }])
        expect(await screen.findByText('Your session has ended')).toBeTruthy()
        expect(screen.queryByText(WORDS)).toBeNull()
        expect(Object.keys(sessionStorage).filter(key => key.includes('access-ended'))).toEqual([])
        // Cleared by nothing that follows either: the sign-in page clears only what is surely over.
        await act(async () => { await queue.clearEndedOutreach() })
        expect(await store.list()).toHaveLength(1)
      } finally { vi.useRealTimers(); localStorage.clear() }
    })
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

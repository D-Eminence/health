import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { PendingHealthChecks, PendingRegistration } from '../ehr-blue/departments/outreach/offlineQueue'

// Today's classic workspace: the lock is the provider's (App.tsx Gate), the same around the blue EHR.
vi.mock('../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: false }))
vi.mock('./env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('./clinicianApplicationApi', () => ({ clinicianApplicationApi: { availability: () => Promise.resolve({ open: false }) } }))

/**
 * An outreach volunteer registers people on a phone with patchy signal (owner, 13 November 2026). Back on the page after
 * the screen went off, a session check that gets no answer for want of a signal keeps the Outreach workspace open, with
 * a calm line at the top, and is made again by itself; a real answer that the session ended still ends it. Every other
 * workspace is locked as before. Signing out asks first while registrations wait on the phone; a session the server
 * ended keeps them for the same account, and no one else sees them. Every account and person here is fictional.
 */

const BANNER = 'No signal. You can keep registering. Your work stays on this phone.'
const UNCONFIRMED = 'We could not confirm your session'
const SESSION_ENDED = 'Your session has ended'
const SESSION = 'GET /api/v1/auth/session'
const REFRESH = 'POST /api/v1/auth/refresh'
const LOGOUT = 'POST /api/v1/auth/logout'
const LOGIN = 'POST /api/v1/auth/login'
const CASES = 'POST /api/v1/outreach/registration-cases'

type Answer = () => Response | Promise<Response>
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const problem = (status: number, code: string, detail: string) =>
  new Response(JSON.stringify({ type: 'about:blank', title: code, status, code, detail }), { status, headers: { 'Content-Type': 'application/problem+json' } })
/** No signal: the request never reaches Health ID (the browser's own words). */
const noSignal: Answer = () => { throw new TypeError('Failed to fetch') }

const PERMISSIONS = ['identity.patient.read', 'identity.consent.write', 'ehr.encounter.read', 'outreach.case.read', 'outreach.case.write']
const facility = { id: 'facility-1', membershipId: 'member-1', organizationId: 'org-1', name: 'Ilorin Outreach (fictional)', roles: ['clinician'], permissions: PERMISSIONS, isPrimary: true }
const sessionOf = (id = 'staff-1', displayName = 'Ada Volunteer') => () => json({
  actor: { kind: 'staff', id, email: `${id}@example.test`, displayName, roles: ['clinician'], permissions: [], facilities: [facility], facility },
  expiresAt: '2026-11-14T18:00:00.000Z',
})

/** Answers each `METHOD /path` from its queue, in order; anything else is a 418. Calls are recorded. */
function serve(routes: Record<string, Answer[]>) {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const route = `${String(init?.method ?? 'GET')} ${new URL(String(url)).pathname}`
    calls.push(route)
    const next = routes[route]?.shift()
    return next ? next() : json({ code: 'UNEXPECTED_REQUEST', detail: route }, 418)
  }))
  return calls
}

function Where() { return <output data-testid="where">{useLocation().pathname}</output> }
const where = () => screen.getByTestId('where').textContent

async function open(path: string) {
  const { App } = await import('./App')
  render(<MemoryRouter initialEntries={[path]}><Where /><Routes><Route path="/provider/*" element={<App />} /></Routes></MemoryRouter>)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy())
}

let online = true
let visibility: DocumentVisibilityState = 'visible'
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  online = true
  visibility = 'visible'
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(async () => {
  cleanup()
  const queue = await import('../ehr-blue/departments/outreach/offlineQueue')
  queue.setOutreachQueueStore(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

/** The screen goes off for `minutes`, then the volunteer looks again. */
function screenOffFor(minutes: number) {
  act(() => { visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange')) })
  act(() => { vi.advanceTimersByTime(minutes * 60_000) })
  act(() => { visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange')) })
}

/** The workspace is open: shown, not inert, and its own Sign out reachable. */
function expectWorkspaceOpen() {
  const app = document.querySelector('.staff-app')
  expect(app).toBeTruthy()
  expect(app!.closest('[hidden]')).toBeNull()
  expect(app!.closest('[inert]')).toBeNull()
  expect(screen.queryByRole('heading', { name: UNCONFIRMED })).toBeNull()
}
const banner = () => screen.queryByText(BANNER)
/** Lets what is already due run, and the page's effects attach. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
/** The browser says it is back online. */
async function backOnline() {
  await settle()
  online = true
  await act(async () => { window.dispatchEvent(new Event('online')) })
}

async function queueWith(entries: Array<Partial<PendingRegistration> & { localCommandId: string; accountId: string }>) {
  const queue = await import('../ehr-blue/departments/outreach/offlineQueue')
  const store = queue.memoryQueueStore()
  for (const entry of entries) {
    await store.put({ temporaryPatientId: `tmp_${entry.localCommandId}`, facilityId: facility.id, savedAt: new Date().toISOString(), state: 'waiting',
      input: { fullName: 'Kemi Balogun (fictional)', sex: 'female', ageYears: 30 }, ...entry })
  }
  queue.setOutreachQueueStore(store)
  return { store, queue }
}

describe('an outreach workspace back on screen with no signal', () => {
  // Health ID Outreach's own site: the only one where no signal keeps the workspace open.
  const jsdom = (globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }).jsdom
  const servedFrom = window.location.href
  beforeEach(() => { jsdom.reconfigure({ url: 'https://outreach.healthidentitydirectory.com/provider/outreach' }) })
  afterEach(() => { jsdom.reconfigure({ url: servedFrom }) })

  it('stays open with the calm line after five minutes away, instead of hiding as "could not confirm"', async () => {
    serve({ [SESSION]: [sessionOf(), noSignal, noSignal, noSignal] })
    await open('/provider/outreach')
    expect(where()).toBe('/provider/outreach')

    screenOffFor(5)

    expect(await screen.findByText(BANNER)).toBeTruthy()
    expect(screen.getByText(BANNER).getAttribute('role')).toBe('status')
    expectWorkspaceOpen()
  })

  it('asks nothing and hides nothing while the phone knows it is offline, and asks again on the online event', async () => {
    const calls = serve({ [SESSION]: [sessionOf(), sessionOf()] })
    await open('/provider/outreach')
    online = false

    screenOffFor(5)

    expect(await screen.findByText(BANNER)).toBeTruthy()
    expectWorkspaceOpen()
    expect(calls.filter(call => call === SESSION)).toHaveLength(1)
    // No timer runs while the phone says it is offline.
    await settle()
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(calls.filter(call => call === SESSION)).toHaveLength(1)

    // Signal back: the browser says so, the session is checked, and the line goes.
    await backOnline()
    await waitFor(() => expect(banner()).toBeNull())
    expect(calls.filter(call => call === SESSION)).toHaveLength(2)
    expectWorkspaceOpen()
  })

  it('checks again every 30 seconds while unanswered, without hiding the workspace, and clears the line once answered', async () => {
    const calls = serve({ [SESSION]: [sessionOf(), noSignal, noSignal, sessionOf()] })
    await open('/provider/outreach')
    screenOffFor(5)
    expect(await screen.findByText(BANNER)).toBeTruthy()
    expect(calls.filter(call => call === SESSION)).toHaveLength(2)

    await settle()
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    await waitFor(() => expect(calls.filter(call => call === SESSION)).toHaveLength(3))
    expect(banner()).toBeTruthy()
    expectWorkspaceOpen()

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    await waitFor(() => expect(banner()).toBeNull())
    expect(calls.filter(call => call === SESSION)).toHaveLength(4)
    expectWorkspaceOpen()
  })

  it('still ends the session when Health ID answers that it ended', async () => {
    serve({
      [SESSION]: [sessionOf(), noSignal, () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required')],
      [REFRESH]: [() => problem(401, 'AUTHENTICATION_REQUIRED', 'Refresh session is no longer active')],
    })
    await open('/provider/outreach')
    screenOffFor(5)
    expect(await screen.findByText(BANNER)).toBeTruthy()

    await backOnline()

    expect(await screen.findByRole('heading', { name: SESSION_ENDED })).toBeTruthy()
    expect(banner()).toBeNull()
  })

  it('is the outreach. site only, wherever on it; never the Outreach pages on another site', async () => {
    const { outreachWorkspaceShown } = await import('./App')
    expect(outreachWorkspaceShown('outreach.healthidentitydirectory.com', '/provider/patients')).toBe(true)
    expect(outreachWorkspaceShown('outreach.staging.healthidentitydirectory.com', '/provider')).toBe(true)
    expect(outreachWorkspaceShown('ehr.healthidentitydirectory.com', '/provider/outreach')).toBe(false)
    expect(outreachWorkspaceShown('ehr.healthidentitydirectory.com', '/provider/outreach/campaign-1')).toBe(false)
    expect(outreachWorkspaceShown('ehr.healthidentitydirectory.com', '/provider/clinical')).toBe(false)
    expect(outreachWorkspaceShown('lab.healthidentitydirectory.com', '/provider/laboratory')).toBe(false)
    expect(outreachWorkspaceShown('ehr.healthidentitydirectory.com', '/provider/outreach-terms')).toBe(false)
  })
})

describe('every other workspace with no signal, as today', () => {
  it('locks the EHR site\'s own Outreach page as before when it comes back with no signal', async () => {
    serve({ [SESSION]: [sessionOf(), noSignal, noSignal, noSignal] })
    await open('/provider/outreach')
    online = false

    screenOffFor(5)

    expect(await screen.findByRole('heading', { name: UNCONFIRMED })).toBeTruthy()
    expect(document.querySelector('.staff-app')?.closest('[hidden]')).toBeTruthy()
    expect(banner()).toBeNull()
  })

  it('hides the EHR workspace as "We could not confirm your session" with only Try again', async () => {
    serve({ [SESSION]: [sessionOf(), noSignal, noSignal, noSignal] })
    await open('/provider/clinical')

    screenOffFor(5)

    expect(await screen.findByRole('heading', { name: UNCONFIRMED })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(document.querySelector('.staff-app')?.closest('[hidden]')).toBeTruthy()
    expect(banner()).toBeNull()
  })

  it('hides the EHR workspace even while the phone knows it is offline, and does not open it on the online event', async () => {
    serve({ [SESSION]: [sessionOf(), noSignal, noSignal, noSignal] })
    await open('/provider')
    online = false

    screenOffFor(5)
    expect(await screen.findByRole('heading', { name: UNCONFIRMED })).toBeTruthy()

    await backOnline()
    await act(async () => { vi.advanceTimersByTime(60_000) })
    expect(screen.getByRole('heading', { name: UNCONFIRMED })).toBeTruthy()
    expect(document.querySelector('.staff-app')?.closest('[hidden]')).toBeTruthy()
    expect(banner()).toBeNull()
  })
})

describe('signing out while registrations wait on this device', () => {
  it('asks first, with Send now as the default, and signs out once they are sent', async () => {
    const calls = serve({
      [SESSION]: [sessionOf()],
      [CASES]: [() => json({ caseId: 'case-1' }, 201), () => json({ caseId: 'case-2' }, 201)],
      [LOGOUT]: [() => new Response(null, { status: 204 })],
    })
    const { store } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }, { localCommandId: 'c-2', accountId: 'staff-1' }])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText('2 registrations are saved on this device and not sent yet. Send them now, or they will be deleted when you sign out.')).toBeTruthy()
    const send = within(prompt).getByRole('button', { name: 'Send now' })
    expect(document.activeElement).toBe(send)
    // The answer that loses work comes last, in red, and says what it deletes (outreach phone review, 17 Dec 2026).
    const answers = within(prompt).getAllByRole('button')
    expect(answers.map(button => button.textContent)).toEqual(['Send now', 'Stay signed in', 'Sign out and delete 2 registrations'])
    expect(answers.at(-1)!.classList.contains('staff-sign-out-delete')).toBe(true)
    // Nothing is signed out, or deleted, before the answer.
    expect(calls).not.toContain(LOGOUT)
    expect(await store.list()).toHaveLength(2)

    fireEvent.click(send)

    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect(calls.filter(call => call === CASES)).toHaveLength(2)
    expect(calls).toContain(LOGOUT)
    expect(await store.list()).toHaveLength(0)
  })

  it('stays signed in with them kept when Send now finds no signal', async () => {
    const calls = serve({ [SESSION]: [sessionOf()], [CASES]: [noSignal] })
    const { store } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText('1 registration is saved on this device and not sent yet. Send it now, or it will be deleted when you sign out.')).toBeTruthy()
    fireEvent.click(within(prompt).getByRole('button', { name: 'Send now' }))

    expect(await within(prompt).findByText('Could not send everything yet. Stay signed in, and it will be tried again.')).toBeTruthy()
    expect(calls).not.toContain(LOGOUT)
    expect(where()).toBe('/provider/outreach')
    expect(await store.list()).toHaveLength(1)
  })

  it('signs out and deletes only this account\'s when asked to', async () => {
    const calls = serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    const { store } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }, { localCommandId: 'other-1', accountId: 'staff-2' }])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    fireEvent.click(within(prompt).getByRole('button', { name: /^Sign out and delete / }))

    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect(calls).not.toContain(CASES)
    expect((await store.list()).map(entry => entry.localCommandId)).toEqual(['other-1'])
  })

  it('has a visible "Stay signed in" that keeps everything, and moves focus to it when Send now finds no signal (finding 8)', async () => {
    const calls = serve({ [SESSION]: [sessionOf()], [CASES]: [noSignal] })
    const { store } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    fireEvent.click(within(prompt).getByRole('button', { name: 'Send now' }))
    expect(await within(prompt).findByText('Could not send everything yet. Stay signed in, and it will be tried again.')).toBeTruthy()
    const stay = within(prompt).getByRole('button', { name: 'Stay signed in' })
    expect(document.activeElement).toBe(stay)

    fireEvent.click(stay)

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls).not.toContain(LOGOUT)
    expect(where()).toBe('/provider/outreach')
    expectWorkspaceOpen()
    expect(await store.list()).toHaveLength(1)
  })

  it('still stays signed in on Escape', async () => {
    const calls = serve({ [SESSION]: [sessionOf()] })
    const { store } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    fireEvent.keyDown(prompt, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls).not.toContain(LOGOUT)
    expect(await store.list()).toHaveLength(1)
  })

  it('does not sign out by itself when Health ID refuses one on Send now: it names it, and deletes only what was asked about (finding 0)', async () => {
    const calls = serve({
      [SESSION]: [sessionOf()],
      [CASES]: [() => json({ caseId: 'case-1' }, 201),
        () => problem(409, 'OUTREACH_CAMPAIGN_CLOSED', 'The campaign is closed')],
      [LOGOUT]: [() => new Response(null, { status: 204 })],
    })
    const earlier = new Date(Date.now() - 60_000).toISOString()
    const { store } = await queueWith([
      { localCommandId: 'c-1', accountId: 'staff-1', savedAt: earlier, input: { fullName: 'Kemi Balogun (fictional)', sex: 'female', ageYears: 30 } },
      { localCommandId: 'c-2', accountId: 'staff-1', input: { fullName: 'Tunde Ade (fictional)', sex: 'male', ageYears: 52 } },
    ])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    fireEvent.click(within(prompt).getByRole('button', { name: 'Send now' }))

    // One went; Health ID said no to the other. The volunteer is still signed in, and told who and why.
    expect(await within(prompt).findByText('Health ID did not accept 1 registration. It will be deleted when you sign out. Write the details on paper or register the person again first:')).toBeTruthy()
    const refused = (await store.list()).find(entry => entry.localCommandId === 'c-2')!
    expect(refused.state).toBe('refused')
    expect(within(prompt).getByText('Tunde Ade (fictional)')).toBeTruthy()
    expect(within(prompt).getByText(new RegExp(refused.refusal!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeTruthy()
    expect(within(prompt).queryByRole('button', { name: 'Send now' })).toBeNull()
    expect(document.activeElement).toBe(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    expect(calls).not.toContain(LOGOUT)
    expect(where()).toBe('/provider/outreach')

    // Saved while the question shows (another tab, say): nobody was asked about it, so it is kept.
    await store.put({ localCommandId: 'c-3', temporaryPatientId: 'tmp_c-3', accountId: 'staff-1', facilityId: facility.id, savedAt: new Date().toISOString(),
      state: 'waiting', input: { fullName: 'Later Person (fictional)', sex: 'female', ageYears: 22 } })
    fireEvent.click(within(prompt).getByRole('button', { name: /^Sign out and delete / }))

    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect((await store.list()).map(entry => entry.localCommandId)).toEqual(['c-3'])
  })

  it('asks about registrations Health ID refused even when none wait, rather than deleting them unasked', async () => {
    const calls = serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    const { store } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1', state: 'refused', refusal: 'This campaign is finished.' }])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText(/Health ID did not accept 1 registration/)).toBeTruthy()
    expect(within(prompt).getByText(': This campaign is finished.', { exact: false })).toBeTruthy()
    expect(within(prompt).queryByRole('button', { name: 'Send now' })).toBeNull()
    expect(document.activeElement).toBe(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    expect(calls).not.toContain(LOGOUT)

    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(await store.list()).toHaveLength(1)
  })

  it('asks before deleting health checks typed and not saved (finding 3)', async () => {
    const calls = serve({ [SESSION]: [sessionOf(), sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await queueWith([])
    const draft = 'hid-outreach:health-checks:staff-1:facility-1:case-9'
    sessionStorage.setItem(draft, JSON.stringify({ changes: { systolic: '150' }, unsure: null, attempt: null }))
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText('You have health checks that aren’t saved. They will be deleted when you sign out. Stay signed in to save them first.')).toBeTruthy()
    expect(calls).not.toContain(LOGOUT)
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(sessionStorage.getItem(draft)).not.toBeNull()

    // Asked again and agreed: they go with the sign-out.
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Sign out?' })).getByRole('button', { name: 'Sign out and delete your unsaved health checks' }))
    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect(sessionStorage.getItem(draft)).toBeNull()
  })

  it('asks before deleting a registration half typed in this tab', async () => {
    const calls = serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await queueWith([])
    const draft = 'hid-outreach:new-registration:staff-1:facility-1'
    sessionStorage.setItem(draft, JSON.stringify({ fields: { fullName: 'Ada Bello (fictional)' }, language: 'en', chosenMethod: 'verbal_read_aloud',
      until: Date.now() + 30 * 60 * 1000 }))
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText('You were typing a registration that isn’t saved. It will be deleted when you sign out. Stay signed in to finish it first.')).toBeTruthy()
    expect(calls).not.toContain(LOGOUT)
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(sessionStorage.getItem(draft)).not.toBeNull()
    sessionStorage.removeItem(draft)
  })

  it('names everything the red answer deletes, the registration being typed included', async () => {
    // Its label said "2 registrations" while it also deleted the half-typed third (review of the phone round, 17 Dec 2026).
    serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }, { localCommandId: 'c-2', accountId: 'staff-1' }])
    const draft = 'hid-outreach:new-registration:staff-1:facility-1'
    sessionStorage.setItem(draft, JSON.stringify({ fields: { fullName: 'Ada Bello (fictional)' }, language: 'en', chosenMethod: 'verbal_read_aloud',
      until: Date.now() + 30 * 60 * 1000 }))
    sessionStorage.setItem('hid-outreach:health-checks:staff-1:facility-1:case-9', JSON.stringify({ changes: { systolic: '150' }, unsure: null, attempt: null }))
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getAllByRole('button').at(-1)!.textContent)
      .toBe('Sign out and delete 2 registrations, the one you were typing and your unsaved health checks')
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    // Without the health checks: the registrations and the one being typed.
    sessionStorage.removeItem('hid-outreach:health-checks:staff-1:facility-1:case-9')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(within(await screen.findByRole('alertdialog', { name: 'Sign out?' })).getByRole('button', { name: 'Sign out and delete 2 registrations and the one you were typing' })).toBeTruthy()
    sessionStorage.removeItem(draft)
  })

  it('counts sensitive results waiting on this device in the red answer', async () => {
    serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
    const sensitive = await import('../ehr-blue/departments/outreach/sensitiveQueue')
    sensitive.setOutreachSensitiveStore(sensitive.memorySensitiveStore())
    await sensitive.changeSensitive(await sensitive.outreachSensitiveStore(), { accountId: 'staff-1', facilityId: facility.id, target: { caseId: 'case-7' },
      baseVersion: null, base: null,
      tests: [{ test: 'hbsag', result: 'non_reactive', consented: true, consentMethod: 'self', guardianName: null, hivPretestCounselled: null,
        repeatedAfterInvalid: false, resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: 'Demo Tester (fictional)',
        counsellorName: 'Demo Tester (fictional)', testerTrained: true, consentNoticeVersion: null }] })
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getAllByRole('button').at(-1)!.textContent).toBe('Sign out and delete 1 registration and sensitive results for 1 person')
    expect(within(prompt).getByRole('button', { name: 'Send now' })).toBeTruthy()
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    sensitive.setOutreachSensitiveStore(null)
  })

  it('names the registration being typed when it is all the red answer deletes', async () => {
    serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await queueWith([])
    const draft = 'hid-outreach:new-registration:staff-1:facility-1'
    sessionStorage.setItem(draft, JSON.stringify({ fields: { fullName: 'Ada Bello (fictional)' }, language: 'en', chosenMethod: 'verbal_read_aloud',
      until: Date.now() + 30 * 60 * 1000 }))
    await open('/provider/outreach')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(within(await screen.findByRole('alertdialog', { name: 'Sign out?' })).getByRole('button', { name: 'Sign out and delete the registration you were typing' })).toBeTruthy()
    sessionStorage.removeItem(draft)
  })

  it('does not count a health-checks draft with no typed changes as unsaved', async () => {
    serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await queueWith([])
    sessionStorage.setItem('hid-outreach:health-checks:staff-1:facility-1:case-9', JSON.stringify({ changes: {}, unsure: { at: 1 }, attempt: null }))
    await open('/provider/outreach')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('signs out at once, asking nothing, when none wait', async () => {
    serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await queueWith([{ localCommandId: 'other-1', accountId: 'staff-2' }])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('signing out while health checks wait on this device', () => {
  const SCREENING = 'PUT /api/v1/outreach/registration-cases/case-1/screening'
  const NULLS = {
    bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
    glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
    seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
  }
  async function checksWith(entries: Array<Partial<PendingHealthChecks> & { entryId: string; personName: string }>) {
    const queue = await import('../ehr-blue/departments/outreach/offlineQueue')
    const { formOfInput, keptForm } = await import('../ehr-blue/departments/outreach/screening')
    const store = queue.memoryChecksStore()
    await store.change(() => ({ put: entries.map(entry => ({ accountId: 'staff-1', facilityId: facility.id, target: { caseId: 'case-1' },
      input: { ...NULLS, pulseBpm: 72 }, idempotencyKey: `k-${entry.entryId}`, baseVersion: null, base: null, form: keptForm(formOfInput({ ...NULLS, pulseBpm: 72 })),
      attempted: false, savedAt: new Date().toISOString(), state: 'waiting' as const, ...entry })), result: undefined }))
    queue.setOutreachChecksStore(store)
    return store
  }

  it('asks first, naming those that couldn’t be sent; Send now sends the rest, and delete removes only what was listed', async () => {
    const calls = serve({
      [SESSION]: [sessionOf()],
      [SCREENING]: [() => json({ screening: { ...NULLS, pulseBpm: 72, caseId: 'case-1', version: 1, recordedAt: '2026-12-14T09:00:00.000Z',
        recordedByMembershipId: 'member-1', updatedAt: '2026-12-14T09:00:00.000Z' } }, 201)],
      [LOGOUT]: [() => new Response(null, { status: 204 })],
    })
    await queueWith([])
    const store = await checksWith([
      { entryId: 'e-1', personName: 'Kemi Balogun (fictional)' },
      { entryId: 'e-2', personName: 'Tunde Ade (fictional)', target: { caseId: 'case-2' }, state: 'clash' },
    ])
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText('Health checks for 1 person are saved on this device and not sent yet. Send them now, or they will be deleted when you sign out.')).toBeTruthy()
    expect(within(prompt).getByText('Health checks for 1 person couldn’t be sent. They will be deleted when you sign out. Write the readings on paper first:')).toBeTruthy()
    expect(within(prompt).getByText('Tunde Ade (fictional)')).toBeTruthy()
    const send = within(prompt).getByRole('button', { name: 'Send now' })
    expect(document.activeElement).toBe(send)

    fireEvent.click(send)
    // The waiting checks went; the one someone else's beat is still asked about, and nothing signs out by itself.
    await waitFor(() => expect(within(prompt).queryByText(/are saved on this device and not sent yet/)).toBeNull())
    expect(calls.filter(call => call === SCREENING)).toHaveLength(1)
    expect(within(prompt).getByText('Tunde Ade (fictional)')).toBeTruthy()
    expect(calls).not.toContain(LOGOUT)

    // Saved while the question shows: nobody was asked about it, so it is kept.
    await store.change(all => ({ put: [{ ...all[0]!, entryId: 'e-3', personName: 'Later Person (fictional)', target: { caseId: 'case-3' }, state: 'waiting' }], result: undefined }))
    fireEvent.click(within(prompt).getByRole('button', { name: /^Sign out and delete / }))
    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect((await store.list()).map(entry => entry.entryId)).toEqual(['e-3'])
  })
})

describe('signing out at a hospital’s outreach team while its registration and health checks wait', () => {
  // A hospital membership (not an outreach group's roles): its Outreach keeps on this device too (coordinator decision A).
  const hospital = { id: 'hospital-1', membershipId: 'member-h', organizationId: 'org-h', name: 'Demo Hospital (fictional)', roles: ['outreach_officer'],
    permissions: ['outreach.registration.read', 'outreach.registration.write', 'outreach.campaign.read'], isPrimary: true }
  const hospitalSession = () => json({
    actor: { kind: 'staff', id: 'staff-1', email: 'staff-1@example.test', displayName: 'Ada Nurse', roles: ['outreach_officer'], permissions: [],
      facilities: [hospital], facility: hospital },
    expiresAt: '2026-12-14T18:00:00.000Z',
  })

  it('asks, lists the hospital’s entries, and "Sign out and delete them" removes them, leaving another account’s', async () => {
    const calls = serve({ [SESSION]: [hospitalSession], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    const { store, queue } = await queueWith([
      { localCommandId: 'h-1', accountId: 'staff-1', facilityId: hospital.id },
      { localCommandId: 'h-other', accountId: 'staff-2', facilityId: hospital.id },
    ])
    const { formOfInput, keptForm } = await import('../ehr-blue/departments/outreach/screening')
    const input = { bpSystolic: null, bpDiastolic: null, pulseBpm: 72, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
      glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
      seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null }
    const checks = queue.memoryChecksStore()
    await checks.change(() => ({ put: [{ entryId: 'hc-1', personName: 'Kemi Balogun (fictional)', accountId: 'staff-1', facilityId: hospital.id,
      target: { localCommandId: 'h-1', temporaryPatientId: 'tmp_h-1' }, input, idempotencyKey: 'k-hc-1', baseVersion: null, base: null, form: keptForm(formOfInput(input)),
      attempted: false, savedAt: new Date().toISOString(), state: 'waiting' as const }], result: undefined }))
    queue.setOutreachChecksStore(checks)
    await open('/provider/outreach')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText('1 registration is saved on this device and not sent yet. Send it now, or it will be deleted when you sign out.')).toBeTruthy()
    expect(within(prompt).getByText('Health checks for 1 person are saved on this device and not sent yet. Send them now, or they will be deleted when you sign out.')).toBeTruthy()
    expect(calls).not.toContain(LOGOUT)

    fireEvent.click(within(prompt).getByRole('button', { name: /^Sign out and delete / }))
    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect(calls).not.toContain(CASES)
    expect((await store.list()).map(entry => entry.localCommandId)).toEqual(['h-other'])
    expect(await checks.list()).toEqual([])
    queue.setOutreachChecksStore(null)
  })
})

describe('signing out with test results typed and not saved', () => {
  it.each([
    [false, 'You have test results that aren’t saved. They will be deleted when you sign out. Stay signed in to save them first.', 'Sign out and delete your unsaved test results'],
    [true, 'You have health checks and test results that aren’t saved. They will be deleted when you sign out. Stay signed in to save them first.',
      'Sign out and delete your unsaved health checks and test results'],
  ])('the question names them (with health checks typed too: %s)', async (checksToo, text, button) => {
    serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await queueWith([])
    await open('/provider/outreach')
    const typed = await import('../ehr-blue/departments/outreach/tabMemory')
    typed.unsavedSensitiveTests.current = true
    typed.unsavedHealthChecks.current = checksToo
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
      const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
      expect(within(prompt).getByText(text)).toBeTruthy()
      expect(within(prompt).getByRole('button', { name: button })).toBeTruthy()
    } finally {
      typed.unsavedSensitiveTests.current = false
      typed.unsavedHealthChecks.current = false
    }
  })
})

describe('the page shown once Health ID ended the session', () => {
  const result = (accountId: string, state: 'waiting' | 'refused' = 'waiting') => ({
    entryId: `s-${accountId}`, accountId, facilityId: facility.id, target: { caseId: 'case-1' }, personName: 'Kemi Balogun (fictional)', tests: [{ test: 'hiv', result: 'reactive' }],
    idempotencyKey: 'key-1', attempted: false, baseVersion: null, base: null, savedAt: new Date().toISOString(), keptAt: new Date().toISOString(), state,
  })
  const RESULTS = 'Results saved on this phone aren’t sent yet. Sign in with the same account to send them.'
  const REGISTRATIONS = 'Registrations saved on this phone aren’t sent yet. Sign in with the same account to send them.'
  const BOTH = 'Registrations and results saved on this phone aren’t sent yet. Sign in with the same account to send them.'

  it.each([
    ['results', [], [result('staff-1')], RESULTS],
    ['a registration', ['staff-1'], [], REGISTRATIONS],
    ['both', ['staff-1'], [result('staff-1')], BOTH],
    ['nothing', [], [], ''],
    ['another account’s only', ['staff-2'], [result('staff-2')], ''],
    ['only a result Health ID refused', [], [result('staff-1', 'refused')], ''],
  ] as const)('says what still waits on this phone, never who or which test: %s', async (_what, registrations, results, text) => {
    serve({
      [SESSION]: [sessionOf(), () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required')],
      [REFRESH]: [() => problem(401, 'AUTHENTICATION_REQUIRED', 'Refresh session is no longer active')],
    })
    await queueWith(registrations.map(accountId => ({ localCommandId: `c-${accountId}`, accountId })))
    const sensitive = await import('../ehr-blue/departments/outreach/sensitiveQueue')
    const store = sensitive.memorySensitiveStore()
    await store.change(() => ({ put: results as never, result: undefined }))
    sensitive.setOutreachSensitiveStore(store)
    try {
      await open('/provider/outreach')
      screenOffFor(5)
      const heading = await screen.findByRole('heading', { name: SESSION_ENDED })
      const page = heading.closest('section')!
      await waitFor(() => expect(within(page).getByRole('status').textContent).toBe(text))
      await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
      expect(within(page).getByRole('status').textContent).toBe(text)
      expect(document.activeElement).toBe(heading)
      expect(page.textContent).not.toMatch(/Kemi|hiv|reactive/i)
    } finally { sensitive.setOutreachSensitiveStore(null) }
  })
})

describe('what is saved on this device can’t be read just now', () => {
  const jsdom = (globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }).jsdom
  const servedFrom = window.location.href
  const on = (site: string) => jsdom.reconfigure({ url: `https://${site}.healthidentitydirectory.com/provider/outreach` })
  afterEach(() => { jsdom.reconfigure({ url: servedFrom }) })
  const SAVED = 'What is saved on this device can’t be read just now, and may not be sent yet.'
  const STAYS = 'If you sign out, what can’t be read stays here until you sign in again with the same account.'
  const closeAndOpen = (until = '') => `${SAVED} Stay signed in${until}, make room on the device, then close this page and open Outreach again. ${STAYS}`
  const OWN_ON_PAGE = `${SAVED} What is listed here may be on this page only: stay signed in, and keep this page open until it is sent. Make room on the device. If you sign out, what can’t be read stays here until you sign in again with the same account.`
  const FOR_OTHERS = 'Something recorded here by someone else, or at another place, is on this page only. Keep this page open, and don’t clear the browser: it is sent once the person who recorded it is signed in here again at the same place.'
  const REOPEN = /open Outreach again|close this page/
  /** What this account keeps can't be read. */
  async function unreadQueue() {
    const { store, queue } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
    queue.setOutreachQueueStore({ ...store, durable: true, list: () => Promise.reject(new Error('IndexedDB request failed')) })
    return { store }
  }

  it('signing out asks first, never as if nothing were kept, and deletes none of it', async () => {
    on('outreach')
    const calls = serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    const { store } = await unreadQueue()
    await open('/provider/outreach')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    let prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText(closeAndOpen())).toBeTruthy()
    expect(within(prompt).getAllByRole('button').map(button => button.textContent)).toEqual(['Stay signed in', 'Sign out anyway'])
    expect(document.activeElement).toBe(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay signed in' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls).not.toContain(LOGOUT)
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    fireEvent.click(within(prompt).getByRole('button', { name: 'Sign out anyway' }))
    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect(calls).toContain(LOGOUT)
    expect(await store.list()).toHaveLength(1)
  })

  /** Health checks of `accounts` the page alone holds, as the phone's own can't be opened. */
  async function pageHolds(queue: Awaited<ReturnType<typeof queueWith>>['queue'], accounts = ['staff-1'], state = 'waiting') {
    const store = queue.memoryChecksStore()
    await store.change(() => ({ put: accounts.map(accountId => ({ entryId: `h-${accountId}`, accountId, facilityId: facility.id, target: { caseId: 'case-1' }, personName: 'Person 5', savedAt: new Date().toISOString(), state })) as never, result: undefined }))
    queue.setOutreachChecksStore(store)
    const { noteStandIn } = await import('../ehr-blue/departments/outreach/offlineDb')
    noteStandIn('checks', true)
  }

  it('signing out never says that what the page alone holds is saved on this device', async () => {
    on('outreach')
    serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await pageHolds((await queueWith([])).queue)
    await open('/provider/outreach')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText(OWN_ON_PAGE)).toBeTruthy()
    expect(prompt.textContent).not.toMatch(REOPEN)
    expect(within(prompt).getByText('Health checks for 1 person are not sent yet. Send them now, or they will be deleted when you sign out.')).toBeTruthy()
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay signed in' }))
  })

  it.each([['alone', ['staff-2'], 'outreach'], ['beside this account’s own', ['staff-1', 'staff-2'], 'outreach'], ['alone, on the hospital EHR’s site', ['staff-2'], 'ehr']] as const)('where the page alone holds something of someone else’s (%s), signing out says to keep it open, never to open Outreach again', async (_, accounts, site) => {
    on(site)
    const calls = serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    const { queue } = await queueWith([])
    await pageHolds(queue, [...accounts])
    await open('/provider/outreach')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
    expect(within(prompt).getByText(FOR_OTHERS)).toBeTruthy()
    expect(within(prompt).getByText(accounts.length > 1 ? OWN_ON_PAGE : `${SAVED} Make room on the device. ${STAYS}`)).toBeTruthy()
    expect(prompt.textContent).not.toMatch(REOPEN)
    expect(prompt.textContent).not.toMatch(/Person 5/)
    fireEvent.click(within(prompt).getByRole('button', { name: /^Sign out / }))
    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
    expect(calls).toContain(LOGOUT)
    // Theirs is still on the page, to be sent once they are signed in here again.
    expect((await (await queue.outreachChecksStore()).list()).map(entry => entry.accountId)).toEqual(['staff-2'])
  })

  it.each([['all of it taken', () => json({ caseId: 'case-1' }, 201), 'What was listed here is sent.', 'Sign out anyway'],
    ['one refused', () => problem(422, 'OUTREACH_CONSENT_GUARDIAN_REQUIRED', 'x'), 'What could be sent is sent.', 'Sign out and delete 1 registration']] as const)(
    '“Send now” says what became of what was listed (%s), beside what can’t be read: never that it couldn’t be sent', async (_, answer, said, last) => {
      on('outreach')
      serve({ [SESSION]: [sessionOf()], [CASES]: [answer] })
      await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
      const sensitive = await import('../ehr-blue/departments/outreach/sensitiveQueue')
      sensitive.setOutreachSensitiveStore({ ...sensitive.memorySensitiveStore(), durable: true, list: () => Promise.reject(new Error('IndexedDB request failed')) })
      await open('/provider/outreach')
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
      const prompt = await screen.findByRole('alertdialog', { name: 'Sign out?' })
      expect(within(prompt).getByText(closeAndOpen(' until what is listed here is sent'))).toBeTruthy()
      fireEvent.click(within(prompt).getByRole('button', { name: 'Send now' }))
      expect((await within(prompt).findByRole('status')).textContent).toBe(said)
      expect(within(prompt).getByText(closeAndOpen())).toBeTruthy()
      expect(within(prompt).getAllByRole('button').map(button => button.textContent)).toEqual(['Stay signed in', last])
      expect(document.activeElement).toBe(within(prompt).getByRole('button', { name: 'Stay signed in' }))
      sensitive.setOutreachSensitiveStore(null)
    })

  it('is asked only in the session Sign out was pressed in: one that ended meanwhile, and the same account signed in again, stays signed in and is asked nothing', async () => {
    on('outreach')
    const calls = serve({
      [SESSION]: [sessionOf(), () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required')],
      [REFRESH]: [() => problem(401, 'AUTHENTICATION_REQUIRED', 'Refresh session is no longer active')],
      [LOGIN]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })],
    })
    const { store, queue } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
    let refuse: (reason: Error) => void = () => undefined
    let looks = false
    queue.setOutreachQueueStore({ ...store, durable: true, list: () => {
      if (!looks) return store.list()
      looks = false
      return new Promise((_, reject) => { refuse = reject })
    } })
    await open('/provider/outreach')
    await settle()
    looks = true
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(looks).toBe(false))
    screenOffFor(5)
    expect(await screen.findByRole('heading', { name: SESSION_ENDED })).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: 'Sign in again' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Work email' }), { target: { value: 'ada@example.test' } })
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'correct horse battery staple' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy()
    // The look made for that sign-out fails only now; the next can read it all.
    await act(async () => { refuse(new Error('IndexedDB request failed')); await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(calls).not.toContain(LOGOUT)
    expectWorkspaceOpen()
  })

  it('on any other site, where this account keeps nothing for Outreach, signing out asks nothing', async () => {
    on('lab')
    serve({ [SESSION]: [sessionOf()], [LOGOUT]: [() => new Response(null, { status: 204 })] })
    await unreadQueue()
    await open('/provider/outreach')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(where()).toBe('/provider/sign-in'))
  })

  const PHONE = 'What is saved on this phone can’t be read just now. Make room on the phone'
  const ON_PAGE = 'Results not sent yet may be on this page only. Keep this page open, and sign in here with the same account to send them.'
  it.each([
    ['nothing on this page', [], 'waiting', `${PHONE}, then close this page, open Outreach again and sign in with the same account.`],
    ['results of theirs on this page', ['staff-1'], 'waiting', `${ON_PAGE} ${PHONE}.`],
    ['results of theirs on this page that aren’t sent by themselves', ['staff-1'], 'refused', `Something you recorded may be on this page only. Keep this page open, and sign in here with the same account. ${PHONE}.`],
    ['someone else’s on this page', ['staff-2'], 'waiting', `${PHONE}. ${FOR_OTHERS}`],
    ['both', ['staff-1', 'staff-2'], 'waiting', `${ON_PAGE} ${PHONE}. ${FOR_OTHERS}`],
  ] as const)('once the session has ended, says what to do: %s', async (_, accounts, state, words) => {
    on('outreach')
    serve({
      [SESSION]: [sessionOf(), () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required')],
      [REFRESH]: [() => problem(401, 'AUTHENTICATION_REQUIRED', 'Refresh session is no longer active')],
    })
    if (accounts.length) await pageHolds((await queueWith([])).queue, [...accounts], state)
    else await unreadQueue()
    await open('/provider/outreach')
    screenOffFor(5)
    const page = (await screen.findByRole('heading', { name: SESSION_ENDED })).closest('section')!
    await waitFor(() => expect(within(page).getByRole('status').textContent).toBe(words))
    if (accounts.length) expect(page.textContent).not.toMatch(REOPEN)
  })

  it('says it on the hospital EHR’s site too, for an account this device kept Outreach’s offline facts of', async () => {
    on('ehr')
    serve({
      [SESSION]: [sessionOf(), () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required')],
      [REFRESH]: [() => problem(401, 'AUTHENTICATION_REQUIRED', 'Refresh session is no longer active')],
    })
    await pageHolds((await queueWith([])).queue)
    await open('/provider/outreach')
    const { outreachSnapshotOf, readOutreachSnapshot, saveOutreachSnapshot } = await import('../ehr-blue/departments/outreach/offlineStart')
    saveOutreachSnapshot(outreachSnapshotOf({ actorId: 'staff-1', displayName: 'Ada Volunteer', facilityId: facility.id, facilityName: facility.name, healthChecksServed: true, campaigns: [] }))
    expect(readOutreachSnapshot()?.actorId).toBe('staff-1')
    screenOffFor(5)
    const page = (await screen.findByRole('heading', { name: SESSION_ENDED })).closest('section')!
    await waitFor(() => expect(within(page).getByRole('status').textContent).toBe(`${ON_PAGE} ${PHONE.replaceAll('phone', 'device')}.`))
    expect(readOutreachSnapshot()).toBeNull()
  })

  it('once the session has ended on the hospital EHR’s site, which computers open too: “device”, not “phone”', async () => {
    on('ehr')
    serve({
      [SESSION]: [sessionOf(), () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required')],
      [REFRESH]: [() => problem(401, 'AUTHENTICATION_REQUIRED', 'Refresh session is no longer active')],
    })
    await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
    await open('/provider/outreach')
    screenOffFor(5)
    const page = (await screen.findByRole('heading', { name: SESSION_ENDED })).closest('section')!
    await waitFor(() => expect(within(page).getByRole('status').textContent)
      .toBe('Registrations saved on this device aren’t sent yet. Sign in with the same account to send them.'))
  })
})

describe('a session Health ID ended while registrations wait', () => {
  it('keeps them on the phone for the same account to send after signing in again; another account never sees or sends them', async () => {
    const calls = serve({
      [SESSION]: [sessionOf(), () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required')],
      [REFRESH]: [() => problem(401, 'AUTHENTICATION_REQUIRED', 'Refresh session is no longer active')],
    })
    const { store, queue } = await queueWith([{ localCommandId: 'c-1', accountId: 'staff-1' }])
    await open('/provider/outreach')

    screenOffFor(5)
    expect(await screen.findByRole('heading', { name: SESSION_ENDED })).toBeTruthy()

    // Nothing was deleted, and nothing was sent.
    expect((await store.list()).map(entry => entry.localCommandId)).toEqual(['c-1'])
    expect(calls).not.toContain(CASES)
    // Another person signed in on this device: none of it is theirs to see or send.
    expect(await queue.waitingOutreachEntriesFor('staff-2')).toBe(0)
    expect(await queue.sendWaitingOutreachEntriesFor('staff-2')).toBe(0)
    expect(calls).not.toContain(CASES)
    expect(await store.list()).toHaveLength(1)
    // The same volunteer again: theirs still wait, to be sent.
    expect(await queue.waitingOutreachEntriesFor('staff-1')).toBe(1)
  })
})


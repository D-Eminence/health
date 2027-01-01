import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEMO_HOSPITAL, REQUESTS, SESSION, accountButton, facility, homeHeading, json, openStaffApp, problem, serve, sessionAt, withFramePages,
} from './blueHarness'

/**
 * A page's dialog is drawn beside the page, at the end of the workspace, and never outlives it: while the session is
 * checked it is hidden and can't be used, as the page is; it is there again once the session holds; and it is gone when
 * the person signs out, the session ended, or someone else signed in. Every account, facility and patient is fictional.
 */
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))

const PATIENT = 'Patient One, HID-ZDEMAAA2'
const many = <T,>(answer: T, count = 8): T[] => Array.from({ length: count }, () => answer)
const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', ['identity.consent.write'])
const someoneElse = () => json({ actor: { id: 'staff-demo-2', email: 'second.clinician@example.test', displayName: 'Second Clinician', roles: ['clinician'],
  permissions: [], facilities: [demo], facility: demo }, expiresAt: '2026-11-30T12:00:00.000Z' })
const pressed = vi.fn()

// The app's first reading takes the longest: not a test's own time.
beforeAll(async () => { await import('../../../staff/App'); await import('../../../ehr-blue/EhrBlueApp') }, 90_000)

let visibility: DocumentVisibilityState = 'visible'
let now = 1_000_000
beforeEach(() => {
  vi.resetModules()
  visibility = 'visible'
  now = 1_000_000
  pressed.mockClear()
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.spyOn(Date, 'now').mockImplementation(() => now)
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules() })

/** Away for over a minute, then back: the session is checked. */
const backAfterAMinute = () => act(() => {
  visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange'))
  now += 61_000
  visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange'))
})

describe.each(['dialog', 'drawer'] as const)('a %s open on a page of the workspace', kind => {
  async function openPage(routes: Parameters<typeof serve>[0]) {
    // The app's own copy of the kit, after resetModules. A page with a dialog open on it, a patient's details in it.
    const { Drawer, Modal } = await import('../../../kasuwa/interactive')
    const Layer = kind === 'dialog' ? Modal : Drawer
    withFramePages(() => [{ path: 'payments-example', label: 'Payments', group: 'Work', status: 'live', element: <><h1>Payments</h1>
      <Layer open onClose={pressed} title="Take payment" footer={<button type="button" onClick={pressed}>Save payment</button>}><p>{PATIENT}</p></Layer></> }])
    serve({ [REQUESTS]: many(() => json([])), ...routes })
    await openStaffApp('/provider/payments-example')
    await screen.findByRole('dialog', { name: 'Take payment' })
    expect(screen.getByText(PATIENT).closest('[hidden], [inert]')).toBeNull()
  }

  it('is hidden and can’t be used while the session is checked', async () => {
    await openPage({ [SESSION]: [sessionAt(demo, [demo]), () => json({})] })
    backAfterAMinute()
    const tryAgain = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText(PATIENT).closest('[hidden]')).not.toBeNull()
    expect(screen.getByText(PATIENT).closest('[inert]')).not.toBeNull()
    // Its keys stand down: Tab is the browser's, on the lock screen.
    act(() => { tryAgain.focus() })
    expect(fireEvent.keyDown(tryAgain, { key: 'Tab' })).toBe(true)
    expect(document.activeElement).toBe(tryAgain)
    // And Escape closes nothing behind it, so what was typed there is kept.
    fireEvent.keyDown(tryAgain, { key: 'Escape' })
    expect(pressed).not.toHaveBeenCalled()
  })

  it('is there again once the session holds', async () => {
    await openPage({ [SESSION]: [sessionAt(demo, [demo]), () => json({}), sessionAt(demo, [demo])] })
    backAfterAMinute()
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    const layer = await screen.findByRole('dialog', { name: 'Take payment' })
    expect(layer.closest('[hidden], [inert]')).toBeNull()
  })

  it('is gone when the session ended while the person was away', async () => {
    const ended = many(() => problem(401, 'SESSION_REQUIRED', 'Sign in again.'))
    await openPage({ [SESSION]: [sessionAt(demo, [demo]), ...ended], 'POST /api/v1/auth/refresh': ended })
    backAfterAMinute()
    await waitFor(() => expect(screen.queryByText(PATIENT)).toBeNull())
  })

  it('is gone when someone else is signed in on return', async () => {
    await openPage({ [SESSION]: [sessionAt(demo, [demo]), ...many(someoneElse)] })
    backAfterAMinute()
    await waitFor(() => expect(screen.queryByText(PATIENT)).toBeNull())
  })

  it('is gone after Sign out', async () => {
    await openPage({ [SESSION]: [sessionAt(demo, [demo])], 'POST /api/v1/auth/logout': [() => new Response(null, { status: 204 })] })
    fireEvent.click(accountButton())
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(screen.queryByText(PATIENT)).toBeNull())
  })
})

describe('Home’s own drawer', () => {
  it('is hidden under the session check', async () => {
    withFramePages()
    serve({ [REQUESTS]: many(() => json([])), [SESSION]: [sessionAt(demo, [demo]), () => json({})] })
    await openStaffApp('/provider')
    await screen.findByRole('heading', { level: 1, name: homeHeading() })
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const drawer = await screen.findByRole('dialog', { name: 'Edit shortcuts' })
    expect(within(drawer).getByRole('button', { name: 'Done' })).toBeTruthy()
    backAfterAMinute()
    await screen.findByRole('button', { name: 'Try again' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(drawer.closest('[hidden]')).not.toBeNull()
    expect(drawer.closest('[inert]')).not.toBeNull()
  })
})

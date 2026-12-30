import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import { SignIn } from './SignIn'
import { focusWhenShown } from '../../__tests__/focusWhenShown'

const calls = vi.hoisted(() => ({ login: vi.fn(), completeSignIn: vi.fn(), verifyMfa: vi.fn(),
  loginAction: vi.fn((_hostname: string) => 'staff-login'),
  state: { status: 'signed-out' } as { status: string; reason?: string; session?: unknown } }))

vi.mock('../App', () => ({ useStaff: () => ({ state: calls.state, login: calls.login, completeSignIn: calls.completeSignIn,
  verifyMfa: calls.verifyMfa }) }))
vi.mock('../env', () => ({ getEnvironment: () => ({ turnstileSiteKey: 'test-site-key' }) }))
vi.mock('../../productHostname', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  staffLoginAction: calls.loginAction,
}))

/** Serves the page from another host, as a product site would (jsdom's own is localhost). */
const jsdom = (globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }).jsdom
const servedFrom = window.location.href
function serveFrom(hostname: string) { jsdom.reconfigure({ url: `https://${hostname}/provider/sign-in` }) }

beforeEach(() => { vi.clearAllMocks(); calls.state = { status: 'signed-out' } })

// Clinician self sign-up's way in (hid-system ADR-066) asks Identity whether intake is open.
const clinician = vi.hoisted(() => ({ availability: vi.fn() }))
vi.mock('../clinicianApplicationApi', () => ({ clinicianApplicationApi: clinician }))
beforeEach(() => { clinician.availability.mockReset(); clinician.availability.mockResolvedValue({ open: false }) })
afterEach(() => { vi.unstubAllGlobals(); jsdom.reconfigure({ url: servedFrom }) })

it('renews the consumed provider login challenge while preserving credentials on failure', async () => {
  const challengeCallbacks: Array<(token: string) => void> = []
  const remove = vi.fn()
  const renderChallenge = vi.fn((_host: HTMLElement, options: Record<string, unknown>) => {
    challengeCallbacks.push(options.callback as (token: string) => void)
    return `widget-${challengeCallbacks.length}`
  })
  vi.stubGlobal('turnstile', { render: renderChallenge, remove, reset: vi.fn() })
  calls.login.mockRejectedValueOnce(new HidApiError(401, 'Wrong password', { code: 'INVALID_CREDENTIALS' }))

  render(<MemoryRouter><SignIn /></MemoryRouter>)
  await waitFor(() => expect(renderChallenge).toHaveBeenCalledTimes(1))

  fireEvent.change(screen.getByRole('textbox', { name: 'Work email' }), { target: { value: 'clinician@example.test' } })
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'saved-typed-password' } })
  act(() => challengeCallbacks[0]?.('first-token'))
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'That email address or password isn’t right. Try again.')
  await waitFor(() => expect(renderChallenge).toHaveBeenCalledTimes(2))
  expect(remove).toHaveBeenCalledWith('widget-1')
  expect(calls.login).toHaveBeenCalledWith('clinician@example.test', 'saved-typed-password', 'first-token')
  expect((screen.getByRole('textbox', { name: 'Work email' }) as HTMLInputElement).value).toBe('clinician@example.test')
  expect((screen.getByLabelText(/^Password/) as HTMLInputElement).value).toBe('saved-typed-password')
  expect(screen.getByRole('button', { name: 'Sign in' })).toHaveProperty('disabled', true)

  act(() => challengeCallbacks[1]?.('fresh-token'))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toHaveProperty('disabled', false))
})

it('asks the challenge for the sign-in action of the host the portal is served on', async () => {
  calls.loginAction.mockReturnValue('ocr-login')
  const renderChallenge = vi.fn((_host: HTMLElement, _options: Record<string, unknown>) => 'widget-1')
  vi.stubGlobal('turnstile', { render: renderChallenge, remove: vi.fn(), reset: vi.fn() })

  render(<MemoryRouter><SignIn /></MemoryRouter>)
  await waitFor(() => expect(renderChallenge).toHaveBeenCalledTimes(1))

  expect(renderChallenge.mock.calls[0]?.[1]).toMatchObject({ action: 'ocr-login' })
  expect(calls.loginAction).toHaveBeenCalledWith(window.location.hostname)
})

/** Each product site has its own password recovery and facility sign-up, which hid-system accepts there. */
it.each(['lab.healthidentitydirectory.com', 'pharmacy.healthidentitydirectory.com', 'migrate.healthidentitydirectory.com',
  'outreach.healthidentitydirectory.com', 'ehr.healthidentitydirectory.com', 'lab.staging.healthidentitydirectory.com',
  'ehr.staging.healthidentitydirectory.com'])('on %s, password recovery and facility sign-up are the site’s own', hostname => {
  serveFrom(hostname)
  vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })

  render(<MemoryRouter><SignIn /></MemoryRouter>)

  expect(screen.getByRole('link', { name: 'Forgot your password?' }).getAttribute('href')).toBe('/provider/recover')
  expect(screen.getByRole('link', { name: 'Set up your facility' }).getAttribute('href')).toBe('/provider/enroll')
  expect(screen.queryByText(/main Health ID site/)).toBeNull()
})

it.each([
  ['app.healthidentitydirectory.com', 'https://ehr.healthidentitydirectory.com/provider/sign-in'],
  ['admin.healthidentitydirectory.com', 'https://ehr.healthidentitydirectory.com/provider/sign-in'],
])('on %s, which serves no staff pages, opens the EHR site’s sign-in at once, with no step of its own and no form hid-system would refuse', (hostname, ehr) => {
  const replace = vi.fn()
  vi.stubGlobal('location', { ...window.location, hostname, replace })
  vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })

  render(<MemoryRouter initialEntries={['/provider/sign-in']}><SignIn /></MemoryRouter>)

  expect(replace).toHaveBeenCalledTimes(1)
  expect(replace).toHaveBeenCalledWith(ehr)
  expect(screen.getByRole('status').textContent).toBe('Opening Health ID EHR…')
  expect(screen.getByRole('link', { name: 'Go to Health ID EHR' }).getAttribute('href')).toBe(ehr)
  expect(screen.queryByRole('heading')).toBeNull()
  expect(screen.queryByText(/continue/i)).toBeNull()
  expect(screen.queryByLabelText('Work email')).toBeNull()
  expect((window as unknown as { turnstile: { render: ReturnType<typeof vi.fn> } }).turnstile.render).not.toHaveBeenCalled()
})

it.each(['staging.healthidentitydirectory.com', 'ehr.healthidentitydirectory.com', 'lab.healthidentitydirectory.com'])(
  'on %s keeps its own staff sign-in form, and opens nothing else', hostname => {
    const replace = vi.fn()
    vi.stubGlobal('location', { ...window.location, hostname, replace })
    vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })
    render(<MemoryRouter><SignIn /></MemoryRouter>)
    expect(screen.getByLabelText(/Work email/)).toBeTruthy()
    expect(screen.queryByText('Opening Health ID EHR…')).toBeNull()
    expect(replace).not.toHaveBeenCalled()
  })

it.each(['staging.healthidentitydirectory.com', 'localhost'])('on %s keeps facility sign-up on this site', hostname => {
  if (hostname !== 'localhost') serveFrom(hostname)
  vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })

  render(<MemoryRouter><SignIn /></MemoryRouter>)

  expect(screen.getByRole('link', { name: 'Set up your facility' }).getAttribute('href')).toBe('/provider/enroll')
})

it('keeps password recovery on this site where the portal is not a product site', async () => {
  vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })

  render(<MemoryRouter><SignIn /></MemoryRouter>)

  expect(screen.getByRole('link', { name: 'Forgot your password?' }).getAttribute('href')).toBe('/provider/recover')
  expect(screen.queryByText(/Password resets are done on the main Health ID site/)).toBeNull()
})

it.each([
  [260, 'compact'],
  [320, 'normal'],
  [0, 'normal'],
])('fits the security check into a %ipx slot with the %s widget', async (slot, size) => {
  // Cloudflare's normal widget is 300px wide; at 320px the sign-in column leaves 280px.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => slot })
  const renderChallenge = vi.fn((_host: HTMLElement, _options: Record<string, unknown>) => 'widget-1')
  vi.stubGlobal('turnstile', { render: renderChallenge, remove: vi.fn(), reset: vi.fn() })
  try {
    render(<MemoryRouter><SignIn /></MemoryRouter>)
    await waitFor(() => expect(renderChallenge).toHaveBeenCalledTimes(1))
    expect(renderChallenge.mock.calls[0]?.[1]).toMatchObject({ size })
  } finally { Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth') }
})

describe('a sign-in that Identity ended for want of an authenticator (403 STAFF_MFA_REQUIRED)', () => {
  const NOTICE = 'Staff now need a code from an authenticator app to sign in. Sign in again to set one up, or to use the one you have.'

  it.each([
    ['signed out at load', 'signed-out'],
    ['ended mid-session', 'ended'],
  ])('says an authenticator code is now needed when it was %s', (_label, status) => {
    calls.state = { status, reason: 'mfa-required' }
    vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })
    render(<MemoryRouter><SignIn /></MemoryRouter>)

    const notice = screen.getByRole('status')
    // An info notice: its intent is said before it, and nothing else shares the status role.
    expect(notice.textContent).toBe(`Info: ${NOTICE}`)
    expect(notice.getAttribute('data-intent')).toBe('info')
    expect(screen.getByRole('heading', { name: 'Welcome back.' })).toBeTruthy()
  })

  it.each([['signed-out'], ['ended']])('says nothing of authenticators for a session %s otherwise', status => {
    calls.state = { status }
    vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })
    render(<MemoryRouter><SignIn /></MemoryRouter>)

    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText(/authenticator/)).toBeNull()
  })
})

describe('clinician self sign-up from the provider sign-in page (hid-system ADR-066)', () => {
  it('offers clinician sign-up while Identity says it is open', async () => {
    clinician.availability.mockResolvedValueOnce({ open: true })
    vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })
    render(<MemoryRouter><SignIn /></MemoryRouter>)
    expect((await screen.findByRole('link', { name: 'Sign up as a clinician' })).getAttribute('href')).toBe('/provider/join')
    expect(screen.getByRole('link', { name: 'Check your application' }).getAttribute('href')).toBe('/provider/join/status')
  })

  it('says clinician sign-up is not open yet otherwise', async () => {
    vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })
    render(<MemoryRouter><SignIn /></MemoryRouter>)
    expect(await screen.findByText(/Clinician sign-up isn't open yet\./)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Sign up as a clinician' })).toBeNull()
  })

  it('tells an applicant not yet approved where to check the application (403 NO_ACTIVE_FACILITY_MEMBERSHIP)', async () => {
    const callbacks: Array<(token: string) => void> = []
    vi.stubGlobal('turnstile', { render: vi.fn((_host: HTMLElement, options: Record<string, unknown>) => {
      callbacks.push(options.callback as (token: string) => void)
      return `widget-${callbacks.length}`
    }), remove: vi.fn(), reset: vi.fn() })
    const detail = 'Your account has no active facility membership. Ask your organization administrator for access.'
    calls.login.mockRejectedValueOnce(new HidApiError(403, detail, { code: 'NO_ACTIVE_FACILITY_MEMBERSHIP' }))
    render(<MemoryRouter><SignIn /></MemoryRouter>)
    await waitFor(() => expect(callbacks).toHaveLength(1))
    fireEvent.change(screen.getByRole('textbox', { name: 'Work email' }), { target: { value: 'ada@example.test' } })
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a-long-enough-password' } })
    act(() => callbacks[0]?.('token-1'))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    expect((await screen.findByRole('alert')).textContent).toBe('You aren’t part of a facility or outreach group yet.')
    const applied = screen.getByText(/Applied as a doctor or nurse\? You can sign in once your application is approved\./)
    expect(within(applied).getByRole('link', { name: 'Check your application' }).getAttribute('href')).toBe('/provider/join/status')
  })

  it('points nobody to a clinician application on Novu, which has none', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    try {
      const callbacks: Array<(token: string) => void> = []
      vi.stubGlobal('turnstile', { render: vi.fn((_host: HTMLElement, options: Record<string, unknown>) => {
        callbacks.push(options.callback as (token: string) => void)
        return `widget-${callbacks.length}`
      }), remove: vi.fn(), reset: vi.fn() })
      const detail = 'Your account has no active facility membership. Ask your organization administrator for access.'
      calls.login.mockRejectedValueOnce(new HidApiError(403, detail, { code: 'NO_ACTIVE_FACILITY_MEMBERSHIP' }))
      render(<MemoryRouter><SignIn /></MemoryRouter>)
      await waitFor(() => expect(callbacks).toHaveLength(1))
      fireEvent.change(screen.getByRole('textbox', { name: 'Work email' }), { target: { value: 'ada@example.test' } })
      fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a-long-enough-password' } })
      act(() => callbacks[0]?.('token-1'))
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

      expect((await screen.findByRole('alert')).textContent).toBe('You aren’t part of a facility or outreach group yet.')
      expect(await screen.findByText(/Clinician sign-up isn't open yet\./)).toBeTruthy()
      expect(screen.queryByText(/Applied as a doctor or nurse/)).toBeNull()
      expect(screen.queryByRole('link', { name: /clinician application|Check your application/ })).toBeNull()
    } finally { vi.unstubAllEnvs() }
  })
})

/**
 * A sign-in on a product host lands on that product's page, unless the working facility cannot use it: a facility
 * administrator who signed the facility up (org_admin on Novu) holds no ehr.encounter.read, so the EHR site's
 * Clinical record would only say "Choose a patient first" (P4 review). They land on the Overview instead.
 */
describe('where a sign-in on the EHR site lands', () => {
  const ORG_ADMIN = ['organization.manage', 'workforce.manage', 'audit.read', 'identity.registration.write',
    'identity.registration.approve', 'outreach.registration.read', 'outreach.registration.write']
  const sessionWith = (permissions: string[]) => {
    const facility = { id: 'facility-1', membershipId: 'membership-1', organizationId: 'org-1', name: 'Ikeja Care',
      roles: ['org_admin'], permissions, isPrimary: true }
    return { actor: { id: 'staff-1', roles: ['org_admin'], permissions: [], facilities: [facility], facility },
      facilitySelection: 'default' as const }
  }

  function openAt(entry: string) {
    serveFrom('ehr.healthidentitydirectory.com')
    render(<MemoryRouter initialEntries={[entry]}><Routes>
      <Route path="/provider/sign-in" element={<SignIn />} />
      <Route path="/provider" element={<h1>Overview page</h1>} />
      <Route path="/provider/clinical" element={<h1>Clinical record page</h1>} />
      <Route path="/provider/audit" element={<h1>Facility audit page</h1>} />
      <Route path="/provider/staff/join" element={<h1>Join page</h1>} />
    </Routes></MemoryRouter>)
  }

  async function signIn(permissions: string[], entry = '/provider/sign-in') {
    const callbacks: Array<(token: string) => void> = []
    vi.stubGlobal('turnstile', { render: vi.fn((_host: HTMLElement, options: Record<string, unknown>) => {
      callbacks.push(options.callback as (token: string) => void)
      return `widget-${callbacks.length}`
    }), remove: vi.fn(), reset: vi.fn() })
    calls.login.mockResolvedValueOnce({ kind: 'session', session: sessionWith(permissions) })
    openAt(entry)
    await waitFor(() => expect(callbacks).toHaveLength(1))
    fireEvent.change(screen.getByRole('textbox', { name: 'Work email' }), { target: { value: 'ada@ikejacare.example' } })
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a-long-enough-password' } })
    act(() => callbacks[0]?.('token-1'))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  }

  it('opens the Overview for a facility administrator, who cannot use the Clinical record', async () => {
    await signIn(ORG_ADMIN)
    expect(await screen.findByRole('heading', { name: 'Overview page' })).toBeTruthy()
    expect(calls.completeSignIn).toHaveBeenCalledTimes(1)
  })

  it('opens the Overview after the workspace sent a signed-out visit to sign in (returnTo the Clinical record)', async () => {
    await signIn(ORG_ADMIN, `/provider/sign-in?returnTo=${encodeURIComponent('/provider/clinical')}`)
    expect(await screen.findByRole('heading', { name: 'Overview page' })).toBeTruthy()
  })

  it('keeps any other page to return to: the page the person was on', async () => {
    await signIn([], `/provider/sign-in?returnTo=${encodeURIComponent('/provider/audit')}`)
    expect(await screen.findByRole('heading', { name: 'Facility audit page' })).toBeTruthy()
  })

  // Novu (P4b): an invitation link the workspace took out of the address is accepted first, whatever the return address.
  it.each([
    ['novu-v1', 'Join page'],
    ['main-v1', 'Clinical record page'],
  ] as const)('on %s, opens the join page while an invitation link is held', async (contract, page) => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', contract)
    const { captureStaffInvitationFragment, forgetStaffInvitation } = await import('../invitationCapture')
    try {
      jsdom.reconfigure({ url: `https://ehr.healthidentitydirectory.com/provider/staff/join#0f2b6d0e-6a55-4b4c-9a7e-2f4b8c1d3e5a.${'A'.repeat(43)}` })
      expect(captureStaffInvitationFragment()).toBe(true)
      await signIn([...ORG_ADMIN, 'ehr.encounter.read'], `/provider/sign-in?returnTo=${encodeURIComponent('/provider/clinical')}`)
      expect(await screen.findByRole('heading', { name: page })).toBeTruthy()
    } finally { forgetStaffInvitation(); vi.unstubAllEnvs() }
  })

  it('opens the Clinical record for staff who can use it', async () => {
    await signIn([...ORG_ADMIN, 'ehr.encounter.read'])
    expect(await screen.findByRole('heading', { name: 'Clinical record page' })).toBeTruthy()
  })

  it.each([
    ['a facility administrator', ORG_ADMIN, 'Overview page'],
    ['a clinician', ['ehr.encounter.read', 'identity.patient.read'], 'Clinical record page'],
  ])('sends %s who is already signed in to the page they can use', async (_, permissions, page) => {
    calls.state = { status: 'ready', session: sessionWith(permissions) }
    vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })
    openAt('/provider/sign-in')
    expect(await screen.findByRole('heading', { name: page })).toBeTruthy()
  })
})

/**
 * Each step's heading, and a refused code's field, take focus in the commit that shows them: from an effect a task later,
 * a check made as soon as one was shown found focus still where it was (health#16's CI, on another page). Each request
 * is answered outside act, as a fetch's answer arrives.
 */
describe('focus as soon as it is shown', () => {
  const environment = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  afterEach(() => { environment.IS_REACT_ACT_ENVIRONMENT = undefined })
  function answer(settle: () => void) {
    environment.IS_REACT_ACT_ENVIRONMENT = false
    settle()
  }
  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
  }
  const CHALLENGE = { kind: 'challenge', challenge: { status: 'mfa_required', expiresAt: '2026-10-14T09:10:00.000Z' } }
  const heading = (name: string) => () => screen.queryByRole('heading', { name })

  /** Sends the password step, whose answer `login` gives. */
  async function signIn() {
    const callbacks: Array<(token: string) => void> = []
    vi.stubGlobal('turnstile', { render: vi.fn((_host: HTMLElement, options: Record<string, unknown>) => {
      callbacks.push(options.callback as (token: string) => void)
      return `widget-${callbacks.length}`
    }), remove: vi.fn(), reset: vi.fn() })
    render(<MemoryRouter><SignIn /></MemoryRouter>)
    await waitFor(() => expect(callbacks).toHaveLength(1))
    fireEvent.change(screen.getByRole('textbox', { name: 'Work email' }), { target: { value: 'ada@example.test' } })
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a-long-enough-password' } })
    act(() => callbacks[0]?.('token-1'))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  }

  /** Sends a code from the authenticator, whose answer `verifyMfa` gives. */
  async function verify() {
    await screen.findByRole('heading', { name: 'Verify it’s you' })
    fireEvent.change(screen.getByRole('textbox', { name: 'Authenticator code' }), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
  }

  it('has focus on the second step’s heading as soon as the password step opens it (StaffMfaSteps)', async () => {
    const sent = deferred<unknown>()
    calls.login.mockReturnValueOnce(sent.promise)
    await signIn()
    const shown = focusWhenShown(heading('Verify it’s you'))
    answer(() => sent.resolve(CHALLENGE))
    const { element, focused } = await shown
    expect(focused).toBe(element)
  })

  it('has focus on a refused code’s field as soon as it says why (StaffMfaSteps)', async () => {
    calls.login.mockResolvedValueOnce(CHALLENGE)
    const verified = deferred<never>()
    calls.verifyMfa.mockReturnValueOnce(verified.promise)
    await signIn()
    await verify()
    const shown = focusWhenShown(() => screen.queryByText(/^That code was not accepted\./))
    answer(() => verified.reject(new HidApiError(401, 'Invalid code', { code: 'MFA_INVALID_CODE' })))
    const { focused } = await shown
    expect(focused).toBe(screen.getByRole('textbox', { name: 'Authenticator code' }))
  })

  it('has focus on the password step’s heading as soon as a spent challenge goes back to it', async () => {
    calls.login.mockResolvedValueOnce(CHALLENGE)
    const verified = deferred<never>()
    calls.verifyMfa.mockReturnValueOnce(verified.promise)
    await signIn()
    await verify()
    // Shown as a paragraph while the second step is: a heading again once back at the password step.
    const shown = focusWhenShown(heading('Welcome back.'))
    answer(() => verified.reject(new HidApiError(401, 'Sign in again', { code: 'MFA_CHALLENGE_INVALID' })))
    const { element, focused } = await shown
    expect(focused).toBe(element)
  })
})

it.each([
  ['ehr.healthidentitydirectory.com', 'https://app.healthidentitydirectory.com/sign-in'],
  ['lab.staging.healthidentitydirectory.com', 'https://staging.healthidentitydirectory.com/sign-in'],
  ['localhost', '/sign-in'],
])('on %s, a patient who opened the staff sign-in is pointed to the patient sign-in at %s', (hostname, href) => {
  if (hostname !== 'localhost') serveFrom(hostname)
  vi.stubGlobal('turnstile', { render: vi.fn(() => 'widget-1'), remove: vi.fn(), reset: vi.fn() })

  render(<MemoryRouter><SignIn /></MemoryRouter>)

  expect(screen.getByRole('link', { name: 'Sign in to Health ID' }).getAttribute('href')).toBe(href)
  expect(screen.getByText('Are you a patient?', { exact: false }).textContent).toBe('Are you a patient? Sign in to Health ID')
})

describe('a security check that gives no token', () => {
  const show = () => render(<MemoryRouter><SignIn /></MemoryRouter>)
  type Widget = { options: Record<string, (given?: unknown) => unknown> & { action?: unknown }; id: string }
  const SCRIPT = 'script[src*="challenges.cloudflare.com/turnstile"]'
  const NOT_PASSED = 'The security check did not pass in this browser. Try again. If it keeps failing, turn off any VPN or ad blocker, '
    + 'use a private window or another browser, or try another network.'
  const CLOCK = 'The security check did not pass in this browser. Check that the date and time on this device are right, then try again. '
    + 'If it keeps failing, turn off any VPN or ad blocker, use a private window or another browser, or try another network.'
  const NOT_LOADED = 'The security check could not load. Check your connection, then try again.'
  const NOT_SET_UP = 'The security check is not working on this site. Nothing is wrong with your device. Tell Health ID support the code below.'

  function cloudflare() {
    const widgets: Widget[] = []
    const remove = vi.fn()
    const turnstile = { render: vi.fn((_host: HTMLElement, options: Record<string, unknown>) => {
      widgets.push({ options: options as Widget['options'], id: `widget-${widgets.length + 1}` })
      return `widget-${widgets.length}`
    }), remove, reset: vi.fn() }
    return { widgets, remove, turnstile }
  }
  const fail = (widget: Widget | undefined, code?: unknown) => act(() => { widget!.options['error-callback']!(code) })
  const email = () => screen.getByRole('textbox', { name: 'Work email' }) as HTMLInputElement
  const password = () => screen.getByLabelText(/^Password/) as HTMLInputElement
  const submit = () => screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement
  function type() {
    fireEvent.change(email(), { target: { value: 'demo.nurse@example.test' } })
    fireEvent.change(password(), { target: { value: 'fictional-password-1' } })
  }
  async function shown() {
    const site = cloudflare()
    vi.stubGlobal('turnstile', site.turnstile)
    show()
    await waitFor(() => expect(site.widgets).toHaveLength(1))
    return site
  }

  it('takes the message away when Cloudflare\'s own retry gives a token', async () => {
    const { widgets } = await shown()
    fail(widgets[0], '300030')
    expect(screen.getByRole('alert').textContent).toBe(NOT_PASSED)
    expect(submit().disabled).toBe(true)
    act(() => { widgets[0]!.options.callback!('token-after-retry') })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(/^Code/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(submit().disabled).toBe(false)
  })

  it('Try again renders a new widget in place, keeps what was typed, and keeps focus with the check', async () => {
    const { widgets, remove, turnstile } = await shown()
    type()
    fail(widgets[0], 300030)
    const retry = screen.getByRole('button', { name: 'Try again' })
    retry.focus()
    await act(async () => { fireEvent.click(retry) })
    await waitFor(() => expect(widgets).toHaveLength(2))
    expect(remove).toHaveBeenCalledWith('widget-1')
    expect(turnstile.render.mock.calls[1]![0].isConnected).toBe(true)
    expect(widgets[1]!.options.action).toBe(widgets[0]!.options.action)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Security check' }))
    expect(email().value).toBe('demo.nurse@example.test')
    expect(password().value).toBe('fictional-password-1')
    // It fails again: focus goes to the new Try again, once.
    fail(widgets[1], 300030)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Try again' }))
    expect(submit().disabled).toBe(true)
    // Late answers of the widget that was replaced change nothing.
    act(() => { widgets[0]!.options.callback!('late-token') })
    expect(submit().disabled).toBe(true)
    // Cloudflare's own retry passes: the button goes, and focus stays with the check.
    act(() => { widgets[1]!.options.callback!('second-token') })
    expect(submit().disabled).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Security check' }))
    fail(widgets[0], 300030)
    act(() => { widgets[0]!.options['expired-callback']!() })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(submit().disabled).toBe(false)
    expect(calls.login).not.toHaveBeenCalled()
  })

  it.each([
    ['300030', NOT_PASSED, 'Code 300030'],
    [600010, NOT_PASSED, 'Code 600010'],
    ['110600', CLOCK, 'Code 110600'],
    [200100, CLOCK, 'Code 200100'],
    ['200500', NOT_LOADED, 'Code 200500'],
    ['110200', NOT_SET_UP, 'Code 110200'],
    [400020, NOT_SET_UP, 'Code 400020'],
    ['<b>300030</b>', NOT_PASSED, null],
    [undefined, NOT_PASSED, null],
  ])('for %s says what to do, and shows the code only when it is digits', async (code, words, line) => {
    const { widgets } = await shown()
    fail(widgets[0], code)
    expect(screen.getByRole('alert').textContent).toBe(words)
    expect(screen.queryByText(/^Code/)?.textContent ?? null).toBe(line)
  })

  it('says one problem once, and leaves focus where it is, however often Cloudflare reports it', async () => {
    const { widgets } = await shown()
    password().focus()
    fail(widgets[0], '300030')
    const alert = screen.getByRole('alert')
    const changes = new MutationObserver(() => undefined)
    changes.observe(alert, { childList: true, characterData: true, subtree: true, attributes: true })
    fail(widgets[0], '300030')
    fail(widgets[0], '300031')
    fail(widgets[0], 300030)
    expect(screen.getAllByRole('alert')).toEqual([alert])
    expect(changes.takeRecords()).toEqual([])
    changes.disconnect()
    expect(document.activeElement).toBe(password())
    expect(widgets).toHaveLength(1)
  })

  it('Try again loads a script that failed to load again, keeping what was typed', async () => {
    vi.stubGlobal('turnstile', undefined)
    show()
    type()
    const tags = () => document.head.querySelectorAll<HTMLScriptElement>(SCRIPT)
    try {
      await waitFor(() => expect(tags()).toHaveLength(1))
      await act(async () => { tags()[0]!.dispatchEvent(new Event('error')) })
      expect((await screen.findByRole('alert')).textContent).toBe(NOT_LOADED)
      expect(screen.queryByText(/^Code/)).toBeNull()
      expect(tags()).toHaveLength(0)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
      await waitFor(() => expect(tags()).toHaveLength(1))
      const { widgets, turnstile } = cloudflare()
      vi.stubGlobal('turnstile', turnstile)
      await act(async () => { tags()[0]!.dispatchEvent(new Event('load')) })
      await waitFor(() => expect(widgets).toHaveLength(1))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(email().value).toBe('demo.nurse@example.test')
      expect(password().value).toBe('fictional-password-1')
    } finally { tags().forEach(tag => tag.remove()) }
  })
})

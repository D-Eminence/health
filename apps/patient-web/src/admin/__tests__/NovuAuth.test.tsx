import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

vi.mock('../env', () => ({ environment: () => ({ name: 'local', turnstileSiteKey: null, apiBaseUrl: 'https://gateway.example.test' }) }))

const actor = { accountId: 'admin-1', platformPermissions: ['platform.admin.access'], platformRoles: ['platform_admin'] }
const unauthorized = { status: 401, code: 'AUTHENTICATION_REQUIRED', detail: 'Valid authentication is required' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
  vi.resetModules()
})
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); Reflect.deleteProperty(navigator, 'locks')
  document.cookie = 'hid_access_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
})

it('opens a clean first-visit sign-in screen without calling missing platform MFA or refresh endpoints', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(new URL(url).pathname); return json(unauthorized, 401) }))
  const { App } = await import('../App')
  render(<MemoryRouter initialEntries={['/admin/sign-in']}><App /></MemoryRouter>)
  expect(await screen.findByRole('heading', { name: 'Administration sign in' })).toBeTruthy()
  expect(screen.queryByText('Session unavailable')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(calls).toEqual(['/api/v1/admin/session'])
})

it('uses Novu login, refresh and logout with the generic CSRF cookie and still checks the protected admin session', async () => {
  const calls: { path: string; method: string; csrf: string | null; body: unknown }[] = []
  document.cookie = 'hid_access_csrf=novu-proof; path=/'
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    calls.push({ path, method: String(init.method), csrf: new Headers(init.headers).get('x-csrf-token'),
      body: init.body ? JSON.parse(String(init.body)) : null })
    return json({ actor, expiresAt: '2026-10-19T10:00:00Z' })
  }))
  const { adminApi, setAdminSessionAccount } = await import('../api')
  await adminApi.novuLogin('admin@example.test', 'fictional-password', 'turnstile-proof')
  await adminApi.session()
  setAdminSessionAccount('admin-1')
  await adminApi.refresh()
  await adminApi.logout()
  expect(calls.map(c => c.path)).toEqual(['/api/v1/auth/login', '/api/v1/admin/session', '/api/v1/auth/refresh', '/api/v1/auth/logout'])
  expect(calls[0]!.body).toEqual({ email: 'admin@example.test', password: 'fictional-password', turnstileAction: 'admin-login', turnstileToken: 'turnstile-proof' })
  expect(calls[2]!.csrf).toBe('novu-proof')
  expect(calls[3]!.csrf).toBe('novu-proof')
})

it('does not restore an open admin workspace as a different account during a Novu refresh', async () => {
  document.cookie = 'hid_access_csrf=proof; path=/'
  vi.stubGlobal('fetch', vi.fn(async () => json({ actor: { accountId: 'another-account' } })))
  const { adminApi, setAdminSessionAccount } = await import('../api')
  setAdminSessionAccount('admin-1')
  await expect(adminApi.refresh()).rejects.toMatchObject({ status: 401, code: 'AUTHENTICATION_REQUIRED' })
})

it('opens the workspace only after the backend accepts its admin session and refuses users without permission', async () => {
  let signedIn = false
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = new URL(url).pathname
    if (path === '/api/v1/auth/login') { signedIn = true; return json({ actor }) }
    if (path === '/api/v1/admin/session') return signedIn ? json({ ...unauthorized, status: 403, code: 'FORBIDDEN', detail: 'This account has no platform administration access.' }, 403) : json(unauthorized, 401)
    throw new Error('Unexpected route: ' + path)
  }))
  const { App } = await import('../App')
  render(<MemoryRouter initialEntries={['/admin/sign-in']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Administration sign in' })
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'staff@example.test' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fictional-password' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('This account can’t use platform administration.'))
  expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
})

it('completes Novu password sign-in into the permission-checked overview without calling MFA APIs', async () => {
  let signedIn = false
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = new URL(url).pathname; calls.push(path)
    if (path === '/api/v1/auth/login') { signedIn = true; return json({ actor }) }
    if (path === '/api/v1/admin/session') return signedIn ? json({ actor }) : json(unauthorized, 401)
    if (path === '/api/v1/admin/overview') return json({ registeredPatients: 3, facilities: 2, verifiedFacilities: 2,
      suspendedFacilities: 0, activeStaffMemberships: 1, pendingIdentityReviews: 0 })
    throw new Error('Unexpected route: ' + path)
  }))
  const { App } = await import('../App')
  render(<MemoryRouter initialEntries={['/admin/sign-in']}><Routes><Route path="/admin/*" element={<App />} /></Routes></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Administration sign in' })
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'admin@example.test' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fictional-password' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
  expect(calls).toContain('/api/v1/admin/session')
  expect(calls.some(path => path.includes('/mfa') || path.includes('/auth/admin/'))).toBe(false)
})

/**
 * A renewal ends the session before it, so a request still on its way is refused although the browser holds a live
 * session. Each answer here is what Identity gives to the cookies the request left with; `hold` delays the next one.
 */
describe('a request refused because the session was renewed while it was on its way', () => {
  const FACILITY = '0f8c6d2e-4b1a-4c3d-9e5f-1a2b3c4d5e6f'
  const FACILITIES = 'GET /api/v1/admin/facilities', OVERVIEW = 'GET /api/v1/admin/overview'
  const SESSION = 'GET /api/v1/auth/session', REFRESH = 'POST /api/v1/auth/refresh', PHONE = `POST /api/v1/admin/facilities/${FACILITY}/alert-phone`
  const settle = async () => { for (let i = 0; i < 4; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }

  /** Another window of the portal holding the session turn until released. */
  function lockHeldElsewhere() {
    let release = () => {}, waiting = 1
    let turn = new Promise<void>(done => { release = () => { waiting -= 1; done() } })
    const request = async (_name: string, ...rest: unknown[]) => {
      const work = rest.at(-1) as (lock: object | null) => Promise<unknown>
      if (rest.length > 1 && (rest[0] as { ifAvailable?: boolean }).ifAvailable && waiting > 0) return work(null)
      waiting += 1
      const mine = turn.then(() => work({})).finally(() => { waiting -= 1 })
      turn = mine.then(() => undefined, () => undefined)
      return mine
    }
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true })
    return () => release()
  }

  async function openWorkspaceApi() {
    let count = 0
    let holder = 'admin-1'
    let live = ''
    const cookie = () => /hid_access_csrf=([^;]*)/.exec(document.cookie)?.[1] ?? ''
    const renew = (accountId = holder) => { count += 1; holder = accountId; live = `session-${count}`; document.cookie = `hid_access_csrf=${live}; path=/` }
    renew()
    const sent: string[] = [], held = new Map<string, Promise<void>>(), down = new Set<string>(), refusing = new Set<string>()
    /** What another window does as the next renewal arrives, whose CSRF header the server then refuses. */
    const csrf: { meanwhile: (() => void) | null } = { meanwhile: null }
    const hold = (route: string) => { let letGo = () => {}; held.set(route, new Promise<void>(done => { letGo = done })); return async () => { letGo(); await settle() } }
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const route = `${String(init.method)} ${new URL(url).pathname}`
      sent.push(route)
      if (down.has(route)) return json({ status: 503, code: 'DEPENDENCY_UNAVAILABLE', detail: 'Unavailable' }, 503)
      if (route === REFRESH && csrf.meanwhile) {
        const meanwhile = csrf.meanwhile
        csrf.meanwhile = null
        meanwhile()
        return json({ status: 403, code: 'CSRF_VALIDATION_FAILED', detail: 'Refresh CSRF validation failed' }, 403)
      }
      const accepted = live !== '' && live === cookie() && !refusing.has(route)
      if (route === REFRESH && !refusing.has(route)) renew()
      const answer = (route === REFRESH && !refusing.has(route)) || accepted ? json({ actor: { ...actor, accountId: holder }, items: [], page: 1, pageSize: 25, total: 0 }) : json(unauthorized, 401)
      const wait = held.get(route)
      if (wait) { held.delete(route); await wait }
      return answer
    }))
    const { adminApi, closeAdminSession, setAdminSessionAccount } = await import('../api')
    const { onSessionEnded } = await import('../session-window')
    const ended: unknown[] = []
    onSessionEnded(reason => ended.push(reason))
    setAdminSessionAccount('admin-1')
    const outcome = (work: Promise<unknown>) => { const seen = { is: '' }; work.then(() => { seen.is = 'ok' }, (error: { status?: number }) => { seen.is = String(error.status) }); return seen }
    return { adminApi, closeAdminSession, setAdminSessionAccount, sent, ended, down, refusing, csrf, hold, renew, outcome, expire: () => { live = '' },
      times: (route: string) => sent.filter(entry => entry === route).length }
  }

  it('is repeated with the renewed session, which is neither renewed again nor reported as ended', async () => {
    const { adminApi, sent, ended, hold, outcome, expire, times } = await openWorkspaceApi()
    expire()
    const letGo = hold(OVERVIEW)
    const slow = outcome(adminApi.overview()), quick = outcome(adminApi.facilities({ page: 1, pageSize: 25 }))
    await settle()
    expect(quick.is).toBe('ok')
    await letGo()

    expect(slow.is).toBe('ok')
    expect(sent).toEqual([OVERVIEW, FACILITIES, REFRESH, FACILITIES, SESSION, OVERVIEW])
    expect(times(REFRESH)).toBe(1)
    expect(ended).toEqual([])
  })

  it('is not repeated as an administrator who signed in from another tab', async () => {
    const { adminApi, ended, hold, renew, outcome, expire, times } = await openWorkspaceApi()
    expire()
    const letGo = hold(FACILITIES)
    const read = outcome(adminApi.facilities({ page: 1, pageSize: 25 }))
    await settle()
    renew('admin-2')
    await letGo()

    expect(read.is).toBe('401')
    expect([times(FACILITIES), times(SESSION), times(REFRESH)]).toEqual([1, 1, 0])
    expect(ended[0]).toBe('switched')
  })

  it('is not repeated as an administrator who signs in from another tab while the question about the session is on its way', async () => {
    const { adminApi, ended, hold, renew, outcome, expire, times } = await openWorkspaceApi()
    expire()
    const letChangeGo = hold(PHONE), letAnswerGo = hold(SESSION)
    const change = outcome(adminApi.setFacilityAlertPhone({ id: FACILITY, version: 1 }, null, 'Fictional reason', 'phone-key-0005'))
    await settle()
    renew()
    await letChangeGo()
    expect(times(SESSION)).toBe(1)
    renew('admin-2')
    await letAnswerGo()

    expect(change.is).toBe('401')
    expect([times(PHONE), times(SESSION), times(REFRESH)]).toEqual([1, 2, 0])
    expect(ended[0]).toBe('switched')
  })

  it('is not repeated as the next administrator of this tab, whose workspace it leaves open', async () => {
    const { adminApi, closeAdminSession, setAdminSessionAccount, sent, ended, hold, renew, outcome, expire } = await openWorkspaceApi()
    expire()
    const letGo = hold(PHONE)
    const change = outcome(adminApi.setFacilityAlertPhone({ id: FACILITY, version: 1 }, null, 'Fictional reason', 'phone-key-0001'))
    await settle()
    closeAdminSession()
    renew('admin-2')
    setAdminSessionAccount('admin-2')
    await letGo()

    expect(change.is).toBe('401')
    expect(sent).toEqual([PHONE])
    expect(ended).toEqual([])
  })

  it('is not repeated as the next administrator of this tab when the session is asked about only after they signed in', async () => {
    const release = lockHeldElsewhere()
    const { adminApi, closeAdminSession, setAdminSessionAccount, sent, ended, renew, outcome, expire } = await openWorkspaceApi()
    expire()
    const change = outcome(adminApi.setFacilityAlertPhone({ id: FACILITY, version: 1 }, null, 'Fictional reason', 'phone-key-0002'))
    await settle()
    closeAdminSession()
    renew('admin-2')
    setAdminSessionAccount('admin-2')
    release()
    await settle()

    expect(change.is).toBe('401')
    // The question is asked all the same: the open workspace could be waiting for its answer too.
    expect(sent).toEqual([PHONE, SESSION])
    expect(ended).toEqual([])
  })

  it('is not repeated in the same administrator\'s next workspace', async () => {
    const { adminApi, closeAdminSession, setAdminSessionAccount, sent, ended, hold, renew, outcome, expire } = await openWorkspaceApi()
    expire()
    const letGo = hold(PHONE)
    const change = outcome(adminApi.setFacilityAlertPhone({ id: FACILITY, version: 1 }, null, 'Fictional reason', 'phone-key-0004'))
    await settle()
    closeAdminSession()
    renew()
    setAdminSessionAccount(null)
    setAdminSessionAccount('admin-1')
    await letGo()

    expect(change.is).toBe('401')
    expect(sent).toEqual([PHONE])
    expect(ended).toEqual([])
  })

  it('is no longer joined by the next workspace\'s same read', async () => {
    const { adminApi, closeAdminSession, setAdminSessionAccount, sent, ended, down, renew, outcome } = await openWorkspaceApi()
    // The wait before a read is tried again is random, from nothing to 300 ms: here the longest, so that the workspace closes first.
    vi.spyOn(Math, 'random').mockReturnValue(1)
    down.add(OVERVIEW)
    const earlier = outcome(adminApi.overview())
    await settle()
    down.delete(OVERVIEW)
    closeAdminSession()
    renew('admin-2')
    setAdminSessionAccount('admin-2')
    const read = outcome(adminApi.overview())
    await settle()

    // Cancelled as its workspace closed, instead of being tried again as the next administrator's.
    expect([earlier.is, read.is]).toEqual(['0', 'ok'])
    expect(sent).toEqual([OVERVIEW, OVERVIEW])
    expect(ended).toEqual([])
  })

  it('opens the workspace again for an administrator who comes back while the session is being renewed', async () => {
    const { adminApi, closeAdminSession, setAdminSessionAccount, ended, hold, renew, outcome, expire, times } = await openWorkspaceApi()
    expire()
    const letGo = hold(REFRESH)
    outcome(adminApi.overview())
    await settle()
    closeAdminSession()
    setAdminSessionAccount(null)
    expire()
    const back = outcome(adminApi.session())
    await settle()
    expect([back.is, times(REFRESH)]).toEqual(['', 1])
    // The renewal's answer brings the renewed cookies.
    renew()
    await letGo()

    expect([back.is, times(REFRESH)]).toEqual(['ok', 1])
    expect(ended).toEqual([])
  })

  it('closes the next administrator\'s workspace when a late renewal brings the earlier one\'s cookies back', async () => {
    // Only without Web Locks: with them, the sign-in waits for the renewal.
    const { adminApi, closeAdminSession, setAdminSessionAccount, ended, hold, renew, outcome, expire } = await openWorkspaceApi()
    expire()
    const letGo = hold(REFRESH)
    const read = outcome(adminApi.overview())
    await settle()
    closeAdminSession()
    renew('admin-2')
    setAdminSessionAccount('admin-2')
    await letGo()

    expect(read.is).toBe('0')
    expect(ended).toEqual(['switched'])
  })

  it.each([
    ['still theirs', 'yes'], ['refused', 'no'],
  ])('leaves the next administrator\'s workspace open when a late answer says that the earlier session is %s', async (_name, answer) => {
    const { adminApi, closeAdminSession, setAdminSessionAccount, ended, hold, renew, outcome, expire, times } = await openWorkspaceApi()
    expire()
    const letChangeGo = hold(PHONE), letAnswerGo = hold(SESSION)
    const change = outcome(adminApi.setFacilityAlertPhone({ id: FACILITY, version: 1 }, null, 'Fictional reason', 'phone-key-0003'))
    await settle()
    renew()
    if (answer === 'no') expire()
    await letChangeGo()
    expect(times(SESSION)).toBe(1)
    closeAdminSession()
    renew('admin-2')
    setAdminSessionAccount('admin-2')
    await letAnswerGo()

    expect(change.is).toBe('401')
    // A session refused in the question may be the open workspace's, so it is renewed.
    expect([times(PHONE), times(REFRESH)]).toEqual([1, answer === 'no' ? 1 : 0])
    expect(ended).toEqual([])
  })

  it('a sign-in reads its own session, and does not take the answer to the earlier workspace\'s', async () => {
    const { adminApi, closeAdminSession, setAdminSessionAccount, hold, renew } = await openWorkspaceApi()
    const letGo = hold('GET /api/v1/admin/session')
    const earlier = adminApi.session()
    await settle()
    closeAdminSession()
    renew('admin-2')
    setAdminSessionAccount(null)
    const opened = await adminApi.session()
    expect(opened.actor.accountId).toBe('admin-2')
    await letGo()
    expect((await earlier).actor.accountId).toBe('admin-1')
  })

  it('a sign-in waits for a renewal that another window has on its way', async () => {
    const release = lockHeldElsewhere()
    const { adminApi, sent, outcome } = await openWorkspaceApi()
    const signIn = outcome(adminApi.novuLogin('admin@example.test', 'fictional-password', ''))
    await settle()
    expect(sent).toEqual([])
    release()
    await settle()
    expect(sent).toEqual(['POST /api/v1/auth/login'])
    expect(signIn.is).toBe('ok')
  })

  it.each([
    ['ends the session that another window has just renewed', 'admin-1', true, 1],
    ['leaves alone the administrator another window has just signed in', 'admin-2', false, 0],
  ])('a sign-out %s', async (_name, holder, done, logouts) => {
    const release = lockHeldElsewhere()
    const { adminApi, sent, renew, times } = await openWorkspaceApi()
    const signedOut = adminApi.logout('admin-1')
    await settle()
    expect(sent).toEqual([])
    renew(holder)
    release()

    expect(await signedOut).toBe(done)
    expect([times(SESSION), times('POST /api/v1/auth/logout')]).toEqual([1, logouts])
  })

  const SIGN_OUT = 'POST /api/v1/auth/logout'
  it('a sign-out asks whose session the browser holds also when it has nothing to wait for', async () => {
    const { adminApi, sent, renew } = await openWorkspaceApi()
    renew('admin-2')
    expect(await adminApi.logout('admin-1')).toBe(false)
    expect(sent).toEqual([SESSION])
  })

  it('a sign-out renews a session that lapsed while it waited its turn, and ends it', async () => {
    const release = lockHeldElsewhere()
    const { adminApi, sent, expire } = await openWorkspaceApi()
    const signedOut = adminApi.logout('admin-1')
    await settle()
    expire()
    release()
    expect(await signedOut).toBe(true)
    expect(sent).toEqual([SESSION, REFRESH, SESSION, SIGN_OUT])
  })

  it('a sign-out renews a session that lapsed just before the sign-out arrived, and ends it', async () => {
    const { adminApi, sent, hold, expire } = await openWorkspaceApi()
    const letGo = hold(SESSION)
    const signedOut = adminApi.logout('admin-1')
    await settle()
    expire()
    await letGo()
    expect(await signedOut).toBe(true)
    expect(sent).toEqual([SESSION, SIGN_OUT, REFRESH, SESSION, SIGN_OUT])
  })

  it('a sign-out sends nothing more when the server refuses to renew: no session is left', async () => {
    const { adminApi, sent, expire, refusing, outcome } = await openWorkspaceApi()
    expire()
    refusing.add(REFRESH)
    const signedOut = outcome(adminApi.logout('admin-1'))
    await settle()
    expect(signedOut.is).toBe('401')
    expect(sent).toEqual([SESSION, REFRESH])
  })

  it('a sign-out asks again when another window renewed the session as this one tried to', async () => {
    const { adminApi, sent, expire, csrf, renew } = await openWorkspaceApi()
    expire()
    csrf.meanwhile = () => renew()
    expect(await adminApi.logout('admin-1')).toBe(true)
    expect(sent).toEqual([SESSION, REFRESH, SESSION, SIGN_OUT])
  })

  it('a sign-out ends there when the browser\'s cookies can no longer renew anything', async () => {
    const { adminApi, sent, expire, csrf, outcome } = await openWorkspaceApi()
    expire()
    csrf.meanwhile = () => undefined
    const signedOut = outcome(adminApi.logout('admin-1'))
    await settle()
    expect(signedOut.is).toBe('401')
    expect(sent).toEqual([SESSION, REFRESH])
  })

  it('a sign-out the server never confirms does not pass for one', async () => {
    const { adminApi, refusing, outcome, times } = await openWorkspaceApi()
    refusing.add(SIGN_OUT)
    const signedOut = outcome(adminApi.logout('admin-1'))
    await settle()
    expect(signedOut.is).toBe('503')
    expect([times(SIGN_OUT), times(REFRESH)]).toEqual([3, 2])
  })

  it('is refused, with nothing renewed, while Identity cannot say whether the session is accepted', async () => {
    const { adminApi, ended, hold, renew, outcome, expire, times, down } = await openWorkspaceApi()
    expire()
    const letGo = hold(FACILITIES)
    const read = outcome(adminApi.facilities({ page: 1, pageSize: 25 }))
    await settle()
    renew()
    down.add(SESSION)
    await letGo()

    expect(read.is).toBe('503')
    expect([times(SESSION), times(REFRESH)]).toEqual([1, 0])
    expect(ended).toEqual([])
  })
})

describe('the open workspace, when the server no longer lets the signed-in account in, or answers late', () => {
  const WHOSE = 'GET /api/v1/auth/session', LOGOUT = 'POST /api/v1/auth/logout', LOGIN = 'POST /api/v1/auth/login', RENEW = 'POST /api/v1/auth/refresh'
  const forbidden = { status: 403, code: 'PERMISSION_DENIED', detail: 'Your account does not have permission for this action.' }

  /** The page with its real API module. `holder` is whose session the browser holds, `permitted` whether they may administer. */
  async function openPage() {
    const browser = { holder: 'admin-1', permitted: true, lapsed: false, kind: 'staff' }
    const sent: string[] = [], held = new Map<string, Promise<void>>(), slow = new Map<string, Promise<void>>(), down = new Set<string>()
    document.cookie = 'hid_access_csrf=proof; path=/'
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const route = `${String(init.method)} ${new URL(url).pathname}`
      sent.push(route)
      const arrives = slow.get(route)
      if (arrives) { slow.delete(route); await arrives }
      if (down.has(route)) return json({ status: 503, code: 'DEPENDENCY_UNAVAILABLE', detail: 'Unavailable' }, 503)
      const own = { ...actor, accountId: browser.holder, displayName: browser.holder, kind: browser.kind }
      if (route === RENEW) browser.lapsed = false
      const signedOut = route !== LOGIN && (browser.holder === '' || browser.lapsed)
      if (route === LOGOUT && !signedOut) browser.holder = ''
      const answer = signedOut ? json(unauthorized, 401)
        : route === LOGOUT ? new Response(null, { status: 204 })
          : route !== WHOSE && route !== LOGIN && route !== RENEW && !browser.permitted ? json(forbidden, 403)
            : json({ actor: own, registeredPatients: 7, facilities: 0, verifiedFacilities: 0, suspendedFacilities: 0, activeStaffMemberships: 0, pendingIdentityReviews: 0 })
      const wait = held.get(route)
      if (wait) { held.delete(route); await wait }
      return answer
    }))
    const { App, SESSION_ENDED_MESSAGES } = await import('../App')
    const open = async () => {
      const page = render(<MemoryRouter initialEntries={['/admin/overview']}><Routes><Route path="/admin/*" element={<App />} /></Routes></MemoryRouter>)
      expect(await screen.findByText('7')).toBeTruthy()
      return page
    }
    const { unmount } = await open()
    const later = (routes: Map<string, Promise<void>>) => (route: string) => { let letGo = () => {}; routes.set(route, new Promise<void>(done => { letGo = done })); return () => letGo() }
    /** `hold` delays the next answer to a route, `delay` the next request on its way to the server. */
    return { browser, sent, down, hold: later(held), delay: later(slow), leave: unmount, open, messages: SESSION_ENDED_MESSAGES }
  }
  /** The page comes back from the browser's history, which asks whose session the browser holds. */
  const comeBack = () => act(() => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })) })
  async function signOut() {
    const button = await waitFor(() => {
      const shown = screen.queryByRole('button', { name: 'Sign out' })
      if (shown) return shown
      fireEvent.click(screen.getByRole('button', { name: /: account$/ }))
      return screen.getByRole('button', { name: 'Sign out' })
    })
    fireEvent.click(button)
  }

  it('closes, saying so, when the administrator\'s own role was withdrawn', async () => {
    const { browser, sent } = await openPage()
    browser.permitted = false
    comeBack()
    expect(await screen.findByText('This account can’t use platform administration.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Administration sign in' })).toBeTruthy()
    expect(sent).not.toContain(LOGOUT)
  })

  it('signs an administrator out whose own role was withdrawn', async () => {
    const { browser, sent } = await openPage()
    browser.permitted = false
    await signOut()
    expect(await screen.findByText('You’ve signed out.')).toBeTruthy()
    expect(sent.slice(-2)).toEqual([WHOSE, LOGOUT])
  })

  it.each([
    ['', false], [', with a session that has lapsed', true],
  ])('ends the session when Sign out was pressed and the pages were left before the server answered%s', async (_name, lapsed) => {
    const { browser, sent, hold, leave } = await openPage()
    browser.lapsed = lapsed
    const letCheckGo = hold(WHOSE)
    await signOut()
    await waitFor(() => expect(sent).toContain(WHOSE))
    leave()
    letCheckGo()
    await waitFor(() => expect(sent).toContain(LOGOUT))
    expect(browser.holder).toBe('')
  })

  it('stays open, saying so, when a session lapsed under the sign-out and could not be renewed', async () => {
    const { browser, sent, down, hold } = await openPage()
    const letCheckGo = hold(WHOSE)
    await signOut()
    await waitFor(() => expect(sent).toContain(WHOSE))
    browser.lapsed = true
    down.add(RENEW)
    letCheckGo()
    expect(await screen.findByText(/^Sign-out could not be completed\./)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy()

    down.delete(RENEW)
    await signOut()
    expect(await screen.findByText('You’ve signed out.')).toBeTruthy()
    expect(browser.holder).toBe('')
  })

  it('sends no sign-out any more once it has heard that another administrator signed in', async () => {
    const { browser, sent, hold, messages } = await openPage()
    const letCheckGo = hold(WHOSE)
    await signOut()
    await waitFor(() => expect(sent).toContain(WHOSE))
    browser.holder = 'admin-2'
    comeBack()
    expect(await screen.findByText(messages.switched)).toBeTruthy()
    letCheckGo()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(sent).not.toContain(LOGOUT)
    expect(screen.getByText(messages.switched)).toBeTruthy()
  })

  it('closes when the sign-out pressed before the pages were left and opened again has ended the session', async () => {
    const { sent, delay, leave, open } = await openPage()
    const letSignOutGo = delay(LOGOUT)
    await signOut()
    await waitFor(() => expect(sent).toContain(LOGOUT))
    leave()
    await open()
    letSignOutGo()
    expect(await screen.findByRole('heading', { name: 'Administration sign in' })).toBeTruthy()
  })

  it.each(['comes back', 'signs out'])('closes, and leaves the patient sign-in alone, when the same person signed in as a patient and %s', async how => {
    const { browser, sent, messages } = await openPage()
    Object.assign(browser, { kind: 'patient', permitted: false })
    if (how === 'comes back') comeBack(); else await signOut()
    expect(await screen.findByText(messages.switched)).toBeTruthy()
    expect(sent).not.toContain(LOGOUT)
  })

  it.each(['comes back', 'signs out'])('closes, and leaves the other session alone, when another person without administration access has signed in and the administrator %s', async how => {
    const { browser, sent, messages } = await openPage()
    Object.assign(browser, { holder: 'staff-9', permitted: false })
    if (how === 'comes back') comeBack(); else await signOut()
    expect(await screen.findByText(messages.switched)).toBeTruthy()
    expect(sent).not.toContain(LOGOUT)
  })

  it('stays open when the server cannot say whose session it refused', async () => {
    const { browser, sent, down } = await openPage()
    browser.permitted = false
    down.add(WHOSE)
    comeBack()
    await waitFor(() => expect(sent).toContain(WHOSE))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy()
  })

  it('is not signed out by the Sign out pressed in the workspace before it, and has its own', async () => {
    const { browser, sent, hold } = await openPage()
    const letCheckGo = hold(WHOSE)
    await signOut()
    await waitFor(() => expect(sent).toContain(WHOSE))
    // Another window signs this browser out meanwhile, and this one finds out.
    browser.holder = ''
    comeBack()
    await screen.findByRole('heading', { name: 'Administration sign in' })
    browser.holder = 'admin-1'
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'admin@example.test' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fictional-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /: account$/ }))
    expect((screen.getByRole('button', { name: 'Sign out' }) as HTMLButtonElement).disabled).toBe(false)
    letCheckGo()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })

    expect(sent).not.toContain(LOGOUT)
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('You’ve signed out.')).toBeTruthy()
    expect(browser.holder).toBe('')
  })
})

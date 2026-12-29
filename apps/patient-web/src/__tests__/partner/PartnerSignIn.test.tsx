import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import {
  address, expectPlainWords, hubUnavailable, json, LOGIN, ME, meBody, openHub, PARTNER, problem, REFRESH, sentTo, serve,
  session, SESSION,
} from './partnerHarness'

/**
 * Sign-in on earn. and the Partner Hub's switch (contract sections 3 and 4.5): sign-in is never held back by the
 * switch; the hub's first read, `GET /me`, says whether it is open. Every 503 reaches the browser as the gateway's
 * `UPSTREAM_UNAVAILABLE` whatever identity-api said, so the hub branches on the status: one not-available state,
 * still signed in, with Sign out. Fictional partners only.
 */
vi.mock('../../env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: 'site-key-test' }) }))
const turnstile = vi.hoisted(() => ({ actions: [] as string[] }))
vi.mock('../../Turnstile', async () => {
  const { useEffect } = await import('react')
  return {
    Turnstile: ({ action, onTokenChange, resetKey }: { action: string; onTokenChange: (token: string | null) => void; resetKey: number }) => {
      useEffect(() => { turnstile.actions.push(action); onTokenChange(`turnstile-${resetKey}`) }, [action, onTokenChange, resetKey])
      return null
    },
  }
})

const NOT_AVAILABLE = 'The Partner Hub is not available right now. Try again later.'
const signedOut = () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required.')

beforeEach(() => { turnstile.actions = [] })
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

async function signIn() {
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: ' partner@example.test ' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a long fictional password' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign in' })) })
}

describe('partner sign-in', () => {
  it('signs in with the partner-login check and opens the hub', async () => {
    const calls = serve({ [SESSION]: [signedOut(), session()], [REFRESH]: [signedOut()], [LOGIN]: [session()] })
    await openHub('/')
    await waitFor(() => expect(address()).toBe('/sign-in'))
    expect(screen.queryByText(NOT_AVAILABLE)).toBeNull()
    await signIn()
    expect(sentTo(calls, 'POST', '/api/v1/auth/login')[0]!.body).toEqual({
      email: 'partner@example.test', password: 'a long fictional password', turnstileToken: 'turnstile-0', turnstileAction: 'partner-login' })
    expect(turnstile.actions).toContain('partner-login')
    expect(await screen.findByRole('heading', { name: 'Welcome, Partner' })).toBeTruthy()
    await waitFor(() => expect(address()).toBe('/'))
    expectPlainWords()
  })

  it.each([
    ['the gateway’s code', 'UPSTREAM_UNAVAILABLE'],
    ['identity-api’s own code, were it to reach the browser', 'PARTNER_UNAVAILABLE'],
  ])('shows the not-available state, signed in, when GET /me answers 503 with %s', async (_name, code) => {
    const calls = serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()], [LOGIN]: [session()],
      [ME]: [problem(503, code, 'The Partner Hub is not available.')] })
    await openHub('/sign-in')
    await signIn()
    expect(await screen.findByText(NOT_AVAILABLE)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    // One read: a 503 is not retried while the person waits.
    expect(sentTo(calls, 'GET', `${PARTNER}/me`)).toHaveLength(1)
    expectPlainWords()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
    expect(sentTo(calls, 'POST', '/api/v1/auth/logout')).toHaveLength(1)
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
  })

  it('opens the hub from the not-available state once it is open', async () => {
    serve({ [ME]: [hubUnavailable(), json(meBody())] })
    await openHub('/')
    expect(await screen.findByText(NOT_AVAILABLE)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(await screen.findByRole('heading', { name: 'Welcome, Partner' })).toBeTruthy()
  })

  it('moves the whole hub to the not-available state when any page’s route answers 503', async () => {
    serve({ [`GET ${PARTNER}/leads`]: [hubUnavailable()] })
    await openHub('/facilities')
    expect(await screen.findByText(NOT_AVAILABLE)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Facilities' })).toBeNull()
  })

  it('says to check the email and password on a plain 401', async () => {
    serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()], [LOGIN]: [problem(401, 'INVALID_CREDENTIALS', 'Invalid credentials')] })
    await openHub('/sign-in')
    await signIn()
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Check your email and password, then try again.')
    expectPlainWords()
  })

  it('says the access is not active on 401 PARTNER_NOT_ACTIVE, at sign-in and on the session', async () => {
    serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()], [LOGIN]: [problem(401, 'PARTNER_NOT_ACTIVE', 'Partner not active')] })
    await openHub('/sign-in')
    await signIn()
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Your partner access is not active. Contact Health ID.')
    vi.unstubAllGlobals(); vi.resetModules()
    document.body.innerHTML = ''
    serve({ [SESSION]: [problem(401, 'PARTNER_NOT_ACTIVE', 'Partner not active')] })
    await openHub('/')
    expect(await screen.findByText('Your partner access is not active. Contact Health ID.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
    expectPlainWords()
  })

  it('says the hub is not available when sign-in itself answers 503', async () => {
    serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()], [LOGIN]: [hubUnavailable()] })
    await openHub('/sign-in')
    await signIn()
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', NOT_AVAILABLE)
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
  })

  it('serves no other app’s pages on earn.: no patient portal, provider workspace or admin console', async () => {
    serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()] })
    await openHub('/admin/overview')
    await waitFor(() => expect(address()).toBe('/sign-in'))
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
  })

  it('says nothing meant for patients around the partner sign-in, invitation or recovery', async () => {
    for (const path of ['/sign-in', '/invitation', '/recover']) {
      serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()] })
      const view = await openHub(path)
      await screen.findByText('Partner Hub', { selector: '.auth-aside-headline' })
      const text = document.body.textContent ?? ''
      expect(text).not.toContain('You choose who can see your records')
      expect(text).not.toContain('Your health, one ID.')
      expect(text).not.toContain('Who has opened your record')
      view.unmount(); vi.unstubAllGlobals(); vi.resetModules()
    }
  })
})

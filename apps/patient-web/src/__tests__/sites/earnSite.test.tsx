import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { isPartnerHostname, PORTAL_HOSTNAMES } from '../../productHostname'
import { problem, REFRESH, serve, SESSION } from '../partner/partnerHarness'
import { backToTestSite, onSite } from './siteHarness'

/**
 * earn.: the Partner Hub (hid-system EARN-1, contract section 3), a host mode of this portal that is still its own app,
 * partner-web. Its hosts open partner-web's pages and nothing else: no patient portal, provider workspace or admin
 * console, at any address. No other host opens partner-web.
 */
vi.mock('../../env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../Turnstile', () => ({ Turnstile: () => null }))
afterEach(() => { backToTestSite(); vi.unstubAllGlobals(); vi.resetModules() })

const HOSTS = ['earn.healthidentitydirectory.com', 'earn.staging.healthidentitydirectory.com']
const signedOut = () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required.')

function Address() {
  const { pathname } = useLocation()
  return <span data-testid="address" hidden>{pathname}</span>
}

async function openOn(hostname: string, path: string) {
  const calls = serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()] })
  onSite(hostname, path)
  const { App } = await import('../../App')
  render(<MemoryRouter initialEntries={[path]}><Address /><App /></MemoryRouter>)
  return calls
}

describe.each(HOSTS)('%s', hostname => {
  it.each(['/', '/provider/sign-in', '/provider', '/admin/overview', '/records'])('opens the Partner Hub’s sign-in at %s', async path => {
    const calls = await openOn(hostname, path)
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('/sign-in'))
    expect(screen.getByText('Sign in to see your facilities, your team and your earnings.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Welcome back.' })).toBeNull()
    // Only partner-web's own routes were called: no staff, admin or patient session.
    for (const call of calls) expect(call.path).toMatch(/^\/api\/v1\/(auth\/(session|refresh)|commercial\/partner\/)/)
  })

  it('is a partner host the dev and preview servers allow', () => {
    expect(isPartnerHostname(hostname)).toBe(true)
    expect(isPartnerHostname(` ${hostname.toUpperCase()}. `)).toBe(true)
    expect(PORTAL_HOSTNAMES).toContain(hostname)
  })
})

it.each(['app.healthidentitydirectory.com', 'admin.healthidentitydirectory.com', 'earn.healthidentitydirectory.com.example.test',
  'earn.preview.healthidentitydirectory.com', 'localhost'])('does not open the Partner Hub on %s', hostname => {
  expect(isPartnerHostname(hostname)).toBe(false)
})

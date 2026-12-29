import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { expectPlainWords, json, openHub, problem, REFRESH, sentTo, serve, SESSION } from './partnerHarness'

/**
 * A partner's password reset on earn. (contract sections 3, 8 and 14): the staff code reset under Turnstile action
 * `partner-reset`, as partner-web, with no second factor. It is also how the sealed QA logins are first set up, with
 * nothing on screen that treats them differently. Fictional addresses only.
 */
vi.mock('../../env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: 'site-key-test' }) }))
vi.mock('../../Turnstile', async () => {
  const { useEffect } = await import('react')
  return {
    Turnstile: ({ action, onTokenChange }: { action: string; onTokenChange: (token: string | null) => void }) => {
      useEffect(() => { onTokenChange(`turnstile-for-${action}`) }, [action, onTokenChange])
      return null
    },
  }
})
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

const signedOut = () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required.')

describe('partner password reset', () => {
  it('starts a staff code reset with the partner-reset check, and calls no second-factor route', async () => {
    const calls = serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()],
      'POST /api/v1/auth/otp/start': [json({ accepted: true, challengeId: 'challenge-1', channel: 'email', destination: 'p***@example.test', resendAfterSeconds: 60 })] })
    await openHub('/recover')
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'partner@example.test' } })
    const send = screen.getByRole('button', { name: 'Send code' })
    await act(async () => { fireEvent.click(send) })
    expect(sentTo(calls, 'POST', '/api/v1/auth/otp/start')[0]!.body).toEqual({
      identifier: 'partner@example.test', purpose: 'PASSWORD_RESET', turnstileToken: 'turnstile-for-partner-reset', turnstileAction: 'partner-reset' })
    expect(calls.some(call => /mfa|facility/i.test(call.path))).toBe(false)
    expect(screen.queryByText(/facility/i)).toBeNull()
    expectPlainWords()
  })

  it('is reached from sign-in by Forgot your password?', async () => {
    serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()] })
    await openHub('/sign-in')
    const link = await screen.findByRole('link', { name: 'Forgot your password?' })
    expect(link.getAttribute('href')).toBe('/recover')
    // Under the password field and before the Sign in button, in the link colour, as on the other sites' sign-in.
    expect(link.className).toContain('text-brand-ink')
    const password = screen.getByLabelText('Password')
    const submit = screen.getByRole('button', { name: 'Sign in' })
    expect(password.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(link.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

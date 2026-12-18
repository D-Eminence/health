import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { Enrollment } from '../routes/Enrollment'
import { json, press, problem, renderPortal, type Handler } from './portalHarness'
import { enterCode } from './codeBoxes'

/**
 * The sign-up on a busy network (many people on one Wi-Fi): Identity counts sign-ups and codes sent per network
 * address over 15 minutes and answers 429 ENROLLMENT_RATE_LIMITED once the count is spent. The page says what to do in plain words,
 * and a second press while a request is running (a double tap on a phone) sends nothing, so it spends nothing.
 */
vi.mock('../Turnstile', () => ({
  Turnstile: ({ onTokenChange }: { onTokenChange: (token: string | null) => void }) =>
    <button type="button" onClick={() => onTokenChange('turnstile-token')}>Complete check</button>,
}))
vi.mock('../GoogleButton', () => ({ GoogleButton: () => null }))

const BASE = '/identity/patient-enrollments'
const anonymous = { state: { status: 'anonymous', principal: null } } as const
const PROGRESS = { stage: 'verify_contact', contactChannel: 'email', maskedContact: 'p•••@example.com', challengeId: 'challenge-1',
  expiresInSeconds: 600, resendAfterSeconds: 0, expiresAt: '2026-12-18T10:00:00.000Z' }
const BUSY_NETWORK = 'Lots of people are signing up on this network. Switch to your mobile data and try again, or wait 15 minutes.'
const limited = () => problem(429, 'ENROLLMENT_RATE_LIMITED', 'Too many enrollment requests; try again later')

function gateway(other: Handler): Handler {
  return (path, method, body) => {
    if (path === `${BASE}/availability` && method === 'GET') return json({ open: true, online: true, facility: false, signup: true })
    if (path === `${BASE}/current`) return problem(404, 'ENROLLMENT_NOT_FOUND', 'No pending enrollment was found')
    if (path === '/auth/google/onboarding') return problem(404, 'GOOGLE_ONBOARDING_NOT_FOUND', 'No Google sign-up is pending')
    return other(path, method, body)
  }
}
function deferred() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  return { promise, resolve }
}

const field = (name: string) => screen.getByLabelText(name, { selector: 'input, select' })
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
async function toPassword() {
  await screen.findByRole('heading', { name: 'Your details' })
  type('First name', 'Patient'); type('Last name', 'One'); type('Email address', 'patient.one@example.com'); type('Phone number', '0801 234 5678')
  fireEvent.change(field('Gender'), { target: { value: 'female' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'I agree to the Terms of Service and Privacy Policy' }))
  await press(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('heading', { name: 'Create a password' })
  type('Password', 'correct horse battery')
  fireEvent.click(screen.getByRole('button', { name: 'Complete check' }))
}
/** Two presses before the page redraws: the second reaches the handler the first one did. */
async function doublePress(button: HTMLElement) {
  await act(async () => { fireEvent.click(button); fireEvent.click(button) })
}
const sentTo = (sent: Array<{ path: string }>, path: string) => sent.filter(request => request.path === `${BASE}${path}`)

describe('the sign-up on a busy network', () => {
  it('says to switch to mobile data or wait 15 minutes when Identity has had too many sign-ups from this network', async () => {
    renderPortal(<Enrollment />, gateway(path => path === `${BASE}/signup` ? limited() : problem(500, 'UNEXPECTED', path)), anonymous)
    await toPassword()
    await press(screen.getByRole('button', { name: 'Create account' }))

    expect((await screen.findByRole('alert')).textContent).toContain(BUSY_NETWORK)
    expect(document.body.textContent).not.toContain('ENROLLMENT_RATE_LIMITED')
    // Nothing typed is lost: the password step stays, ready for another try with a new security check.
    expect(screen.getByRole('heading', { name: 'Create a password' })).toBeTruthy()
    expect((field('Password') as HTMLInputElement).value).toBe('correct horse battery')
  })

  it('says the same when a new code is asked for on a busy network', async () => {
    renderPortal(<Enrollment />, gateway(path => {
      if (path === `${BASE}/signup`) return json(PROGRESS)
      if (path === `${BASE}/contact`) return limited()
      return problem(500, 'UNEXPECTED', path)
    }), anonymous)
    await toPassword()
    await press(screen.getByRole('button', { name: 'Create account' }))
    await screen.findByLabelText('Code')

    await press(screen.getByRole('button', { name: 'Send code again' }))
    expect((await screen.findByRole('alert')).textContent).toContain(BUSY_NETWORK)
  })

  it('sends one sign-up for a double press of Create account', async () => {
    const answer = deferred()
    const { sent } = renderPortal(<Enrollment />, gateway(path => path === `${BASE}/signup` ? answer.promise : problem(500, 'UNEXPECTED', path)), anonymous)
    await toPassword()

    await doublePress(screen.getByRole('button', { name: 'Create account' }))
    expect(sentTo(sent, '/signup')).toHaveLength(1)
    expect((screen.getByRole('button', { name: 'Creating account…' }) as HTMLButtonElement).disabled).toBe(true)

    await act(async () => { answer.resolve(json(PROGRESS)) })
    expect(await screen.findByLabelText('Code')).toBeTruthy()
    expect(sentTo(sent, '/signup')).toHaveLength(1)
  })

  it('sends one new code for a double press of Send code again, and allows another once it is answered', async () => {
    let answer = deferred()
    const { sent } = renderPortal(<Enrollment />, gateway(path => {
      if (path === `${BASE}/signup`) return json(PROGRESS)
      if (path === `${BASE}/contact`) return answer.promise
      return problem(500, 'UNEXPECTED', path)
    }), anonymous)
    await toPassword()
    await press(screen.getByRole('button', { name: 'Create account' }))
    await screen.findByLabelText('Code')

    await doublePress(screen.getByRole('button', { name: 'Send code again' }))
    expect(sentTo(sent, '/contact')).toHaveLength(1)
    await act(async () => { answer.resolve(json({ challengeId: 'challenge-2', expiresInSeconds: 600, resendAfterSeconds: 0 })) })
    expect(await screen.findByText('A new code was sent to p•••@example.com.')).toBeTruthy()

    // The hold ends with the answer: a later press is a new request.
    answer = deferred()
    await press(screen.getByRole('button', { name: 'Send code again' }))
    expect(sentTo(sent, '/contact')).toHaveLength(2)
    await act(async () => { answer.resolve(json({ challengeId: 'challenge-3', expiresInSeconds: 600, resendAfterSeconds: 0 })) })
  })

  it('checks a code once when it is sent twice before the page redraws (a filled-in code and a tap on Verify code)', async () => {
    let verify: () => Response | Promise<Response> = () => problem(422, 'OTP_INVALID', 'The code is invalid or expired')
    const { sent } = renderPortal(<Enrollment />, gateway(path => {
      if (path === `${BASE}/signup`) return json(PROGRESS)
      if (path === `${BASE}/contact/verify`) return verify()
      return problem(500, 'UNEXPECTED', path)
    }), anonymous)
    await toPassword()
    await press(screen.getByRole('button', { name: 'Create account' }))
    const code = await screen.findByLabelText('Code')
    // The sixth digit sends the code by itself: this one is refused, and the code stays in its boxes.
    await enterCode(code, '123456')
    await waitFor(() => expect(code.getAttribute('aria-invalid')).toBe('true'))
    expect(sentTo(sent, '/contact/verify')).toHaveLength(1)

    const answer = deferred()
    verify = () => answer.promise
    const form = code.closest('form')!
    await act(async () => { fireEvent.submit(form); fireEvent.submit(form) })
    expect(sentTo(sent, '/contact/verify')).toHaveLength(2)
    await act(async () => { answer.resolve(problem(422, 'OTP_INVALID', 'The code is invalid or expired')) })
  })

  it('keeps the plain limit words, not the mobile data advice, when activation is refused: that limit is the sign-up\'s own', async () => {
    renderPortal(<Enrollment />, gateway(path => {
      if (path === `${BASE}/signup`) return json(PROGRESS)
      if (path === `${BASE}/contact/verify`) return json({ stage: 'set_password' })
      if (path === `${BASE}/activate`) return limited()
      return problem(500, 'UNEXPECTED', path)
    }), anonymous)
    await toPassword()
    await press(screen.getByRole('button', { name: 'Create account' }))
    await enterCode(await screen.findByLabelText('Code'), '123456')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('You’ve tried this too many times. Please wait a few minutes and try again.')
    expect(alert.textContent).not.toContain('mobile data')
  })
})

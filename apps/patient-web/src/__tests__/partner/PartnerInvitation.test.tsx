import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expectPlainWords, INVITATION_ID, json, openHub, PARTNER, problem, REFRESH, sentTo, serve, SESSION } from './partnerHarness'

/**
 * Joining the Partner Hub by invitation (contract section 8): the link `/invitation#<id>.<token>` or the email and the
 * 8-digit code; opening it under Turnstile action `partner-invitation`; then a new password (at least 12 characters),
 * or an existing Health ID account's password. Nobody is signed in here. Fictional people and secrets only.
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

const TOKEN = 'Ab1_-cD2eF3gH4iJ5kL6mN7oP8qR9sT0uV1wX2yZ3aB'
const OPEN = `POST ${PARTNER}/invitations/open`
const ACCEPT = `POST ${PARTNER}/invitations/accept`
const ACCEPT_SIGNED_IN = `POST ${PARTNER}/invitations/accept-signed-in`
const signedOut = () => problem(401, 'AUTHENTICATION_REQUIRED', 'Valid authentication is required.')
const OPENED = { invitationId: INVITATION_ID, memberType: 'field', memberName: 'Agent Two', inviterName: 'Partner One',
  email: 'agent2@example.test', expiresAt: '2026-12-10T09:00:00Z', needsPassword: true, linkRequired: false }

beforeEach(() => { turnstile.actions = [] })
afterEach(() => { window.history.replaceState(null, '', '/'); vi.unstubAllGlobals(); vi.resetModules() })

function withLink() { window.history.replaceState(null, '', `/invitation#${INVITATION_ID}.${TOKEN}`) }
const routes = (more: Record<string, Response[]>) => serve({ [SESSION]: [signedOut()], [REFRESH]: [signedOut()], ...more })
async function press(name: string) {
  const button = await screen.findByRole('button', { name })
  await act(async () => { fireEvent.click(button) })
}

describe('opening an invitation by its link', () => {
  it('takes the secret out of the address, opens it, and sets a password of at least 12 characters', async () => {
    withLink()
    const calls = routes({ [OPEN]: [json(OPENED)], [ACCEPT]: [json({ accepted: true })] })
    await openHub('/invitation')
    expect(window.location.hash).toBe('')
    await press('Continue')
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/open`)[0]!.body).toEqual({
      invitationId: INVITATION_ID, token: TOKEN, turnstileToken: 'turnstile-0', turnstileAction: 'partner-invitation' })
    expect(turnstile.actions).toEqual(['partner-invitation'])
    expect(await screen.findByText('Partner One invited you, Agent Two, to the Partner Hub as a field agent.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'too short' } })
    await press('Set password and join')
    expect(screen.getByText('Use at least 12 characters.')).toBeTruthy()
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/accept`)).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a long fictional password' } })
    await press('Set password and join')
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/accept`)[0]!.body).toEqual({ password: 'a long fictional password' })
    expect(await screen.findByRole('heading', { name: 'You’ve joined the Partner Hub' })).toBeTruthy()
    expect(screen.getByText('You can sign in now with agent2@example.test.')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Sign in' }).map(link => link.getAttribute('href'))).toEqual(['/sign-in', '/sign-in'])
    // Joining signs nobody in.
    expect(sentTo(calls, 'POST', '/api/v1/auth/login')).toHaveLength(0)
    expectPlainWords()
  })

  it('links an address that already has a Health ID account with that account’s password and a fresh check', async () => {
    withLink()
    const calls = routes({ [OPEN]: [json({ ...OPENED, needsPassword: false, linkRequired: true })], [ACCEPT_SIGNED_IN]: [json({ accepted: true })] })
    await openHub('/invitation')
    await press('Continue')
    expect(await screen.findByRole('heading', { name: 'Join with your Health ID account' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'my existing password' } })
    await press('Join with this account')
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/accept-signed-in`)[0]!.body).toEqual({
      password: 'my existing password', turnstileToken: 'turnstile-1', turnstileAction: 'partner-invitation' })
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/accept`)).toHaveLength(0)
    expect(await screen.findByRole('heading', { name: 'You’ve joined the Partner Hub' })).toBeTruthy()
  })

  it('asks for the existing account’s password when accepting answers 409 LINK_REQUIRED', async () => {
    withLink()
    const calls = routes({ [OPEN]: [json(OPENED)], [ACCEPT]: [problem(409, 'LINK_REQUIRED', 'Link required')],
      [ACCEPT_SIGNED_IN]: [json({ accepted: true })] })
    await openHub('/invitation')
    await press('Continue')
    fireEvent.change(await screen.findByLabelText('New password'), { target: { value: 'a long fictional password' } })
    await press('Set password and join')
    expect(await screen.findByRole('heading', { name: 'Join with your Health ID account' })).toBeTruthy()
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/accept-signed-in`)).toHaveLength(0)
  })

  it('says an account that cannot join may not, on 403 ACCOUNT_NOT_ELIGIBLE', async () => {
    withLink()
    routes({ [OPEN]: [json({ ...OPENED, needsPassword: false, linkRequired: true })],
      [ACCEPT_SIGNED_IN]: [problem(403, 'ACCOUNT_NOT_ELIGIBLE', 'Account not eligible')] })
    await openHub('/invitation')
    await press('Continue')
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'my existing password' } })
    await press('Join with this account')
    expect(await screen.findByText('This Health ID account can’t be linked to the Partner Hub. Contact Health ID.')).toBeTruthy()
    expectPlainWords()
  })

  it('says a wrong password for the existing account under the field', async () => {
    withLink()
    routes({ [OPEN]: [json({ ...OPENED, needsPassword: false, linkRequired: true })],
      [ACCEPT_SIGNED_IN]: [problem(401, 'INVALID_CREDENTIALS', 'Invalid credentials')] })
    await openHub('/invitation')
    await press('Continue')
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'not my password' } })
    await press('Join with this account')
    expect(await screen.findByText('That password isn’t right for this account. Try again, or reset it from the sign-in page.')).toBeTruthy()
  })
})

describe('opening an invitation with the email and code', () => {
  it('sends the address and the 8-digit code, and refuses a shorter code before sending', async () => {
    const calls = routes({ [OPEN]: [json(OPENED)] })
    await openHub('/invitation')
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: ' agent2@example.test ' } })
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '1234 567' } })
    await press('Continue')
    expect(screen.getByText('Enter the 8-digit code from your invitation email.')).toBeTruthy()
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/open`)).toHaveLength(0)
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '12345678' } })
    await press('Continue')
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/open`)[0]!.body).toEqual({
      email: 'agent2@example.test', code: '12345678', turnstileToken: 'turnstile-0', turnstileAction: 'partner-invitation' })
    expect(await screen.findByLabelText('New password')).toBeTruthy()
  })
})

describe('an invitation that cannot be opened', () => {
  it.each([
    [problem(404, 'INVITATION_NOT_FOUND', 'Not found'), 'We couldn’t find this invitation. Check the link, or the email address and code, and try again.'],
    [problem(410, 'INVITATION_EXPIRED', 'Expired'), 'This invitation has expired. Ask the person who invited you to send a new one.'],
    [problem(409, 'INVITATION_USED', 'Used'), 'This invitation has already been accepted. Sign in with your email and password.'],
    [problem(429, 'INVITATION_LOCKED', 'Locked'), 'This invitation is locked after too many tries. Ask the person who invited you to send a new one.'],
    [problem(503, 'UPSTREAM_UNAVAILABLE', 'Unavailable'), 'The Partner Hub is not available right now. Try again later.'],
  ])('says what happened in plain words (%#)', async (answer, words) => {
    withLink()
    routes({ [OPEN]: [answer] })
    await openHub('/invitation')
    await press('Continue')
    expect(await screen.findByText(words)).toBeTruthy()
    expectPlainWords()
  })

  it('offers sign-in for an invitation already accepted', async () => {
    withLink()
    routes({ [OPEN]: [problem(409, 'INVITATION_USED', 'Used')] })
    await openHub('/invitation')
    await press('Continue')
    await screen.findByText(/already been accepted/)
    const alert = screen.getByText(/already been accepted/).closest('[role="alert"], [role="status"], div')!
    expect(within(alert as HTMLElement).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in')
  })
})

describe('the 30 minutes an opened invitation lasts', () => {
  it('asks to open it again once 30 minutes have passed, without sending the password', async () => {
    withLink()
    const calls = routes({ [OPEN]: [json(OPENED)], [ACCEPT]: [json({ accepted: true })] })
    let clock = Date.parse('2026-12-03T09:00:00Z')
    const { PartnerInvitation } = await import('../../partner/auth/PartnerInvitation')
    render(<MemoryRouter initialEntries={['/invitation']}><PartnerInvitation now={() => clock} /></MemoryRouter>)
    await press('Continue')
    fireEvent.change(await screen.findByLabelText('New password'), { target: { value: 'a long fictional password' } })
    clock += 30 * 60_000
    await press('Set password and join')
    expect(await screen.findByText('More than 30 minutes have passed since you opened the invitation. Open it again to continue.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Open your invitation' })).toBeTruthy()
    expect(sentTo(calls, 'POST', `${PARTNER}/invitations/accept`)).toHaveLength(0)
  })
})

describe('the link kept while the invitation is open', () => {
  const kept = () => (window.history.state as Record<string, unknown> | null)?.hidPartnerInvitation

  it('keeps the link in this history entry only until the invitation is accepted', async () => {
    withLink()
    routes({ [OPEN]: [json(OPENED)], [ACCEPT]: [json({ accepted: true })] })
    await openHub('/invitation')
    expect(kept()).toEqual({ invitationId: INVITATION_ID, token: TOKEN })
    await press('Continue')
    fireEvent.change(await screen.findByLabelText('New password'), { target: { value: 'a long fictional password' } })
    await press('Set password and join')
    expect(await screen.findByRole('heading', { name: 'You’ve joined the Partner Hub' })).toBeTruthy()
    expect(kept()).toBeUndefined()
  })

  it('drops it when the invitation was already accepted', async () => {
    withLink()
    routes({ [OPEN]: [problem(409, 'INVITATION_USED', 'Used')] })
    await openHub('/invitation')
    expect(kept()).toBeTruthy()
    await press('Continue')
    await screen.findByText(/already been accepted/)
    expect(kept()).toBeUndefined()
  })
})

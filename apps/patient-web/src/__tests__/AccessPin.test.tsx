import { useEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ProfilePage } from '../routes/Portal'
import { SAY } from '../copy'
import { described, json, problem, profile, renderPortal, shownText, type Handler } from './portalHarness'

/**
 * The patient's Access PIN, at the end of the profile's Bio-data (Settings is gone: the owner's decision of 2026-10-28;
 * a link to #access-pin opens Bio-data), POST and DELETE /identity/me/access-pin (hid-system
 * patient-self.controller.ts). The PIN is 4 to 8 digits
 * (set-patient-access-pin.dto.ts), and both commands need a sign-in within the
 * last 10 minutes (403 PATIENT_RECENT_AUTH_REQUIRED, recent-authentication.ts).
 */
function renderSettings(pin: Handler, dateOfBirth: string | null = profile.dateOfBirth, email?: string) {
  let configured = false
  return renderPortal(<ProfilePage />, (path, method, body) => {
    if (path === '/identity/me/access-pin') {
      const answer = pin(path, method, body) as Response
      if (answer.ok) configured = method === 'POST'
      return answer
    }
    if (path === '/identity/me') return json({ ...profile, dateOfBirth, accessPinConfigured: configured, ...(email ? { email } : {}) })
    if (path === '/identity/me/emergency-contacts') return json([])
    if (path === '/identity/me/account-deletion') return json({ waitingPeriodSeconds: 1_209_600, confirmationTtlSeconds: 600, request: null })
    return json({}, 404)
  }, {}, { at: '/profile#access-pin' })
}

// The security check passes at once here: "Confirm it's you" signs in again with it.
vi.mock('../Turnstile', () => ({
  Turnstile: ({ onTokenChange }: { onTokenChange: (token: string | null) => void }) => {
    useEffect(() => { onTokenChange('turnstile-token') }, [onTokenChange])
    return null
  },
}))

const pinCard = () => within(screen.getByRole('heading', { name: 'Access PIN' }).closest('#access-pin') as HTMLElement)

describe('patient Access PIN', () => {
  // A PIN opens all of the patient's records, to see and add to, for 24 hours (owner, 10 Nov 2026), and the patient can
  // end that access on Access & sharing. Each use makes a new 24-hour grant, so the card also says to change the PIN.
  it('tells everyone what sharing the PIN allows and that they can end it; an adult also hears about paper records', async () => {
    const ADULT = 'A healthcare facility you give your PIN to can see and add to your records for 24 hours each time they use it. While that '
      + 'access lasts, they can also add your old paper records to your Health ID. You can end their access at any time in '
      + 'Access & sharing, and change your PIN to stop them using it again.'
    renderSettings(() => json({ configured: true }))
    expect(await screen.findByText(ADULT)).toBeTruthy()
    cleanup()
    renderSettings(() => json({ configured: true }), `${new Date().getUTCFullYear() - 10}-01-01`)
    expect(await screen.findByText('A healthcare facility you give your PIN to can see and add to your records for 24 hours each time they use it. '
      + 'You can end their access at any time in Access & sharing, and change your PIN to stop them using it again.')).toBeTruthy()
    expect(screen.queryByText(/paper records/)).toBeNull()
  })

  it('sets a PIN of 4 to 8 digits, clears the field and shows it configured', async () => {
    const { sent } = renderSettings(() => json({ configured: true }))
    expect(await screen.findByText('Not set')).toBeTruthy()
    const input = pinCard().getByLabelText('Set PIN') as HTMLInputElement
    const save = pinCard().getByRole('button', { name: 'Save PIN' }) as HTMLButtonElement
    fireEvent.change(input, { target: { value: '12a' } })
    expect(input.value).toBe('12')
    expect(save.disabled).toBe(true)
    fireEvent.change(input, { target: { value: '1234' } })
    fireEvent.click(save)

    expect(await screen.findByText('PIN saved.')).toBeTruthy()
    expect(await screen.findByText('Set')).toBeTruthy()
    expect((pinCard().getByLabelText('New PIN') as HTMLInputElement).value).toBe('')
    expect(sent.filter(request => request.path === '/identity/me/access-pin')).toEqual([
      { path: '/identity/me/access-pin', method: 'POST', body: { pin: '1234' } },
    ])
  })

  it('revokes a configured PIN with DELETE', async () => {
    const { sent } = renderSettings((_path, method) => method === 'POST' ? json({ configured: true }) : json({ revoked: true }))
    fireEvent.change(await screen.findByLabelText('Set PIN'), { target: { value: '87654321' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save PIN' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove PIN' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove your Access PIN?' })).getByRole('button', { name: 'Remove PIN' }))

    expect(await screen.findByText('PIN removed.')).toBeTruthy()
    expect(await screen.findByText('Not set')).toBeTruthy()
    expect(sent.filter(request => request.path === '/identity/me/access-pin').map(request => request.method)).toEqual(['POST', 'DELETE'])
    expect(screen.queryByRole('button', { name: 'Remove PIN' })).toBeNull()
  })

  it('says beside the PIN that it can be changed at any time', async () => {
    renderSettings(() => json({ configured: true }))
    expect(described(await screen.findByLabelText('Set PIN'))).toContain('You can change it at any time.')
  })

  // The Patient ID review (2026-11-28): the PIN can be changed at any time. A refusal for an old sign-in asks for the
  // password in place ("Confirm it's you"); closing that leaves how to sign in again.
  it('asks for the password in place when a recent sign-in is required, and says how to sign in again if closed', async () => {
    renderSettings(() => problem(403, 'PATIENT_RECENT_AUTH_REQUIRED', 'Sign in again before changing your Access PIN'), profile.dateOfBirth, 'ada@example.com')
    fireEvent.change(await screen.findByLabelText('Set PIN'), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save PIN' }))

    const confirm = await screen.findByRole('dialog', { name: 'Confirm it’s you' })
    expect(within(confirm).getByLabelText('Password')).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Close' }))

    // As for account deletion: the patient is signed in, so 'sign in again' alone does not say how.
    expect(shownText(await screen.findByRole('alert'))).toBe(SAY.signInAgain)
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
    expect(screen.getByText('Not set')).toBeTruthy()
    await waitFor(() => expect((screen.getByLabelText('Set PIN') as HTMLInputElement).value).toBe('1234'))
  })

  it('signs in again with the password, then saves the PIN it was asked to', async () => {
    let fresh = false, configured = false
    const signIns: Array<[string, string, string]> = []
    const { sent } = renderPortal(<ProfilePage />, path => {
      if (path === '/identity/me/access-pin') { if (!fresh) return problem(403, 'PATIENT_RECENT_AUTH_REQUIRED', 'Sign in again'); configured = true; return json({ configured: true }) }
      if (path === '/identity/me') return json({ ...profile, email: 'ada@example.com', accessPinConfigured: configured })
      if (path === '/identity/me/emergency-contacts') return json([])
      return json({}, 404)
    }, { signIn: async (email: string, password: string, token: string) => { signIns.push([email, password, token]); fresh = true } }, { at: '/profile#access-pin' })
    fireEvent.change(await screen.findByLabelText('Set PIN'), { target: { value: '4321' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save PIN' }))
    const confirm = await screen.findByRole('dialog', { name: 'Confirm it’s you' })
    fireEvent.change(within(confirm).getByLabelText('Password'), { target: { value: 'correct horse' } })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm' }))

    expect(await screen.findByText('PIN saved.')).toBeTruthy()
    expect(signIns).toEqual([['ada@example.com', 'correct horse', 'turnstile-token']])
    expect(sent.filter(request => request.path === '/identity/me/access-pin' && request.method === 'POST').map(request => request.body))
      .toEqual([{ pin: '4321' }, { pin: '4321' }])
    expect(screen.queryByRole('dialog', { name: 'Confirm it’s you' })).toBeNull()
  })

  it('asks for the password in place, then says how to sign in again, when removing the PIN needs a recent sign-in', async () => {
    renderSettings((_path, method) => method === 'POST' ? json({ configured: true })
      : problem(403, 'PATIENT_RECENT_AUTH_REQUIRED', 'Sign in again before changing your Access PIN'), profile.dateOfBirth, 'ada@example.com')
    fireEvent.change(await screen.findByLabelText('Set PIN'), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save PIN' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove PIN' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove your Access PIN?' })).getByRole('button', { name: 'Remove PIN' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Confirm it’s you' })).getByRole('button', { name: 'Close' }))

    expect(shownText(await screen.findByRole('alert'))).toBe(SAY.signInAgain)
    expect(SAY.signInAgain).toContain('sign out, sign in again, then come back within 10 minutes')
    expect(screen.getByText('Set')).toBeTruthy()
  })

  it('goes straight to Sign in again where there is no way to confirm in place (no email, no Google)', async () => {
    renderSettings(() => problem(403, 'PATIENT_RECENT_AUTH_REQUIRED', 'Sign in again before changing your Access PIN'))
    fireEvent.change(await screen.findByLabelText('Set PIN'), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save PIN' }))
    expect(shownText(await screen.findByRole('alert'))).toBe(SAY.signInAgain)
    expect(screen.queryByRole('dialog', { name: 'Confirm it’s you' })).toBeNull()
  })

  it('is in About you (once Bio-data), after the email and phone, and a link to #access-pin opens it with focus on its heading', async () => {
    renderSettings(() => json({ configured: true }))
    const title = await screen.findByRole('heading', { name: 'Access PIN', level: 3 })
    const bio = document.getElementById('bio-data-content') as HTMLElement
    expect(bio.hidden).toBe(false)
    expect(bio.contains(title)).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(title))
    // The profile's Settings section holds this device's settings only: the PIN is not in it.
    const settings = screen.queryByRole('heading', { name: 'Settings' })?.closest('section')
    expect(settings?.contains(title) ?? false).toBe(false)
  })
})

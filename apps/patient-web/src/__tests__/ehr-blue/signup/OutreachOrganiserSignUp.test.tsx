import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import { OutreachOrganiserSignUp } from '../../../ehr-blue/signup/OutreachOrganiserSignUp'
import { OutreachTerms } from '../../../ehr-blue/signup/OutreachTerms'
import { LOGIN_REFUSED, OutreachInvitation, readOutreachInvitationLink } from '../../../ehr-blue/signup/OutreachInvitation'
import { SIGN_IN_STATUSES } from '../../../ehr-blue/frame/auth/signInParts'
import { forgetOutreachTab, keepNewRegistration, keptNewRegistration, tabFacilityToRestore } from '../../../ehr-blue/departments/outreach/tabMemory'
import {
  memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore, type PendingRegistration,
} from '../../../ehr-blue/departments/outreach/offlineQueue'
import { offlineSignOutPending, rememberOfflineSignOut } from '../../../ehr-blue/departments/outreach/offlineStart'
import type { StaffSession } from '../../../staff/api'
import { announceStaffSessionChange } from '../../../staff/session'

/*
 * "Start running outreach" (open sign-up on outreach., owner decisions of 11 November 2026): details and phone, the
 * emailed code, the organiser terms (2026-11-01: joint controller, a breach reported within 24 hours, free for now) and a
 * password. It fails safe while sign-up is off, and tells someone with a login to sign in and start a group with it.
 * Fictional data only.
 */

const api = vi.hoisted(() => ({ availability: vi.fn(), start: vi.fn(), verify: vi.fn(), activate: vi.fn(), acceptInvitation: vi.fn(), acceptInvitationWithLogin: vi.fn() }))
const staff = vi.hoisted(() => ({ acceptOutreachInvitationSignedIn: vi.fn(), selectFacility: vi.fn(), logout: vi.fn() }))
vi.mock('../../../staff/api', () => ({ outreachOrganiserApi: api, staffApi: staff }))
vi.mock('../../../staff/session', async load => ({ ...await load<object>(), announceStaffSessionChange: vi.fn() }))
vi.mock('../../../staff/env', async () => {
  const { ENVIRONMENT } = await import('./signupFakes')
  return { getEnvironment: () => ENVIRONMENT }
})
vi.mock('../../../Turnstile', async () => ({ Turnstile: (await import('./signupFakes')).FakeTurnstile }))

const CHALLENGE = 'c0de0000-0000-4000-8000-000000000001'

beforeEach(() => {
  vi.clearAllMocks()
  api.availability.mockResolvedValue({ open: true, termsVersion: '2026-11-01' })
  api.start.mockResolvedValue({ accepted: true, challengeId: CHALLENGE, expiresInSeconds: 600, resendAfterSeconds: 60 })
  api.verify.mockResolvedValue({ verified: true })
  api.activate.mockResolvedValue({ activated: true, organizationId: 'org-1', facilityId: 'f-1', accountId: 'a-1', organiserStatus: 'active', label: 'Unverified organiser', expiresAt: '2026-11-11T10:00:00.000Z' })
})
afterEach(() => { vi.unstubAllGlobals() })

function open(path = '/provider/start-outreach') {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/provider/start-outreach" element={<OutreachOrganiserSignUp />} />
    <Route path="/provider/outreach-terms" element={<OutreachTerms />} />
    <Route path="/provider/outreach-invitation" element={<OutreachInvitation />} />
  </Routes></MemoryRouter>)
}
async function press(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}
const type = (name: RegExp, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })

const TOO_COMMON = 'This password is too easy to guess. Choose another one.'
const NOT_NOW = 'This password couldn’t be taken right now. Try a longer one, with 12 characters or more, or try again later.'
/** A refused password is said at the password field, which has focus. */
function expectRefusedAtPassword(words: string) {
  const refusal = screen.getByText(words)
  const password = screen.getByLabelText(/^Password/)
  expect(password.getAttribute('aria-describedby')?.split(' ')).toContain(refusal.id)
  expect(document.activeElement).toBe(password)
}

function details() {
  type(/Your full name/, 'Funke Ade')
  type(/^Email/, 'funke@example.test')
  type(/Phone number/, '0801 234 5678')
  type(/Group name/, 'Ajegunle Health Volunteers')
}

describe('Start running outreach', () => {
  it('signs a group up: details, the emailed code, the terms, then a password', async () => {
    open()
    expect(await screen.findByRole('heading', { level: 2, name: 'Your details' })).toBeTruthy()
    details()
    type(/CAC or IT number/, 'it 123456')
    await press('Send me a code')
    expect(api.start).toHaveBeenCalledWith({ organiserName: 'Funke Ade', email: 'funke@example.test', phone: '0801 234 5678',
      groupName: 'Ajegunle Health Volunteers', kind: 'group', registrationNumber: 'IT123456', turnstileToken: expect.any(String) })

    expect(await screen.findByRole('heading', { level: 2, name: 'Check your email' })).toBeTruthy()
    // Identity answers the same whatever the email's account: someone with a login gets an email saying what to do.
    expect(document.body.textContent).toContain('If this email already has a Health ID login, we sent an email that says what to do instead of a code.')
    type(/Code from the email/, '123456')
    await press('Confirm email')
    expect(api.verify).toHaveBeenCalledWith(CHALLENGE, '123456')

    expect(await screen.findByRole('heading', { level: 2, name: 'Organiser terms' })).toBeTruthy()
    const terms = document.body.textContent ?? ''
    expect(terms).toContain('joint controllers')
    expect(terms).toContain('within 24 hours')
    expect(terms).toContain('A parent or guardian agrees for anyone under 18.')
    // The owner kept three points beside the box (13 Nov); the rest is in the full terms a link away.
    expect(terms).not.toContain('No diagnoses or test results in the notes.')
    await press('Accept and continue')
    expect(screen.getByText('Tick the box to accept the organiser terms.')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: /accept the organiser terms/ })) })
    await press('Accept and continue')

    expect(await screen.findByRole('heading', { level: 2, name: 'Set a password' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: '7 chars' } })
    await press('Create my outreach group')
    expect(screen.getByText('Use at least 8 characters.')).toBeTruthy()
    expect(api.activate).not.toHaveBeenCalled()
    api.activate.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'PASSWORD_TOO_COMMON' }))
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'password1' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: 'password1' } })
    await press('Create my outreach group')
    expectRefusedAtPassword(TOO_COMMON)
    // One of 8 to 11 characters that can't be taken just now: said, and kept.
    api.activate.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    await press('Create my outreach group')
    expectRefusedAtPassword(NOT_NOW)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>(/^Password/).value).toBe('password1')
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: '8 chars.' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: '8 chars.' } })
    await press('Create my outreach group')
    expect(api.activate).toHaveBeenCalledWith({ termsVersion: '2026-11-14', password: '8 chars.' })
    expect(await screen.findByRole('heading', { level: 1, name: 'Your outreach group is ready' })).toBeTruthy()
    expect(document.body.textContent).toContain('open the campaign when your event starts')
    expect(announceStaffSessionChange).toHaveBeenCalledOnce()
    expect(document.body.textContent).not.toMatch(/checks your group|same working day/)
    expect(screen.getByRole('link', { name: 'Open Outreach' }).getAttribute('href')).toBe('/provider/outreach')
  })

  it('says to sign in when the group is made and only the first sign-in failed', async () => {
    api.activate.mockResolvedValueOnce({ activated: true, organizationId: 'org-1', facilityId: 'f-1', accountId: 'a-1', organiserStatus: 'active', label: 'Unverified organiser', signedIn: false })
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    await press('Send me a code')
    type(/Code from the email/, '123456')
    await press('Confirm email')
    await screen.findByRole('heading', { level: 2, name: 'Organiser terms' })
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: /accept the organiser terms/ })) })
    await press('Accept and continue')
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: '8 chars.' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: '8 chars.' } })
    await press('Create my outreach group')
    expect(await screen.findByRole('heading', { level: 1, name: 'Your outreach group is ready' })).toBeTruthy()
    expect(document.body.textContent).toContain('Sign in with funke@example.test and the password you just chose. If it doesn’t let you in, wait 15 minutes, then try again.')
    expect(document.body.textContent).not.toContain('You are signed in')
    expect(screen.getByRole('link', { name: 'Sign in to Outreach' }).getAttribute('href')).toBe('/provider/outreach')
    expect(announceStaffSessionChange).not.toHaveBeenCalled()
  })

  it('checks the details before sending anything', async () => {
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    type(/Group name/, '!')
    await press('Send me a code')
    expect(screen.getByText('Enter your full name.')).toBeTruthy()
    expect(screen.getByText(/Enter an email address you can open now/)).toBeTruthy()
    expect(screen.getByText(/Enter a phone number we can call/)).toBeTruthy()
    expect(screen.getByText(/Enter your group’s name/)).toBeTruthy()
    expect(api.start).not.toHaveBeenCalled()
  })

  it('tells someone whose email already has a login to sign in and use “Start an outreach group”', async () => {
    api.start.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_ORGANISER_EMAIL_REGISTERED' }))
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    await press('Send me a code')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('This email already has a Health ID login. Sign in with it, then choose “Start an outreach group”.')
    expect(alert.querySelector('a')?.getAttribute('href')).toBe('/provider/sign-in')
  })

  it('keeps the organiser’s name to 80 characters, as Identity’s database does', async () => {
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    expect(screen.getByRole('textbox', { name: /Your full name/ }).getAttribute('maxlength')).toBe('80')
    type(/Your full name/, `Funke ${'A'.repeat(76)}`)
    await press('Send me a code')
    expect(screen.getByText('Use letters and simple punctuation, up to 80 characters.')).toBeTruthy()
    expect(api.start).not.toHaveBeenCalled()
  })

  it('tells someone whose email is a patient’s login to use another email, not to try again later', async () => {
    api.start.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_ORGANISER_PATIENT_LOGIN' }))
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    await press('Send me a code')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('This email is a patient’s Health ID login. It can’t run or help an outreach group yet. Use a different email.')
    expect(alert.textContent).not.toMatch(/try again later|isn’t open/)
  })

  it('asks for a reload, sending nothing more, when the terms changed before activation (409 OUTREACH_ORGANISER_TERMS_REQUIRED)', async () => {
    api.activate.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_ORGANISER_TERMS_REQUIRED' }))
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    await press('Send me a code')
    type(/Code from the email/, '123456')
    await press('Confirm email')
    await screen.findByRole('heading', { level: 2, name: 'Organiser terms' })
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: /accept the organiser terms/ })) })
    await press('Accept and continue')
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a long fictional passphrase' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: 'a long fictional passphrase' } })
    await press('Create my outreach group')
    expect((await screen.findByRole('alert')).textContent).toBe('The organiser terms have changed. Reload the page to read the new terms.')
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('Tick the box')
    expect(api.activate).toHaveBeenCalledTimes(1)
  })

  it('says a reserved group name in plain words (Identity’s 422 OUTREACH_ORGANISER_NAME_NOT_ALLOWED)', async () => {
    api.start.mockRejectedValue(new HidApiError(422, 'x', { code: 'OUTREACH_ORGANISER_NAME_NOT_ALLOWED' }))
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    await press('Send me a code')
    expect((await screen.findByRole('alert')).textContent).toMatch(/sounds like a hospital, a ministry/)
  })

  it('says a refused detail in plain words (Identity’s 400 OUTREACH_ORGANISER_SIGNUP_INVALID), with no code', async () => {
    api.start.mockRejectedValue(new HidApiError(400, 'x', { code: 'OUTREACH_ORGANISER_SIGNUP_INVALID' }))
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    await press('Send me a code')
    expect((await screen.findByRole('alert')).textContent)
      .toBe('Some of your details can’t be used. Check your name, email, phone number and group name, then try again.')
  })

  it('sends the person back to the start when the sign-up has expired (410)', async () => {
    api.verify.mockRejectedValue(new HidApiError(410, 'x', { code: 'OUTREACH_ORGANISER_SIGNUP_EXPIRED' }))
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    await press('Send me a code')
    type(/Code from the email/, '123456')
    await press('Confirm email')
    expect(await screen.findByRole('heading', { level: 2, name: 'Your details' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('This sign-up has expired. Start again from the beginning.')
  })

  it('shows no form and sends nothing when Identity accepts newer terms than this page shows', async () => {
    api.availability.mockResolvedValue({ open: true, termsVersion: '2026-12-01' })
    open()
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('The organiser terms have changed. Reload the page to read the new terms.')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeTruthy()
    expect(api.start).not.toHaveBeenCalled()
    expect(api.activate).not.toHaveBeenCalled()
  })

  it('closes, with nothing to send, when the switch goes off mid-way (423)', async () => {
    api.verify.mockRejectedValue(new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SIGNUP_UNAVAILABLE' }))
    open()
    await screen.findByRole('heading', { level: 2, name: 'Your details' })
    details()
    await press('Send me a code')
    type(/Code from the email/, '123456')
    await press('Confirm email')
    expect(await screen.findByText('Signing up to run outreach isn’t open at the moment. Please try again later.')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('on another product site, sends the person to Health ID Outreach’s sign-up', async () => {
    vi.stubGlobal('location', { ...window.location, hostname: 'ehr.healthidentitydirectory.com' })
    open()
    expect(screen.getByRole('link', { name: 'Continue to Health ID Outreach' }).getAttribute('href'))
      .toBe('https://outreach.healthidentitydirectory.com/provider/enroll')
    expect(api.availability).not.toHaveBeenCalled()
  })
})

describe('the organiser terms page', () => {
  it('says the terms in plain English, with the registration notice', async () => {
    open('/provider/outreach-terms')
    expect(screen.getByRole('heading', { level: 1, name: 'Organiser terms for Health ID Outreach' })).toBeTruthy()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Version 2026-11-14')
    expect(text).toContain('joint controllers')
    expect(text).toContain('Tell Health ID support within 24 hours')
    expect(text).toContain('free for now')
    expect(text).toContain('deleted automatically')
    expect(text).toContain('Each person links their own Health ID later')
    expect(text).not.toMatch(/limit|per day|₦/i)
  })
})

describe('an outreach invitation', () => {
  it('reads the link’s invitation from the address once', () => {
    const token = 'A'.repeat(43)
    expect(readOutreachInvitationLink(`#b1000000-0000-4000-8000-000000000001.${token}`))
      .toEqual({ invitationId: 'b1000000-0000-4000-8000-000000000001', token })
    expect(readOutreachInvitationLink('#nonsense')).toBeNull()
  })

  const INVITATION = 'b1000000-0000-4000-8000-000000000001'
  const TOKEN = 'A'.repeat(43)
  afterEach(() => { window.history.replaceState(null, '', '/') })
  /** The page as the invitation email's link opens it: the invitation in the fragment. */
  function openLink() {
    window.history.replaceState(null, '', `/provider/outreach-invitation#${INVITATION}.${TOKEN}`)
    return open('/provider/outreach-invitation')
  }

  it('without the whole link, says to open the link again and offers nothing to send (the email has no code)', () => {
    window.history.replaceState(null, '', '/provider/outreach-invitation')
    open('/provider/outreach-invitation')
    expect(document.body.textContent).toContain('This page needs the full link from your invitation email. Open the link again, or copy all of it into your browser.')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Join the group' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Join with my login' })).toBeNull()
    expect(api.acceptInvitation).not.toHaveBeenCalled()
    expect(staff.acceptOutreachInvitationSignedIn).not.toHaveBeenCalled()
  })

  it('lets a new helper join with a password, with the link, and takes the link out of the address', async () => {
    // As identity-api answers: the group is not named.
    api.acceptInvitation.mockResolvedValue({ accepted: true, facilityId: 'f-1', membershipId: 'm-1', roleCode: 'outreach_volunteer' })
    openLink()
    expect(window.location.hash).toBe('')
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: '8 chars.' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: '8 chars.' } })
    expect(announceStaffSessionChange).not.toHaveBeenCalled()
    await press('Join the group')
    expect(api.acceptInvitation).toHaveBeenCalledWith({ invitationId: INVITATION, token: TOKEN }, '8 chars.', expect.any(String))
    // This browser holds their session now: its other tabs are told.
    expect(announceStaffSessionChange).toHaveBeenCalledOnce()
    expect(await screen.findByRole('heading', { level: 1, name: 'You have joined the outreach group' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open Outreach' }).getAttribute('href')).toBe('/provider/outreach')
  })

  it('says to sign in when a new helper has joined and only their first sign-in failed', async () => {
    api.acceptInvitation.mockResolvedValue({ accepted: true, facilityId: 'f-1', membershipId: 'm-1', roleCode: 'outreach_volunteer', signedIn: false })
    openLink()
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: '8 chars.' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: '8 chars.' } })
    await press('Join the group')
    expect(await screen.findByRole('heading', { level: 1, name: 'You have joined the outreach group' })).toBeTruthy()
    expect(screen.getByText('Sign in with the email address the invitation was sent to and the password you just chose. If it doesn’t let you in, wait 15 minutes, then try again.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sign in to Outreach' }).getAttribute('href')).toBe('/provider/outreach')
    expect(announceStaffSessionChange).not.toHaveBeenCalled()
  })

  it.each([
    ['with a new password', 'Join the group', null],
    ['with a login', 'Join with my login', null],
    ['already in it', 'Join with my login', 'OUTREACH_INVITEE_ALREADY_MEMBER'],
  ])('joining %s: what waits here for the group is not taken as a removed person’s any more', async (_how, name, code) => {
    localStorage.setItem('hid-outreach:ended:staff-1:f-1', '1')
    const accepted = { accepted: true, facilityId: 'f-1', membershipId: 'm-1', roleCode: 'outreach_volunteer' }
    api.acceptInvitation.mockResolvedValue(accepted)
    if (code) api.acceptInvitationWithLogin.mockRejectedValue(new HidApiError(409, 'x', { code }))
    else api.acceptInvitationWithLogin.mockResolvedValue(accepted)
    openLink()
    for (const label of name === 'Join the group' ? [/^Password/, /Type the password again/] : [/^Your password/]) fireEvent.change(screen.getByLabelText(label), { target: { value: 'yellow kettle by the window' } })
    if (name !== 'Join the group') fireEvent.change(screen.getByLabelText(/^Your email/), { target: { value: 'nurse@example.test' } })
    await press(name)
    await waitFor(() => expect(localStorage.getItem('hid-outreach:ended:staff-1:f-1')).toBeNull())
  })

  it.each([
    ['a very common password', 'PASSWORD_TOO_COMMON', TOO_COMMON],
    ['a password of 9 characters that can’t be taken just now', 'VALIDATION_FAILED', NOT_NOW],
  ])('says %s at its field, and joins with another one after a new security check', async (_what, code, words) => {
    api.acceptInvitation.mockRejectedValueOnce(new HidApiError(400, 'x', { code }))
      .mockResolvedValueOnce({ accepted: true, facilityId: 'f-1', membershipId: 'm-1', roleCode: 'outreach_volunteer' })
    openLink()
    const send = async (value: string) => {
      fireEvent.change(screen.getByLabelText(/^Password/), { target: { value } })
      fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value } })
      await press('Join the group')
    }
    await send('password1')
    expectRefusedAtPassword(words)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>(/^Password/).value).toBe('password1')
    expect(screen.getByLabelText<HTMLInputElement>(/Type the password again/).value).toBe('password1')
    await send('yellow kettle by the window')
    expect(api.acceptInvitation).toHaveBeenLastCalledWith({ invitationId: INVITATION, token: TOKEN }, 'yellow kettle by the window', expect.any(String))
    expect(await screen.findByRole('heading', { level: 1, name: 'You have joined the outreach group' })).toBeTruthy()
  })

  it.each([
    ['four emoji, which the server counts as four', '😀'.repeat(4), 'Use at least 8 characters.'],
    ['more than 256 characters', 'x'.repeat(257), 'Use at most 256 characters.'],
  ])('sends nothing with %s', async (_what, value, words) => {
    openLink()
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value } })
    await press('Join the group')
    expect(screen.getByText(words)).toBeTruthy()
    expect(api.acceptInvitation).not.toHaveBeenCalled()
  })

  /** Fills the form for someone with a login and sends it. */
  async function join(email = 'nurse@example.test', password = 'their own password') {
    fireEvent.change(screen.getByLabelText(/^Your email/), { target: { value: email } })
    fireEvent.change(screen.getByLabelText(/^Your password/), { target: { value: password } })
    await press('Join with my login')
  }
  const MANY_JOINED = 'Many people joined from this network just now. Wait an hour, or use mobile data, then try again.'
  const ACCEPTED = { accepted: true, facilityId: 'group-1', membershipId: 'm-1', roleCode: 'outreach_volunteer' }
  const refusal = (status: number, code: string) => new HidApiError(status, 'x', { code })
  const joined = () => screen.findByRole('heading', { level: 1, name: 'You have joined the outreach group' })
  const signInLink = () => screen.queryByRole('alert')?.querySelector('a') ?? null
  /** An administrator's session after joining: the hospital first, the group beside it, working at `at`. */
  function sessionAt(at: 'hospital-1' | 'group-1'): StaffSession {
    const facilities = [{ id: 'hospital-1', roles: ['facility_admin'] }, { id: 'group-1', roles: ['outreach_volunteer'] }]
    return { actor: { id: 'a-1', facilities, facility: facilities.find(item => item.id === at) } } as unknown as StaffSession
  }

  describe('with a login someone already has', () => {
    beforeEach(() => {
      window.sessionStorage.clear()
      staff.selectFacility.mockResolvedValue(sessionAt('group-1'))
    })

    it('sends the email, the password and the link in one request, and opens at the group, not the hospital', async () => {
      api.acceptInvitationWithLogin.mockResolvedValue(ACCEPTED)
      openLink()
      await join(' nurse@example.test ', 'six6ch')
      // A login's own password is never held to the rules for a new one.
      expect(api.acceptInvitationWithLogin).toHaveBeenCalledWith({ invitationId: INVITATION, token: TOKEN }, 'nurse@example.test', 'six6ch', 'token-0')
      expect(await joined()).toBeTruthy()
      expect(staff.selectFacility).toHaveBeenCalledExactlyOnceWith('group-1')
      // The workspace then opens from a full load: a session read at the hospital goes back to the group chosen here.
      expect(tabFacilityToRestore(sessionAt('hospital-1'))).toBe('group-1')
      expect(document.body.textContent).toContain('Your hospital work, if any, stays as it is.')
      expect(staff.acceptOutreachInvitationSignedIn).not.toHaveBeenCalled()
      expect(api.acceptInvitation).not.toHaveBeenCalled()
    })

    it('says they have joined also when the group could not be chosen just then', async () => {
      api.acceptInvitationWithLogin.mockResolvedValue(ACCEPTED)
      staff.selectFacility.mockRejectedValue(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
      openLink()
      await join()
      expect(await joined()).toBeTruthy()
    })

    it.each([
      ['a new sign-in', () => { api.acceptInvitationWithLogin.mockResolvedValue(ACCEPTED) }],
      ['the session still in the browser', () => {
        api.acceptInvitationWithLogin.mockRejectedValue(refusal(409, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT'))
        staff.acceptOutreachInvitationSignedIn.mockResolvedValue(ACCEPTED)
      }],
    ])('joined with %s, leaves no sign-out made with no signal to end it', async (_how, answers) => {
      answers()
      vi.stubGlobal('location', { ...window.location, hostname: 'outreach.healthidentitydirectory.com', hash: `#${INVITATION}.${TOKEN}`, pathname: '/provider/outreach-invitation', search: '' })
      rememberOfflineSignOut('a-1')
      expect(offlineSignOutPending()).toBe('a-1')
      open('/provider/outreach-invitation')
      await join()
      expect(await joined()).toBeTruthy()
      expect(offlineSignOutPending()).toBeNull()
    })

    it('sends nothing without an email address or a password', async () => {
      openLink()
      await join('nurse', '')
      expect(screen.getByText('Enter your email address, like name@example.com.')).toBeTruthy()
      expect(screen.getByText('Enter your password.')).toBeTruthy()
      expect(api.acceptInvitationWithLogin).not.toHaveBeenCalled()
    })

    it('says a wrong password in the sign-in’s own words, and sends again with a new security check', async () => {
      expect(announceStaffSessionChange).not.toHaveBeenCalled()
      expect(LOGIN_REFUSED[401]).toBe(SIGN_IN_STATUSES[401])
      expect(LOGIN_REFUSED[400]).toBe(SIGN_IN_STATUSES[400])
      api.acceptInvitationWithLogin.mockRejectedValueOnce(refusal(401, 'AUTHENTICATION_REQUIRED')).mockResolvedValueOnce(ACCEPTED)
      openLink()
      await join()
      expect((await screen.findByRole('alert')).textContent).toBe('That email address or password isn’t right. Try again.')
      expect(signInLink()).toBeNull()
      await join('nurse@example.test', 'the right one')
      expect(api.acceptInvitationWithLogin).toHaveBeenLastCalledWith({ invitationId: INVITATION, token: TOKEN }, 'nurse@example.test', 'the right one', 'token-1')
      expect(await joined()).toBeTruthy()
      expect(announceStaffSessionChange).toHaveBeenCalledOnce()
      // The other form's check was never spent.
      expect(api.acceptInvitation).not.toHaveBeenCalled()
    })

    it.each([
      [400, 'VALIDATION_FAILED', 'Check your email address and password, then try again.'],
      [400, 'OUTREACH_INVITATION_INVALID', 'This invitation link is not right. Open the link from the email again, or copy all of it into your browser.'],
      [403, 'OUTREACH_INVITATION_WRONG_ACCOUNT', 'This invitation was sent to another email. Use the login for that email.'],
      [403, 'OUTREACH_INVITATION_NOT_ELIGIBLE', 'This login can’t join an outreach group. Contact Health ID support.'],
      [409, 'OUTREACH_INVITATION_PATIENT_LOGIN', 'This email is a patient’s Health ID login. It can’t help an outreach group yet. Ask the organiser to invite a different email.'],
      [410, 'OUTREACH_INVITATION_EXPIRED', 'This invitation has expired or was cancelled. If you should still join, ask the organiser to invite you again.'],
      [423, 'OUTREACH_ORGANISER_SUSPENDED', 'This outreach group has been paused by Health ID. Contact Health ID support.'],
      [429, 'OUTREACH_INVITATION_RATE_LIMITED', MANY_JOINED],
      [403, 'TURNSTILE_INVALID', 'The security check didn’t work. Complete it again, then try again.'],
    ])('says what a refusal means (%i %s)', async (status, code, words) => {
      api.acceptInvitationWithLogin.mockRejectedValue(refusal(status, code))
      openLink()
      await join()
      expect((await screen.findByRole('alert')).textContent).toBe(words)
      expect(signInLink()).toBeNull()
      expect(staff.acceptOutreachInvitationSignedIn).not.toHaveBeenCalled()
    })

    it.each([
      ['OUTREACH_INVITATION_ALREADY_ACCEPTED', 'This invitation has already been accepted. Sign in to start helping. Sign in'],
      ['OUTREACH_INVITEE_ALREADY_MEMBER', 'You are already in this group. Sign in to start helping. Sign in'],
    ])('offers the ordinary sign-in to someone who is in the group already (%s), on either form', async (code, words) => {
      api.acceptInvitationWithLogin.mockRejectedValue(refusal(409, code))
      api.acceptInvitation.mockRejectedValue(refusal(409, code))
      openLink()
      await join()
      expect((await screen.findByRole('alert')).textContent).toBe(words)
      expect(signInLink()?.getAttribute('href')).toMatch(/\/provider\/sign-in$/)
      fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'another long passphrase' } })
      fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: 'another long passphrase' } })
      await press('Join the group')
      expect(screen.getByRole('alert').textContent).toBe(words)
      expect(signInLink()).toBeTruthy()
    })

    it.each([
      ['a fault', new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }), 'Health ID isn’t available right now. Please try again in a few minutes.'],
      ['a lost answer', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), 'We couldn’t reach Health ID. Check your connection and try again.'],
    ])('after %s says nothing about the invitation, and a second try that finds it accepted offers the sign-in', async (_what, lost, words) => {
      api.acceptInvitationWithLogin.mockRejectedValueOnce(lost).mockRejectedValueOnce(refusal(409, 'OUTREACH_INVITATION_ALREADY_ACCEPTED'))
      openLink()
      await join()
      expect((await screen.findByRole('alert')).textContent).toBe(words)
      await press('Join with my login')
      expect(screen.getByRole('alert').textContent).toContain('This invitation has already been accepted.')
      expect(signInLink()).toBeTruthy()
    })

    it('signed in on this browser already, accepts as that login', async () => {
      api.acceptInvitationWithLogin.mockRejectedValue(refusal(409, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT'))
      staff.acceptOutreachInvitationSignedIn.mockResolvedValue(ACCEPTED)
      openLink()
      await join()
      expect(staff.acceptOutreachInvitationSignedIn).toHaveBeenCalledExactlyOnceWith({ invitationId: INVITATION, token: TOKEN })
      expect(staff.selectFacility).toHaveBeenCalledExactlyOnceWith('group-1')
      expect(await joined()).toBeTruthy()
    })

    it('with an ended session still in the browser (a helper who was removed), asks for one more press, and that one joins', async () => {
      api.acceptInvitationWithLogin.mockRejectedValueOnce(refusal(409, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT')).mockResolvedValueOnce(ACCEPTED)
      staff.acceptOutreachInvitationSignedIn.mockRejectedValue(refusal(401, 'AUTHENTICATION_REQUIRED'))
      openLink()
      await join()
      expect((await screen.findByRole('alert')).textContent)
        .toBe('Your earlier sign-in on this device had ended. Complete the security check, then press “Join with my login” again.')
      // What was typed is still there.
      await press('Join with my login')
      expect(api.acceptInvitationWithLogin).toHaveBeenLastCalledWith({ invitationId: INVITATION, token: TOKEN }, 'nurse@example.test', 'their own password', 'token-1')
      expect(await joined()).toBeTruthy()
    })

    describe('when that answer comes twice in a row', () => {
      const STUCK = 'Your earlier sign-in is still in the way on this device. Open the invitation link in another browser.'
      const kept: PendingRegistration = { localCommandId: 'c0000000-0000-4000-8000-000000000001', temporaryPatientId: 'tmp_1', accountId: 'helper-1',
        facilityId: 'group-1', savedAt: new Date().toISOString(), state: 'waiting', input: { campaignId: 'campaign-1', fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } }
      const store = memoryQueueStore()
      beforeEach(async () => {
        api.acceptInvitationWithLogin.mockRejectedValue(refusal(409, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT'))
        staff.acceptOutreachInvitationSignedIn.mockRejectedValue(refusal(401, 'AUTHENTICATION_REQUIRED'))
        await store.remove(kept.localCommandId)
        setOutreachQueueStore(store)
        setOutreachChecksStore(memoryChecksStore())
      })
      afterEach(() => { setOutreachQueueStore(null); setOutreachChecksStore(null) })

      it('says what to do: another browser, or clear the site’s data when nothing is kept here', async () => {
        openLink()
        await join()
        expect(screen.getByRole('alert').textContent).toContain('had ended. Complete the security check')
        await join()
        expect(screen.getByRole('alert').textContent).toBe(`${STUCK} Or, only if nothing is waiting to be sent on this device, clear this site’s data in your `
          + 'browser settings and open the link again.')
      })

      it.each(['waiting', 'refused'] as const)('never says to clear the data while anyone’s work is kept here (%s)', async state => {
        await store.put({ ...kept, state })
        openLink()
        await join()
        await join()
        expect(screen.getByRole('alert').textContent).toBe(`${STUCK} Don’t clear this site’s data: work saved here may still be waiting to be sent.`)
      })

      it('nor when what is kept here can’t be read', async () => {
        setOutreachQueueStore({ ...store, list: () => Promise.reject(new Error('x')) })
        openLink()
        await join()
        await join()
        expect(screen.getByRole('alert').textContent).toContain('Don’t clear this site’s data')
      })

      it.each([['is here but won’t open', ['hid-outreach-offline-checks'], 'Don’t clear this site’s data'], ['was never made here', ['other'], 'only if nothing is waiting']])(
        'when the phone’s store %s', async (_what, names, words) => {
          setOutreachChecksStore(null)
          vi.stubGlobal('indexedDB', { open: () => { throw new Error('x') }, databases: () => Promise.resolve(names.map(name => ({ name, version: 1 }))) })
          openLink()
          await join()
          await join()
          expect(screen.getByRole('alert').textContent).toContain(words)
        })

      it('says the first words again after another answer in between', async () => {
        openLink()
        await join()
        api.acceptInvitationWithLogin.mockRejectedValueOnce(refusal(401, 'AUTHENTICATION_REQUIRED'))
        await join()
        await join()
        expect(screen.getByRole('alert').textContent).toContain('had ended. Complete the security check')
      })
    })

    it('signed in as somebody else, signs out on the page and joins, with the invitation and what was typed kept', async () => {
      api.acceptInvitationWithLogin.mockRejectedValueOnce(refusal(409, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT')).mockResolvedValueOnce(ACCEPTED)
      staff.acceptOutreachInvitationSignedIn.mockRejectedValue(refusal(403, 'OUTREACH_INVITATION_WRONG_ACCOUNT'))
      openLink()
      await join()
      expect((await screen.findByRole('alert')).textContent)
        .toBe('You are signed in to Health ID with a different login. Sign out first, then press “Join with my login” again.')
      staff.logout.mockRejectedValueOnce(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })).mockResolvedValueOnce(undefined)
      await press('Sign out')
      expect(screen.getByRole('alert').textContent)
        .toBe('We couldn’t sign you out. Check your connection and try again, or open the invitation link in another browser.')
      await press('Sign out')
      expect(staff.logout).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull()
      expect(document.activeElement?.textContent).toBe('You are signed out. Complete the security check, then press “Join with my login” again.')
      await press('Join with my login')
      expect(api.acceptInvitationWithLogin).toHaveBeenLastCalledWith({ invitationId: INVITATION, token: TOKEN }, 'nurse@example.test', 'their own password', 'token-1')
      expect(await joined()).toBeTruthy()
    })

    describe('with something typed in this tab and not saved', () => {
      const ask = vi.fn<(text?: string) => boolean>()
      const DRAFT = { fields: { fullName: 'Kemi Balogun' }, language: 'en', chosenMethod: 'verbal' }
      const HEALTH = 'hid-outreach:health-checks:helper-2:group-1:c-1'
      beforeEach(() => {
        ask.mockReset()
        vi.stubGlobal('confirm', ask)
        api.acceptInvitationWithLogin.mockRejectedValueOnce(refusal(409, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT'))
        staff.acceptOutreachInvitationSignedIn.mockRejectedValue(refusal(403, 'OUTREACH_INVITATION_WRONG_ACCOUNT'))
        staff.logout.mockResolvedValue(undefined)
      })
      afterEach(() => { forgetOutreachTab() })
      it.each([
        ['a registration', true, false, 'You were typing a registration that isn’t saved. It will be deleted when you sign out. Sign out anyway?'],
        ['health checks', false, true, 'You have health checks that aren’t saved. They will be deleted when you sign out. Sign out anyway?'],
        ['both', true, true, 'You were typing a registration that isn’t saved. It will be deleted when you sign out. You have health checks that aren’t saved. They will be deleted when you sign out. Sign out anyway?'],
      ])('asks before Sign out deletes %s, whoever typed it, and keeps it all unless they agree', async (_what, typing, checks, words) => {
        if (typing) keepNewRegistration('helper-1', 'group-1', DRAFT)
        if (checks) sessionStorage.setItem(HEALTH, JSON.stringify({ changes: { pulseBpm: '80' } }))
        openLink()
        await join()
        ask.mockReturnValueOnce(false)
        await press('Sign out')
        expect(ask).toHaveBeenCalledExactlyOnceWith(words)
        expect(staff.logout).not.toHaveBeenCalled()
        expect(keptNewRegistration('helper-1', 'group-1') !== null).toBe(typing)
        expect(sessionStorage.getItem(HEALTH) !== null).toBe(checks)
        ask.mockReturnValueOnce(true)
        await press('Sign out')
        expect(staff.logout).toHaveBeenCalledOnce()
        expect(keptNewRegistration('helper-1', 'group-1')).toBeNull()
        expect(sessionStorage.getItem(HEALTH)).toBeNull()
      })
      it('asks nothing with nothing typed', async () => {
        openLink()
        await join()
        await press('Sign out')
        expect(ask).not.toHaveBeenCalled()
        expect(staff.logout).toHaveBeenCalledOnce()
      })
    })

    it('signing out there leaves no earlier sign-out made with no signal, and keeps the work waiting on the phone', async () => {
      vi.stubGlobal('location', { ...window.location, hostname: 'outreach.healthidentitydirectory.com', hash: `#${INVITATION}.${TOKEN}`, pathname: '/provider/outreach-invitation', search: '' })
      const store = memoryQueueStore()
      setOutreachQueueStore(store)
      await store.put({ localCommandId: 'c-1', temporaryPatientId: 'tmp_1', accountId: 'a-1', facilityId: 'group-1', savedAt: new Date().toISOString(), state: 'waiting',
        input: { campaignId: 'campaign-1', fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } })
      rememberOfflineSignOut('a-1')
      api.acceptInvitationWithLogin.mockRejectedValue(refusal(409, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT'))
      staff.acceptOutreachInvitationSignedIn.mockRejectedValue(refusal(403, 'OUTREACH_INVITATION_WRONG_ACCOUNT'))
      staff.logout.mockResolvedValue(undefined)
      open('/provider/outreach-invitation')
      await join()
      expect(offlineSignOutPending()).toBe('a-1')
      await press('Sign out')
      expect(offlineSignOutPending()).toBeNull()
      expect(await store.list()).toHaveLength(1)
      setOutreachQueueStore(null)
    })

    it.each(['NOT_FOUND', 'API_ROUTE_NOT_FOUND'])('before Health ID has the route (404 %s), joins with the session in the browser, or says to sign in first', async code => {
      api.acceptInvitationWithLogin.mockRejectedValue(refusal(404, code))
      staff.acceptOutreachInvitationSignedIn.mockRejectedValueOnce(refusal(401, 'AUTHENTICATION_REQUIRED')).mockResolvedValueOnce(ACCEPTED)
      openLink()
      await join()
      expect((await screen.findByRole('alert')).textContent)
        .toBe('You can’t join with your login in one step yet. Sign in first. Then open the invitation link again and press “Join with my login”. If you can’t sign in to Outreach yet, open this link again later. Sign in')
      expect(signInLink()).toBeTruthy()
      await press('Join with my login')
      expect(await joined()).toBeTruthy()
    })
  })

  it.each(['OUTREACH_INVITATION_PATIENT_LOGIN', 'OUTREACH_PATIENT_LOGIN'])('tells a patient’s login (%s) to ask for an invitation to another email', async code => {
    api.acceptInvitation.mockRejectedValue(new HidApiError(409, 'x', { code }))
    openLink()
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'another long passphrase' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: 'another long passphrase' } })
    await press('Join the group')
    expect((await screen.findByRole('alert')).textContent)
      .toBe('This email is a patient’s Health ID login. It can’t help an outreach group yet. Ask the organiser to invite a different email.')
  })

  it.each([
    ['OUTREACH_INVITATION_SIGN_IN_REQUIRED', 'This email already has a Health ID login. Use the form for people who already have a login on this page.'],
    ['OUTREACH_INVITATION_REQUIRES_SIGN_OUT', 'You are signed in to Health ID. Use the form for people who already have a login on this page, or sign out first.'],
  ])('sends someone with a login (%s) to the form for it on this page', async (code, words) => {
    api.acceptInvitation.mockRejectedValue(new HidApiError(409, 'x', { code }))
    openLink()
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'another long passphrase' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: 'another long passphrase' } })
    await press('Join the group')
    expect((await screen.findByRole('alert')).textContent).toBe(words)
    expect(screen.getByRole('heading', { level: 2, name: 'Already have a Health ID login?' })).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: 'Sign out' })).toHaveLength(code === 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT' ? 1 : 0)
  })

  it('new to Health ID on a phone someone is signed in on: signs out on the page and joins, with what was typed kept', async () => {
    api.acceptInvitation.mockRejectedValueOnce(refusal(409, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT')).mockResolvedValueOnce(ACCEPTED)
    staff.logout.mockResolvedValue(undefined)
    openLink()
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'another long passphrase' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: 'another long passphrase' } })
    await press('Join the group')
    await press('Sign out')
    expect(document.activeElement?.textContent).toBe('You are signed out. Complete the security check, then press “Join the group” again.')
    await press('Join the group')
    expect(api.acceptInvitation).toHaveBeenLastCalledWith({ invitationId: INVITATION, token: TOKEN }, 'another long passphrase', expect.any(String))
    expect(await joined()).toBeTruthy()
  })

  it('says on either form that many people joined from this network (429), and what to do', async () => {
    api.acceptInvitation.mockRejectedValue(refusal(429, 'OUTREACH_INVITATION_RATE_LIMITED'))
    openLink()
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'another long passphrase' } })
    fireEvent.change(screen.getByLabelText(/Type the password again/), { target: { value: 'another long passphrase' } })
    await press('Join the group')
    expect((await screen.findByRole('alert')).textContent).toBe(MANY_JOINED)
  })
})

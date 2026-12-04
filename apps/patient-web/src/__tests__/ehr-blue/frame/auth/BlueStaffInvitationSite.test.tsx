import { useEffect, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BlueStaffInvitation } from '../../../../ehr-blue/frame/auth/BlueStaffInvitation'
import { StaffInvitation } from '../../../../staff/routes/StaffInvitation'

/**
 * Ola's ask (a): a cashier or a billing officer works at a hospital, a laboratory or a pharmacy, so their invitation
 * sends them to sign in on the staff site it was opened on (ehr, lab or pharmacy), not always the EHR site. Every other
 * role keeps its own site, and an invitation opened anywhere that is no staff site falls back to the role's site. Both
 * invitation pages (today's and the redesign's) do the same. Every person and facility here is fictional.
 */
const invitations = vi.hoisted(() => ({ open: vi.fn(), accept: vi.fn() }))
const session = vi.hoisted(() => ({ logout: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffInvitationApi: invitations, staffApi: session }))
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null, name: 'local' }) }))
vi.mock('../../../../env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null, name: 'local' }) }))
// The shared widget answers by itself only on localhost; on a product host this stand-in answers at once.
vi.mock('../../../../Turnstile', () => ({
  Turnstile: ({ onTokenChange, resetKey }: { onTokenChange: (token: string | null) => void; resetKey?: number }) => {
    useEffect(() => { onTokenChange(`turnstile-token-${resetKey ?? 0}`) }, [onTokenChange, resetKey])
    return null
  },
}))

const INVITATION = '3f1d2c4b-0000-4000-8000-000000000007'
const TOKEN = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210-_ZyXwV'
const LINK = `#${INVITATION}.${TOKEN}`

const PAGES: readonly (readonly [string, () => ReactElement])[] = [
  ['the redesign’s page', () => <BlueStaffInvitation />],
  ['today’s page', () => <StaffInvitation />],
]

function invitation(roleCode: string, accountCase: string) {
  return { invitationId: INVITATION, facilityName: 'Demo Facility', roleCode, inviterName: 'Demo Admin', inviteeName: 'Demo Person',
    email: 'demo.person@example.test', expiresAt: null, accountCase, linkRequired: false }
}

function openOn(hostname: string, page: () => ReactElement) {
  window.history.replaceState(null, '', `/provider/invitation${LINK}`)
  vi.stubGlobal('location', { ...window.location, hostname, pathname: '/provider/invitation', search: '', hash: LINK, replace: vi.fn() })
  render(<MemoryRouter initialEntries={[`/provider/invitation${LINK}`]}><Routes>
    <Route path="/provider/invitation" element={page()} />
  </Routes></MemoryRouter>)
}

async function selectContinue() {
  const button = await screen.findByRole('button', { name: 'Continue' }) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))
  fireEvent.click(button)
}

/** Opens the invitation for a new account, sets the password and returns the "You've joined" section. */
async function joinOn(hostname: string, page: () => ReactElement, roleCode: string): Promise<HTMLElement> {
  invitations.open.mockResolvedValue(invitation(roleCode, 'new'))
  invitations.accept.mockResolvedValue({ accepted: true, facilityName: 'Demo Facility', roleCode })
  openOn(hostname, page)
  await selectContinue()
  await screen.findByRole('heading', { name: 'Choose a password' })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-fictional-passphrase' } })
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'a-fictional-passphrase' } })
  fireEvent.click(screen.getByRole('button', { name: 'Join Demo Facility' }))
  const done = await screen.findByRole('heading', { name: 'You’ve joined Demo Facility' })
  return done.closest('section') as HTMLElement
}

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

describe.each(PAGES)('%s, the site an accepted invitation signs in on', (_, page) => {
  it.each([
    ['cashier', 'lab.healthidentitydirectory.com'],
    ['cashier', 'pharmacy.healthidentitydirectory.com'],
    ['cashier', 'ehr.healthidentitydirectory.com'],
    ['billing_officer', 'lab.staging.healthidentitydirectory.com'],
    ['billing_officer', 'pharmacy.staging.healthidentitydirectory.com'],
  ])('a %s who joins on %s signs in on that same site', async (role, hostname) => {
    const done = await joinOn(hostname, page, role)
    expect(done.textContent).toContain(`You can now sign in at ${hostname} with demo.person@example.test and your new password.`)
    expect(within(done).getByRole('link', { name: 'Go to staff sign-in' }).getAttribute('href')).toBe(`https://${hostname}/provider/sign-in`)
  })

  it('a laboratory scientist invited on the EHR site still signs in on the lab site', async () => {
    const done = await joinOn('ehr.healthidentitydirectory.com', page, 'lab')
    expect(done.textContent).toContain('You can now sign in at lab.healthidentitydirectory.com with')
    expect(within(done).getByRole('link', { name: 'Go to staff sign-in' }).getAttribute('href'))
      .toBe('https://lab.healthidentitydirectory.com/provider/sign-in')
  })

  it('a pharmacist invited on the lab site still signs in on the pharmacy site', async () => {
    const done = await joinOn('lab.staging.healthidentitydirectory.com', page, 'pharmacist')
    expect(within(done).getByRole('link', { name: 'Go to staff sign-in' }).getAttribute('href'))
      .toBe('https://pharmacy.staging.healthidentitydirectory.com/provider/sign-in')
  })

  it('a cashier invitation opened on the patient portal falls back to the EHR site', async () => {
    const done = await joinOn('staging.healthidentitydirectory.com', page, 'cashier')
    expect(done.textContent).toContain('You can now sign in at ehr.staging.healthidentitydirectory.com with')
    expect(within(done).getByRole('link', { name: 'Go to staff sign-in' }).getAttribute('href'))
      .toBe('https://ehr.staging.healthidentitydirectory.com/provider/sign-in')
  })

  it('existing staff invited as cashier on the pharmacy site sign in there to accept', async () => {
    invitations.open.mockResolvedValue(invitation('cashier', 'existing_staff'))
    openOn('pharmacy.healthidentitydirectory.com', page)
    await selectContinue()
    expect(await screen.findByRole('heading', { name: 'Sign in to accept' })).toBeTruthy()
    expect(screen.getByText(/You already have a Health ID staff account\./).textContent)
      .toContain('Sign in at pharmacy.healthidentitydirectory.com to accept.')
    expect(screen.getByRole('link', { name: 'Sign in to accept' }).getAttribute('href'))
      .toBe(`https://pharmacy.healthidentitydirectory.com/provider/staff/join${LINK}`)
  })

  it('a billing officer who already works at the facility goes to the lab site’s sign-in', async () => {
    invitations.open.mockResolvedValue(invitation('billing_officer', 'already_member'))
    openOn('lab.healthidentitydirectory.com', page)
    await selectContinue()
    expect(await screen.findByRole('heading', { name: 'You already work there' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Go to staff sign-in' }).getAttribute('href'))
      .toBe('https://lab.healthidentitydirectory.com/provider/sign-in')
  })
})

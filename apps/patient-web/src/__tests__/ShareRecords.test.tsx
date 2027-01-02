import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import type { AccessHistory, PatientNotification } from '../api'
import { inviteEmailProblem, type ShareInvitation, type ShareProvider } from '../shareRecords'
import { ShareRecords } from '../routes/ShareRecords'
import { AccessPage } from '../routes/Portal'
import { NOTIFICATION_SUBJECTS, notificationTitle } from '../routes/notificationTitles'
import { forgetShareServed, shareServed } from '../shareServed'
import { SHARE_COVERS_PAPER, SHARE_READS_PAPER } from '../paperRecordsWording'
import { json, press, problem, renderPortal, shownText, type Handler } from './portalHarness'

vi.mock('../backendContract', () => ({ usesNovuBackend: () => true }))
beforeEach(() => { forgetShareServed() })

/**
 * Share my records (hid-1.0 parity B4, hid-system 0095; contract b45-contract.md §2.1, §2.3, §2.7): the search, level,
 * duration and confirm steps with focus on each step's heading, the invite form, the invitations card on Access and
 * consent with Cancel, Confirm and Decline, the share's level and duration in Access history, and the new inbox titles.
 * Today's backend answers 404 to every one of these routes: the page opens Access and consent and nothing is shown.
 */
const INVITATIONS = '/identity/me/share-invitations'
const LIMITS = { maxOpen: 20, maxNewPerDay: 5, remainingToday: 4 }
const providers: ShareProvider[] = [
  { membershipId: '11111111-1111-4111-8111-111111111111', clinicianName: 'Dr Ada Obi', role: 'doctor', facilityName: 'Lagos General',
    organizationName: 'Lagos State Health', newOnHealthId: false },
  { membershipId: '22222222-2222-4222-8222-222222222222', clinicianName: 'Nurse Bisi Ade', role: 'nurse', facilityName: 'Yaba Clinic',
    organizationName: 'Yaba Care', newOnHealthId: true },
]
const invitation = (overrides: Partial<ShareInvitation> = {}): ShareInvitation => ({
  invitationId: 'inv-1', reference: 'ABCD2345', inviteeEmail: 'dr.new@example.com', inviteeName: 'Dr New', level: 'view_only',
  duration: '7d', status: 'pending', createdAt: '2026-10-27T09:00:00Z', expiresAt: '2026-11-26T09:00:00Z', acceptedAt: null,
  deliveryOutcome: 'sent', offer: null, consentGrantId: null, ...overrides,
})
const shared = (overrides: Record<string, unknown> = {}) => ({
  consentGrantId: 'grant-9', membershipId: providers[0]!.membershipId, scope: 'write_records', level: 'clinical_collaboration',
  duration: 'until_revoked', startsAt: '2026-10-28T10:00:00Z', expiresAt: '2027-10-28T10:00:00Z', clinicianName: 'Dr Ada Obi',
  facilityName: 'Lagos General', replacedConsentGrantId: null, replayed: false, emailsClinician: true, ...overrides,
})

/** /access/share against `handler`, with Access and consent as a plain page to land on. */
function sharePage(handler: Handler, served = true) {
  return renderPortal(<Routes>
    <Route path="/access/share" element={<ShareRecords />} />
    <Route path="/access" element={<p>Access and consent page</p>} />
  </Routes>, (path, method, body) => {
    if (path === INVITATIONS && method === 'GET') return json({ items: [], limits: LIMITS })
    return handler(path, method, body)
  }, {}, { parityB4: served, at: '/access/share' })
}

const focused = () => document.activeElement
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('the share flow', () => {
  it('opens Access and consent, with no error, where the backend does not serve sharing (404)', async () => {
    const { sent } = sharePage(() => problem(404, 'NOT_FOUND', 'Cannot GET'), false)
    expect(await screen.findByText('Access and consent page')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sent).toEqual([])
    expect(shareServed()).toBe(false)
  })

  it('searches, chooses who, what and how long, checks and shares, moving focus to each step\'s heading', async () => {
    const { sent, headers } = sharePage((path, method) => {
      if (path === '/identity/me/share-providers/search') return json({ items: providers })
      if (path === '/identity/me/shares' && method === 'POST') return json(shared(), 201)
      return problem(404, 'NOT_FOUND', path)
    })
    expect(await screen.findByRole('heading', { name: 'Who do you want to share with?' })).toBeTruthy()
    type('Name of the clinician or facility', '  lagos ')
    await press(screen.getByRole('button', { name: 'Search' }))
    const note = await screen.findByText('2 found for “lagos”. Choose who to share with.')
    expect(focused()).toBe(note)
    expect(sent.find(item => item.path === '/identity/me/share-providers/search')?.body).toEqual({ query: 'lagos' })
    // Only the name, role, facility, organisation and the "new" flag are shown.
    const choices = within(screen.getByRole('group', { name: 'Who to share with' })).getAllByRole('radio')
    expect(choices).toHaveLength(2)
    expect(screen.getByText('Nurse · Yaba Clinic · Yaba Care')).toBeTruthy()
    expect(screen.getByText('New on Health ID')).toBeTruthy()

    fireEvent.click(screen.getByLabelText(/Dr Ada Obi/))
    await press(screen.getByRole('button', { name: 'Continue' }))
    // What they can do and for how long are one step: two choices about the same grant.
    const access = screen.getByRole('heading', { name: 'What can they see, and for how long?' })
    expect(focused()).toBe(access)
    expect(access.nextElementSibling?.textContent).toBe('Sharing with Dr Ada Obi at Lagos General. You can end it sooner at any time.')
    fireEvent.click(screen.getByLabelText(/Clinical Collaboration/))
    expect(screen.getByText(/send your test requests or prescriptions to another facility/)).toBeTruthy()
    expect(within(screen.getByRole('group', { name: 'How long' })).getAllByRole('radio').map(radio => radio.closest('label')?.textContent))
      .toEqual(['24 hours', '7 days', '30 days', 'Until I end it'])
    fireEvent.click(screen.getByLabelText('Until I end it'))
    expect(screen.getByText('Up to 1 year at most, never forever.')).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Continue' }))
    expect(focused()).toBe(screen.getByRole('heading', { name: 'Check and share' }))
    expect(screen.getByText('Dr Ada Obi, Doctor')).toBeTruthy()
    expect(screen.getByText('They can also send your test requests or prescriptions to another facility.')).toBeTruthy()

    // The email isn't promised (Lane D's words): it names no patient and holds no card or health details, so no picture of a
    // card goes with it.
    const email = screen.getByText(/^We also email them/), allergy = screen.getByText('If you have an allergy, tell them yourself too.')
    expect(shownText(email)).toBe('We also email them if we can. It’s best to tell them yourself too. The email doesn’t show your name, '
      + 'your card or any health details. They sign in to Health ID to see your record.')
    expect(screen.queryByText(/We’ll email/)).toBeNull()
    // Both above the summary, under a line that says who "them" is: after it, on a phone, they lay under the buttons that stay in place.
    const confirm = screen.getByRole('heading', { name: 'Check and share' })
    expect(confirm.nextElementSibling?.textContent).toBe('Sharing with Dr Ada Obi at Lagos General.')
    const order = [confirm, email, allergy, screen.getByText('Dr Ada Obi, Doctor'), screen.getByText('What they can do'), screen.getByText('How long')]
    for (const [at, line] of order.slice(1).entries()) expect(order[at]!.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText(/See the email/)).toBeNull()
    expect(sent.filter(item => item.path.startsWith('/ehr/'))).toEqual([])

    await press(screen.getByRole('button', { name: 'Share my records' }))
    const done = await screen.findByRole('heading', { name: 'Your records are shared' })
    expect(focused()).toBe(done)
    expect(done.parentElement?.nextElementSibling?.textContent?.replace(/\s+/g, ' '))
      .toBe('We’re emailing Dr Ada Obi at Lagos General that a patient shared their record. They sign in to Health ID to see it. '
        + 'They can open your records until you end it, up to 1 year.')
    expect(screen.getByText('If you have an allergy, tell them yourself too.')).toBeTruthy()
    expect(screen.queryByText(/your card|let them know/i)).toBeNull()
    const post = sent.find(item => item.path === '/identity/me/shares')
    expect(post?.body).toEqual({ membershipId: providers[0]!.membershipId, level: 'clinical_collaboration', duration: 'until_revoked' })
    expect(headers.find(item => item.path === '/identity/me/shares')?.headers.get('Idempotency-Key')).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/)
    expect(screen.getByRole('link', { name: 'See who has access' }).getAttribute('href')).toBe('/access?tab=granted')
    // No preview of a provider page that no link opens yet (HCS-03: the card link is off, CARD_LINK_OPENS).
    expect(screen.queryByRole('link', { name: /Preview what they see/ })).toBeNull()
  })

  // Measured at 390x844, 390x664, 360x640 and 320px with the text at 200%, in Chromium and WebKit: what had the focus lay
  // under the buttons held at the foot of the screen. jsdom lays nothing out.
  it('brings the whole of what has the keyboard out from under the buttons held at the foot of a phone', async () => {
    const brought: unknown[] = []
    const before = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element, how) { brought.push([this, how]) }
    try {
      sharePage(path => path === '/identity/me/share-providers/search' ? json({ items: providers }) : problem(404, 'NOT_FOUND', path))
      await screen.findByRole('heading', { name: 'Who do you want to share with?' })
      type('Name of the clinician or facility', 'lagos')
      await press(screen.getByRole('button', { name: 'Search' }))
      const radio = await screen.findByLabelText(/Dr Ada Obi/)
      brought.length = 0
      radio.focus()
      // The radio itself is out of sight: its whole tile comes into view.
      await waitFor(() => expect(brought).toContainEqual([radio.closest('label'), { block: 'nearest' }]))
      const bar = screen.getByRole('button', { name: 'Continue' }).closest('[data-form-actions]')!
      // The page keeps room for them (index.css), and with enlarged text they aren't held at all.
      expect(bar.hasAttribute('data-held-over-menu')).toBe(true)
      expect(bar.className.split(' ')).toContain('[@media(min-height:32em)]:@min-[17rem]:max-sm:sticky')
      expect(bar.className.split(' ')).not.toContain('max-sm:sticky')
    } finally { Element.prototype.scrollIntoView = before }
  })

  // Health ID says whether an email goes out: not where the provider's address isn't verified, and a repeated request sends
  // none itself (null). An identity-api from before it says nothing.
  it.each([
    ['no email goes out', { emailsClinician: false }, true],
    ['the request was a repeat', { emailsClinician: null, replayed: true }, false],
    ['the answer doesn’t say', { emailsClinician: undefined }, false],
    ['the provider’s name is missing too', { emailsClinician: false, clinicianName: null }, true],
  ])('doesn’t say that an email is on its way when %s', async (_when, answer, none) => {
    sharePage((path, method) => {
      if (path === '/identity/me/share-providers/search') return json({ items: providers })
      if (path === '/identity/me/shares' && method === 'POST') return json(shared(answer), 201)
      return problem(404, 'NOT_FOUND', path)
    })
    await screen.findByLabelText('Name of the clinician or facility')
    type('Name of the clinician or facility', 'ada')
    await press(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByLabelText(/Dr Ada Obi/))
    await press(screen.getByRole('button', { name: 'Continue' }))
    await press(screen.getByRole('button', { name: 'Continue' }))
    await press(screen.getByRole('button', { name: 'Share my records' }))
    const done = await screen.findByRole('heading', { name: 'Your records are shared' })
    const who = 'clinicianName' in answer ? 'A provider' : 'Dr Ada Obi'
    expect(done.parentElement?.nextElementSibling?.textContent?.replace(/\s+/g, ' '))
      .toBe(`${who} at Lagos General signs in to Health ID to see your record. ${none ? '' : 'Let them know that you shared it. '}`
        + 'They can open your records until you end it, up to 1 year.')
    expect(screen.queryByText(/We’re emailing/)).toBeNull()
    expect(screen.queryByText('We couldn’t email them, so let them know yourself.') !== null).toBe(none)
    expect(screen.getByText('If you have an allergy, tell them yourself too.')).toBeTruthy()
  })

  it('asks for a recent sign-in in its own words, moves focus to the error, and sends the same key again', async () => {
    let attempt = 0
    const { headers } = sharePage((path, method) => {
      if (path === '/identity/me/share-providers/search') return json({ items: providers })
      if (path !== '/identity/me/shares' || method !== 'POST') return problem(404, 'NOT_FOUND', path)
      attempt += 1
      return attempt === 1 ? problem(403, 'PATIENT_RECENT_AUTH_REQUIRED', 'Sign in again.') : json(shared({ level: 'view_only', duration: '24h' }), 201)
    })
    await screen.findByLabelText('Name of the clinician or facility')
    type('Name of the clinician or facility', 'ada')
    await press(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByLabelText(/Dr Ada Obi/))
    await press(screen.getByRole('button', { name: 'Continue' }))
    await press(screen.getByRole('button', { name: 'Continue' }))
    await press(screen.getByRole('button', { name: 'Share my records' }))
    const alert = await screen.findByRole('alert')
    expect(shownText(alert)).toBe('For your security, sign out, sign in again, and share within 10 minutes.')
    // Focus is on the error's place under the step, which holds the alert.
    expect(focused()?.contains(alert)).toBe(true)
    await press(screen.getByRole('button', { name: 'Share my records' }))
    expect(await screen.findByRole('heading', { name: 'Your records are shared' })).toBeTruthy()
    expect(screen.getByText(/They can open your\s+records until/)).toBeTruthy()
    const keys = headers.filter(item => item.path === '/identity/me/shares').map(item => item.headers.get('Idempotency-Key'))
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })

  it('refuses a search of fewer than 3 characters on the page, with focus on the field', async () => {
    const { sent } = sharePage(() => json({ items: [] }))
    await screen.findByLabelText('Name of the clinician or facility')
    type('Name of the clinician or facility', 'ab')
    await press(screen.getByRole('button', { name: 'Search' }))
    const field = screen.getByLabelText('Name of the clinician or facility')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('Enter at least 3 characters of a name or facility.')).toBeTruthy()
    expect(focused()).toBe(field)
    expect(sent.some(item => item.path.startsWith('/identity/me/share-providers'))).toBe(false)
  })

  // Each step's root is keyed by the step: a Back button kept from the step before would hold focus.
  it('moves focus to the step\'s heading on Back, from the access step to who and from the check to the access step', async () => {
    sharePage((path) => path === '/identity/me/share-providers/search' ? json({ items: providers }) : problem(404, 'NOT_FOUND', path))
    await screen.findByLabelText('Name of the clinician or facility')
    type('Name of the clinician or facility', 'ada')
    await press(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByLabelText(/Dr Ada Obi/))
    await press(screen.getByRole('button', { name: 'Continue' }))
    expect(focused()).toBe(screen.getByRole('heading', { name: 'What can they see, and for how long?' }))
    await press(screen.getByRole('button', { name: 'Back' }))
    expect(focused()).toBe(screen.getByRole('heading', { name: 'Who do you want to share with?' }))
    await press(screen.getByRole('button', { name: 'Continue' }))
    await press(screen.getByRole('button', { name: 'Continue' }))
    expect(focused()).toBe(screen.getByRole('heading', { name: 'Check and share' }))
    await press(screen.getByRole('button', { name: 'Back' }))
    expect(focused()).toBe(screen.getByRole('heading', { name: 'What can they see, and for how long?' }))
  })

  // Sent with Enter in the field, focus stays there and its description is not read again: the problem is an alert.
  it('announces a search of fewer than 3 characters sent with Enter in the field, as a new alert each time', async () => {
    const { sent } = sharePage(() => json({ items: [] }))
    const field = await screen.findByLabelText('Name of the clinician or facility')
    type('Name of the clinician or facility', 'ab')
    field.focus()
    fireEvent.submit(field.closest('form')!)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe('Enter at least 3 characters of a name or facility.')
    expect(focused()).toBe(field)
    fireEvent.submit(field.closest('form')!)
    expect(screen.getByRole('alert')).not.toBe(alert)
    expect(sent.some(item => item.path.startsWith('/identity/me/share-providers'))).toBe(false)
    // From the Search button, focus moves to the field, whose description says it: no alert.
    await press(screen.getByRole('button', { name: 'Search' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(focused()).toBe(field)
  })

  it('says when no one matched, and offers the invitation by email', async () => {
    sharePage(() => json({ items: [] }))
    await screen.findByLabelText('Name of the clinician or facility')
    type('Name of the clinician or facility', 'nobody')
    await press(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByText('No one matched “nobody”. Check the spelling, or invite them by email.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    await press(screen.getByRole('button', { name: 'Can’t find them? Invite them by email' }))
    expect(focused()).toBe(screen.getByRole('heading', { name: 'Invite them by email' }))
  })
})

describe('paper records on the share screen (owner, 5 Nov 2026: shares count)', () => {
  /** The share flow up to Check and share, the profile answering with `dateOfBirth` (or failing, with null and `fails`). */
  async function toConfirm(dateOfBirth: string | null, fails = false, level: RegExp = /^Clinical Collaboration/) {
    const { sent } = sharePage(path => {
      if (path === '/identity/me') return fails ? problem(503, 'SERVICE_UNAVAILABLE', 'Down') : json({ hid: 'HID-ZDEMAAA2', fullName: 'Adaeze Okafor', dateOfBirth })
      if (path === '/identity/me/share-providers/search') return json({ items: providers })
      return problem(404, 'NOT_FOUND', path)
    })
    await screen.findByLabelText('Name of the clinician or facility')
    type('Name of the clinician or facility', 'ada')
    await press(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByLabelText(/Dr Ada Obi/))
    await press(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.click(screen.getByRole('radio', { name: level }))
    await press(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('heading', { name: 'Check and share' })
    // The profile has answered before the line is looked for.
    await waitFor(() => expect(sent.some(item => item.path === '/identity/me')).toBe(true))
    await act(async () => { await Promise.resolve() })
  }

  it('is the decided sentence, word for word', () => {
    expect(SHARE_COVERS_PAPER).toBe('Sharing also lets them add your old paper records to your Health ID while the share lasts.')
    expect(SHARE_READS_PAPER).toBe('Sharing also lets them use Health ID to read your old paper records while the share lasts. Only someone you let make changes can add them to your record.')
  })

  it('is said to an adult on Check and share, in the same form as Share my records', async () => {
    await toConfirm('1991-03-04')
    const line = await screen.findByText(SHARE_COVERS_PAPER)
    expect(line.closest('form')?.id).toBe('share-confirm')
    expect(screen.getByRole('button', { name: 'Share my records' }).getAttribute('form')).toBe('share-confirm')
  })

  it('says View Only and Clinical Review let them read paper records but not add them', async () => {
    await toConfirm('1991-03-04', false, /^View Only/)
    expect(document.getElementById('share-confirm')?.textContent).toContain('View Only')
    expect((await screen.findByText(SHARE_READS_PAPER)).closest('form')?.id).toBe('share-confirm')
    expect(screen.queryByText(SHARE_COVERS_PAPER)).toBeNull()
    cleanup()
    forgetShareServed()
    await toConfirm('1991-03-04', false, /^Clinical Review/)
    expect(document.getElementById('share-confirm')?.textContent).toContain('Clinical Review')
    expect(await screen.findByText(SHARE_READS_PAPER)).toBeTruthy()
    expect(screen.queryByText(SHARE_COVERS_PAPER)).toBeNull()
  })

  it('follows the level when it is changed from Check and share', async () => {
    await toConfirm('1991-03-04', false, /^View Only/)
    expect(screen.queryByText(SHARE_COVERS_PAPER)).toBeNull()
    await press(screen.getByRole('button', { name: /^Change\s*what they can do$/ }))
    fireEvent.click(screen.getByRole('radio', { name: /^Clinical Collaboration/ }))
    await press(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('heading', { name: 'Check and share' })
    expect(screen.getByText(SHARE_COVERS_PAPER)).toBeTruthy()
    await press(screen.getByRole('button', { name: /^Change\s*what they can do$/ }))
    fireEvent.click(screen.getByRole('radio', { name: /^View Only/ }))
    await press(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('heading', { name: 'Check and share' })
    expect(screen.getByText(SHARE_READS_PAPER)).toBeTruthy()
    expect(screen.queryByText(SHARE_COVERS_PAPER)).toBeNull()
  })

  it('is said on the invite form for each level, to an adult', async () => {
    const { sent } = sharePage(path => path === '/identity/me'
      ? json({ hid: 'HID-ZDEMAAA2', fullName: 'Adaeze Okafor', dateOfBirth: '1991-03-04' }) : problem(404, 'NOT_FOUND', path))
    await press(await screen.findByRole('button', { name: 'Can’t find them? Invite them by email' }))
    await waitFor(() => expect(sent.some(item => item.path === '/identity/me')).toBe(true))
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('radio', { name: /^Clinical Review/ }))
    expect(screen.getByText(SHARE_READS_PAPER).closest('form')?.id).toBe('share-invite')
    fireEvent.click(screen.getByRole('radio', { name: /^Clinical Collaboration/ }))
    expect(screen.getByText(SHARE_COVERS_PAPER).closest('form')?.id).toBe('share-invite')
  })

  it('is not said to someone under 18', async () => {
    await toConfirm(`${new Date().getUTCFullYear() - 10}-01-01`)
    expect(screen.queryByText(/paper records/)).toBeNull()
  })

  it('is not said while the age is unknown, nor when the profile could not be read', async () => {
    await toConfirm(null)
    expect(screen.queryByText(/paper records/)).toBeNull()
    cleanup()
    forgetShareServed()
    await toConfirm('1991-03-04', true)
    expect(screen.queryByText(/paper records/)).toBeNull()
  })
})

describe('inviting a provider by email', () => {
  it('checks the address, sends the invitation with a key, and says delivery was not confirmed when it was not', async () => {
    const { sent, headers } = sharePage((path, method) => path === INVITATIONS && method === 'POST'
      ? json({ invitationId: 'inv-9', reference: 'WXYZ2345', status: 'pending', expiresAt: '2026-11-27T10:00:00Z',
        deliveryOutcome: 'not_confirmed', replayed: false }, 201)
      : problem(404, 'NOT_FOUND', path))
    await press(await screen.findByRole('button', { name: 'Can’t find them? Invite them by email' }))
    expect(screen.getByText('Nothing is shared until they join Health ID, accept, and you confirm.')).toBeTruthy()
    const hint = screen.getByText('The person you invite sees it on Health ID. It isn’t put in the email.')
    expect(screen.getByLabelText('Their name (optional)').getAttribute('aria-describedby')!.split(' ')).toContain(hint.closest('[id]')!.id)
    type('Their email address', 'not-an-email')
    await press(screen.getByRole('button', { name: 'Send invitation' }))
    const email = screen.getByLabelText('Their email address')
    expect(email.getAttribute('aria-invalid')).toBe('true')
    expect(focused()).toBe(email)
    expect(sent.some(item => item.method === 'POST')).toBe(false)

    type('Their email address', ' dr.new@example.com ')
    type('Their name (optional)', 'Dr New')
    fireEvent.click(screen.getByLabelText(/Clinical Review/))
    fireEvent.click(screen.getByLabelText('30 days'))
    await press(screen.getByRole('button', { name: 'Send invitation' }))
    expect(focused()).toBe(await screen.findByRole('heading', { name: 'Invitation saved' }))
    expect(screen.getByText(/^We don’t know if our email to \S+ went out\. Tell them yourself: they join or sign in to Health ID with this email address and accept\. You then confirm before they can see anything\.$/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Invitation sent|We’ll email/)
    expect(sent.find(item => item.path === INVITATIONS && item.method === 'POST')?.body)
      .toEqual({ email: 'dr.new@example.com', name: 'Dr New', level: 'clinical_review', duration: '30d' })
    expect(headers.find(item => item.path === INVITATIONS && item.method === 'POST')?.headers.get('Idempotency-Key')).toBeTruthy()
  })

  it('announces a wrong address sent with Enter in the name field, where focus stays, as one alert', async () => {
    const { sent } = sharePage(() => problem(404, 'NOT_FOUND', 'Cannot GET'))
    await press(await screen.findByRole('button', { name: 'Can’t find them? Invite them by email' }))
    type('Their email address', 'bob')
    type('Their name (optional)', 'Bob 2')
    const name = screen.getByLabelText('Their name (optional)')
    name.focus()
    fireEvent.submit(name.closest('form')!)
    // Both are wrong; only the first, the email's, is the alert.
    expect(screen.getAllByRole('alert').map(item => item.textContent)).toEqual(['Enter a valid email address.'])
    expect(screen.getByText('Enter their name using letters, spaces, apostrophes, dots or hyphens.')).toBeTruthy()
    expect(focused()).toBe(name)
    type('Their email address', 'bob@example.com')
    fireEvent.submit(name.closest('form')!)
    expect(screen.getAllByRole('alert').map(item => item.textContent))
      .toEqual(['Enter their name using letters, spaces, apostrophes, dots or hyphens.'])
    expect(sent.some(item => item.method === 'POST')).toBe(false)
  })

  it('says a well-formed address Identity refuses as one this account may not invite, at the field, never as a format error', async () => {
    // QA inventory, class A: hid-system 0123 G4q answers 400 SHARE_INVITATION_EMAIL_INVALID for an address outside its rule.
    sharePage((path, method) => path === INVITATIONS && method === 'POST'
      ? problem(400, 'SHARE_INVITATION_EMAIL_INVALID', 'Enter a valid email address.')
      : problem(404, 'NOT_FOUND', path))
    await press(await screen.findByRole('button', { name: 'Can’t find them? Invite them by email' }))
    type('Their email address', 'dr.new@example.com')
    await press(screen.getByRole('button', { name: 'Send invitation' }))
    const email = screen.getByLabelText('Their email address')
    await waitFor(() => expect(email.getAttribute('aria-invalid')).toBe('true'))
    expect(screen.getByText('This email address can’t be sent a share invitation from this account. Use a different address.'))
      .toBeTruthy()
    expect(screen.queryByText(/Enter a valid email address/)).toBeNull()
  })

  it('refuses as a format error, before sending, what Identity refuses for its format at the edges', () => {
    expect(inviteEmailProblem('dr.new@example.com')).toBeNull()
    // A C1 control character (Identity's \p{Cc}), and 254 counted after lower-casing (İ becomes two characters).
    expect(inviteEmailProblem('dr.new\u0085@example.com')).toBe('Enter a valid email address.')
    const local = 'İ'.repeat(120)
    const atEdge = `${local}@${'a'.repeat(254 - local.length - 1 - 4)}.com`
    expect(atEdge.length).toBe(254)
    expect(inviteEmailProblem(atEdge)).toBe('Enter a valid email address.')
    expect(inviteEmailProblem(`${'a'.repeat(120)}@${'a'.repeat(254 - 120 - 1 - 4)}.com`)).toBeNull()
  })

  it('shows the backend\'s words for an invitation already open, with focus on them', async () => {
    sharePage((path, method) => path === INVITATIONS && method === 'POST'
      ? problem(409, 'SHARE_INVITATION_ALREADY_OPEN', 'You already invited this address. Cancel that invitation to send a new one.')
      : problem(404, 'NOT_FOUND', path))
    await press(await screen.findByRole('button', { name: 'Can’t find them? Invite them by email' }))
    type('Their email address', 'dr.new@example.com')
    await press(screen.getByRole('button', { name: 'Send invitation' }))
    const alert = await screen.findByRole('alert')
    expect(shownText(alert)).toBe('You already invited this address. Cancel that invitation to send a new one.')
    expect(focused()?.contains(alert)).toBe(true)
  })
})

/** Access & sharing against a gateway whose invitations list is `invitations`; history as given. On "Who has access". */
async function accessPage(invitations: Handler, history: AccessHistory = { items: [] }, served = true) {
  const view = renderPortal(<AccessPage />, (path, method, body) => {
    if (path.startsWith(INVITATIONS)) return invitations(path, method, body)
    if (path === '/identity/me/access-history') return json(history)
    return json([])
  }, {}, { parityB4: served })
  await press(within(screen.getByRole('navigation', { name: 'Access' })).getByRole('button', { name: /^Who has access/ }))
  return view
}
const card = async () => screen.findByRole('region', { name: 'Invitations to share' })

describe('Access and consent with sharing', () => {
  it('offers "Share my records" and lists invitations, with Cancel for a pending one', async () => {
    let list = [invitation(), invitation({ invitationId: 'inv-2', inviteeEmail: 'x@example.com', inviteeName: null, status: 'pending',
      deliveryOutcome: 'not_confirmed' }), invitation({ invitationId: 'inv-3', status: 'expired' })]
    const { sent } = await accessPage((path, method) => {
      if (method === 'POST' && path === `${INVITATIONS}/inv-1/cancel`) {
        list = list.map(item => item.invitationId === 'inv-1' ? { ...item, status: 'cancelled' } : item)
        return json({ invitationId: 'inv-1', status: 'cancelled', replayed: false })
      }
      return json({ items: list, limits: LIMITS })
    })
    const section = await card()
    // The page's action, and the next step in the empty list of who has access.
    for (const link of screen.getAllByRole('link', { name: 'Share records' })) expect(link.getAttribute('href')).toBe('/access/share')
    const rows = within(section).getAllByRole('listitem')
    expect(rows[0]!.textContent).toContain('Dr New (dr.new@example.com)')
    expect(rows[0]!.textContent).toContain('View Only · 7 days')
    expect(rows[0]!.textContent).toMatch(/Sent \d/)
    expect(rows[1]!.textContent).toMatch(/Invited \d.* · We don’t know if the email went out/)
    expect(rows[1]!.textContent).not.toMatch(/Sent/)
    expect(rows[2]!.textContent).toContain('Expired')
    expect(within(rows[2]!).queryByRole('button')).toBeNull()
    expect(within(section).getByText('You can send 4 more invitations today.')).toBeTruthy()
    expect(within(section).getByRole('link', { name: 'Invite' }).getAttribute('href')).toBe('/access/share?by=email')

    await press(within(rows[0]!).getByRole('button', { name: 'Cancel invitation to dr.new@example.com' }))
    expect(await within(section).findByText('Invitation cancelled.')).toBeTruthy()
    expect(focused()).toBe(screen.getByRole('heading', { name: 'Invitations to share' }))
    expect(sent.filter(item => item.method === 'POST').map(item => [item.path, item.body]))
      .toEqual([[`${INVITATIONS}/inv-1/cancel`, null]])
  })

  it('shows who accepted, and confirms (sharing the record) or declines', async () => {
    const offer = { clinicianName: 'Dr Chidi Eze', role: 'doctor' as const, facilityName: 'Ikeja Hospital', organizationName: 'Ikeja Health',
      newOnHealthId: true }
    let confirms = 0
    const { sent } = await accessPage((path, method) => {
      if (method === 'POST' && path.endsWith('/confirm')) {
        confirms += 1
        return confirms === 1 ? problem(403, 'PATIENT_RECENT_AUTH_REQUIRED', 'Sign in again.')
          : json({ ...shared({ clinicianName: 'Dr Chidi Eze', facilityName: 'Ikeja Hospital', level: 'view_only', duration: '7d',
            expiresAt: '2026-11-04T10:00:00Z' }), invitationId: 'inv-1', status: 'confirmed' }, 201)
      }
      return json({ items: [invitation({ status: 'accepted', acceptedAt: '2026-10-28T08:00:00Z', offer })], limits: LIMITS })
    })
    const section = await card()
    expect(section.textContent).toContain('Dr Chidi Eze, Doctor at Ikeja Hospital, Ikeja Health.')
    expect(within(section).getByText('New on Health ID')).toBeTruthy()
    expect(within(section).getByRole('button', { name: 'Decline the invitation to dr.new@example.com' })).toBeTruthy()
    await press(within(section).getByRole('button', { name: 'Confirm and share with Dr Chidi Eze' }))
    expect(shownText(await within(section).findByRole('alert'))).toBe('For your security, sign out, sign in again, and share within 10 minutes.')
    await press(within(section).getByRole('button', { name: 'Confirm and share with Dr Chidi Eze' }))
    expect(await within(section).findByText(/Dr Chidi Eze at Ikeja Hospital can see your records until/)).toBeTruthy()
    expect(sent.filter(item => item.method === 'POST').map(item => item.path)).toEqual([`${INVITATIONS}/inv-1/confirm`, `${INVITATIONS}/inv-1/confirm`])
  })

  it('tells an adult about paper records next to Confirm and share, for Clinical Collaboration only', async () => {
    const offer = { clinicianName: 'Dr Chidi Eze', role: 'doctor' as const, facilityName: 'Ikeja Hospital', organizationName: 'Ikeja Health',
      newOnHealthId: false }
    const accepted = (invitationId: string, level: ShareInvitation['level'], inviteeEmail: string) =>
      invitation({ invitationId, level, inviteeEmail, status: 'accepted', acceptedAt: '2026-10-28T08:00:00Z', offer: { ...offer, clinicianName: inviteeEmail } })
    const answer = (dateOfBirth: string | null) => async () => {
      cleanup()
      forgetShareServed()
      renderPortal(<AccessPage />, path => {
        if (path.startsWith(INVITATIONS)) return json({ items: [accepted('inv-1', 'view_only', 'a@example.com'),
          accepted('inv-2', 'clinical_review', 'b@example.com'), accepted('inv-3', 'clinical_collaboration', 'c@example.com')], limits: LIMITS })
        if (path === '/identity/me') return json({ hid: 'HID-ZDEMAAA2', fullName: 'Adaeze Okafor', dateOfBirth })
        if (path === '/identity/me/access-history') return json({ items: [] })
        return json([])
      }, {}, { parityB4: true })
      await press(within(screen.getByRole('navigation', { name: 'Access' })).getByRole('button', { name: /^Who has access/ }))
      const section = await card()
      await within(section).findByRole('button', { name: 'Confirm and share with c@example.com' })
      await act(async () => { await Promise.resolve() })
      return section
    }
    const section = await answer('1991-03-04')()
    const line = await within(section).findByText(SHARE_COVERS_PAPER)
    const rows = within(section).getAllByRole('listitem')
    expect(within(rows[0]!).getByText(SHARE_READS_PAPER)).toBeTruthy()
    expect(within(rows[1]!).getByText(SHARE_READS_PAPER)).toBeTruthy()
    expect(within(rows[2]!).queryByText(SHARE_READS_PAPER)).toBeNull()
    expect(rows[2]!.contains(line)).toBe(true)
    expect(within(rows[2]!).getByRole('button', { name: 'Confirm and share with c@example.com' }).getAttribute('aria-describedby')).toBe(line.id)
    expect(within(rows[0]!).getByRole('button', { name: 'Confirm and share with a@example.com' }).getAttribute('aria-describedby')).toBe(within(rows[0]!).getByText(SHARE_READS_PAPER).id)

    const young = await answer(`${new Date().getUTCFullYear() - 10}-01-01`)()
    expect(within(young).queryByText(/paper records/)).toBeNull()
    const unknown = await answer(null)()
    expect(within(unknown).queryByText(/paper records/)).toBeNull()
  })

  it('shows neither the card nor the button where sharing is not served (404), and says nothing', async () => {
    await accessPage(() => problem(404, 'NOT_FOUND', 'Cannot GET'), { items: [] }, false)
    expect(await screen.findByText('Facilities you approve or share with appear here, with when their access ends.')).toBeTruthy()
    await waitFor(() => expect(shareServed()).toBe(false))
    expect(screen.queryByRole('heading', { name: 'Invitations to share' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Share records' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('names the clinician, the level and the duration of the patient\'s own share in Access history', async () => {
    const grant = (id: string, extra: Partial<AccessHistory['items'][number]>): AccessHistory['items'][number] => ({ consentGrantId: id,
      scope: 'read_records', purpose: 'direct-care', status: 'active', startsAt: '2026-10-28T10:00:00Z', expiresAt: '2027-10-28T10:00:00Z',
      reason: null, facilityName: 'Lagos General', patientRevocable: true, ...extra })
    await accessPage(() => json({ items: [], limits: LIMITS }), { items: [
      grant('g-1', { clinicianName: 'Dr Ada Obi', shareLevel: 'view_only', shareDuration: 'until_revoked' }),
      grant('g-2', { shareLevel: null, shareDuration: null, clinicianName: null }),
    ] })
    const history = (await screen.findByRole('heading', { name: 'Lagos General has access now' })).closest('section') as HTMLElement
    const rows = await within(history).findAllByRole('listitem')
    expect(within(history).getByRole('heading', { level: 3, name: 'Lagos General' })).toBeTruthy()
    expect(rows[0]!.textContent).toContain('Dr Ada Obi')
    expect(rows[0]!.textContent).toContain('Shared by you · View Only · Until you end it')
    expect(within(rows[0]!).getByRole('button', { name: /^End access for Dr Ada Obi at Lagos General/ })).toBeTruthy()
    expect(rows[1]!.textContent).not.toContain('Shared by you')
  })
})

describe('the inbox notices of sharing', () => {
  const notice = (code: string, metadata: Record<string, unknown>, resourceType: string): PatientNotification => ({ id: 'n-1',
    notificationCode: code, resourceType, resourceId: 'r-1', metadata, readAt: null, createdAt: '2026-10-28T10:00:00Z' })

  it('names the facility, or stands in for it when the metadata lacks it', () => {
    expect(notificationTitle(notice('RECORDS_OPENED', { facilityName: 'Lagos General', accessKind: 'share' }, 'record-access')))
      .toBe('Lagos General opened your health records')
    expect(notificationTitle(notice('RECORDS_OPENED', {}, 'record-access'))).toBe('A healthcare facility opened your health records')
    expect(notificationTitle(notice('SHARE_INVITATION_ACCEPTED', { facilityName: 'Ikeja Hospital' }, 'share-invitation')))
      .toBe('A health worker at Ikeja Hospital accepted your invitation. Confirm it in Access & sharing')
    expect(notificationTitle(notice('SHARE_INVITATION_ACCEPTED', { facilityName: 42 }, 'share-invitation')))
      .toBe('A health worker at a healthcare facility accepted your invitation. Confirm it in Access & sharing')
    expect(notificationTitle(notice('SHARE_INVITATION_EXPIRED', {}, 'share-invitation')))
      .toBe('Your invitation to share your records has expired')
    expect(NOTIFICATION_SUBJECTS['record-access']).toBe('Record access')
    expect(NOTIFICATION_SUBJECTS['share-invitation']).toBe('Invitation to share')
  })
})

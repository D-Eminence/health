import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import type { PatientNotification } from '../api'
import type { CardShare } from '../cardShares'
import { forgetCardSharesServed, learnCardSharesServed } from '../cardSharesServed'
import { parseAccessLog } from '../accessLog'
import { ShareCard } from '../routes/ShareCard'
import { SharedCardLinksCard } from '../routes/SharedCardLinks'
import { recentActivity } from '../routes/Overview'
import { AccessPage } from '../routes/Portal'
import { NOTIFICATION_SUBJECTS, notificationAction, notificationSubject, notificationTitle } from '../routes/notificationTitles'
import { WHAT, accessLogActor, accessLogWhat } from '../routes/AccessLog'
import { json, press, problem, renderPortal, shownText, type Handler, type Sent } from './portalHarness'

/**
 * Sending the Health ID card by email, with that on (it is off in every config: CardSharesOff.test.tsx). Where the backend
 * answers GET identity/me/card-shares 404, nothing of it is shown and nothing more is asked. Otherwise: the form (the
 * address, a private label, card only or card and records, 24 hours or 7 days), the check step that says what is shared
 * and that an earlier link to the same address ends, the done step, the list of links with End now, the inbox titles
 * and Activity's wording ("using the link sent to a•••", "Sent your card to a•••").
 */
const flag = vi.hoisted(() => ({ on: true }))
vi.mock('../cardSharesFlag', () => ({ cardSharesEnabled: () => flag.on }))
vi.mock('../backendContract', () => ({ usesNovuBackend: () => true }))

const LIST = '/identity/me/card-shares'
/** hid-system's card links (PR #375), services/identity-api/src/card-links/card-links.dto.ts CreateCardShareDto. */
const BACKEND_CREATE_FIELDS = ['email', 'label', 'scope', 'duration']
const share = (overrides: Partial<CardShare> = {}): CardShare => ({
  id: 'cs-1', reference: 'K7P2-QX9M', recipientEmail: 'dr.bello@example.com', label: 'Dr Bello', recipientHint: 'd•••@example.com',
  scope: 'card_and_records', duration: '24h', createdAt: '2026-11-04T09:04:00.000Z', expiresAt: '2026-11-05T09:04:00.000Z', status: 'active',
  endedAt: null, endedReason: null, lockedUntil: null, delivery: 'sent', openCount: 2, lastOpenedAt: '2026-11-04T10:20:00.000Z', ...overrides,
})
const listOf = (items: CardShare[]) => ({ items, createdToday: items.length, dailyLimit: 5, liveCount: items.filter(item => item.status === 'active').length, liveLimit: 20 })

beforeEach(() => { flag.on = true; forgetCardSharesServed() })

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const focused = () => document.activeElement
const cardRequests = (sent: Sent[]) => sent.filter(item => item.path.startsWith(LIST))

function sendPage(handler: Handler) {
  return renderPortal(<Routes>
    <Route path="/access/share/card" element={<ShareCard />} />
    <Route path="/access" element={<p>Access and sharing page</p>} />
  </Routes>, handler, {}, { at: '/access/share/card' })
}

const listing = (items: CardShare[] = []): Handler => (path, method) => {
  if (path === LIST && method === 'GET') return json(listOf(items))
  return problem(404, 'NOT_FOUND', path)
}

async function fillAndCheck(handler: Handler, { email = 'dr.bello@example.com', label = 'Dr Bello', scope = 'Card and records', duration = '24 hours' } = {}) {
  const view = sendPage(handler)
  await screen.findByRole('heading', { name: 'Send your card by email' })
  type('Their email address', email)
  if (label) type(/Who is this\?/, label)
  fireEvent.click(screen.getByLabelText(new RegExp(`^${scope}`)))
  fireEvent.click(screen.getByLabelText(duration))
  await press(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('heading', { name: 'Check and send' })
  return view
}

describe('the send flow', () => {
  it('is not offered while switched off: it opens Access and sharing and asks nothing', async () => {
    flag.on = false
    const { sent } = sendPage(listing())
    expect(await screen.findByText('Access and sharing page')).toBeTruthy()
    expect(sent).toEqual([])
  })

  it('is not offered where the backend has said it does not serve card links, even when this read fails', async () => {
    learnCardSharesServed(false)
    sendPage(() => problem(503, 'UPSTREAM_UNAVAILABLE', 'x'))
    expect(await screen.findByText('Access and sharing page')).toBeTruthy()
  })

  it('is not offered where the backend answers 404', async () => {
    const { sent } = sendPage(() => problem(404, 'NOT_FOUND', 'Cannot GET'))
    expect(await screen.findByText('Access and sharing page')).toBeTruthy()
    expect(sent.map(item => item.path)).toEqual([LIST])
  })

  it('asks for the address, a private label, what they see and how long, 24 hours chosen first and no 30 days', async () => {
    sendPage(listing())
    const heading = await screen.findByRole('heading', { name: 'Send your card by email' })
    await waitFor(() => expect(focused()).toBe(heading))
    expect(screen.getByText('We’ll email them a link. To open it, they need a code we send to this address. Check it carefully.')).toBeTruthy()
    expect(screen.getByLabelText(/Who is this\?/)).toBeTruthy()
    expect(screen.getByText('Only you see this. It isn’t put in any email.')).toBeTruthy()
    const how = within(screen.getByRole('group', { name: 'How long' })).getAllByRole('radio')
    expect(how.map(radio => radio.closest('label')?.textContent)).toEqual(['24 hours', '7 days'])
    expect((screen.getByLabelText('24 hours') as HTMLInputElement).checked).toBe(true)
    // The least first: records are shared only when the patient chooses them.
    expect((screen.getByLabelText(/^Card only/) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText(/^Card and records/) as HTMLInputElement).checked).toBe(false)
    const what = within(screen.getByRole('group', { name: 'What they’ll see' })).getAllByRole('radio')
    expect(what).toHaveLength(2)
    // No photo: the backend's card view carries none, so neither the choice nor the check step promises one.
    expect(screen.getByText('Your card: name, Health ID, blood group, genotype and allergies.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/photo/i)
    expect(screen.getByText(/Your card and your records: visits, signed notes, older records, the health information you entered and the records you added\./)).toBeTruthy()
    expect(screen.getByText('Read only. They can’t change anything.')).toBeTruthy()
  })

  it('refuses an address that is not one, on the field', async () => {
    sendPage(listing())
    await screen.findByRole('heading', { name: 'Send your card by email' })
    type('Their email address', 'not-an-email')
    await press(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Enter an email address like name@example.com.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Check and send' })).toBeNull()
  })

  it('checks, says what is shared and that it ends the earlier link to that address, then sends with one key', async () => {
    const { sent, headers } = await fillAndCheck((path, method) => {
      if (path === LIST && method === 'GET') return json(listOf([share({ id: 'cs-old' })]))
      if (path === LIST && method === 'POST') return json({ share: share({ id: 'cs-new', openCount: 0, lastOpenedAt: null }), delivery: 'sent', replacedId: 'cs-old' }, 201)
      return problem(404, 'NOT_FOUND', path)
    })
    const check = screen.getByRole('heading', { name: 'Check and send' })
    await waitFor(() => expect(focused()).toBe(check))
    expect(screen.getByText('dr.bello@example.com')).toBeTruthy()
    expect(screen.getByText('They’ll see your Health ID card, your visits, signed notes, older records, the health information you entered and the records you added.')).toBeTruthy()
    expect(screen.getByText('They’ll also see anything added to your record until the link ends.')).toBeTruthy()
    expect(screen.getByText('This can include sensitive things, such as HIV, pregnancy or mental health, in notes, scanned papers, file names, clinic names, and your conditions and medicines.')).toBeTruthy()
    expect(screen.queryByText('They’ll see your allergies exactly as you wrote them.')).toBeNull()
    expect(screen.getByRole('link', { name: 'See what they’ll see' }).getAttribute('href')).toBe('/card/preview')
    expect(screen.getByText('They can’t change anything, but they can save, print or screenshot what they see. Ending the link stops new views; it can’t take back what they’ve already seen. Anyone who can read that inbox can open your card.')).toBeTruthy()
    expect(screen.getByText('Each time it’s opened, you’ll be told.')).toBeTruthy()
    // Not before: the earlier link goes on working until the new email is accepted.
    expect(screen.getByText('Once this email is sent, the link you sent to this address before ends.')).toBeTruthy()
    // The email they get: the link and nothing about you.
    const preview = screen.getByRole('figure', { name: 'Preview of the email dr.bello@example.com receives' })
    expect(preview.textContent).toContain('A Health ID card has been shared with you')
    expect(preview.textContent).not.toContain('Ada')
    expect(preview.textContent).not.toContain('HID-')
    // Plain text, as the backend sends it: addresses to open, no button and no link with a name.
    expect(preview.textContent).toContain(`To open it, go to:${window.location.origin}/card#…`)
    expect(preview.textContent).toContain(`To stop getting these emails, go to:${window.location.origin}/card/stop#…`)
    expect(preview.textContent).toContain(`How we use your email address: ${window.location.origin}/card/privacy`)
    expect(preview.textContent).not.toMatch(/Open the card|Stop these emails/)
    expect(preview.querySelectorAll('a, button')).toHaveLength(0)
    await press(screen.getByRole('button', { name: 'Send my card' }))
    expect(await screen.findByRole('heading', { name: 'Your card link is on its way' })).toBeTruthy()
    const posts = cardRequests(sent).filter(item => item.method === 'POST')
    // Exactly the fields the backend's CreateCardShareDto allows (whitelist, forbidNonWhitelisted): an extra field is a 400
    // for every send. The backend records the check step's version itself.
    expect(posts).toEqual([{ path: LIST, method: 'POST', body: { email: 'dr.bello@example.com', label: 'Dr Bello', scope: 'card_and_records', duration: '24h' } }])
    expect(Object.keys(posts[0]!.body as object).every(key => BACKEND_CREATE_FIELDS.includes(key))).toBe(true)
    expect(headers.find(item => item.method === 'POST' && item.path === LIST)?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/)
    expect(screen.getByText(/Your card link is on its way to dr\.bello@example\.com\. It works until .*, or until you end it\. You’ll be told each time it’s opened\./)).toBeTruthy()
    expect(screen.getByText('The link you sent to this address before has ended.')).toBeTruthy()
    // An email about it goes only to a patient with a verified address, so the page doesn't promise one.
    expect(screen.getByText('Every card link sent from your account is in your shared links and in Activity.')).toBeTruthy()
    expect(shownText(document.body)).not.toMatch(/emailed you/)
    expect(screen.getByRole('link', { name: 'See your shared links' }).getAttribute('href')).toBe('/access?tab=granted')
  })

  it('says card only on the check step, and not the records', async () => {
    await fillAndCheck(listing(), { scope: 'Card only', label: '', duration: '7 days' })
    expect(screen.getByText('They’ll see your Health ID card: your name, Health ID, blood group, genotype and allergies. Not your records.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/photo/i)
    expect(screen.queryByText('They’ll also see anything added to your record until the link ends.')).toBeNull()
    expect(screen.getByText('They’ll see your allergies exactly as you wrote them.')).toBeTruthy()
    expect(shownText(document.body)).not.toMatch(/sensitive things/)
    expect(screen.getByRole('link', { name: 'See what they’ll see' }).getAttribute('href')).toBe('/card/preview?show=card')
    expect(screen.getByText('7 days')).toBeTruthy()
  })

  it('asks about an address that looks mistyped', async () => {
    await fillAndCheck(listing(), { email: 'dr.bello@gmial.com' })
    expect(screen.getByText('Did you mean dr.bello@gmail.com? Check the address before you send.')).toBeTruthy()
  })

  // `pending`: the email's outcome isn't known. The new link may have arrived, and it replaces nothing until it is used.
  const pending = (earlier: boolean, replayed = false): Handler => {
    let made = false
    const before = share({ id: 'cs-old' }), now = share({ id: 'cs-new', delivery: 'pending', openCount: 0, lastOpenedAt: null })
    return (path, method) => {
      if (path === LIST && method === 'GET') return json(listOf([...made ? [now] : [], ...earlier ? [before] : []]))
      if (path === LIST && method === 'POST') { made = true; return json({ share: now, delivery: 'pending', replacedId: null, replayed }, replayed ? 200 : 201) }
      return problem(404, 'NOT_FOUND', path)
    }
  }
  const STILL_WORKS = 'The link you sent before still works. You can end it in your shared links.'
  it.each([['a send', false], ['the same send again', true]])('says when it isn’t known yet whether the email arrived, never that it is on its way: %s', async (_name, replayed) => {
    await fillAndCheck(pending(false, replayed))
    await press(screen.getByRole('button', { name: 'Send my card' }))
    const title = await screen.findByRole('heading', { name: 'We don’t know yet if the email arrived' })
    await waitFor(() => expect(focused()).toBe(title))
    expect(screen.getByText(/It works until .*, or until you end it\./)).toBeTruthy()
    expect(shownText(document.body)).not.toMatch(/on its way|already sent|has ended/)
    // The new link is in the list by now, and is not taken for an earlier one.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.queryByText(STILL_WORKS)).toBeNull()
  })

  it('says an earlier link still works while it isn’t known whether the new email arrived', async () => {
    await fillAndCheck(pending(true))
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await screen.findByRole('heading', { name: 'We don’t know yet if the email arrived' })
    expect(screen.getByText(STILL_WORKS)).toBeTruthy()
    expect(screen.queryByText('The link you sent to this address before has ended.')).toBeNull()
  })

  // hid-system's card links: an address that is blocked or past its daily limit is never emailed, and its link is recorded already
  // ended (endedReason not_sent). Nobody can open it, so nothing may say it is on its way, or was sent.
  const notSent = (replayed: boolean, before: CardShare[] = []): Handler => (path, method) => {
    if (path === LIST && method === 'GET') return json(listOf(before))
    return json({ share: share({ status: 'ended', endedAt: '2026-11-04T09:04:00.000Z', endedReason: 'not_sent', recipientEmail: null, label: null, delivery: 'not_sent',
      openCount: 0, lastOpenedAt: null }), delivery: 'not_sent', replacedId: null, replayed }, replayed ? 200 : 201)
  }
  it.each([['a send', false], ['the same send again', true]])('says plainly when the card was not sent at all: %s', async (_name, replayed) => {
    await fillAndCheck(notSent(replayed))
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await waitFor(() => expect(focused()).toBe(screen.getByRole('heading', { name: 'Your card wasn’t sent' })))
    expect(screen.getByText('We couldn’t email dr.bello@example.com, so nobody can open this link. Check the address, use a different one, or try again later.')).toBeTruthy()
    expect(screen.getByText('Every card link sent from your account is in your shared links and in Activity.')).toBeTruthy()
    expect(shownText(document.body)).not.toMatch(/on its way|already sent|It works until|know yet if the email arrived|emailed you|They see it in the email/)
    expect(screen.queryByText(STILL_WORKS)).toBeNull()
    await press(screen.getByRole('button', { name: 'Try another address' }))
    expect((await screen.findByLabelText<HTMLInputElement>('Their email address')).value).toBe('')
  })

  // The backend goes by the mailbox: a +tag is left out, and for Gmail the dots and its other name too.
  it.each([['as typed', 'dr.bello@example.com', 'dr.bello@example.com'], ['with a tag', 'dr.bello+card@example.com', 'dr.bello@example.com'],
    ['Gmail written another way', 'dr.bello@gmail.com', 'DrBello+card@googlemail.com']])('says the link sent before still works when the new one couldn’t be emailed: %s', async (_how, now, before) => {
    await fillAndCheck(notSent(false, [share({ id: 'cs-old', recipientEmail: before }), share({ id: 'cs-other', recipientEmail: 'other@example.com' })]), { email: now })
    expect(screen.getByText('Once this email is sent, the link you sent to this address before ends.')).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await screen.findByRole('heading', { name: 'Your card wasn’t sent' })
    expect(screen.getByText(STILL_WORKS)).toBeTruthy()
  })

  it('says nothing of an earlier link that has ended, or went to somebody else', async () => {
    await fillAndCheck(notSent(false, [share({ id: 'cs-old', status: 'ended', endedReason: 'patient_ended', recipientEmail: null, label: null }),
      // Outside Gmail a dot makes it another mailbox.
      share({ id: 'cs-other', recipientEmail: 'other@example.com' }), share({ id: 'cs-dot', recipientEmail: 'drbello@example.com' })]))
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await screen.findByRole('heading', { name: 'Your card wasn’t sent' })
    expect(screen.queryByText(STILL_WORKS)).toBeNull()
  })

  it('offers Sign in again when the sign-in is too old, coming back to this page', async () => {
    await fillAndCheck((path, method) => path === LIST && method === 'GET' ? json(listOf([])) : problem(403, 'PATIENT_RECENT_AUTH_REQUIRED', 'x'))
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
    await press(screen.getByRole('button', { name: 'Send my card' }))
    expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeTruthy()
    // Gone once the patient moves on, as the refusal is.
    await press(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
  })

  it('offers no Sign in again for any other refusal', async () => {
    await fillAndCheck((path, method) => path === LIST && method === 'GET' ? json(listOf([])) : problem(429, 'CARD_SHARE_CREATE_LIMITED', 'x'))
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
  })

  it('uses a new Idempotency-Key for each send, so sending again to the same address makes a new link', async () => {
    let made = 0
    const { headers } = await fillAndCheck((path, method) => {
      if (path === LIST && method === 'GET') return json(listOf(made ? [share({ id: `cs-${made}` })] : []))
      if (path === LIST && method === 'POST') { made += 1; return json({ share: share({ id: `cs-${made}` }), delivery: 'sent', replacedId: made > 1 ? `cs-${made - 1}` : null, replayed: false }, 201) }
      return problem(404, 'NOT_FOUND', path)
    })
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await screen.findByRole('heading', { name: 'Your card link is on its way' })
    await press(screen.getByRole('button', { name: 'Send to someone else' }))
    await screen.findByRole('heading', { name: 'Send your card by email' })
    type('Their email address', 'dr.bello@example.com')
    type(/Who is this\?/, 'Dr Bello')
    await press(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('heading', { name: 'Check and send' })
    await press(screen.getByRole('button', { name: 'Send my card' }))
    expect(await screen.findByText('The link you sent to this address before has ended.')).toBeTruthy()
    const keys = headers.filter(item => item.method === 'POST' && item.path === LIST).map(item => item.headers.get('Idempotency-Key'))
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
  })

  it('keeps one key while the same send is tried again after a failure, and starts a new one after Back', async () => {
    let calls = 0
    const { headers } = await fillAndCheck((path, method) => {
      if (path === LIST && method === 'GET') return json(listOf([]))
      if (path === LIST && method === 'POST') { calls += 1; return calls === 1 ? problem(503, 'CARD_SHARE_UNAVAILABLE', 'x') : json({ share: share(), delivery: 'sent', replacedId: null, replayed: false }, 201) }
      return problem(404, 'NOT_FOUND', path)
    })
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await screen.findByRole('alert')
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await screen.findByRole('heading', { name: 'Your card link is on its way' })
    const keys = headers.filter(item => item.method === 'POST' && item.path === LIST).map(item => item.headers.get('Idempotency-Key'))
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })

  it('says plainly when the answer is a replay of a send already made, not that a new link is on its way', async () => {
    await fillAndCheck((path, method) => {
      if (path === LIST && method === 'GET') return json(listOf([]))
      return json({ share: share(), delivery: 'sent', replacedId: null, replayed: true }, 200)
    })
    await press(screen.getByRole('button', { name: 'Send my card' }))
    expect(await screen.findByRole('heading', { name: 'Your card was already sent' })).toBeTruthy()
    expect(screen.getByText(/We’d already sent this link to dr\.bello@example\.com\. Nothing new was sent\. It works until .*, or until you end it\./)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Your card link is on its way' })).toBeNull()
  })

  it.each([['ended', { status: 'ended', endedAt: '2026-11-04T10:00:00.000Z', endedReason: 'patient_ended', recipientEmail: null, label: null }], ['expired', { status: 'expired' }]] as const)(
    'says a send already made has ended since, not that it works: %s', async (_name, state) => {
      await fillAndCheck((path, method) => {
        if (path === LIST && method === 'GET') return json(listOf([]))
        return json({ share: share(state), delivery: 'sent', replacedId: null, replayed: true }, 200)
      })
      await press(screen.getByRole('button', { name: 'Send my card' }))
      expect(await screen.findByRole('heading', { name: 'Your card was already sent' })).toBeTruthy()
      expect(screen.getByText('We’d already sent this link to dr.bello@example.com, and it has ended since. Nothing new was sent.')).toBeTruthy()
      expect(shownText(document.body)).not.toMatch(/It works until/)
    })

  it('starts again with card only after a send', async () => {
    await fillAndCheck((path, method) => method === 'GET' ? json(listOf([])) : json({ share: share(), delivery: 'sent', replacedId: null, replayed: false }, 201))
    await press(screen.getByRole('button', { name: 'Send my card' }))
    await press(await screen.findByRole('button', { name: 'Send to someone else' }))
    await screen.findByRole('heading', { name: 'Send your card by email' })
    expect((screen.getByLabelText(/^Card only/) as HTMLInputElement).checked).toBe(true)
  })

  const refusals: Array<[number, string, string]> = [
    // Demo and test accounts only.
    [400, 'CARD_SHARE_DESTINATION_NOT_ALLOWED', 'A demo or QA test account can only send its card to the Health ID test mailboxes.'],
    [400, 'CARD_SHARE_OWN_EMAIL', 'That’s your own email address. To see your card, open it in Health ID.'],
    [403, 'PATIENT_RECENT_AUTH_REQUIRED', 'For your security, sign out, sign in again, and send it within 10 minutes.'],
    [409, 'IDEMPOTENCY_KEY_REUSED', 'Something changed while sending. Check your shared links before trying again.'],
    [409, 'CARD_SHARE_LIVE_LIMIT', 'You have 20 card links open. End one to send another.'],
    [429, 'CARD_SHARE_CREATE_LIMITED', 'You’ve sent 5 card links in the last 24 hours. Try again later.'],
    [429, 'CARD_SHARE_ADDRESS_LIMITED', 'You’ve sent your card to this address twice in the last 24 hours. Try again later.'],
  ]
  it.each(refusals)('says %s %s in plain words', async (status, code, words) => {
    await fillAndCheck((path, method) => method === 'GET' ? json(listOf([])) : problem(status, code, 'server words'))
    await press(screen.getByRole('button', { name: 'Send my card' }))
    const alert = await screen.findByRole('alert')
    expect(shownText(alert)).toBe(words)
    await waitFor(() => expect(alert.contains(focused()) || focused() === alert.parentElement).toBe(true))
  })
})

describe('your card, shared by email', () => {
  function links(items: CardShare[] | Handler) {
    const handler: Handler = typeof items === 'function' ? items : listing(items)
    return renderPortal(<SharedCardLinksCard />, handler)
  }

  it('shows nothing and asks nothing while switched off', async () => {
    flag.on = false
    const { sent } = links([share()])
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(screen.queryByRole('heading', { name: 'Your card, shared by email' })).toBeNull()
    expect(sent).toEqual([])
  })

  it('shows nothing where the backend answers 404', async () => {
    links(() => problem(404, 'NOT_FOUND', 'Cannot GET'))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(screen.queryByRole('heading', { name: 'Your card, shared by email' })).toBeNull()
  })

  it('shows nothing where the backend has said it does not serve card links, even when this read fails', async () => {
    learnCardSharesServed(false)
    // A 403 is not tried again by itself (a server fault is), so the failed read has settled by the time this looks.
    const { sent } = links(() => problem(403, 'PERMISSION_DENIED', 'x'))
    await waitFor(() => expect(sent).toHaveLength(1))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(shownText(document.body)).toBe('')
  })

  it('says the list could not be read, but offers no send, while it is not known whether card links are served', async () => {
    links(() => problem(503, 'UPSTREAM_UNAVAILABLE', 'x'))
    expect(await screen.findByText(/We couldn’t load your shared links/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Send my card' })).toBeNull()
  })

  it('says a link that was never emailed was not sent, not when it was sent or until when it works', async () => {
    links([share({ status: 'ended', endedAt: '2026-11-04T09:04:00.000Z', endedReason: 'not_sent', recipientEmail: null, label: null, delivery: 'not_sent', openCount: 0, lastOpenedAt: null })])
    const row = await screen.findByRole('listitem')
    expect(row.textContent).toContain('Not sent')
    expect(row.textContent).toContain('We couldn’t email this one, so nobody can open it.')
    expect(row.textContent).not.toMatch(/Until|Sent \d|Not opened yet|Ended/)
    expect(within(row).queryByRole('button')).toBeNull()
  })

  it('lists each link: who (and the label), what, until when, opens and its state', async () => {
    links([share(), share({ id: 'cs-2', recipientEmail: null, label: null, recipientHint: 'a•••@example.org', scope: 'card', status: 'ended',
      endedAt: '2026-11-03T10:00:00.000Z', endedReason: 'too_many_wrong_codes', openCount: 0, lastOpenedAt: null }),
    share({ id: 'cs-3', status: 'locked', lockedUntil: '2026-11-04T11:00:00.000Z', recipientEmail: 'b@example.net', label: null, delivery: 'not_sent', openCount: 0, lastOpenedAt: null })])
    expect(await screen.findByRole('heading', { name: 'Your card, shared by email' })).toBeTruthy()
    expect(screen.getByText('Each person needs a code we email them to open it.')).toBeTruthy()
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]!.textContent).toContain('Dr Bello (dr.bello@example.com)')
    // With the time: 24 hours end at the time they were sent.
    expect(rows[0]!.textContent).toContain('Card and records · Read only · Until 5 Nov 2026, 10:04')
    expect(rows[0]!.textContent).toMatch(/Opened 2 times, last at/)
    expect(rows[0]!.textContent).toContain('Active')
    expect(rows[1]!.textContent).toContain('a•••@example.org')
    expect(rows[1]!.textContent).toContain('Card only')
    expect(rows[1]!.textContent).toContain('Ended: too many wrong codes')
    expect(rows[1]!.textContent).toContain('Not opened')
    expect(within(rows[1]!).queryByRole('button')).toBeNull()
    expect(rows[2]!.textContent).toContain('Paused for now')
    expect(rows[2]!.textContent).toContain('We couldn’t email this one. Try again later.')
    expect(screen.getByRole('button', { name: 'End now the link to dr.bello@example.com' })).toBeTruthy()
  })

  it('says when it isn’t known yet whether the email arrived, and not when it was sent', async () => {
    links([share({ delivery: 'pending', openCount: 0, lastOpenedAt: null })])
    const row = await screen.findByRole('listitem')
    expect(row.textContent).toContain('We don’t know yet if the email arrived.')
    expect(row.textContent).toContain('Tried 4 Nov 2026, 10:04')
    expect(row.textContent).not.toMatch(/Sent \d/)
    expect(within(row).getByRole('button', { name: /^End now/ })).toBeTruthy()
  })

  it('says another link to the same address still works, when one of two is ended', async () => {
    const two = share({ id: 'cs-2', reference: 'K7P3-QX9M', recipientEmail: 'Dr.Bello+card@example.com', delivery: 'pending', openCount: 0, lastOpenedAt: null })
    let ended = false
    links((path, method) => {
      if (path === LIST && method === 'GET') return json(listOf([two, ended ? share({ status: 'ended', recipientEmail: null, label: null, endedReason: 'patient_ended' }) : share()]))
      if (path === `${LIST}/cs-1/end` && method === 'POST') { ended = true; return json({ share: share({ status: 'ended' }) }) }
      return problem(404, 'NOT_FOUND', path)
    })
    await press(await screen.findByRole('button', { name: 'End now the link to dr.bello@example.com' }))
    const dialog = await screen.findByRole('dialog')
    expect(shownText(dialog)).toContain('Another link to this address still works.')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'End now' })) })
    expect(await screen.findByText('Link ended. It no longer opens your card. Another link to this address still works.')).toBeTruthy()
  })

  it('ends a link after asking once, then reads the list again with focus on its heading', async () => {
    let ended = false
    const { sent } = links((path, method) => {
      if (path === LIST && method === 'GET') return json(listOf([ended ? share({ status: 'ended', recipientEmail: null, label: null, endedAt: '2026-11-04T10:30:00.000Z', endedReason: 'patient_ended' }) : share()]))
      if (path === `${LIST}/cs-1/end` && method === 'POST') { ended = true; return json({ share: share({ status: 'ended' }) }) }
      return problem(404, 'NOT_FOUND', path)
    })
    await press(await screen.findByRole('button', { name: /^End now/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('End this link now? The link sent to dr.bello@example.com won’t open your card again, and anyone looking at it now is stopped within a minute. They aren’t told you ended it.')).toBeTruthy()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'End now' })) })
    expect(await screen.findByText('Link ended. It no longer opens your card.')).toBeTruthy()
    await waitFor(() => expect(focused()).toBe(screen.getByRole('heading', { name: 'Your card, shared by email' })))
    expect(sent.filter(item => item.method === 'POST')).toEqual([{ path: `${LIST}/cs-1/end`, method: 'POST', body: null }])
  })

  it('says when there are none, with Send my card', async () => {
    links([])
    expect(await screen.findByText('You haven’t sent your card to anyone.')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Send my card' })[0]!.getAttribute('href')).toBe('/access/share/card')
  })

  it('says when the list could not be read, with Try again', async () => {
    links(() => problem(500, 'INTERNAL', 'boom'))
    expect(await screen.findByText(/We couldn’t load your shared links/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy()
  })
})

describe('Access and sharing, with card links served', () => {
  it('offers Send my card in the header and lists the links under Who has access', async () => {
    renderPortal(<AccessPage />, (path, method) => {
      if (path === LIST && method === 'GET') return json(listOf([share()]))
      if (path === '/identity/me/access-history') return json({ items: [] })
      return json([])
    }, {}, { at: '/access?tab=granted' })
    expect(await screen.findByRole('heading', { name: 'Your card, shared by email' })).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Send my card' }).some(link => link.getAttribute('href') === '/access/share/card')).toBe(true)
  })
})

describe('the inbox and Activity', () => {
  const notice = (code: string, metadata: Record<string, unknown>): PatientNotification => ({ id: 'n', notificationCode: code, resourceType: 'card-share',
    resourceId: 'cs-1', metadata, readAt: null, createdAt: '2026-11-04T10:00:00.000Z' })

  it('leads from each card notice to the list where the link can be ended', () => {
    for (const code of ['SHARED_CARD_OPENED', 'SHARED_CARD_LOCKED', 'SHARED_CARD_ENDED', 'SHARED_CARD_STOPPED']) {
      expect(notificationAction(notice(code, {}))).toEqual({ to: '/access?tab=granted', label: 'Open Access & sharing' })
    }
  })

  it('names opens, locks and a link ended for wrong codes by the address hint, and never more', () => {
    expect(notificationTitle(notice('SHARED_CARD_OPENED', { recipientHint: 'd•••@gmail.com', reference: 'K7P2-QX9M' })))
      .toBe('Someone opened your card using the link sent to d•••@gmail.com')
    expect(notificationTitle(notice('SHARED_CARD_LOCKED', { recipientHint: 'd•••@gmail.com' })))
      .toBe('Too many wrong codes were entered for your card link to d•••@gmail.com. It’s paused for an hour.')
    // The backend's codes (INTERFACE_CONTRACT §59): SHARED_CARD_ENDED with reason too_many_wrong_codes, and SHARED_CARD_STOPPED.
    expect(notificationTitle(notice('SHARED_CARD_ENDED', { recipientHint: 'd•••@gmail.com', reference: 'K7P2-QX9M', reason: 'too_many_wrong_codes' })))
      .toBe('We ended your card link to d•••@gmail.com because of too many wrong codes. Send a new one if you still want to share.')
    expect(notificationTitle(notice('SHARED_CARD_ENDED', { recipientHint: 'd•••@gmail.com' })))
      .toBe('Your card link to d•••@gmail.com has ended.')
    expect(notificationTitle(notice('SHARED_CARD_STOPPED', { recipientHint: 'd•••@gmail.com', reference: 'K7P2-QX9M' })))
      .toBe('The person at d•••@gmail.com asked us to stop card emails, so your card link to them has ended.')
    expect(notificationTitle(notice('SHARED_CARD_OPENED', {}))).toBe('Someone opened your card using a link you sent')
    expect(notificationSubject('card-share')).toBe('Shared card')
    expect(NOTIFICATION_SUBJECTS['card-share']).toBeUndefined()
  })

  it('reads the card events in Activity, naming where the card went', () => {
    const page = parseAccessLog({ events: [
      { id: 'e1', at: '2026-11-04T10:00:00Z', action: 'card_opened', actorKind: 'card_recipient', actorName: 'd•••@gmail.com', facilityName: null, recipientHint: 'd•••@gmail.com' },
      { id: 'e2', at: '2026-11-04T09:00:00Z', action: 'card_shared', actorKind: 'patient', actorName: null, facilityName: null, recipientHint: 'd•••@gmail.com' },
      { id: 'e3', at: '2026-11-04T08:00:00Z', action: 'card_ended', actorKind: 'patient', actorName: null, facilityName: null, recipientHint: 'd•••@gmail.com' },
    ], nextBefore: null })
    expect(page.events.map(event => [accessLogActor(event), accessLogWhat(event)])).toEqual([
      ['Someone', 'Opened your shared card using the link sent to d•••@gmail.com'],
      ['You', 'Sent your card to d•••@gmail.com'],
      ['You', 'Ended the card link sent to d•••@gmail.com'],
    ])
    expect(WHAT.viewed).toBe('Viewed your record')
  })

  // hid-system's card links says why each link ended, in the seven reasons the patient's own list uses too.
  it('says why a card link ended, in the words of the list of links', () => {
    const at = '2026-11-04T10:00:00Z', facilityName = null, actorName = null, recipientHint = 'd•••@gmail.com'
    const event = (id: string, actorKind: string, reason?: string) => ({ id, at, action: 'card_ended', actorKind, actorName, facilityName, recipientHint, ...(reason ? { reason } : {}) })
    const page = parseAccessLog({ events: [event('e1', 'patient', 'patient_ended'), event('e2', 'patient', 'replaced'), event('e3', 'system', 'replaced'),
      event('e4', 'system', 'expired'), event('e5', 'system', 'too_many_wrong_codes'), event('e6', 'system', 'address_blocked'),
      event('e7', 'system', 'patient_inactive'), event('e8', 'system', 'account_deleted'), event('e9', 'system', 'something_new'), event('e10', 'system'),
      { ...event('e11', 'system', 'expired'), recipientHint: undefined }], nextBefore: null })
    expect(page.events.map(item => [accessLogActor(item), accessLogWhat(item)])).toEqual([
      // "You" and "Ended" already say it for the patient's own.
      ['You', 'Ended the card link sent to d•••@gmail.com'],
      ['You', 'Ended the card link sent to d•••@gmail.com: replaced by a new link'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com: replaced by a new link'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com: expired'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com: too many wrong codes'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com: they stopped these emails'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com: account not active'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com: account deleted'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com'],
      ['Health ID', 'Ended a card link: expired'],
    ])
    expect(page.events.map(item => item.endedReason ?? null)).toEqual(['patient_ended', 'replaced', 'replaced', 'expired', 'too_many_wrong_codes',
      'address_blocked', 'patient_inactive', 'account_deleted', null, null, 'expired'])
  })

  // An earlier answer's shape: the masked address was each card event's `actorName`, whoever did it. A send that was never
  // emailed carries `reason: 'not_sent'` in both.
  it('names where a card went from the event as the backend sends it, and never says an unsent card was sent', () => {
    const at = '2026-11-04T10:00:00Z', facilityName = null, actorName = 'd•••@gmail.com'
    const page = parseAccessLog({ events: [
      { id: 'e1', at, action: 'card_shared', actorKind: 'patient', actorName, facilityName },
      { id: 'e2', at, action: 'card_ended', actorKind: 'system', actorName, facilityName, reason: 'expired' },
      { id: 'e3', at, action: 'card_shared', actorKind: 'patient', actorName, facilityName, reason: 'not_sent' },
      { id: 'e4', at, action: 'card_shared', actorKind: 'patient', actorName: null, facilityName, reason: 'not_sent' },
      { id: 'e5', at, action: 'viewed', actorKind: 'clinician', actorName: 'Dr Demo', facilityName: 'Demo Hospital' },
    ], nextBefore: null })
    expect(page.events.map(event => [accessLogActor(event), accessLogWhat(event)])).toEqual([
      ['You', 'Sent your card to d•••@gmail.com'],
      ['Health ID', 'Ended the card link sent to d•••@gmail.com: expired'],
      ['You', 'Tried to send your card to d•••@gmail.com, but it wasn’t sent'],
      ['You', 'Tried to send your card by email, but it wasn’t sent'],
      ['Dr Demo at Demo Hospital', 'Viewed your record'],
    ])
    expect(page.events[4]).not.toHaveProperty('recipientHint')
    // The overview's recent activity, which names no address.
    expect(recentActivity({ events: [page.events[0]!, page.events[2]!], nextBefore: null }, []).map(row => row.text).sort())
      .toEqual(['You sent your card by email', 'You tried to send your card by email, but it wasn’t sent'])
  })
})

describe('the patient\'s preview of what a card link shows', () => {
  it('shows their own card and records as a card-and-records link does, and says it is a preview', async () => {
    const { CardLinkPreview } = await import('../routes/CardLinkPreview')
    const { profile } = await import('./portalHarness')
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:own-photo')
    const { sent } = renderPortal(<CardLinkPreview />, path => {
      if (path === '/identity/me') return json({ ...profile, hasPhoto: true })
      if (path === '/identity/me/photo') return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png' } })
      if (path === '/identity/me/card-shares') return json(listOf([]))
      if (path === '/ehr/me/records') return json({ encounters: [{ id: 'e1', facilityId: 'f', encounterType: 'outpatient', status: 'completed', startedAt: '2026-10-20T09:00:00Z', endedAt: null }],
        notes: [], limit: 50 })
      return problem(404, 'NOT_FOUND', path)
    }, {}, { at: '/card/preview', parityB3: true })
    expect(await screen.findByText('This is what someone you send your card to sees.')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Ada Example’s Health ID card' })).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'Visits' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Records they added' })).toBeTruthy()
    expect(sent.some(item => item.path.startsWith('/card-share/'))).toBe(false)
    // The person a link goes to never sees the photo (the backend shares none), so the preview neither shows nor asks for it.
    expect(sent.some(item => item.path === '/identity/me/photo')).toBe(false)
    expect(document.querySelector('img[src="blob:own-photo"]')).toBeNull()
  })

  it.each([['?show=card', 'Card only'], ['', 'Card and records'], ['?show=other', 'Card and records']])('shows what the option chosen shows: %s', async (query, shows) => {
    const { CardLinkPreview } = await import('../routes/CardLinkPreview')
    const { profile } = await import('./portalHarness')
    renderPortal(<CardLinkPreview />, path => {
      if (path === '/identity/me') return json(profile)
      if (path === '/identity/me/card-shares') return json(listOf([]))
      if (path === '/ehr/me/health-profile') return json({ bloodGroup: 'O+', genotype: null, allergies: 'Penicillin, latex', currentMedications: null, chronicConditions: null, medicalNotes: null, rowVersion: 3, updatedAt: null })
      if (path === '/ehr/me/records') return json({ encounters: [], notes: [], limit: 50 })
      return problem(404, 'NOT_FOUND', path)
    }, {}, { at: `/card/preview${query}`, parityB3: true })
    const facts = await screen.findByRole('region', { name: 'Blood group, genotype and allergies' })
    expect(within(facts).getByText('Penicillin, latex')).toBeTruthy()
    expect(screen.getByText('Shows', { selector: 'dt' }).nextElementSibling?.textContent).toBe(shows)
    if (shows === 'Card only') expect(screen.queryByRole('heading', { name: 'Visits' })).toBeNull()
    else expect(await screen.findByRole('heading', { name: 'Visits' })).toBeTruthy()
  })

  const oldAccount = { content: { blood_group: 'O-', genotype: 'AS', allergies: 'Penicillin' }, updatedAt: null }
  const preview = async (query: string, rowVersion: number, records: () => Response | Promise<Response>) => {
    const { CardLinkPreview } = await import('../routes/CardLinkPreview')
    const { profile } = await import('./portalHarness')
    renderPortal(<CardLinkPreview />, path => {
      if (path === '/identity/me') return json(profile)
      if (path === '/identity/me/card-shares') return json(listOf([]))
      if (path === '/ehr/me/health-profile') return json({ bloodGroup: null, genotype: null, allergies: null, currentMedications: null, chronicConditions: null, medicalNotes: null, rowVersion, updatedAt: null })
      if (path === '/ehr/me/records') return records()
      return problem(404, 'NOT_FOUND', path)
    }, {}, { at: `/card/preview${query}`, parityB3: true })
  }

  it.each(['?show=card', ''])('shows what their old account held while they have saved nothing here, as the card does (%s)', async query => {
    await preview(query, 0, () => json({ encounters: [], notes: [], limit: 50, importedHealthProfile: oldAccount }))
    const facts = await screen.findByRole('region', { name: 'Blood group, genotype and allergies' })
    expect(within(facts).getByText('Allergies, from their old Health ID account').nextElementSibling?.textContent).toBe('Penicillin')
    expect(within(facts).getByText('Blood group, from their old Health ID account').nextElementSibling?.textContent).toBe('O-')
    expect(within(facts).getByText('Genotype, from their old Health ID account').nextElementSibling?.textContent).toBe('AS')
    expect(shownText(document.body)).not.toContain('Allergies: not stated')
  })

  it.each(['?show=card', ''])('shows nothing of it once they have saved, even with every field empty (%s)', async query => {
    await preview(query, 1, () => json({ encounters: [], notes: [], limit: 50, importedHealthProfile: oldAccount }))
    const facts = await screen.findByRole('region', { name: 'Blood group, genotype and allergies' })
    expect(within(facts).getAllByText('Not stated')).toHaveLength(2)
    expect(within(facts).getByText('Allergies: not stated. This does not mean there are none.')).toBeTruthy()
    expect(facts.textContent).not.toContain('Penicillin')
  })

  it('says so in a card-only preview when what their old account held can’t be read while they have saved nothing here', async () => {
    await preview('?show=card', 0, () => problem(503, 'UPSTREAM_UNAVAILABLE', 'x'))
    expect(await screen.findByText('Couldn’t load your records')).toBeTruthy()
    expect(shownText(document.body)).not.toContain('Allergies: not stated')
  })

  it('says so when their health information can’t be read in a card-only preview, and nothing about the records', async () => {
    const { CardLinkPreview } = await import('../routes/CardLinkPreview')
    const { profile } = await import('./portalHarness')
    renderPortal(<CardLinkPreview />, path => {
      if (path === '/identity/me') return json(profile)
      if (path === '/identity/me/card-shares') return json(listOf([]))
      return problem(503, 'UPSTREAM_UNAVAILABLE', 'x')
    }, {}, { at: '/card/preview?show=card', parityB3: true })
    expect(await screen.findByText('Couldn’t load your health information')).toBeTruthy()
    expect(shownText(document.body)).not.toMatch(/Couldn’t load your records|Allergies: not stated/)
    expect(screen.getByText('Health details unavailable')).toBeTruthy()
  })

  it.each(['?show=card', ''])('health information that isn’t served is not available, never said to be not stated (%s)', async query => {
    const { CardLinkPreview } = await import('../routes/CardLinkPreview')
    const { profile } = await import('./portalHarness')
    renderPortal(<CardLinkPreview />, path => {
      if (path === '/identity/me') return json(profile)
      if (path === '/identity/me/card-shares') return json(listOf([]))
      if (path === '/ehr/me/records') return json({ encounters: [], notes: [], limit: 50 })
      return problem(404, 'NOT_FOUND', path)
    }, {}, { at: `/card/preview${query}`, parityB3: true })
    const facts = await screen.findByRole('region', { name: 'Blood group, genotype and allergies' })
    expect(within(facts).getAllByText('Not available')).toHaveLength(3)
    expect(shownText(document.body)).not.toMatch(/not stated|haven’t entered any/i)
  })

  it('is not shown where the backend does not serve card links: the page goes to Access and sharing, as before', async () => {
    const { CardLinkPreview } = await import('../routes/CardLinkPreview')
    const { profile } = await import('./portalHarness')
    renderPortal(<Routes><Route path="/card/preview" element={<CardLinkPreview />} /><Route path="/access" element={<p>Access and sharing</p>} /></Routes>,
      path => path === '/identity/me' ? json(profile) : problem(404, 'NOT_FOUND', path), {}, { at: '/card/preview', parityB3: true })
    expect(await screen.findByText('Access and sharing')).toBeTruthy()
    expect(screen.queryByText('This is what someone you send your card to sees.')).toBeNull()
  })

  it('says so when it cannot tell, shows no preview, and opens on Try again', async () => {
    const { CardLinkPreview } = await import('../routes/CardLinkPreview')
    const { profile } = await import('./portalHarness')
    let reachable = false
    renderPortal(<CardLinkPreview />, path => {
      if (path === '/identity/me') return json(profile)
      if (path === '/identity/me/card-shares') return reachable ? json(listOf([])) : problem(503, 'UPSTREAM_UNAVAILABLE', 'x')
      if (path === '/ehr/me/records') return json({ encounters: [], notes: [], limit: 50 })
      return problem(404, 'NOT_FOUND', path)
    }, {}, { at: '/card/preview', parityB3: true })
    const retry = await screen.findByRole('button', { name: /Try again/ })
    expect(screen.queryByText('This is what someone you send your card to sees.')).toBeNull()
    expect(screen.getByRole('link', { name: 'Back to Access & sharing' }).getAttribute('href')).toBe('/access')
    reachable = true
    fireEvent.click(retry)
    expect(await screen.findByText('This is what someone you send your card to sees.')).toBeTruthy()
  })

  it.each([['/identity/me', 'Couldn’t load your card'], ['/ehr/me/records', 'Couldn’t load your records'],
    ['/ehr/me/health-profile', 'Couldn’t load your health information']])(
    'says so when %s cannot be read, and loads it on Try again', async (failing, words) => {
      const { CardLinkPreview } = await import('../routes/CardLinkPreview')
      const { profile } = await import('./portalHarness')
      let reachable = false
      renderPortal(<CardLinkPreview />, path => {
        if (path === failing && !reachable) return problem(503, 'UPSTREAM_UNAVAILABLE', 'x')
        if (path === '/identity/me') return json(profile)
        if (path === '/identity/me/card-shares') return json(listOf([]))
        if (path === '/ehr/me/records') return json({ encounters: [], notes: [], limit: 50 })
        return problem(404, 'NOT_FOUND', path)
      }, {}, { at: '/card/preview', parityB3: true })
      expect(await screen.findByText(words)).toBeTruthy()
      // Not read is never said as none.
      expect(shownText(document.body)).not.toMatch(/haven’t entered any|No visits yet/)
      reachable = true
      fireEvent.click(screen.getByRole('button', { name: /Try again/ }))
      expect(await screen.findByRole('heading', { name: 'Visits' })).toBeTruthy()
      expect(screen.queryByText(words)).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
    })
})

describe('the Guide on the send flow', () => {
  it('explains sending the card, not the search for a healthcare provider', async () => {
    const { portalGuideFor } = await import('../routes/portalGuides')
    expect(portalGuideFor('/access/share/card')?.purpose).toBe('Send your Health ID card to anyone by email. They don’t need a Health ID.')
    expect(portalGuideFor('/access/share')?.purpose).toBe('Share your records with a healthcare provider or facility.')
  })
})

describe('signing in again on the way to the send flow', () => {
  it('returns to /access/share/card, and never to the page a link opens', async () => {
    const { isSafeReturnPath } = await import('../sso/handOff')
    expect(isSafeReturnPath('/access/share/card', 'app.healthidentitydirectory.com')).toBe(true)
    for (const path of ['/card', '/card/stop', '/card/privacy']) expect(isSafeReturnPath(path, 'app.healthidentitydirectory.com'), path).toBe(false)
  })
})

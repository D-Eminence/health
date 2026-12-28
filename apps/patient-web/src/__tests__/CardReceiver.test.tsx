import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { formatDateTime } from '@hid/ui/display'
import { createCardReceiverApi, type CardReceiverApi } from '../cardReceiverApi'
import { CardPrivacyPage, CardReceiverPage, CardStopPage } from '../routes/CardReceiver'
import { enterCode } from './codeBoxes'
import { json, problem, shownText } from './portalHarness'

/**
 * Step 8 (hid-system 0182, switched on 4 Nov 2026 after legal approval): the page a card link opens, /card#<token>. It sends
 * nothing about the token until the person asks for a code; the token leaves the address bar at once and travels only
 * in POST bodies; every read after the code names its own view (X-Card-View), so two cards in one browser never mix;
 * nothing is kept in browser storage; a reload needs a new code; it covers itself after 5 minutes idle; and no answer
 * signs anyone in or out (the page never calls auth/ and never sends a patient's CSRF token).
 */
const flag = vi.hoisted(() => ({ on: true }))
vi.mock('../cardSharesFlag', () => ({ cardSharesEnabled: () => flag.on }))
vi.mock('../Turnstile', () => ({
  Turnstile: ({ action, onTokenChange }: { action: string; onTokenChange: (token: string | null) => void }) =>
    <button type="button" data-action={action} onClick={() => onTokenChange('turnstile-token')}>Complete check</button>,
}))

const TOKEN = 'k3Jx9QpLm2Vt7RwYz5NcBd8FgHs4Ae6UoP1qR2sT3uV' // 43 characters, base64url
const VIEW = 'view-7d2c'
const card = (overrides: Record<string, unknown> = {}) => ({
  // The backend's verify and view answer (hid-system 0182 card-links.service.ts cardBody): no photo, sharedByFirstName.
  viewId: VIEW, card: { fullName: 'Chiamaka Obi', healthId: 'HID-CHI4821', ninVerified: true },
  scope: 'card_and_records', sharedByFirstName: 'Chiamaka', recipientHint: 'd•••@gmail.com', reference: 'K7P2-QX9M',
  expiresAt: '2026-11-05T09:04:00.000Z', viewExpiresAt: '2026-11-04T10:34:00.000Z', ...overrides,
})
const records = (overrides: Record<string, unknown> = {}) => ({
  encounters: [{ id: 'enc-1', facilityId: 'f-1', encounterType: 'outpatient', status: 'completed', startedAt: '2026-10-20T09:00:00.000Z', endedAt: null }],
  notes: [{ id: 'note-1', encounterId: 'enc-1', facilityId: 'f-1', noteType: 'progress', title: 'Malaria review', status: 'signed', revisionNo: 1,
    content: 'Fever resolving.', signedAt: '2026-10-20T10:00:00.000Z' }],
  encountersMore: false, notesMore: false, importedRecords: [], importedRecordsMore: false, importedHealthProfile: null,
  // ehr-api's names (card-share-records.service.ts): medications and notes, not the profile's currentMedications and medicalNotes.
  healthProfile: { bloodGroup: 'O+', genotype: 'AS', allergies: 'Penicillin', chronicConditions: null, medications: null, notes: null },
  patientEntries: [{ id: 'pe-1', source: 'patient', kind: 'medicine', title: 'Metformin 500mg', facilityName: null, occurredOn: '2026-09-01',
    notes: null, createdAt: '2026-09-01T08:00:00.000Z', documents: [{ id: 'd-1', fileName: 'prescription.jpg', mediaType: 'image/jpeg', sizeBytes: 2048,
      status: 'available', scanStatus: 'clean', createdAt: '2026-09-01T08:00:00.000Z' }] }],
  patientEntriesMore: false, diagnoses: [], prescriptions: [], labRequests: [], vitals: [], documents: [], limit: 50, ...overrides,
})

interface Seen { path: string; method: string; body: unknown; headers: Headers; url: string; credentials: RequestCredentials | undefined }
type Handler = (path: string, method: string, body: unknown, headers: Headers) => Response | Promise<Response>

function receiverApi(handler: Handler): { api: CardReceiverApi; seen: Seen[] } {
  const seen: Seen[] = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const path = new URL(url).pathname.replace('/api/v1/', '/')
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) as unknown : null
    const headers = new Headers(init?.headers)
    seen.push({ path, method, body, headers, url, credentials: init?.credentials })
    return handler(path, method, body, headers)
  }) as typeof fetch
  return { api: createCardReceiverApi({ baseUrl: 'https://gateway.test', fetchImpl }), seen }
}

/** A backend serving the card routes, with each answer overridable. */
function served(overrides: Partial<Record<string, Handler>> = {}): Handler {
  return (path, method, body, headers) => {
    const own = overrides[`${method} ${path}`]
    if (own) return own(path, method, body, headers)
    if (path === '/card-share/availability') return new Response(null, { status: 204 })
    if (path === '/card-share/code') return json({ sentTo: 'd•••@gmail.com', expiresInSeconds: 600, resendAfterSeconds: 60 }, 202)
    if (path === '/card-share/verify') return json(card())
    if (path === '/card-share/view') return json(card())
    if (path === '/card-share/records') return json(records())
    if (path === '/card-share/end-view') return new Response(null, { status: 204 })
    if (path === '/card-share/stop') return new Response(null, { status: 204 })
    return problem(404, 'NOT_FOUND', `Cannot ${method} ${path}`)
  }
}

function open(at: string, handler: Handler, page: 'card' | 'stop' = 'card', reload?: () => void) {
  window.history.replaceState(null, '', at)
  const { api, seen } = receiverApi(handler)
  const view = render(page === 'card' ? <CardReceiverPage api={api} reload={reload} /> : <CardStopPage api={api} reload={reload} />)
  return { seen, view }
}

const tokenAnywhere = (seen: Seen[]) => seen.filter(item => item.url.includes(TOKEN) || JSON.stringify(item.body ?? null).includes(TOKEN)
  || [...item.headers.values()].some(value => value.includes(TOKEN)))
/** The token anywhere but a POST body: in an address or a header. */
const tokenOutsideBodies = (seen: Seen[]) => seen.filter(item => item.url.includes(TOKEN) || [...item.headers.values()].some(value => value.includes(TOKEN)))
const focused = () => document.activeElement
/** What stands under the card: blood group, genotype and allergies. */
const underCard = () => screen.getByRole('region', { name: 'Blood group, genotype and allergies' })
/** What a labelled detail reads, in a part of the page. */
const detail = (part: HTMLElement, label: string) => within(part).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent

async function startToCode(handler: Handler = served()) {
  const result = open(`/card#${TOKEN}`, handler)
  await screen.findByRole('heading', { level: 1, name: 'Open a shared Health ID card' })
  fireEvent.click(screen.getByRole('button', { name: 'Complete check' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Email me a code' })) })
  await screen.findByRole('heading', { level: 1, name: 'Enter the code we emailed' })
  return result
}

async function openCard(handler: Handler = served()) {
  const result = await startToCode(handler)
  await enterCode(screen.getByRole('textbox', { name: /Digit 1 of 6/ }), '482913')
  await screen.findByRole('heading', { level: 1, name: 'Chiamaka Obi’s Health ID card' })
  return result
}

beforeEach(() => { flag.on = true; document.cookie = 'hid_access_csrf=patient-csrf; path=/' })
afterEach(() => {
  vi.useRealTimers()
  document.cookie = 'hid_access_csrf=; path=/; max-age=0'
  window.history.replaceState(null, '', '/')
})

describe('while switched off', () => {
  it('is today\'s dormant page, sends nothing and leaves the address as it is', async () => {
    flag.on = false
    const { seen } = open(`/card#${TOKEN}`, served())
    expect(screen.getByRole('heading', { level: 1, name: 'This link can’t be opened' })).toBeTruthy()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(seen).toEqual([])
    expect(document.body.textContent).not.toContain(TOKEN)
  })

  it('stays dormant where the backend answers availability 404, and sends nothing else', async () => {
    const { seen } = open(`/card#${TOKEN}`, () => problem(404, 'NOT_FOUND', 'Cannot GET'))
    expect(await screen.findByRole('heading', { level: 1, name: 'This link can’t be opened' })).toBeTruthy()
    expect(seen.map(item => `${item.method} ${item.path}`)).toEqual(['GET /card-share/availability'])
    expect(tokenAnywhere(seen)).toEqual([])
  })
})

describe('opening the link', () => {
  it('takes the token out of the address at once, sends nothing about it on load, and asks before sending a code', async () => {
    const { seen } = open(`/card#${TOKEN}`, served())
    // Out of the address bar (and history) before anything else, the Turnstile check included.
    expect(window.location.hash).toBe('')
    expect(window.location.pathname).toBe('/card')
    const title = await screen.findByRole('heading', { level: 1, name: 'Open a shared Health ID card' })
    expect(document.title).toBe('Shared Health ID card · Health ID')
    expect(screen.getByText('Someone shared their Health ID card with you. To open it, we’ll email a 6-digit code to the address this link was sent to.')).toBeTruthy()
    expect(screen.getByText(/Read only\. The person who shared it is told each time it’s opened\. If this reached you by mistake, close this page\./)).toBeTruthy()
    expect(screen.getByText('On a shared computer, press End view when you’re done.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Complete check' }).getAttribute('data-action')).toBe('card-share-code')
    // The button waits for the security check.
    expect((screen.getByRole('button', { name: 'Email me a code' }) as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(focused()).toBe(title))
    expect(seen.map(item => `${item.method} ${item.path}`)).toEqual(['GET /card-share/availability'])
    expect(tokenAnywhere(seen)).toEqual([])
    // The privacy notice is linked; stopping the emails needs the stop link in the email, which this page doesn't have (review F2).
    expect(screen.getByRole('link', { name: 'How we use your email address' }).getAttribute('href')).toBe('/card/privacy')
    expect(screen.queryByRole('button', { name: 'Stop these emails' })).toBeNull()
    // The email is plain text: what stops it is an address, not a link called "Stop these emails".
    expect(screen.getByText('Don’t want these emails? In the email, open the address after “To stop getting these emails, go to”.')).toBeTruthy()
  })

  it('sends the token only in the code request\'s body, and says where the code went', async () => {
    const { seen } = await startToCode()
    const code = seen.find(item => item.path === '/card-share/code')!
    expect(code.method).toBe('POST')
    expect(code.body).toEqual({ token: TOKEN, turnstileToken: 'turnstile-token' })
    expect(code.url).toBe('https://gateway.test/api/v1/card-share/code')
    expect(tokenAnywhere(seen).map(item => item.path)).toEqual(['/card-share/code'])
    expect(tokenOutsideBodies(seen)).toEqual([])
    expect(screen.getByText('We sent a 6-digit code to d•••@gmail.com. It works for 10 minutes.')).toBeTruthy()
    // The security check is gone once used.
    expect(screen.queryByRole('button', { name: 'Complete check' })).toBeNull()
    await waitFor(() => expect(focused()).toBe(screen.getByRole('heading', { level: 1, name: 'Enter the code we emailed' })))
  })

  it('never calls auth/, never sends a patient\'s CSRF token, and keeps nothing in browser storage', async () => {
    const { seen } = await openCard()
    expect(seen.some(item => item.path.startsWith('/auth/'))).toBe(false)
    for (const item of seen) expect(item.headers.get('X-CSRF-Token'), item.path).toBeNull()
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('says the link is not complete for a token that is not one, and sends nothing for it', async () => {
    const { seen } = open('/card#not-a-token', served())
    expect(await screen.findByRole('heading', { level: 1, name: 'This link isn’t complete' })).toBeTruthy()
    expect(screen.getByText('Open it again from your email.')).toBeTruthy()
    expect(seen.map(item => item.path)).toEqual(['/card-share/availability'])
  })

  it('needs the link again after a reload: a bare /card shows no card and asks for nothing', async () => {
    const { seen } = open('/card', served())
    expect(await screen.findByRole('heading', { level: 1, name: 'Open the link in your email again' })).toBeTruthy()
    expect(screen.getByText('Each time you open the card, we email you a new code.')).toBeTruthy()
    expect(seen.map(item => item.path)).toEqual(['/card-share/availability'])
  })
})

describe('the refusals, in plain words', () => {
  const codeRefusals: Array<[Response, string]> = [
    [problem(400, 'CARD_SHARE_LINK_INVALID', 'x'), 'This link isn’t complete. Open it again from your email.'],
    [problem(400, 'TURNSTILE_VALIDATION_FAILED', 'x'), 'We couldn’t check this browser. Try again.'],
    [problem(410, 'CARD_SHARE_ENDED', 'x'), 'This card is no longer shared.'],
    [new Response(JSON.stringify({ code: 'CARD_SHARE_LOCKED', status: 429, retryAfterSeconds: 1800 }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1800' } }),
      'Too many wrong codes. Try again in 30 minutes.'],
    // The backend puts the wait in the problem body only, with no Retry-After header (review F6a).
    [json({ code: 'CARD_SHARE_LOCKED', status: 429, retryAfterSeconds: 1800 }, 429), 'Too many wrong codes. Try again in 30 minutes.'],
    [json({ code: 'CARD_SHARE_CODE_LIMITED', status: 429, retryAfterSeconds: 120 }, 429), 'Too many codes asked for. Try again in 2 minutes.'],
    [json({ code: 'CARD_SHARE_CODE_LIMITED', status: 429, retryAfterSeconds: 90 * 60 }, 429), 'Too many codes asked for. Try again in 90 minutes.'],
    // The day's limit: the wait runs to midnight in Lagos.
    [json({ code: 'CARD_SHARE_CODE_LIMITED', status: 429, retryAfterSeconds: 90 * 60 + 1 }, 429), 'Too many codes asked for today. Try again tomorrow.'],
    [problem(429, 'CARD_SHARE_CODE_LIMITED', 'x'), 'Too many codes asked for. Try again later.'],
    [problem(429, 'RATE_LIMITED', 'x'), 'Too many tries from this connection. Wait a minute and try again.'],
  ]
  it.each(codeRefusals)('asking for a code: %#', async (answer, words) => {
    open(`/card#${TOKEN}`, served({ 'POST /card-share/code': () => answer.clone() }))
    await screen.findByRole('heading', { level: 1, name: 'Open a shared Health ID card' })
    fireEvent.click(screen.getByRole('button', { name: 'Complete check' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Email me a code' })) })
    const alert = await screen.findByRole('alert')
    expect(shownText(alert)).toContain(words)
  })

  const verifyRefusals: Array<[Response, string]> = [
    // A right code entered in another browser counts as wrong (the backend's rule, review F6b), so the words say where to enter it.
    [json({ code: 'CARD_SHARE_CODE_WRONG', status: 400, attemptsLeft: 3 }, 400),
      'That code isn’t right. Check the newest email, and enter the code in the browser where you asked for it. 3 tries left.'],
    // The fifth wrong try: the code has stopped working.
    [json({ code: 'CARD_SHARE_CODE_WRONG', status: 400, attemptsLeft: 0 }, 400), 'That code has stopped working. Ask for a new one.'],
    [problem(410, 'CARD_SHARE_CODE_EXPIRED', 'x'), 'That code has stopped working. Ask for a new one.'],
    [problem(429, 'CARD_SHARE_LOCKED', 'x'), 'Too many wrong codes. Try again in an hour.'],
    [json({ code: 'CARD_SHARE_LOCKED', status: 429, retryAfterSeconds: 3540 }, 429), 'Too many wrong codes. Try again in 59 minutes.'],
  ]
  it.each(verifyRefusals)('entering the code: %#', async (answer, words) => {
    await startToCode(served({ 'POST /card-share/verify': () => answer.clone() }))
    await enterCode(screen.getByRole('textbox', { name: /Digit 1 of 6/ }), '000000')
    await waitFor(() => expect(document.body.textContent).toContain(words))
    expect(screen.queryByRole('heading', { name: /Health ID card$/ })).toBeNull()
  })

  it('clears everything when the link has ended by the time the code is entered', async () => {
    await startToCode(served({ 'POST /card-share/verify': () => problem(410, 'CARD_SHARE_ENDED', 'x') }))
    await enterCode(screen.getByRole('textbox', { name: /Digit 1 of 6/ }), '000000')
    expect(await screen.findByRole('heading', { level: 1, name: 'This card is no longer shared' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: /Digit 1 of 6/ })).toBeNull()
  })

  it('never shows a server\'s own words', async () => {
    open(`/card#${TOKEN}`, served({ 'POST /card-share/code': () => problem(500, 'SOMETHING', 'stack trace and secrets') }))
    await screen.findByRole('heading', { level: 1, name: 'Open a shared Health ID card' })
    fireEvent.click(screen.getByRole('button', { name: 'Complete check' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Email me a code' })) })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).not.toContain('stack trace')
  })
})

describe('the card', () => {
  it('shows the card and records, read only, and every read names this view', async () => {
    const { seen } = await openCard()
    const verify = seen.find(item => item.path === '/card-share/verify')!
    expect(verify.body).toEqual({ token: TOKEN, code: '482913' })
    expect(screen.getByText('HID-CHI4821')).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'Visits' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Clinical notes' })).toBeTruthy()
    expect(screen.getByText('Malaria review')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Health information they entered' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Records they added' })).toBeTruthy()
    expect(screen.getByText('Added by the patient. Not checked by a health worker.')).toBeTruthy()
    expect(screen.getByText('prescription.jpg')).toBeTruthy()
    // No download anywhere.
    expect(screen.queryByRole('button', { name: /Download/ })).toBeNull()
    expect(screen.queryByRole('link', { name: /Download/ })).toBeNull()
    expect(screen.getByText('Shared by')).toBeTruthy()
    expect(screen.getByText('Read only. Opened from an email sent to d•••@gmail.com. Chiamaka can see each time this page is opened.')).toBeTruthy()
    for (const read of seen.filter(item => ['/card-share/records', '/card-share/view'].includes(item.path))) {
      expect(read.headers.get('X-Card-View'), read.path).toBe(VIEW)
      expect(read.credentials).toBe('include')
    }
    expect(seen.some(item => item.path === '/card-share/records')).toBe(true)
  })

  it('reads the records under React StrictMode too (its rehearsal unmount must not abort the reads)', async () => {
    window.history.replaceState(null, '', `/card#${TOKEN}`)
    const { api, seen } = receiverApi(served())
    render(<StrictMode><CardReceiverPage api={api} /></StrictMode>)
    await screen.findByRole('heading', { level: 1, name: 'Open a shared Health ID card' })
    fireEvent.click(screen.getByRole('button', { name: 'Complete check' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Email me a code' })) })
    await enterCode(await screen.findByRole('textbox', { name: /Digit 1 of 6/ }), '482913')
    expect(await screen.findByRole('heading', { name: 'Visits' })).toBeTruthy()
    expect(seen.filter(item => item.path === '/card-share/records').length).toBeGreaterThan(0)
  })

  // A card-only answer (hid-system 0182): the three facts the patient entered, and every list empty.
  const cardOnly = (facts: { bloodGroup: string | null; genotype: string | null; allergies: string | null } | null, own: Partial<Record<string, Handler>> = {}) =>
    served({ 'POST /card-share/verify': () => json(card({ scope: 'card' })), 'GET /card-share/view': () => json(card({ scope: 'card' })),
      'GET /card-share/records': () => json(records({ encounters: [], notes: [], patientEntries: [], healthProfile: facts })), ...own })
  const NOT_CHECKED = 'Blood group, genotype and allergies were entered by the patient and have not been checked.'
  const NO_ALLERGIES_GIVEN = 'Allergies: not stated. This does not mean there are none.'

  it('shows only the card for a card-only link, and no records sections', async () => {
    await openCard(cardOnly({ bloodGroup: 'O+', genotype: 'AS', allergies: 'Penicillin' }))
    expect(screen.getByText('HID-CHI4821')).toBeTruthy()
    expect(await screen.findByText('Card only')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Visits' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Records they added' })).toBeNull()
    expect(screen.queryByText(/are not shown here/)).toBeNull()
  })

  it.each(['card', 'card_and_records'])('shows blood group, genotype and allergies in full under the card, as the patient wrote them: %s', async scope => {
    const allergies = 'Penicillin, sulfa drugs and peanuts;\nlatex (rash)'
    await openCard(served({ 'POST /card-share/verify': () => json(card({ scope })),
      'GET /card-share/records': () => json(records({ healthProfile: { bloodGroup: 'O+', genotype: 'AS', allergies, chronicConditions: null, medications: null, notes: null } })) }))
    await waitFor(() => expect(detail(underCard(), 'Allergies')).toBe(allergies))
    expect(detail(underCard(), 'Blood group')).toBe('O+')
    expect(detail(underCard(), 'Genotype')).toBe('AS')
    expect(within(underCard()).getByText(NOT_CHECKED)).toBeTruthy()
    expect(within(underCard()).queryByText(NO_ALLERGIES_GIVEN)).toBeNull()
  })

  it('shows “No known allergies” as the patient wrote it, not as allergies not stated', async () => {
    await openCard(cardOnly({ bloodGroup: null, genotype: null, allergies: 'No known allergies' }))
    await waitFor(() => expect(detail(underCard(), 'Allergies')).toBe('No known allergies'))
    expect(detail(underCard(), 'Blood group')).toBe('Not stated')
    expect(screen.queryByText(NO_ALLERGIES_GIVEN)).toBeNull()
  })

  it.each([['none of the three given', { bloodGroup: null, genotype: null, allergies: null }], ['nothing entered at all', null],
    ['no allergies given', { bloodGroup: 'O+', genotype: 'AS', allergies: null }]])(
    'says allergies not stated does not mean there are none, once the read has worked: %s', async (_name, facts) => {
      let answer: (response: Response) => void = () => undefined
      await openCard(cardOnly(facts, { 'GET /card-share/records': () => new Promise<Response>(resolve => { answer = resolve }) }))
      expect(screen.getByText('Loading blood group, genotype and allergies…')).toBeTruthy()
      expect(screen.queryByText(NO_ALLERGIES_GIVEN)).toBeNull()
      await act(async () => { answer(json(records({ encounters: [], notes: [], patientEntries: [], healthProfile: facts }))) })
      expect(await screen.findByText(NO_ALLERGIES_GIVEN)).toBeTruthy()
      expect(screen.getByText(NOT_CHECKED)).toBeTruthy()
      expect(screen.queryByText('Loading blood group, genotype and allergies…')).toBeNull()
    })

  // Until the patient saves health information here, their own Home card shows what their old account held: so does this.
  const OLD = { blood_group: ' O- ', genotype: 'SS', allergies: 'Penicillin;\npeanuts (rash)', medical_notes: 'x' }
  const theirOld = (own: Record<string, unknown>, scope = 'card') => served({ 'POST /card-share/verify': () => json(card({ scope })), 'GET /card-share/view': () => json(card({ scope })),
    'GET /card-share/records': () => json(records({ encounters: [], notes: [], patientEntries: [], healthProfile: null, ...own })) })
  const FROM_OLD = ', from their old Health ID account'

  it.each(['card', 'card_and_records'])('shows the three facts of their old account, said to be from there, while they have saved nothing here: %s', async scope => {
    await openCard(theirOld({ importedHealthProfile: { content: OLD, updatedAt: null } }, scope))
    await waitFor(() => expect(detail(underCard(), `Allergies${FROM_OLD}`)).toBe('Penicillin;\npeanuts (rash)'))
    expect(detail(underCard(), `Blood group${FROM_OLD}`)).toBe('O-')
    expect(detail(underCard(), `Genotype${FROM_OLD}`)).toBe('SS')
    expect(within(underCard()).getByText(NOT_CHECKED)).toBeTruthy()
    expect(screen.queryByText(NO_ALLERGIES_GIVEN)).toBeNull()
    expect(within(underCard()).queryByText('Not stated')).toBeNull()
    // The card above says the same as the facts under it.
    expect(document.body.textContent).toContain('all allergies: Penicillin, Peanuts (rash).')
  })

  it('says each fact their old account doesn’t hold is not stated, allergies too', async () => {
    await openCard(theirOld({ importedHealthProfile: { content: { ...OLD, blood_group: 'unknown', allergies: ' ' }, updatedAt: null } }))
    await waitFor(() => expect(detail(underCard(), `Genotype${FROM_OLD}`)).toBe('SS'))
    expect(detail(underCard(), 'Blood group')).toBe('Not stated')
    expect(screen.getByText(NO_ALLERGIES_GIVEN)).toBeTruthy()
  })

  it.each([['saved here, with allergies left empty', { bloodGroup: 'O+', genotype: null, allergies: null }],
    ['saved here, every field left empty', { bloodGroup: null, genotype: null, allergies: null, chronicConditions: null, medications: null, notes: null }],
    ['sent without its allergies', { bloodGroup: 'O+', genotype: 'AS' }]])('never mixes in their old account once they have saved: %s', async (_how, healthProfile) => {
    await openCard(theirOld({ healthProfile, importedHealthProfile: { content: OLD, updatedAt: null } }))
    await waitFor(() => expect(within(underCard()).getByText(NOT_CHECKED)).toBeTruthy())
    expect(underCard().textContent).not.toMatch(/old Health ID account|Penicillin|SS/)
  })

  it('says so on a card-only link when their old account’s health information can’t be read, and that this doesn’t mean there is none', async () => {
    await openCard(theirOld({ importedHealthProfile: { allergies: 'Penicillin' } }))
    expect(await screen.findByText('We couldn’t show the health information from their old Health ID account. This does not mean there is none.')).toBeTruthy()
    expect(screen.getByText(NO_ALLERGIES_GIVEN)).toBeTruthy()
  })

  it('says it once on a card-and-records link, with the records', async () => {
    await openCard(theirOld({ importedHealthProfile: { allergies: 'Penicillin' } }, 'card_and_records'))
    expect(await screen.findAllByText('We couldn’t show the health information from their old Health ID account. This does not mean there is none.')).toHaveLength(1)
  })

  it('says allergies are not available, never not stated, when the answer left them out', async () => {
    await openCard(served({ 'POST /card-share/verify': () => json(card({ scope: 'card' })),
      'GET /card-share/records': () => json(records({ encounters: [], notes: [], patientEntries: [], healthProfile: { bloodGroup: null, genotype: null } })) }))
    await waitFor(() => expect(detail(underCard(), 'Allergies')).toBe('Not available'))
    expect(screen.queryByText(NO_ALLERGIES_GIVEN)).toBeNull()
  })

  it('does not say nothing was entered when the answer carries no health information at all', async () => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ healthProfile: undefined })) }))
    const entered = (await screen.findByRole('heading', { name: 'Health information they entered' })).closest('section')!
    expect(detail(entered, 'Allergies')).toBe('Not available')
    expect(shownText(document.body)).not.toMatch(/They haven’t entered any|not stated/)
  })

  it.each(['card', 'card_and_records'])('says so when they can’t be loaded, on the card too: %s', async scope => {
    await openCard(served({ 'POST /card-share/verify': () => json(card({ scope })), 'GET /card-share/records': () => problem(503, 'UPSTREAM_UNAVAILABLE', 'x') }))
    const alerts = await screen.findAllByRole('alert')
    expect(alerts.map(shownText)).toContain('We couldn’t load blood group, genotype and allergies. Close the card and open the link again.')
    expect(alerts).toHaveLength(scope === 'card' ? 1 : 2)
    expect(screen.getByText('Health details unavailable')).toBeTruthy()
    expect(screen.queryByText(NO_ALLERGIES_GIVEN)).toBeNull()
    expect(screen.queryByText(NOT_CHECKED)).toBeNull()
  })

  it('says what a card with records leaves out, and where only the newest 50 are shown', async () => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ encountersMore: true, notesMore: true, importedRecordsMore: true,
      importedRecords: [older()] })) }))
    expect(await screen.findByText('Diagnoses, prescriptions, lab results and vital signs kept by hospitals are not shown here.')).toBeTruthy()
    // Under each of the three lists that was cut, and not under the records they added.
    expect(screen.getAllByText('Only the newest 50 are shown.')).toHaveLength(3)
    for (const name of ['Visits', 'Clinical notes']) {
      expect(within(screen.getByRole('heading', { name }).closest('section')!).getByText('Only the newest 50 are shown.'), name).toBeTruthy()
    }
  })

  it('does not say only the newest 50 are shown where the answer holds them all', async () => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ importedRecords: [older()] })) }))
    expect(await screen.findByRole('heading', { name: 'Older health records' })).toBeTruthy()
    expect(screen.queryByText('Only the newest 50 are shown.')).toBeNull()
  })

  // hid-system 0182: a file on an older record carries its id, name and type only, as nothing opens from this page.
  const older = (overrides: Record<string, unknown> = {}) => ({ id: 'ir-1', origin: 'patient-provided', currentVersionId: 'v-1', title: 'Clinic letter', category: 'visit', infoType: null,
    createdAt: '2020-03-04T08:00:00.000Z', updatedAt: '2020-03-04T08:00:00.000Z',
    versions: [{ id: 'v-1', versionNo: 1, origin: 'patient-provided', createdAt: '2020-03-04T08:00:00.000Z', record: null, notes: 'Seen for a cough', structuredData: null, transcriptionText: null }],
    files: [{ id: 'f-1', fileName: 'letter.pdf', mediaType: 'application/pdf' }], ...overrides })

  it('shows older records whose files carry only a name and a type, and never says a file is waiting for a check', async () => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ importedRecords: [older()] })) }))
    expect(await screen.findByText('Clinic letter')).toBeTruthy()
    expect(screen.getByText('letter.pdf')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/still being checked|failed our safety check/)
    expect(screen.queryByText(/We couldn’t show older records/)).toBeNull()
  })

  it.each([['one that can’t be read', [{ id: 'ir-1' }]], ['not a list', 'none']])('says so when older records can’t be read: %s', async (_name, importedRecords) => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ importedRecords })) }))
    expect(await screen.findByText('We couldn’t show older records. This does not mean there are none.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Visits' })).toBeTruthy()
  })

  it('names a scan or X-ray they added as one, as “Add a record” does', async () => {
    const entry = records().patientEntries[0]!
    await openCard(served({ 'GET /card-share/records': () => json(records({ patientEntries: [
      { ...entry, id: 'pe-1', kind: 'imaging', title: 'Chest X-ray' }, { ...entry, id: 'pe-2', kind: 'vaccination', title: 'Tetanus' }] })) }))
    const line = async (title: string) => (await screen.findByText(title)).nextElementSibling?.textContent
    expect(await line('Chest X-ray')).toContain('Scan or X-ray')
    expect(await line('Tetanus')).toContain('Vaccine')
  })

  it('names imported paper records as that, with the day they were added and no status: they are not a visit', async () => {
    const visit = records().encounters[0]!
    await openCard(served({ 'GET /card-share/records': () => json(records({ encounters: [{ ...visit, importedPaperRecords: false },
      { ...visit, id: 'enc-2', encounterType: 'other', startedAt: '2026-10-02T09:00:00.000Z', importedPaperRecords: true }] })) }))
    const paper = (await screen.findByText('Imported paper records')).closest('li')!
    expect(paper.textContent).toBe('Imported paper recordsAdded 2 Oct 2026')
  })

  it('says until when the link works and when this page closes, with the time', async () => {
    const viewExpiresAt = new Date(Date.now() + 30 * 60_000).toISOString()
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString()
    await openCard(served({ 'POST /card-share/verify': () => json(card({ viewExpiresAt, expiresAt })), 'GET /card-share/view': () => json(card({ viewExpiresAt, expiresAt })) }))
    const value = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
    // The person who opens it can be anywhere, so each time says which clock it is on, as the email does.
    expect(value('Until')).toBe(`${formatDateTime(expiresAt)} (Lagos time)`)
    expect(value('This page closes')).toMatch(/\d{2}:\d{2} \(Lagos time\)$/)
    expect(formatDateTime(viewExpiresAt)).toContain(value('This page closes')!.replace(' (Lagos time)', '').slice(-5))
  })

  it('never asks for a photo: the backend shares none, so the card face shows initials (review F5)', async () => {
    const { seen } = await openCard(served({ 'POST /card-share/verify': () => json(card({ card: { fullName: 'Chiamaka Obi', healthId: 'HID-CHI4821', ninVerified: true, hasPhoto: true } })) }))
    await screen.findByRole('heading', { name: 'Visits' })
    expect(seen.some(item => item.path === '/card-share/photo')).toBe(false)
  })

  it('names who shared it by the backend\'s sharedByFirstName', async () => {
    await openCard(served({ 'POST /card-share/verify': () => json(card({ sharedByFirstName: 'Chi' })) }))
    expect(screen.getByText('Read only. Opened from an email sent to d•••@gmail.com. Chi can see each time this page is opened.')).toBeTruthy()
  })

  it('shows the medicines and other notes the patient entered, from ehr-api\'s own names (review F3)', async () => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ healthProfile: { bloodGroup: 'O+', genotype: 'AS', allergies: 'Penicillin',
      chronicConditions: 'Type 2 diabetes', medications: 'Metformin 500 mg', notes: 'Prefers a female doctor' } })) }))
    await screen.findByRole('heading', { name: 'Health information they entered' })
    const term = (label: string) => detail(screen.getByRole('heading', { name: 'Health information they entered' }).closest('section')!, label)
    expect(term('Medicines they take now')).toBe('Metformin 500 mg')
    expect(term('Long-term conditions')).toBe('Type 2 diabetes')
    expect(term('Other notes')).toBe('Prefers a female doctor')
  })

  it('says "Not available", not "Not stated", for a field the answer left out', async () => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ healthProfile: { bloodGroup: 'O+', genotype: null, allergies: 'Penicillin' } })) }))
    await screen.findByRole('heading', { name: 'Health information they entered' })
    const term = (label: string) => detail(screen.getByRole('heading', { name: 'Health information they entered' }).closest('section')!, label)
    expect(term('Genotype')).toBe('Not stated')
    expect(term('Medicines they take now')).toBe('Not available')
    expect(term('Other notes')).toBe('Not available')
  })

  it('ends the view on End view, clears the screen and says how to open it again', async () => {
    const { seen } = await openCard()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'End view' })) })
    const end = seen.find(item => item.path === '/card-share/end-view')!
    expect(end.method).toBe('POST')
    expect(end.headers.get('X-Card-View')).toBe(VIEW)
    expect(await screen.findByRole('heading', { level: 1, name: 'You closed the card' })).toBeTruthy()
    expect(screen.getByText('To open it again, use the link in your email. We’ll send a new code.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('HID-CHI4821')
  })

  /** The card is off the page, and the page says how to see it again if the link still works. */
  const expectClosed = async () => {
    expect(await screen.findByRole('heading', { level: 1, name: 'This card has closed' })).toBeTruthy()
    expect(screen.getByText('If it’s still shared with you, open the link in your email again and we’ll send a new code.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('HID-CHI4821')
    expect(document.body.textContent).not.toContain('Malaria review')
  }

  // The backend answers 410 for every cause alike (the link ended, the time ran out, closed, opened again elsewhere), so
  // the page names none of them. A 404, the routes switched off meanwhile, is the end of the view too.
  it.each([['410', problem(410, 'CARD_SHARE_VIEW_ENDED', 'x')], ['410 with another code', problem(410, 'GONE', 'x')], ['404', problem(404, 'NOT_FOUND', 'x')]])(
    'checks every 30 seconds and clears the screen once the view is over: %s', async (_name, answer) => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      let over = false
      await openCard(served({ 'GET /card-share/view': () => over ? answer.clone() : json(card()) }))
      await screen.findByText('Malaria review')
      over = true
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
      await expectClosed()
    })

  it('keeps the card when a check fails for a moment', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await openCard(served({ 'GET /card-share/view': () => problem(503, 'UPSTREAM_UNAVAILABLE', 'x') }))
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.getByText('HID-CHI4821')).toBeTruthy()
  })

  it('clears the card when its time is up, even with no connection', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // The link ends 26 minutes before the view would: the card closes with it, and says so.
    const own = { viewExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), expiresAt: new Date(Date.now() + 4 * 60_000).toISOString() }
    await openCard(served({ 'POST /card-share/verify': () => json(card(own)), 'GET /card-share/view': () => { throw new TypeError('offline') } }))
    expect(formatDateTime(own.expiresAt)).toContain(screen.getByText('This page closes').nextElementSibling!.textContent!.replace(' (Lagos time)', '').slice(-5))
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000) })
    expect(screen.getByText('HID-CHI4821')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    await expectClosed()
  })

  it('clears a covered card when its time is up too, so it can’t be shown again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const own = { viewExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }
    await openCard(served({ 'POST /card-share/verify': () => json(card(own)), 'GET /card-share/view': () => { throw new TypeError('offline') } }))
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60_000) })
    expect(screen.getByRole('heading', { level: 1, name: 'Still there?' })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000 + 1000) })
    await expectClosed()
    expect(screen.queryByRole('button', { name: 'Show the card again' })).toBeNull()
  })

  it.each([['days ahead', -86_400_000], ['29 minutes ahead', 60_000], ['an hour behind', 90 * 60_000]])(
    'counts 30 minutes from the opening, whatever this device’s clock says (%s)', async (_clock, untilTheirs) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const own = { viewExpiresAt: new Date(Date.now() + untilTheirs).toISOString(), expiresAt: new Date(Date.now() + untilTheirs + 86_400_000).toISOString() }
    await openCard(served({ 'POST /card-share/verify': () => json(card(own)), 'GET /card-share/view': () => { throw new TypeError('offline') } }))
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000) })
    expect(screen.getByText('HID-CHI4821')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(25 * 60_000) })
    expect(screen.getByRole('button', { name: 'Show the card again' })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    await expectClosed()
  })

  it('awake again with no connection after its time was up: cleared at the next check', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await openCard(served({ 'GET /card-share/view': () => { throw new TypeError('offline') } }))
    // The device slept: the clock went on, the timers didn't, and nothing says that the page is back in view.
    vi.setSystemTime(Date.now() + 40 * 60_000)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    await expectClosed()
  })

  it.each([['left out', undefined], ['null', null], ['not lists', 'none']])('parts of the records that are %s are said not to be shown, never that there are none', async (_how, value) => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ encounters: value, notes: value, patientEntries: value, importedRecords: value,
      importedHealthProfile: { allergies: 'Penicillin' } })) }))
    for (const part of ['visits', 'clinical notes', 'the records they added', 'older records', 'the health information from their old Health ID account']) {
      expect(await screen.findByText(`We couldn’t show ${part}. This does not mean there ${part.startsWith('the health') ? 'is' : 'are'} none.`)).toBeTruthy()
    }
    for (const none of ['No visits yet.', 'No signed notes yet.', 'They haven’t added any.']) expect(screen.queryByText(none)).toBeNull()
  })

  it.each([['none', null], ['one with every field empty', { content: { allergies: '', bloodGroup: null }, updatedAt: null }],
    ['one that holds only blood group “Unknown”', { content: { blood_group: 'Unknown', allergies: null }, updatedAt: null }]])('no older health profile (%s) needs no words', async (_how, importedHealthProfile) => {
    await openCard(served({ 'GET /card-share/records': () => json(records({ importedHealthProfile })) }))
    await screen.findByText('Malaria review')
    expect(document.body.textContent).not.toContain('We couldn’t show')
  })

  it('covers the card after 5 minutes idle, until the person asks to see it again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await openCard()
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000) })
    const cover = await screen.findByRole('heading', { level: 1, name: 'Still there?' })
    expect(document.body.textContent).not.toContain('HID-CHI4821')
    await waitFor(() => expect(focused()).toBe(cover))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show the card again' })) })
    expect(await screen.findByText('HID-CHI4821')).toBeTruthy()
  })

  it('clears the card when the page is left, and does not show it again from the back-forward cache', async () => {
    await openCard()
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(document.body.textContent).not.toContain('HID-CHI4821')
    await expectClosed()
  })
})

describe('Stop these emails', () => {
  // The backend's stop token (card-links.service.ts STOP_TOKEN): a uuid, a dot, and 43 base64url characters. It is not
  // the card's token: E5 and E6 link to /card/stop#<stopToken> (review F2).
  const STOP_TOKEN = '3f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f.Zq8Lm2Vt7RwYz5NcBd8FgHs4Ae6UoP1qR2sT3uVk3Jx'

  it('opens from the email\'s own link, /card/stop#<stopToken>, takes it out of the address, and stops on a press', async () => {
    const { seen } = open(`/card/stop#${STOP_TOKEN}`, served(), 'stop')
    expect(window.location.hash).toBe('')
    const heading = await screen.findByRole('heading', { level: 1, name: 'Stop these emails' })
    await waitFor(() => expect(focused()).toBe(heading))
    expect(screen.getByText('We won’t send Health ID card links or codes to this address again, and any card link sent to it ends.')).toBeTruthy()
    // Nothing is sent until the person presses the button: a mail scanner that loads the page stops nothing.
    expect(seen.map(item => item.path)).toEqual(['/card-share/availability'])
    // The backend's stop takes no security check, so none is shown (and none is sent: it would be refused as an unknown field).
    expect(screen.queryByRole('button', { name: 'Complete check' })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop these emails' })) })
    expect(await screen.findByRole('heading', { level: 1, name: 'We’ve stopped these emails' })).toBeTruthy()
    // Support lifts a stop only for the mailbox itself, by the reference in one of its emails.
    expect(shownText(screen.getByRole('main'))).toContain('To get them again, email support@healthidentitydirectory.com from this address and give the reference from one of the emails.')
    const stop = seen.find(item => item.path === '/card-share/stop')!
    expect(stop.method).toBe('POST')
    expect(stop.body).toEqual({ stopToken: STOP_TOKEN })
    expect(stop.url).toBe('https://gateway.test/api/v1/card-share/stop')
    expect(seen.filter(item => item.url.includes(STOP_TOKEN) || [...item.headers.values()].some(value => value.includes(STOP_TOKEN)))).toEqual([])
  })

  it('says the link is not complete for a card token or anything else that is not a stop token, and sends nothing for it', async () => {
    const { seen } = open(`/card/stop#${TOKEN}`, served(), 'stop')
    expect(await screen.findByRole('heading', { level: 1, name: 'This link isn’t complete' })).toBeTruthy()
    expect(seen.map(item => item.path)).toEqual(['/card-share/availability'])
  })

  it('says so in plain words when the stop is refused, and lets the person try again', async () => {
    open(`/card/stop#${STOP_TOKEN}`, served({ 'POST /card-share/stop': () => problem(400, 'CARD_SHARE_LINK_INVALID', 'server words') }), 'stop')
    await screen.findByRole('heading', { level: 1, name: 'Stop these emails' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop these emails' })) })
    const alert = await screen.findByRole('alert')
    expect(shownText(alert)).toBe('This link isn’t complete. Open it again from your email.')
    expect(alert.textContent).not.toContain('server words')
  })

  it('is dormant while switched off', async () => {
    flag.on = false
    const { seen } = open(`/card/stop#${STOP_TOKEN}`, served(), 'stop')
    expect(screen.getByRole('heading', { level: 1, name: 'This link can’t be opened' })).toBeTruthy()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(seen).toEqual([])
  })
})

describe('the privacy notice', () => {
  const openNotice = (handler: Handler) => {
    const { api, seen } = receiverApi(handler)
    render(<CardPrivacyPage api={api} />)
    return seen
  }

  it('is dormant while switched off, and sends nothing', async () => {
    flag.on = false
    const seen = openNotice(served())
    expect(screen.getByRole('heading', { level: 1, name: 'This link can’t be opened' })).toBeTruthy()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(seen).toEqual([])
    expect(document.title).toBe('Link can’t be opened · Health ID')
  })

  it('stays dormant where the backend does not serve card links', async () => {
    const seen = openNotice(() => problem(404, 'NOT_FOUND', 'Cannot GET'))
    expect(screen.queryByRole('heading', { name: 'How we use your email address' })).toBeNull()
    expect(await screen.findByRole('heading', { level: 1, name: 'This link can’t be opened' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('How we use your email address')
    expect(seen.map(item => `${item.method} ${item.path}`)).toEqual(['GET /card-share/availability'])
  })

  it('says so when Health ID cannot be reached, and opens on Try again', async () => {
    let reachable = false
    openNotice(served({ 'GET /card-share/availability': () => reachable ? new Response(null, { status: 204 }) : problem(503, 'UPSTREAM_UNAVAILABLE', 'x') }))
    expect(await screen.findByRole('heading', { level: 1, name: 'We couldn’t reach Health ID' })).toBeTruthy()
    reachable = true
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'How we use your email address' })).toBeTruthy()
  })

  it('says why the address is used, how long it is kept, and how to ask', async () => {
    openNotice(served())
    expect(await screen.findByRole('heading', { level: 1, name: 'How we use your email address' })).toBeTruthy()
    const main = screen.getByRole('main')
    for (const words of ['Network details from when a code is asked for, and from when the card is opened, are deleted after 30 days.',
      'If you stop these emails, your address is kept in scrambled form for as long as the stop lasts.',
      'open the address after “To stop getting these emails, go to”', '30 days', '12 months', 'support@healthidentitydirectory.com', 'Cloudflare', 'Amazon SES', 'Brevo', 'Sentry']) {
      expect(main.textContent, words).toContain(words)
    }
  })
})

describe('the same link opened again in the same tab', () => {
  // Following the link again from the email only changes what is after #, which loads nothing by itself.
  it.each(['card', 'stop'] as const)('loads the page again to read it: %s', async page => {
    const again = vi.fn()
    open(page === 'card' ? '/card' : '/card/stop', served(), page, again)
    await screen.findByRole('heading', { level: 1 })
    act(() => { window.history.replaceState(null, '', `${window.location.pathname}#`); window.dispatchEvent(new HashChangeEvent('hashchange')) })
    expect(again).not.toHaveBeenCalled()
    act(() => { window.history.replaceState(null, '', `${window.location.pathname}#${TOKEN}`); window.dispatchEvent(new HashChangeEvent('hashchange')) })
    expect(again).toHaveBeenCalledTimes(1)
  })
})

describe('a code that stopped working', () => {
  // The backend takes no request for a new code in the 60 seconds after the last, so the button waits for that minute.
  it.each([['after the fifth wrong try', () => json({ code: 'CARD_SHARE_CODE_WRONG', status: 400, attemptsLeft: 0 }, 400)],
    ['when the code ran out', () => problem(410, 'CARD_SHARE_CODE_EXPIRED', 'x')]])('offers a new code once the minute is over, not before: %s', async (_when, refused) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await startToCode(served({ 'POST /card-share/verify': refused }))
    await enterCode(screen.getByRole('textbox', { name: /Digit 1 of 6/ }), '111111')
    expect(await screen.findByText('That code has stopped working. Ask for a new one.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send a new code' })).toBeNull()
    // Its email is of no more use, so nothing sends them to look for it.
    expect(screen.getByText('You can ask for a new code in a minute.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Check your spam folder')
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    fireEvent.click(screen.getByRole('button', { name: 'Send a new code' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Open a shared Health ID card' })).toBeTruthy()
  })

  it('waits before offering a new code while tries are left', async () => {
    await startToCode(served({ 'POST /card-share/verify': () => json({ code: 'CARD_SHARE_CODE_WRONG', status: 400, attemptsLeft: 1 }, 400) }))
    await enterCode(screen.getByRole('textbox', { name: /Digit 1 of 6/ }), '111111')
    await waitFor(() => expect(document.body.textContent).toContain('1 try left.'))
    expect(screen.queryByRole('button', { name: 'Send a new code' })).toBeNull()
  })

})

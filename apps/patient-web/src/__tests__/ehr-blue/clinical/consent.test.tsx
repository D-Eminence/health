import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dropOfferedHealthId, offerHealthId, offeredHealthId } from '../../../ehr-blue/clinical/consent/access'
import { ConsentWorkspace, consentStatus } from '../../../ehr-blue/clinical/consent/ConsentWorkspace'
import { formatWhen } from '../../../ehr-blue/clinical/parts/format'
import { FACILITY_ID, PATIENT_HID, PATIENT_ID, activePatient, allowedLookup, deniedLookup, labelled, renderPage } from './harness'

/**
 * External record access: today's access requests (list, outcomes, Close access), a new request and the patient PIN,
 * drawn as the design's list, create and record pages. Everything is fictional.
 */

const api = vi.hoisted(() => ({
  lookupPatient: vi.fn(), consentStatus: vi.fn(), listAccessRequests: vi.fn(), requestAccess: vi.fn(), verifyPin: vi.fn(), closeGrant: vi.fn(),
  breakGlass: vi.fn(), sharedWithMe: vi.fn(), staffShareInvitations: vi.fn(), acceptShareInvitation: vi.fn(),
}))
const staff = vi.hoisted(() => ({ permissions: [] as string[], activePatient: null as unknown, setActivePatient: vi.fn((_value: unknown) => true) }))
const session = vi.hoisted(() => ({
  staffSessionGeneration: vi.fn(() => 3), untilStaffSessionReady: vi.fn(async (_sentIn: number) => {}),
  staffSessionSignal: vi.fn(() => new AbortController().signal),
}))

vi.mock('../../../staff/api', async () => ({
  staffApi: api,
  isAllowedPatientLookup: (await import('./harness')).isAllowedPatientLookup,
  ACCESS_REQUEST_STATUSES: ['pending', 'approved', 'denied', 'revoked', 'expired'],
  ACCESS_OUTCOME_FILTERS: ['active', 'closed'],
}))
vi.mock('../../../staff/App', async () => {
  const harness = await import('./harness')
  return { useStaff: () => harness.staffValue(staff as never) }
})
vi.mock('../../../staff/session', () => session)

/** Today's sentence for a request sent (Patients.tsx:184). */
const SENT = 'Access request sent. The patient must approve it before records are available.'
const ALL = ['identity.patient.read', 'identity.consent.write', 'identity.patient-access-pin.verify', 'identity.break-glass.write', 'ehr.encounter.read', 'ehr.note.read']

function request(overrides: Record<string, unknown> = {}) {
  return {
    accessRequestId: 'r0000000-0000-4000-8000-000000000001', patientId: PATIENT_ID, scope: 'read_records', purposeOfUse: 'direct-care',
    reason: 'Follow-up consultation', status: 'pending', requestedDurationMinutes: 30, requestedAt: '2026-10-30T09:00:00.000Z',
    approvedAt: null, deniedAt: null, deniedReason: null, ...overrides,
  }
}

const ACTIVE = request({
  accessRequestId: 'r0000000-0000-4000-8000-000000000002', reason: 'Review of results', status: 'approved', effectiveStatus: 'active',
  approvedAt: '2026-10-30T09:05:00.000Z', consentGrantId: 'grant-1', grantExpiresAt: '2026-10-30T10:05:00.000Z', authorizationMethod: 'patient_approval',
})
const DENIED = request({
  accessRequestId: 'r0000000-0000-4000-8000-000000000003', reason: 'Medication review', status: 'denied', deniedAt: '2026-10-30T09:10:00.000Z',
  deniedReason: 'Not my clinician', effectiveStatus: 'denied',
})

beforeEach(() => {
  vi.clearAllMocks()
  dropOfferedHealthId()
  staff.permissions = [...ALL]
  staff.activePatient = null
  staff.setActivePatient.mockImplementation(value => { staff.activePatient = value; return true })
  session.staffSessionGeneration.mockReturnValue(3)
  session.untilStaffSessionReady.mockResolvedValue(undefined)
  api.listAccessRequests.mockResolvedValue([request(), ACTIVE, DENIED])
  api.requestAccess.mockResolvedValue(request())
  api.verifyPin.mockResolvedValue({ accessRequestId: 'r1', consentGrantId: 'grant-1', patientId: PATIENT_ID, status: 'active', expiresAt: '2026-10-30T12:00:00.000Z' })
  api.lookupPatient.mockResolvedValue(allowedLookup)
  api.closeGrant.mockResolvedValue({})
  api.breakGlass.mockResolvedValue({ accessRequestId: 'request-9', consentGrantId: 'grant-9', patientId: PATIENT_ID, status: 'active', expiresAt: '2026-10-30T12:00:00.000Z' })
  api.consentStatus.mockResolvedValue({ writeAllowed: true })
  api.sharedWithMe.mockResolvedValue([])
  api.staffShareInvitations.mockResolvedValue({ eligible: true, items: [] })
})

function open(rest = '') {
  return renderPage(<ConsentWorkspace />, 'consent', rest)
}

function where() {
  return screen.queryByTestId('elsewhere')?.textContent ?? null
}

const SEND = 'Send access request'
const REASON = labelled('Clinical reason')
const PIN = labelled('Patient access PIN')
const OPEN_WITH_PIN = 'Verify PIN and open'
/** The list: a kasuwa list of rows, each a link to its request (once a table). */
const list = () => screen.findByRole('list', { name: 'Access requests' })
/** What an alert shows, without the visually hidden intent label ("Error: ") a kasuwa Alert reads out first. */
function shownText(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove()
  return copy.textContent ?? ''
}

describe('Access requests list (once External record access)', () => {
  it('is live, titled as the sidebar names it, and lists this facility’s requests with today’s outcomes', async () => {
    expect(consentStatus).toBe('live')
    open()
    expect(screen.getByRole('heading', { level: 1, name: 'Access requests' })).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Loading requests' })).toBeTruthy()
    const rows = await list()
    expect(api.listAccessRequests).toHaveBeenCalledWith(FACILITY_ID, undefined)
    expect(within(rows).getByRole('link', { name: /^Follow-up consultation/ }).getAttribute('href')).toBe('/provider/requests/r0000000-0000-4000-8000-000000000001')
    expect(within(rows).getAllByText(/^Patient \(name not shown\) · /)).toHaveLength(3)
    expect(within(rows).getByText('Waiting for the patient')).toBeTruthy()
    expect(within(rows).getByText('Access active')).toBeTruthy()
    expect(within(rows).getByText('Denied by the patient')).toBeTruthy()
    // When it was requested, as today's list shows (AccessRequests.tsx:123), then today's extras after the status
    // (AccessRequests.tsx:123-125): how it was given, until when, the patient's reason.
    expect(within(rows).getByText(`Patient (name not shown) · Can view records · requested ${formatWhen('2026-10-30T09:00:00.000Z')} · Patient approval · until ${formatWhen('2026-10-30T10:05:00.000Z')}`)).toBeTruthy()
    expect(within(rows).getByText(`Patient (name not shown) · Can view records · requested ${formatWhen('2026-10-30T09:00:00.000Z')} · Not my clinician`)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/updated/i)
    // No patient name or Health ID anywhere on the list.
    expect(document.body.textContent).not.toContain(PATIENT_HID)
  })

  it('says, as classic did, that a pending request never grants record access, and nothing about another facility', async () => {
    open()
    // Classic's whole lede (AccessRequests.tsx:108), which ends with the pending-request sentence.
    expect(screen.getByText('Requests are scoped to your active facility and staff account. A pending request never grants record access.')).toBeTruthy()
    await list()
    expect(document.body.textContent).not.toMatch(/another facility/i)
  })

  // The quick view and "Create record" were replaced: each row opens its request; "Ask for access" opens a new one.
  it('opens a request from its row, and Ask for access goes to the new request', async () => {
    open()
    fireEvent.click(within(await list()).getByRole('link', { name: /^Review of results/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Access request · Patient (name not shown)' })).toBeTruthy()
    expect(screen.getAllByText('Can view records').length).toBeGreaterThan(0)
  })

  it('puts Patient PIN first and Ask for access last, the one primary action, with today’s PIN name and lede', () => {
    open()
    // Today's method names (Patients.tsx:238) and lede (AccessRequests.tsx:108).
    expect(screen.getByText('Requests are scoped to your active facility and staff account. A pending request never grants record access.')).toBeTruthy()
    const ask = screen.getByRole('link', { name: 'Ask for access' })
    const pin = screen.getByRole('link', { name: 'Patient PIN' })
    expect(pin.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(pin)
    expect(screen.getByRole('heading', { level: 1, name: 'Use the patient’s Access PIN' })).toBeTruthy()
  })

  it('sends the status filter to the backend and names it when nothing matches; the search filters what was read, a request’s status included', async () => {
    open()
    await list()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'medication' } })
    expect(screen.queryByRole('link', { name: /^Follow-up consultation/ })).toBeNull()
    expect(screen.getByRole('link', { name: /^Medication review/ })).toBeTruthy()
    // A request is also found by its status in today's filter words.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'waiting for the patient' } })
    expect(screen.getByRole('link', { name: /^Follow-up consultation/ })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /^Review of results/ })).toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'access active' } })
    expect(screen.getByRole('link', { name: /^Review of results/ })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /^Medication review/ })).toBeNull()
    // Today's "Approved (any outcome)": an approved request is found whatever came of it.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'approved' } })
    expect(screen.getByRole('link', { name: /^Review of results/ })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /^Follow-up consultation/ })).toBeNull()
    expect(screen.queryByRole('link', { name: /^Medication review/ })).toBeNull()
    expect(api.listAccessRequests).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'nothing like it' } })
    expect(screen.getByText('No matching requests')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: '' } })
    api.listAccessRequests.mockResolvedValue([])
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'approved' } })
    expect(await screen.findByText('No access requests: approved (any outcome)')).toBeTruthy()
    expect(screen.getByText('Requests you send for this facility will appear here.')).toBeTruthy()
    expect(api.listAccessRequests).toHaveBeenLastCalledWith(FACILITY_ID, 'approved')
  })

  it('offers the outcome filters only once the backend reports outcomes', async () => {
    api.listAccessRequests.mockResolvedValue([request()])
    open()
    await list()
    const options = () => Array.from((screen.getByLabelText('Status') as HTMLSelectElement).options, option => option.textContent)
    expect(options()).toEqual(['Any status', 'Waiting for the patient', 'Approved (any outcome)', 'Denied', 'Revoked', 'Expired'])
  })

  it('says why the list could not be read, in today’s words', async () => {
    api.listAccessRequests.mockRejectedValue(new HidApiError(403, 'Consent command denied by policy', { code: 'CONSENT_COMMAND_DENIED' }))
    open()
    const alert = await screen.findByRole('alert')
    expect(shownText(alert)).toContain('Your role here can’t see access requests. Ask your facility administrator if you need to.')
    expect(document.body.textContent).not.toMatch(/denied by policy|CONSENT_COMMAND_DENIED/)
  })

  it('shows today’s empty state and reads again on Refresh', async () => {
    api.listAccessRequests.mockResolvedValue([])
    open()
    expect(await screen.findByText('No access requests')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(api.listAccessRequests).toHaveBeenCalledTimes(2))
  })

  it('says the list shows the 100 most recent requests when it holds 100', async () => {
    api.listAccessRequests.mockResolvedValue(Array.from({ length: 100 }, (_, index) => request({ accessRequestId: `r-${index}` })))
    open()
    expect(await screen.findByText('Showing the 100 most recent requests.')).toBeTruthy()
  })

  it('reaches a request older than the 100 most recent with today’s Status select, and closes its access on a page read with that filter', async () => {
    const OLD = request({
      accessRequestId: 'r0000000-0000-4000-8000-000000000009', reason: 'Old active grant', status: 'approved', effectiveStatus: 'active',
      requestedAt: '2026-10-01T09:00:00.000Z', approvedAt: '2026-10-01T09:05:00.000Z', consentGrantId: 'grant-old',
      grantExpiresAt: '2026-10-30T10:05:00.000Z', authorizationMethod: 'patient_approval',
    })
    const NEWEST = Array.from({ length: 100 }, (_, index) => request({ accessRequestId: `r-${index}`, reason: `Request ${index}`, effectiveStatus: 'pending' }))
    // The backend answers the 100 newest of the status asked for, and has no paging.
    api.listAccessRequests.mockImplementation(async (_facilityId: string, status?: string) => {
      if (status === 'active' || status === 'approved') return [OLD]
      return status ? [] : NEWEST
    })
    open()
    expect(await screen.findByText('Showing the 100 most recent requests.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /^Old active grant/ })).toBeNull()
    const select = () => screen.getByLabelText('Status') as HTMLSelectElement
    expect(Array.from(select().options).map(option => option.textContent)).toEqual([
      'Any status', 'Waiting for the patient', 'Approved (any outcome)', 'Denied', 'Revoked', 'Expired', 'Access active', 'Closed by you',
    ])
    fireEvent.change(select(), { target: { value: 'closed' } })
    expect(await screen.findByText('No access requests: closed by you')).toBeTruthy()
    fireEvent.change(select(), { target: { value: 'active' } })
    const link = await screen.findByRole('link', { name: /^Old active grant/ })
    expect(api.listAccessRequests).toHaveBeenLastCalledWith(FACILITY_ID, 'active')
    // The request's page reads with the status that found it: the address carries that filter, and no patient data.
    expect(link.getAttribute('href')).toBe('/provider/requests/r0000000-0000-4000-8000-000000000009?status=active')
    fireEvent.click(link)
    expect(await screen.findByRole('heading', { level: 1, name: 'Access request · Patient (name not shown)' })).toBeTruthy()
    expect(screen.getByText('Old active grant')).toBeTruthy()
    // An active grant's request is approved: it is read as approved, so closing it leaves it on its page.
    expect(api.listAccessRequests).toHaveBeenLastCalledWith(FACILITY_ID, 'approved')
    api.listAccessRequests.mockImplementation(async (_facilityId: string, status?: string) => status === 'approved' ? [{ ...OLD, effectiveStatus: 'closed' }] : NEWEST)
    fireEvent.click(screen.getByRole('button', { name: 'Close access' }))
    expect(await screen.findByText('Access was closed.')).toBeTruthy()
    expect(api.closeGrant).toHaveBeenCalledWith(FACILITY_ID, 'grant-old', 'Clinician closed completed patient access')
    expect(screen.getAllByText('Closed by you').length).toBeGreaterThan(0)
  })

  it('keeps the Status select while a filter holds fewer than 100, so it can be set back to any status', async () => {
    const NEWEST = Array.from({ length: 100 }, (_, index) => request({ accessRequestId: `r-${index}`, reason: `Request ${index}` }))
    api.listAccessRequests.mockImplementation(async (_facilityId: string, status?: string) => status ? [DENIED] : NEWEST)
    open()
    await screen.findByText('Showing the 100 most recent requests.')
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'denied' } })
    expect(await screen.findByRole('link', { name: /^Medication review/ })).toBeTruthy()
    expect(screen.queryByText('Showing the 100 most recent requests.')).toBeNull()
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: '' } })
    expect(await screen.findByText('Showing the 100 most recent requests.')).toBeTruthy()
    expect(api.listAccessRequests).toHaveBeenLastCalledWith(FACILITY_ID, undefined)
    expect(screen.getByLabelText('Status')).toBeTruthy()
  })
})

describe('What the list says (walk, 29 and 33)', () => {
  it('says a close that was refused in its own row, where the button was pressed', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(500, 'Internal server error', { code: 'INTERNAL_ERROR' }))
    open()
    const rows = await list()
    const button = within(rows).getByRole('button', { name: /^Close access/ })
    const shown: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) { shown.push(this) }
    try {
      fireEvent.click(button)
      const refused = await screen.findByRole('alert')
      expect(button.closest('li')!.contains(refused)).toBe(true)
      // The last row can stand at the foot of the screen: what is said under it is brought into view.
      await waitFor(() => expect(shown.some(part => part.contains(refused))).toBe(true))
    } finally { Reflect.deleteProperty(Element.prototype, 'scrollIntoView') }
  })

  it('leaves the page where it is when the person went on to another box before a close was refused', async () => {
    let refuse: (why: unknown) => void = () => {}
    api.closeGrant.mockReturnValue(new Promise((_, reject) => { refuse = reject }))
    open()
    const button = within(await list()).getByRole('button', { name: /^Close access/ })
    act(() => button.focus())
    fireEvent.click(button)
    const box = screen.getByRole('searchbox', { name: 'Search' })
    act(() => box.focus())
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    try {
      await act(async () => refuse(new HidApiError(500, 'Internal server error', { code: 'INTERNAL_ERROR' })))
      // Heard all the same.
      expect(button.closest('li')!.contains(await screen.findByRole('alert'))).toBe(true)
      expect(scrolled).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(box)
    } finally { Reflect.deleteProperty(Element.prototype, 'scrollIntoView') }
  })

  it('says how many requests what was typed gives, once the typing pauses and not at each letter', async () => {
    open()
    await list()
    const line = (await screen.findByText('3 requests')).closest('[role="status"]')!
    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'nothing' } })
      act(() => { vi.advanceTimersByTime(300) })
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'nothing like it' } })
      // No pause yet: 300 ms after each word.
      act(() => { vi.advanceTimersByTime(300) })
      expect(line.textContent).toBe('3 requests')
      act(() => { vi.advanceTimersByTime(700) })
      expect(line.textContent).toBe('No matching requests')
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'Medication review' } })
      act(() => { vi.advanceTimersByTime(1000) })
      expect(line.textContent).toBe('1 request')
    } finally { vi.useRealTimers() }
  })
})

describe('Close access from the list (parity 3.1 #23)', () => {
  // Today's button is named by its words alone (AccessRequests.tsx:130-132): no label of its own (parity 23).
  const CLOSE_ROW = 'Close access'

  it('offers Close access only on an active grant’s row, beside its link, named as today’s', async () => {
    open()
    const rows = await list()
    expect(within(rows).getAllByRole('button', { name: /^Close access/ })).toHaveLength(1)
    const button = within(rows).getByRole('button', { name: CLOSE_ROW })
    expect(button.getAttribute('aria-label')).toBeNull()
    expect(button.closest('a')).toBeNull()
  })

  it('closes at once with today’s reason, reads the list again, announces it and moves focus to the heading, as today', async () => {
    staff.activePatient = activePatient()
    open()
    const button = within(await list()).getByRole('button', { name: CLOSE_ROW })
    api.listAccessRequests.mockResolvedValue([request(), { ...ACTIVE, effectiveStatus: 'closed' }, DENIED])
    button.focus()
    fireEvent.click(button)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const said = await screen.findByText('Access was closed.')
    expect(said.closest('[role="status"]')).toBeTruthy()
    expect(api.closeGrant).toHaveBeenCalledTimes(1)
    expect(api.closeGrant).toHaveBeenCalledWith(FACILITY_ID, 'grant-1', 'Clinician closed completed patient access')
    expect(api.listAccessRequests).toHaveBeenCalledTimes(2)
    expect(within(await list()).getByText('Closed by you')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Close access/ })).toBeNull()
    // Today's focus('access-requests-title', true): the page heading, as the row's button is gone.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Access requests' }))
    // The open patient this grant opened has ended too, and today's page says nothing more than the one sentence.
    expect(staff.setActivePatient).toHaveBeenCalledWith(null)
    expect(screen.queryByText('Access to this patient ended')).toBeNull()
  })

  it('sends one close on a double press, and says Closing… while it is on its way', async () => {
    let finish: (value: unknown) => void = () => {}
    api.closeGrant.mockReturnValue(new Promise(resolve => { finish = resolve }))
    open()
    const button = within(await list()).getByRole('button', { name: CLOSE_ROW })
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    // Today's busy button (AccessRequests.tsx:131-132): it stays focusable (aria-disabled, not disabled) and says so.
    await waitFor(() => expect(button.textContent).toBe('Closing…'))
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    api.listAccessRequests.mockResolvedValue([{ ...ACTIVE, effectiveStatus: 'closed' }])
    await act(async () => { finish({}) })
    expect(await screen.findByText('Access was closed.')).toBeTruthy()
    expect(api.closeGrant).toHaveBeenCalledTimes(1)
  })

  it('says, in today’s words, that an access that had already ended was refreshed', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'CONSENT_COMMAND_CONFLICT' }))
    open()
    const button = within(await list()).getByRole('button', { name: CLOSE_ROW })
    // The refresh shows the grant as ended, so the row's Close access goes away.
    api.listAccessRequests.mockResolvedValue([request(), { ...ACTIVE, effectiveStatus: 'closed' }, DENIED])
    button.focus()
    fireEvent.click(button)
    const alert = await screen.findByText('This access had already ended. The list has been refreshed.')
    // Today's alert is the sentence alone, with no title (AccessRequests.tsx:122).
    expect(alert.closest('[role="alert"]')?.textContent).not.toContain('Couldn’t close access')
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Close access/ })).toBeNull())
    // Focus goes to the page heading, as today's does, not lost to the page.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Access requests' }))
    expect(screen.queryByText('Access was closed.')).toBeNull()
    expect(api.listAccessRequests).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).not.toContain('CONSENT_COMMAND_CONFLICT')
  })

  it('parity 23: Refresh clears a refused close, as today’s load() does', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'CONSENT_COMMAND_CONFLICT' }))
    open()
    fireEvent.click(within(await list()).getByRole('button', { name: CLOSE_ROW }))
    expect(await screen.findByText('This access had already ended. The list has been refreshed.')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })
    await waitFor(() => expect(api.listAccessRequests).toHaveBeenCalledTimes(3))
    expect(screen.queryByText('This access had already ended. The list has been refreshed.')).toBeNull()
  })

  it('parity 23: keeps “Access was closed.” when the Status filter changes, as today’s does', async () => {
    open()
    api.listAccessRequests.mockResolvedValue([request(), { ...ACTIVE, effectiveStatus: 'closed' }, DENIED])
    fireEvent.click(within(await list()).getByRole('button', { name: CLOSE_ROW }))
    expect(await screen.findByText('Access was closed.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'pending' } })
    await waitFor(() => expect(api.listAccessRequests).toHaveBeenLastCalledWith(FACILITY_ID, 'pending'))
    await list()
    expect(screen.getByText('Access was closed.').closest('[role="status"]')).toBeTruthy()
  })

  it('parity 23: a refused close whose re-read fails says only the refusal, as today’s one error line does', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'CONSENT_COMMAND_CONFLICT' }))
    open()
    const button = within(await list()).getByRole('button', { name: CLOSE_ROW })
    api.listAccessRequests.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'SERVICE_UNAVAILABLE' }))
    fireEvent.click(button)
    const refusal = await screen.findByText('This access had already ended. The list has been refreshed.')
    expect(refusal.closest('[role="alert"]')).toBeTruthy()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.queryByText(/^Couldn’t load requests/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})

describe('Patient sharing on Access requests (parity 3.1 #14)', () => {
  const SHARE = { consentGrantId: 'grant-9', patientId: PATIENT_ID, hid: PATIENT_HID, fullName: 'Ada Example', level: 'view_only', duration: '7d', scope: 'read_records', startsAt: '2026-10-29T08:00:00.000Z', expiresAt: '2026-11-05T08:00:00.000Z' }
  const INVITATION = { invitationId: 'inv-1', reference: 'AB12', inviteeName: null, level: 'clinical_review', duration: '24h', createdAt: '2026-10-29T08:00:00.000Z', expiresAt: '2026-11-05T08:00:00.000Z' }

  it('is not shown here to a role that has it on Patients, so nobody sees it twice', async () => {
    open()
    await list()
    expect(api.sharedWithMe).not.toHaveBeenCalled()
    expect(api.staffShareInvitations).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Shared with you' })).toBeNull()
  })

  it('shows a consent-only role its shared patients and invitations here, and lets it accept one', async () => {
    staff.permissions = ['identity.consent.write']
    api.sharedWithMe.mockResolvedValue([SHARE])
    api.staffShareInvitations.mockResolvedValue({ eligible: true, items: [INVITATION] })
    api.acceptShareInvitation.mockResolvedValue({ invitationId: 'inv-1', status: 'accepted', acceptedAt: '2026-10-30T08:00:00.000Z', replayed: false })
    open()
    expect(await screen.findByRole('heading', { name: 'Shared with you' })).toBeTruthy()
    // Opening a shared record needs a patient lookup, which this role cannot make: Open says why, in plain words.
    const openShared = screen.getByRole('button', { name: 'Open Ada Example’s record' }) as HTMLButtonElement
    expect(openShared.disabled).toBe(true)
    expect(screen.getByText(/^Your role at this facility can’t open a patient’s record\./)).toBeTruthy()
    expect(document.body.textContent).not.toContain('identity.patient.read')
    fireEvent.click(await screen.findByRole('button', { name: 'Accept invitation AB12' }))
    expect(await screen.findByText('You accepted invitation AB12. The patient must now confirm before you can open their record. Once they do, they appear under Shared with you.')).toBeTruthy()
    expect(api.acceptShareInvitation).toHaveBeenCalledWith(FACILITY_ID, 'inv-1')
    expect(api.lookupPatient).not.toHaveBeenCalled()
  })
})

describe('Ask the patient for access (once New external record access)', () => {
  it('checks the Health ID and reason at their fields before sending anything', async () => {
    open('/new')
    const form = screen.getByRole('button', { name: SEND }).closest('form')!
    fireEvent.submit(form)
    expect(await screen.findByText('Enter the patient’s Health ID.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText(labelled('Health ID')))
    expect(screen.getByText('Enter a clinical reason of at least 8 characters.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: 'hid-zdem' } })
    fireEvent.submit(form)
    expect(await screen.findByText('Check the Health ID: it starts with HID-, then 6 to 32 letters and digits, and never uses 0, 1, I or O.')).toBeTruthy()
    expect(api.requestAccess).not.toHaveBeenCalled()
  })

  it('always asks for 60 minutes, as today does, and offers no choice of how long (Patients.tsx:183)', async () => {
    open('/new')
    expect(screen.queryByLabelText(/How long/)).toBeNull()
    expect(screen.queryByRole('spinbutton')).toBeNull()
    expect(document.body.textContent).not.toMatch(/minutes/i)
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: 'hid-zdemaaa2' } })
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: 'Follow-up consultation' } })
    fireEvent.submit(screen.getByLabelText(REASON).closest('form')!)
    await waitFor(() => expect(api.requestAccess).toHaveBeenCalledWith(FACILITY_ID, PATIENT_HID, 'read_records', 'Follow-up consultation', 60))
  })

  it('sends the request with the chosen scope for 60 minutes, and says so on the form', async () => {
    open('/new')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: 'hid-zdemaaa2' } })
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: '  Follow-up consultation ' } })
    fireEvent.click(screen.getByRole('radio', { name: /^Can view and add records/ }))
    fireEvent.submit(screen.getByLabelText(REASON).closest('form')!)
    await waitFor(() => expect(api.requestAccess).toHaveBeenCalledWith(FACILITY_ID, PATIENT_HID, 'write_records', 'Follow-up consultation', 60))
    expect(await screen.findByText(SENT)).toBeTruthy()
  })

  it('parity 22c: stays on the form after a send and says today’s sentence there, with focus left on Send and no request id', async () => {
    open('/new')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: 'Follow-up consultation' } })
    // The status region is there before anything is sent, and never display:none, so the sentence is announced into it.
    const region = screen.getByRole('status')
    expect(region.className).not.toMatch(/(^|\s)(empty:)?hidden(\s|$)/)
    const send = screen.getByRole('button', { name: SEND })
    send.focus()
    fireEvent.click(send)
    const said = await screen.findByText(SENT)
    // Still the form, at its own address (the request's page would be a heading of its own).
    expect(screen.getByRole('heading', { level: 1, name: 'Ask the patient for access' })).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 1, name: /^Access request/ })).toBeNull()
    expect(where()).toBeNull()
    expect(screen.getByRole('button', { name: SEND })).toBeTruthy()
    // Today's focus stays on the button (Patients.tsx:262); the region mounted throughout announces it (:272-273).
    const status = said.closest('[role="status"]') as HTMLElement
    expect(status).toBe(region)
    expect(status.getAttribute('tabindex')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: SEND }))
    expect(document.body.textContent).not.toContain(request().accessRequestId)
    // Today's form keeps what was typed after a send (Patients.tsx:181-184).
    expect((screen.getByLabelText(REASON) as HTMLTextAreaElement).value).toBe('Follow-up consultation')
    // The next press starts afresh: the sentence goes until that request is sent too.
    let answer: (value: unknown) => void = () => {}
    api.requestAccess.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send access request' })) })
    expect(screen.queryByText(SENT)).toBeNull()
    await act(async () => { answer(request()) })
    expect(await screen.findByText(SENT)).toBeTruthy()
  })

  it('says a Health ID refused from Enter in its own field as an alert, new for each refusal, and sends nothing', async () => {
    open('/new')
    const field = screen.getByLabelText(labelled('Health ID'))
    const form = field.closest('form')!
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: 'Follow-up consultation' } })
    // Sent from elsewhere: focus moves to the field, whose description says why. No alert as well.
    fireEvent.submit(form)
    expect(await screen.findByText('Enter the patient’s Health ID.')).toBeTruthy()
    expect(document.activeElement).toBe(field)
    expect(screen.queryByRole('alert')).toBeNull()
    // Sent from the field itself (Enter): focus stays, so the refusal is an alert (today's Patients.tsx:132,237).
    fireEvent.submit(form)
    const first = await screen.findByRole('alert')
    expect(first.textContent).toBe('Enter the patient’s Health ID.')
    expect(document.activeElement).toBe(field)
    // Refused again: a new alert, so it is said again.
    fireEvent.submit(form)
    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first))
    expect(screen.getByRole('alert').textContent).toBe('Enter the patient’s Health ID.')
    expect(api.requestAccess).not.toHaveBeenCalled()
  })

  it('takes a Health ID offered from Patients once', async () => {
    offerHealthId(PATIENT_HID, FACILITY_ID, staff.setActivePatient)
    open('/new')
    expect((screen.getByLabelText(labelled('Health ID')) as HTMLInputElement).value).toBe(PATIENT_HID)
    expect(offeredHealthId(FACILITY_ID, staff.setActivePatient)).toBe('')
  })

  it('takes no Health ID offered in an earlier staff period, and drops it', () => {
    // A facility switch (even back to this facility) starts a new period: today's setActivePatient is made anew.
    offerHealthId(PATIENT_HID, FACILITY_ID, vi.fn())
    open('/new')
    expect((screen.getByLabelText(labelled('Health ID')) as HTMLInputElement).value).toBe('HID-')
    expect(offeredHealthId(FACILITY_ID, staff.setActivePatient)).toBe('')
  })

  it('review item 10: the request’s Health ID starts at HID-, is normalized as typed, and HID- alone is empty', async () => {
    open('/new')
    const field = () => screen.getByLabelText(labelled('Health ID')) as HTMLInputElement
    expect(field().value).toBe('HID-')
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: 'Follow-up consultation' } })
    fireEvent.click(screen.getByRole('button', { name: SEND }))
    // Today's sentence for an empty Health ID, not the form's "Complete this field.".
    expect(await screen.findByText('Enter the patient’s Health ID.')).toBeTruthy()
    expect(screen.queryByText('Complete this field.')).toBeNull()
    expect(document.activeElement).toBe(field())
    expect(api.requestAccess).not.toHaveBeenCalled()
    fireEvent.change(field(), { target: { value: ' hid-zdem aaa2 ' } })
    expect(field().value).toBe(PATIENT_HID)
    fireEvent.change(field(), { target: { value: '' } })
    expect(field().value).toBe('HID-')
    fireEvent.change(field(), { target: { value: 'HID-HID-zdemaaa2' } })
    expect(field().value).toBe(PATIENT_HID)
    // Only the Health ID is normalized: the reason keeps what was typed.
    expect((screen.getByLabelText(REASON) as HTMLTextAreaElement).value).toBe('Follow-up consultation')
    fireEvent.click(screen.getByRole('button', { name: SEND }))
    await waitFor(() => expect(api.requestAccess).toHaveBeenCalledWith(FACILITY_ID, PATIENT_HID, 'read_records', 'Follow-up consultation', 60))
  })

  it('parity 22a: says today’s 404 sentence for an unknown Health ID, not the chart’s, and keeps what was typed', async () => {
    api.requestAccess.mockRejectedValue(new HidApiError(404, 'Patient was not found or is not available', { code: 'PATIENT_NOT_FOUND' }))
    open('/new')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: 'Follow-up consultation' } })
    fireEvent.click(screen.getByRole('button', { name: SEND }))
    // Today's plainErrorText for the facility (Patients.tsx:226), with no codes of the chart's own.
    const said = shownText(await screen.findByRole('alert'))
    expect(said).toBe('We couldn’t find what you were looking for. It may have been moved or removed.')
    expect(said).not.toContain('We couldn’t find a patient with that Health ID')
    expect(document.body.textContent).not.toContain('Patient was not found or is not available')
    expect((screen.getByLabelText(REASON) as HTMLTextAreaElement).value).toBe('Follow-up consultation')
  })

  it('says the coordinator’s words when the failure has no words of its own, with no title of its own (parity 17g, 22a)', async () => {
    api.requestAccess.mockRejectedValue(new Error(''))
    open('/new')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: 'Follow-up consultation' } })
    fireEvent.click(screen.getByRole('button', { name: SEND }))
    const alert = await screen.findByRole('alert')
    // Not classic's "The access command failed.", which the coordinator's 2 Nov review reverted (db9967ae).
    expect(shownText(alert)).toBe('Something went wrong. Please try again.')
    expect(document.body.textContent).not.toContain('The access command failed.')
    expect(alert.textContent).not.toContain('Couldn’t send the request')
  })

  it('opens with today’s lede and today’s two scopes, with no hint under either (parity 22a)', () => {
    open('/new')
    expect(screen.getByText('Ask the patient to approve access. A pending request does not expose their record.')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Can view records' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Can view and add records' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('They approve on their phone. You see nothing until they do.')
    expect(document.body.textContent).not.toContain('View only')
    expect(document.body.textContent).not.toContain('For notes, vitals and orders')
  })

  it('parity: Send access request keeps focus while the request is sent (aria-disabled, not disabled), and a second press sends nothing', async () => {
    let answer: (value: unknown) => void = () => {}
    api.requestAccess.mockReturnValue(new Promise(resolve => { answer = resolve }))
    open('/new')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: 'hid-zdemaaa2' } })
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: 'Follow-up consultation' } })
    const button = screen.getByRole('button', { name: SEND }) as HTMLButtonElement
    button.focus()
    await act(async () => { fireEvent.click(button) })
    expect(button.textContent).toBe('Working…')
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(document.activeElement).toBe(button)
    await act(async () => { fireEvent.click(button) })
    expect(api.requestAccess).toHaveBeenCalledTimes(1)
    await act(async () => { answer(request()) })
    expect(await screen.findByText(SENT)).toBeTruthy()
  })

  // The side drawer asks before it closes with something typed in it (frame/typedIn.tsx).
  it('says that what stands in the form isn’t lost any more, once it is sent and not before', async () => {
    const kept = vi.fn(); document.addEventListener('hid:form-kept', kept)
    api.requestAccess.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(request())
    open('/new')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: 'hid-zdemaaa2' } })
    fireEvent.change(screen.getByLabelText(REASON), { target: { value: 'Follow-up consultation' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: SEND })) })
    expect(kept).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: SEND })) })
    expect(await screen.findByText(SENT)).toBeTruthy()
    expect(kept).toHaveBeenCalledTimes(1)
    document.removeEventListener('hid:form-kept', kept)
  })

  it('says in today’s words that the role can’t send access requests, naming no permission, and offers no submit', () => {
    staff.permissions = ['identity.patient.read']
    open('/new')
    // Today's sentence (Patients.tsx:38, 77), as Access requests' own refusal (ConsentRefusal) says it.
    expect(screen.getByText('Your role at this facility can’t send access requests. Ask your facility administrator.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('identity.consent.write')
    expect((screen.getByRole('button', { name: SEND }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Use the patient’s Access PIN (once Patient PIN access)', () => {
  it('parity 9c: opens with today’s sentence about the PIN as its lede (Patients.tsx:259)', () => {
    open('/pin')
    const heading = screen.getByRole('heading', { level: 1, name: 'Use the patient’s Access PIN' })
    const lede = screen.getByText('Only the patient should share their access PIN. Verification and grant creation happen on the server.')
    expect(heading.compareDocumentPosition(lede) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.body.textContent).not.toContain('Ask the patient to type their PIN. Only they should know it.')
  })

  it('says the PIN lets staff see and add to the patient’s records for 24 hours, before the Health ID', () => {
    open('/pin')
    const said = screen.getByText('Their PIN lets you see and add to their records for 24 hours.')
    expect(said.closest('form')).toBe((screen.getByLabelText(labelled('Health ID')) as HTMLInputElement).form)
    expect(said.compareDocumentPosition(screen.getByLabelText(labelled('Health ID'))) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/60 minutes|one hour|read-only|view only/i)
  })

  it('verifies the PIN without spaces, waits for the session, then opens the patient’s page through the lookup, not the chart (Q139 B)', async () => {
    open('/pin')
    expect(screen.getByRole('heading', { level: 1, name: 'Use the patient’s Access PIN' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: 'hid-zdemaaa2' } })
    expect((screen.getByLabelText(labelled('Health ID')) as HTMLInputElement).value).toBe(PATIENT_HID)
    const pin = screen.getByLabelText(PIN) as HTMLInputElement
    expect(pin.type).toBe('password')
    fireEvent.change(pin, { target: { value: '12 34' } })
    fireEvent.submit(pin.closest('form')!)
    // The patient's page, with the chart summary, not the chart (owner decision Q139 B, 23 Nov; parity 9d).
    await waitFor(() => expect(where()).toBe('/provider/patients/open'))
    expect(where()).not.toBe('/provider/clinical')
    expect(api.verifyPin).toHaveBeenCalledWith(FACILITY_ID, PATIENT_HID, '1234')
    expect(session.untilStaffSessionReady).toHaveBeenCalledWith(3)
    expect(api.lookupPatient).toHaveBeenCalledWith(FACILITY_ID, PATIENT_HID, 'direct-care')
    expect(session.untilStaffSessionReady.mock.invocationCallOrder[0]!).toBeLessThan(api.lookupPatient.mock.invocationCallOrder[0]!)
    expect(staff.setActivePatient).toHaveBeenCalledWith({ hid: PATIENT_HID, lookup: allowedLookup, purpose: 'direct-care' })
  })

  it('refuses a short PIN at its field, as an alert from Enter in the field, and sends nothing', async () => {
    open('/pin')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    const pin = screen.getByLabelText(PIN)
    fireEvent.change(pin, { target: { value: '12 3' } })
    pin.focus()
    fireEvent.submit(pin.closest('form')!)
    expect((await screen.findByRole('alert')).textContent).toBe('Enter the patient’s 4 to 8 digit access PIN.')
    expect(pin.getAttribute('aria-invalid')).toBe('true')
    expect(api.verifyPin).not.toHaveBeenCalled()
  })

  it('opens nothing when the lookup is not allowed, or the session changed meanwhile', async () => {
    api.lookupPatient.mockResolvedValue(deniedLookup)
    open('/pin')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    fireEvent.change(screen.getByLabelText(PIN), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: OPEN_WITH_PIN }))
    expect(shownText(await screen.findByRole('alert'))).toContain('Health ID has not granted access to this patient. Request approval, verify their PIN, or use documented emergency access when justified.')
    expect(staff.setActivePatient).toHaveBeenCalledWith(null)
    api.lookupPatient.mockResolvedValue(allowedLookup)
    staff.setActivePatient.mockReturnValue(false)
    fireEvent.click(screen.getByRole('button', { name: OPEN_WITH_PIN }))
    await waitFor(() => expect(api.lookupPatient).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(where()).toBeNull()
  })

  // Identity answers every failed PIN check with 403 PATIENT_PIN_ACCESS_DENIED, "Patient access could not be verified"
  // (hid-system identity-api consent.service.ts patientPinDenied): a wrong PIN, an unknown Health ID, no PIN, or PIN checks
  // paused after wrong tries all read the same. The older PATIENT_ACCESS_PIN_INVALID reads the same too.
  it.each([
    ['PATIENT_PIN_ACCESS_DENIED', 'Patient access could not be verified'],
    ['PATIENT_ACCESS_PIN_INVALID', 'Patient access PIN is not valid'],
  ])('says a PIN Identity refuses with 403 %s isn’t right, not to ask an administrator', async (code, serverText) => {
    api.verifyPin.mockRejectedValue(new HidApiError(403, serverText, { code }))
    open('/pin')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    fireEvent.change(screen.getByLabelText(PIN), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: OPEN_WITH_PIN }))
    const said = shownText(await screen.findByRole('alert'))
    expect(said).toContain('That PIN isn’t right. Check it with the patient and try again.')
    expect(said).not.toMatch(/administrator/)
    expect(document.body.textContent).not.toContain(serverText)
    expect(document.body.textContent).not.toContain(code)
    expect(api.lookupPatient).not.toHaveBeenCalled()
  })

  it('review item 10: the PIN form’s Health ID starts at HID-, is normalized as typed, and HID- alone is empty', async () => {
    open('/pin')
    const field = () => screen.getByLabelText(labelled('Health ID')) as HTMLInputElement
    expect(field().value).toBe('HID-')
    fireEvent.change(screen.getByLabelText(PIN), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: OPEN_WITH_PIN }))
    expect(await screen.findByText('Enter the patient’s Health ID.')).toBeTruthy()
    expect(document.activeElement).toBe(field())
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(api.verifyPin).not.toHaveBeenCalled()
    fireEvent.change(field(), { target: { value: '' } })
    expect(field().value).toBe('HID-')
    fireEvent.change(field(), { target: { value: ' hid zdemaaa2' } })
    expect(field().value).toBe(PATIENT_HID)
  })

  it.each([
    ['may open the chart', ALL],
    ['can’t open the chart', ALL.filter(permission => permission !== 'ehr.encounter.read')],
  ])('opens the patient’s page for a role that %s, never the chart (Q139 B)', async (_label, permissions) => {
    staff.permissions = permissions
    open('/pin')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    fireEvent.change(screen.getByLabelText(PIN), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: OPEN_WITH_PIN }))
    await waitFor(() => expect(where()).toBe('/provider/patients/open'))
    expect(where()).not.toBe('/provider/clinical')
  })

  it('says the coordinator’s words when the PIN check fails with no words of its own, with no title of its own (parity 9c, 17g)', async () => {
    api.verifyPin.mockRejectedValue(new Error(''))
    open('/pin')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    fireEvent.change(screen.getByLabelText(PIN), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: OPEN_WITH_PIN }))
    const alert = await screen.findByRole('alert')
    // Not classic's "The access command failed.", which the coordinator's 2 Nov review reverted (db9967ae).
    expect(shownText(alert)).toBe('Something went wrong. Please try again.')
    expect(document.body.textContent).not.toContain('The access command failed.')
    expect(document.body.textContent).not.toContain('Couldn’t open the record')
  })

  it('review item 10: the PIN form starts at a Health ID offered from Patients, read once', () => {
    offerHealthId(PATIENT_HID, FACILITY_ID, staff.setActivePatient)
    open('/pin')
    expect((screen.getByLabelText(labelled('Health ID')) as HTMLInputElement).value).toBe(PATIENT_HID)
    expect(offeredHealthId(FACILITY_ID, staff.setActivePatient)).toBe('')
  })

  it('goes back to Access requests from its own PIN page', () => {
    open('/pin')
    expect(screen.getByRole('link', { name: 'Back to access requests' }).getAttribute('href')).toBe('/provider/requests')
  })

  it('parity: Verify PIN and open keeps focus while the PIN is checked (aria-disabled, not disabled), and a second press sends nothing', async () => {
    let answer: (value: unknown) => void = () => {}
    api.verifyPin.mockReturnValue(new Promise(resolve => { answer = resolve }))
    open('/pin')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    fireEvent.change(screen.getByLabelText(PIN), { target: { value: '1234' } })
    const button = screen.getByRole('button', { name: OPEN_WITH_PIN }) as HTMLButtonElement
    button.focus()
    await act(async () => { fireEvent.click(button) })
    // Today's busy word (Patients.tsx:262).
    expect(button.textContent).toBe('Working…')
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    // jsdom leaves focus on a button that becomes disabled (a browser moves it to the page), so this line alone passes
    // with a disabled button too: `disabled` being false above is what proves focus stays.
    expect(document.activeElement).toBe(button)
    await act(async () => { fireEvent.click(button) })
    expect(api.verifyPin).toHaveBeenCalledTimes(1)
    await act(async () => { answer({ accessRequestId: 'r1', consentGrantId: 'grant-1', patientId: PATIENT_ID, status: 'active', expiresAt: '2026-10-30T12:00:00.000Z' }) })
    await waitFor(() => expect(where()).toBe('/provider/patients/open'))
  })

  it('says in today’s words that the role can’t verify a patient’s PIN, naming no permission (parity 9c)', () => {
    staff.permissions = ['identity.patient-access-pin.verify']
    open('/pin')
    expect(screen.getByText('Your role at this facility can’t verify a patient’s PIN. Ask your facility administrator.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('identity.patient.read')
    expect((screen.getByRole('button', { name: OPEN_WITH_PIN }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('An access request’s page', () => {
  it('shows a pending request as waiting, with no Close access, and the emergency step as navigation', async () => {
    open('/r0000000-0000-4000-8000-000000000001')
    expect(await screen.findByRole('heading', { level: 1, name: 'Access request · Patient (name not shown)' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'The request' })).toBeTruthy()
    expect(screen.getByText('Follow-up consultation')).toBeTruthy()
    expect(screen.getByText('Waiting for the patient', { selector: 'p' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Close access' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Emergency access' }))
    expect(where()).toBe('/provider/emergency')
  })

  it('shows the latest change as Updated', async () => {
    open('/r0000000-0000-4000-8000-000000000003')
    expect(await screen.findByText(`Updated ${formatWhen('2026-10-30T09:10:00.000Z')}`)).toBeTruthy()
    expect(screen.queryByText(`Updated ${formatWhen('2026-10-30T09:00:00.000Z')}`)).toBeNull()
  })

  it('shows the patient’s reason for denying', async () => {
    open('/r0000000-0000-4000-8000-000000000003')
    expect(await screen.findByRole('heading', { level: 1, name: 'Access request · Patient (name not shown)' })).toBeTruthy()
    expect(screen.getByText('Medication review')).toBeTruthy()
    expect(screen.getAllByText('Not my clinician').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Denied by the patient').length).toBeGreaterThan(0)
  })

  it('review item 9: Close access closes an active grant at once, with no confirmation, and ends the open patient it opened', async () => {
    staff.activePatient = activePatient()
    open('/r0000000-0000-4000-8000-000000000002')
    api.listAccessRequests.mockResolvedValue([{ ...ACTIVE, effectiveStatus: 'closed' }])
    fireEvent.click(await screen.findByRole('button', { name: 'Close access' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByText('Access was closed.')).toBeTruthy()
    expect(api.closeGrant).toHaveBeenCalledWith(FACILITY_ID, 'grant-1', 'Clinician closed completed patient access')
    expect(staff.setActivePatient).toHaveBeenCalledWith(null)
    // Today's page says the one sentence only (parity 23), and focus goes to the page heading (AccessRequests.tsx:101).
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Access to this patient ended')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Access request · Patient (name not shown)' }))
    expect(screen.getAllByText('Closed by you').length).toBeGreaterThan(0)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('review item 9: Close access sends one close even on a double press, while the first is on its way', async () => {
    let finish: (value: unknown) => void = () => {}
    api.closeGrant.mockReturnValue(new Promise(resolve => { finish = resolve }))
    open('/r0000000-0000-4000-8000-000000000002')
    const button = await screen.findByRole('button', { name: 'Close access' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    // Today's busy label (AccessRequests.tsx:128).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Closing…' }).getAttribute('aria-busy')).toBe('true'))
    api.listAccessRequests.mockResolvedValue([{ ...ACTIVE, effectiveStatus: 'closed' }])
    await act(async () => { finish({}) })
    expect(await screen.findByText('Access was closed.')).toBeTruthy()
    expect(api.closeGrant).toHaveBeenCalledTimes(1)
  })

  it('parity: Close access keeps focus while the close is sent (aria-disabled, not disabled)', async () => {
    let finish: (value: unknown) => void = () => {}
    api.closeGrant.mockReturnValue(new Promise(resolve => { finish = resolve }))
    open('/r0000000-0000-4000-8000-000000000002')
    const button = await screen.findByRole('button', { name: 'Close access' }) as HTMLButtonElement
    button.focus()
    await act(async () => { fireEvent.click(button) })
    expect(button.textContent).toBe('Closing…')
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button)
    await act(async () => { fireEvent.click(button) })
    expect(api.closeGrant).toHaveBeenCalledTimes(1)
    api.listAccessRequests.mockResolvedValue([{ ...ACTIVE, effectiveStatus: 'closed' }])
    await act(async () => { finish({}) })
    expect(await screen.findByText('Access was closed.')).toBeTruthy()
  })

  it('says an access that had already ended was refreshed', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'CONSENT_COMMAND_CONFLICT' }))
    open('/r0000000-0000-4000-8000-000000000002')
    fireEvent.click(await screen.findByRole('button', { name: 'Close access' }))
    expect(shownText(await screen.findByRole('alert'))).toContain('This access had already ended. The list has been refreshed.')
    expect(api.listAccessRequests).toHaveBeenCalledTimes(2)
    expect(staff.setActivePatient).not.toHaveBeenCalled()
    // The grant is still listed as active: Close access is offered again, and closes at once.
    expect(screen.getByRole('button', { name: 'Close access' })).toBeTruthy()
  })

  it('says a refused close even when the list cannot be read again, in place of the list’s refusal', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'CONSENT_COMMAND_CONFLICT' }))
    open('/r0000000-0000-4000-8000-000000000002')
    const button = await screen.findByRole('button', { name: 'Close access' })
    // The read after the close fails.
    api.listAccessRequests.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'SERVICE_UNAVAILABLE' }))
    fireEvent.click(button)
    expect(await screen.findByText('This access had already ended. The list has been refreshed.')).toBeTruthy()
    // Today's one alert: the close refusal takes the list error's place (AccessRequests.tsx:94-95,118).
    const alerts = screen.getAllByRole('alert')
    expect(alerts).toHaveLength(1)
    // Today's alert is the sentence alone, with no title (parity 23).
    expect(shownText(alerts[0]!)).toContain('This access had already ended. The list has been refreshed.')
    expect(shownText(alerts[0]!)).not.toContain('Couldn’t close access')
    expect(api.listAccessRequests).toHaveBeenCalledTimes(2)
    expect(staff.setActivePatient).not.toHaveBeenCalled()
  })

  it('lets Try again after a refused close read the request again, and what it reads replaces the refusal, as today’s reload does', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'CONSENT_COMMAND_CONFLICT' }))
    open('/r0000000-0000-4000-8000-000000000002')
    const button = await screen.findByRole('button', { name: 'Close access' })
    api.listAccessRequests.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'SERVICE_UNAVAILABLE' }))
    fireEvent.click(button)
    expect(shownText(await screen.findByRole('alert'))).toContain('This access had already ended. The list has been refreshed.')
    expect(shownText(screen.getByRole('alert'))).not.toContain('Couldn’t close access')
    // Read again, and refused again: the list's own refusal takes the close refusal's place (AccessRequests.tsx:78).
    api.listAccessRequests.mockRejectedValue(new HidApiError(403, 'Forbidden', { code: 'FACILITY_ACCESS_DENIED' }))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(shownText(screen.getByRole('alert'))).toContain('Couldn’t load this request'))
    const alert = shownText(screen.getByRole('alert'))
    expect(alert).toContain('Choose a facility you work at to see your access requests.')
    expect(alert).not.toContain('FACILITY_ACCESS_DENIED')
    expect(alert).not.toContain('This access had already ended.')
    expect(screen.queryByText('Couldn’t close access')).toBeNull()
    // Read again, and it works: nothing about the close is said any more (AccessRequests.tsx:75).
    api.listAccessRequests.mockResolvedValue([request(), ACTIVE, DENIED])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Access request · Patient (name not shown)' })).toBeTruthy()
    expect(screen.queryByText('Couldn’t close access')).toBeNull()
    expect(screen.queryByText('This access had already ended. The list has been refreshed.')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    // Try again only reads: the close was sent once.
    expect(api.closeGrant).toHaveBeenCalledTimes(1)
    expect(api.listAccessRequests).toHaveBeenCalledTimes(4)
  })

  it('says a refused close when the list read after it no longer holds the request', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'CONSENT_COMMAND_CONFLICT' }))
    open('/r0000000-0000-4000-8000-000000000002')
    const button = await screen.findByRole('button', { name: 'Close access' })
    api.listAccessRequests.mockResolvedValue([request(), DENIED])
    fireEvent.click(button)
    expect(await screen.findByRole('heading', { level: 1, name: 'Record not found' })).toBeTruthy()
    expect(shownText(await screen.findByRole('alert'))).toContain('This access had already ended. The list has been refreshed.')
    expect(api.listAccessRequests).toHaveBeenCalledTimes(2)
  })

  it('shows the request loading, and a list refusal in today’s words', async () => {
    // Each read gets its own promise, made when the page asks for it, so none is refused before the page holds it.
    const fails: Array<(reason: unknown) => void> = []
    api.listAccessRequests.mockImplementation(() => new Promise((_resolve, reject) => { fails.push(reject) }))
    open('/r0000000-0000-4000-8000-000000000001')
    expect(screen.getByRole('status', { name: 'Loading this request' })).toBeTruthy()
    await waitFor(() => expect(fails.length).toBeGreaterThan(0))
    await act(async () => { for (const fail of fails) fail(new HidApiError(403, 'Forbidden', { code: 'FACILITY_ACCESS_DENIED' })) })
    expect(shownText(await screen.findByRole('alert'))).toContain('Choose a facility you work at to see your access requests.')
  })

  it('reads with a status from its address only when it is one of today’s filters', async () => {
    const first = open('/r0000000-0000-4000-8000-000000000003?status=denied')
    expect(await screen.findByText('Medication review')).toBeTruthy()
    expect(api.listAccessRequests).toHaveBeenCalledWith(FACILITY_ID, 'denied')
    first.unmount()
    api.listAccessRequests.mockClear()
    open('/r0000000-0000-4000-8000-000000000003?status=everything')
    expect(await screen.findByText('Medication review')).toBeTruthy()
    expect(api.listAccessRequests.mock.calls).toEqual([[FACILITY_ID, undefined]])
  })

  it('offers no emergency step on a pending request to a role that may not use emergency access', async () => {
    staff.permissions = ALL.filter(permission => permission !== 'identity.break-glass.write')
    open('/r0000000-0000-4000-8000-000000000001')
    expect(await screen.findByRole('heading', { level: 1, name: 'Access request · Patient (name not shown)' })).toBeTruthy()
    expect(screen.getByText('Follow-up consultation')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Emergency access' })).toBeNull()
  })

  it('names a request it cannot find', async () => {
    open('/r0000000-0000-4000-8000-00000000ffff')
    expect(await screen.findByRole('heading', { level: 1, name: 'Record not found' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Access requests' })).toBeTruthy()
  })
})

describe('The Health ID hand-off', () => {
  it('drops a Health ID read for another facility or another session, so it is not read later either', () => {
    offerHealthId(PATIENT_HID, FACILITY_ID, staff.setActivePatient)
    expect(offeredHealthId('facility-other', staff.setActivePatient)).toBe('')
    expect(offeredHealthId(FACILITY_ID, staff.setActivePatient)).toBe('')
    offerHealthId(PATIENT_HID, FACILITY_ID, staff.setActivePatient)
    session.staffSessionGeneration.mockReturnValue(4)
    expect(offeredHealthId(FACILITY_ID, staff.setActivePatient)).toBe('')
    session.staffSessionGeneration.mockReturnValue(3)
    expect(offeredHealthId(FACILITY_ID, staff.setActivePatient)).toBe('')
  })

  it('drops a Health ID nobody read as its session ends', () => {
    const ending = new AbortController()
    session.staffSessionSignal.mockReturnValue(ending.signal)
    offerHealthId(PATIENT_HID, FACILITY_ID, staff.setActivePatient)
    expect(offeredHealthId(FACILITY_ID, staff.setActivePatient)).toBe(PATIENT_HID)
    ending.abort()
    expect(offeredHealthId(FACILITY_ID, staff.setActivePatient)).toBe('')
  })
})

describe('The paper records line on the PIN and request pages (hid-system 0136)', () => {
  const LINE = 'This access also lets you bring in the patient’s paper records while it lasts.'
  /** The front desk's scan codes since 0136: it starts readings of its own uploads. */
  const FRONT_DESK = ['ehr.document.write', 'ehr.document.read-own', 'ocr.job.write', 'ocr.job.start', 'ocr.job.read-own']
  /** A doctor's: every OCR read and check, but no longer the start of a reading. */
  const DOCTOR = ['ehr.document.read', 'ehr.document.write', 'ocr.job.read', 'ocr.job.write', 'ocr.validation.write']
  /** The patient open here for direct care, on access that can add to the record. */
  const openWithWrite = () => ({ ...activePatient(), lookup: { ...allowedLookup, authorization: { ...allowedLookup.authorization, scope: 'write_records' } } })

  it('on the PIN page, says it to the front desk, which starts readings, and not to a doctor', () => {
    staff.activePatient = openWithWrite()
    staff.permissions = [...ALL, ...FRONT_DESK]
    const frontDesk = open('/pin')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    expect(screen.getByText(LINE)).toBeTruthy()
    frontDesk.unmount()

    staff.permissions = [...ALL, ...DOCTOR]
    open('/pin')
    fireEvent.change(screen.getByLabelText(labelled('Health ID')), { target: { value: PATIENT_HID } })
    expect(screen.getByLabelText(labelled('Health ID'))).toBeTruthy()
    expect(screen.queryByText(LINE)).toBeNull()
  })

  it('on an approved request that adds to the record, says it to the front desk and not to a doctor', async () => {
    api.listAccessRequests.mockResolvedValue([{ ...ACTIVE, scope: 'write_records' }])
    staff.activePatient = activePatient()
    staff.permissions = [...ALL, ...FRONT_DESK]
    const frontDesk = open(`/${ACTIVE.accessRequestId}`)
    await screen.findByText('The patient approved')
    expect(document.body.textContent).toContain(LINE)
    frontDesk.unmount()

    staff.permissions = [...ALL, ...DOCTOR]
    open(`/${ACTIVE.accessRequestId}`)
    await screen.findByText('The patient approved')
    expect(document.body.textContent).not.toContain(LINE)
  })
})

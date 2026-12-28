import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { DEMO_HOSPITAL_ID, renderDept } from '../harness'
import { PatientRegistration } from '../../../../ehr-blue/departments/registration/Registration'
import { formatDate } from '@hid/ui/display'
import { dateText } from '../../../../ehr-blue/departments/parts/format'

/*
 * SX-10 in the blue Patient registration: "My registrations" for the desk (GET identity/registration-cases?view=mine)
 * and "All registrations" for approvers (view=facility), with "NIN Verified" / "NIN Not Verified", the filters, "Load
 * more" while a next page is sent, every refusal in plain words, and a row opening its registration (GET :caseId).
 * Every person, case and facility here is fictional: Patient One, Patient Two, HID-ZDEMAAA2, Demo Hospital.
 */

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext, DEMO_HOSPITAL_ID: hospital } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(session.permissions, { id: hospital, name: 'Demo Hospital', roles: ['receptionist'] })) }
})

const api = vi.hoisted(() => ({
  registrationCapabilities: vi.fn(), listRegistrationCases: vi.fn(), registrationCase: vi.fn(), resolveNin: vi.fn(),
  approveNewRegistration: vi.fn(), linkExistingRegistration: vi.fn(), enrollRegistration: vi.fn(),
}))
// Every staff API member the page reaches for that these tests do not provide.
const unprovided = vi.hoisted(() => new Set<string>())
vi.mock('../../../../staff/api', () => ({
  staffApi: new Proxy(api, {
    get(target, property) {
      if (typeof property === 'string' && !(property in target)) unprovided.add(property)
      return Reflect.get(target, property)
    },
  }),
}))

const WRITE = 'identity.registration.write'
const APPROVE = 'identity.registration.approve'
const CASE = 'c0000000-0000-4000-8000-000000000001'
const OTHER_CASE = 'c0000000-0000-4000-8000-000000000002'
const THIRD_CASE = 'c0000000-0000-4000-8000-000000000003'
const PATIENT = 'a0000000-0000-4000-8000-000000000001'
const ENABLED = { nin: { enabled: true, state: 'test-only' }, newPatientRegistrationRequiresNin: true }

const ONE = {
  caseId: CASE, status: 'approved_new_identity', version: 2, candidateCount: 0, contactRecorded: true, ninStatus: 'verified',
  identityEvidence: 'nin', patient: { patientId: PATIENT, hid: 'HID-ZDEMAAA2' }, fullName: 'Patient One', dateOfBirth: '1990-01-02',
  createdAt: '2026-11-20T09:15:00.000Z', updatedAt: '2026-11-21T10:30:00.000Z', createdByMe: true,
}
const TWO = {
  caseId: OTHER_CASE, status: 'review_required', version: 1, candidateCount: 1, contactRecorded: false, ninStatus: 'not_verified',
  identityEvidence: 'none', fullName: 'Patient Two', dateOfBirth: '2019-05-06', createdAt: '2026-11-19T08:00:00.000Z',
  updatedAt: '2026-11-19T08:00:00.000Z', createdByMe: false,
}
const THREE = {
  caseId: THIRD_CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0, contactRecorded: true,
  ninStatus: 'verified', identityEvidence: 'nin', fullName: 'Patient Three', dateOfBirth: null, createdAt: '2026-11-18T08:00:00.000Z',
  updatedAt: '2026-11-18T08:00:00.000Z', createdByMe: true,
}
const page = (cases: readonly object[], nextCursor: string | null = null, view: 'mine' | 'facility' = 'mine') => ({ view, cases, nextCursor })
/** The case as GET :caseId reads it: the list item without its name, dates or starter. */
const detail = ({ fullName: _n, dateOfBirth: _d, createdAt: _c, updatedAt: _u, createdByMe: _m, contactRecorded: _r, ...item }: typeof ONE | typeof TWO | typeof THREE) => item

let setItem: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.resetAllMocks()
  unprovided.clear()
  session.permissions = [WRITE]
  api.registrationCapabilities.mockResolvedValue(ENABLED)
  api.listRegistrationCases.mockResolvedValue(page([ONE, TWO]))
  setItem = vi.spyOn(Storage.prototype, 'setItem')
})

afterEach(() => {
  expect([...unprovided]).toEqual([])
  // Nothing of the list is kept in the browser.
  expect(setItem).not.toHaveBeenCalled()
  setItem.mockRestore()
})

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason: unknown) => void = () => {}
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const table = (name = 'My registrations') => screen.findByRole('region', { name })
const rowOf = (region: HTMLElement, name: string) => within(region).getByRole('button', { name }).closest('tr') as HTMLElement
const listSection = () => screen.getByRole('heading', { level: 2, name: /^(My registrations|Registrations)$/ }).closest('section') as HTMLElement
/** Nothing internal on the screen: no case or patient id, no code, no permission, no dash, never "unverified". */
function expectPlainScreen() {
  const text = document.body.textContent ?? ''
  for (const id of [CASE, OTHER_CASE, THIRD_CASE, PATIENT]) expect(text).not.toContain(id)
  expect(text).not.toMatch(/permission|membership|view=|REGISTRATION_|VALIDATION_FAILED|_DENIED|unverified/i)
  expect(text).not.toMatch(/[–—]/)
}

describe('My registrations', () => {
  it('lists the desk’s own registrations, newest first as sent, in plain words, with no choice of all registrations', async () => {
    renderDept(<PatientRegistration />)
    expect(screen.getByText('Loading registrations…').getAttribute('role')).toBe('status')
    const region = await table()
    expect(api.listRegistrationCases).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, { view: 'mine' })
    expect(screen.getByRole('heading', { level: 2, name: 'My registrations' })).toBeTruthy()
    const rows = within(region).getAllByRole('row').slice(1)
    expect(rows.map(row => within(row).getAllByRole('button')[0]?.textContent)).toEqual(['Patient One', 'Patient Two'])
    const one = rowOf(region, 'Patient One')
    expect(within(one).getByText('Born 2 Jan 1990 · Started by you')).toBeTruthy()
    expect(within(one).getByText('HID-ZDEMAAA2')).toBeTruthy()
    expect(within(one).getByText('NIN Verified')).toBeTruthy()
    expect(within(one).getByText('New Health ID')).toBeTruthy()
    expect(within(one).getByText(/^\d{1,2} Nov 2026, \d{2}:\d{2}$/)).toBeTruthy()
    const two = rowOf(region, 'Patient Two')
    expect(within(two).getByText('No Health ID yet')).toBeTruthy()
    expect(within(two).getByText('NIN Not Verified')).toBeTruthy()
    expect(within(two).getByText('Possible match')).toBeTruthy()
    // With no names sent (an Identity before hid-system #340): "Started by you" on the member's own, nobody else named.
    expect(within(two).getByText('Born 6 May 2019')).toBeTruthy()
    expect(within(region).getAllByText(/Started by you/)).toHaveLength(1)
    // A member who does not approve registrations is offered neither all of them nor the NIN filter.
    expect(screen.queryByRole('button', { name: 'All registrations' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'NIN' })).toBeNull()
    expectPlainScreen()
  })

  it('says when there are none yet', async () => {
    api.listRegistrationCases.mockResolvedValue(page([]))
    renderDept(<PatientRegistration />)
    expect(await screen.findByText('No registrations yet')).toBeTruthy()
    expect(screen.getByText('Patients you register at this facility are listed here.')).toBeTruthy()
  })

  it('filters by status, reading the first page of what is chosen, and says when nothing matches', async () => {
    renderDept(<PatientRegistration />)
    await table()
    api.listRegistrationCases.mockResolvedValueOnce(page([]))
    const status = screen.getByRole('combobox', { name: 'Status' }) as HTMLSelectElement
    expect([...status.options].map(option => option.textContent)).toEqual(['All statuses', 'Needs approval', 'Possible match',
      'New Health ID', 'Linked', 'Already on Health ID', 'Rejected', 'Cancelled'])
    fireEvent.change(status, { target: { value: 'pending_new_identity_approval' } })
    expect(await screen.findByText('No matching registrations')).toBeTruthy()
    expect(screen.getByText('Change the filters to see more registrations.')).toBeTruthy()
    expect(api.listRegistrationCases).toHaveBeenLastCalledWith(DEMO_HOSPITAL_ID, { view: 'mine', status: 'pending_new_identity_approval' })
  })

  it('reads nothing, the list included, without identity registration write', () => {
    session.permissions = [APPROVE]
    renderDept(<PatientRegistration />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('You can’t register patients here')
    expect(api.listRegistrationCases).not.toHaveBeenCalled()
  })
})

describe('All registrations', () => {
  beforeEach(() => { session.permissions = [WRITE, APPROVE] })

  it('is offered to an approver: every registration at the facility, and with no names sent, "Started by you" on their own', async () => {
    renderDept(<PatientRegistration />)
    await table()
    expect(screen.getByRole('heading', { level: 2, name: 'Registrations' })).toBeTruthy()
    const mine = screen.getByRole('button', { name: 'My registrations' })
    const all = screen.getByRole('button', { name: 'All registrations' })
    expect(mine.getAttribute('aria-pressed')).toBe('true')
    api.listRegistrationCases.mockResolvedValue(page([ONE, TWO], null, 'facility'))
    fireEvent.click(all)
    const region = await table('All registrations')
    expect(all.getAttribute('aria-pressed')).toBe('true')
    expect(api.listRegistrationCases).toHaveBeenLastCalledWith(DEMO_HOSPITAL_ID, { view: 'facility' })
    expect(within(rowOf(region, 'Patient One')).getByText('Born 2 Jan 1990 · Started by you')).toBeTruthy()
    expect(within(rowOf(region, 'Patient Two')).getByText('Born 6 May 2019')).toBeTruthy()
    expect(within(region).getAllByText(/Started by you/)).toHaveLength(1)
    expectPlainScreen()
    // Back to the member's own.
    api.listRegistrationCases.mockResolvedValue(page([ONE]))
    fireEvent.click(mine)
    await table()
    expect(api.listRegistrationCases).toHaveBeenLastCalledWith(DEMO_HOSPITAL_ID, { view: 'mine' })
  })

  it('names who started each registration where Identity sends a name, and no name where it sends none (hid-system #340)', async () => {
    renderDept(<PatientRegistration />)
    await table()
    api.listRegistrationCases.mockResolvedValue(page([
      { ...ONE, createdByName: 'Staff One' }, { ...TWO, createdByName: ' Staff Two ' },
      { ...THREE, createdByName: null }, { ...TWO, caseId: 'c0000000-0000-4000-8000-000000000004', fullName: 'Patient Four', createdByName: null },
    ], null, 'facility'))
    fireEvent.click(screen.getByRole('button', { name: 'All registrations' }))
    const region = await table('All registrations')
    // A name is shown as sent, the member's own included.
    expect(within(rowOf(region, 'Patient One')).getByText('Born 2 Jan 1990 · Started by Staff One')).toBeTruthy()
    expect(within(rowOf(region, 'Patient Two')).getByText('Born 6 May 2019 · Started by Staff Two')).toBeTruthy()
    // No name: "Started by you" on the member's own, and nothing on anyone else's.
    expect(within(rowOf(region, 'Patient Three')).getByText('Date of birth not given · Started by you')).toBeTruthy()
    expect(within(rowOf(region, 'Patient Four')).getByText('Born 6 May 2019')).toBeTruthy()
    expect(within(region).getAllByText(/Started by/)).toHaveLength(3)
    expectPlainScreen()
  })

  it('says when the facility has none yet', async () => {
    renderDept(<PatientRegistration />)
    await table()
    api.listRegistrationCases.mockResolvedValue(page([], null, 'facility'))
    fireEvent.click(screen.getByRole('button', { name: 'All registrations' }))
    expect(await screen.findByText('Patients registered at this facility are listed here.')).toBeTruthy()
    expect(screen.getByText('No registrations yet')).toBeTruthy()
  })

  it('filters registrations without a NIN, with the status', async () => {
    renderDept(<PatientRegistration />)
    await table()
    fireEvent.click(screen.getByRole('button', { name: 'All registrations' }))
    await table('All registrations')
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'review_required' } })
    const evidence = screen.getByRole('combobox', { name: 'NIN' }) as HTMLSelectElement
    expect([...evidence.options].map(option => option.textContent))
      .toEqual(['With or without a NIN', 'Registered without a NIN', 'Registered with a NIN'])
    fireEvent.change(evidence, { target: { value: 'none' } })
    await waitFor(() => expect(api.listRegistrationCases).toHaveBeenLastCalledWith(DEMO_HOSPITAL_ID,
      { view: 'facility', status: 'review_required', evidence: 'none' }))
  })

  it('goes back to the member’s own registrations when Identity refuses all of them, and offers them no more', async () => {
    renderDept(<PatientRegistration />)
    await table()
    api.listRegistrationCases.mockRejectedValueOnce(new HidApiError(403, 'Only staff who approve registrations can see every case at this facility.',
      { code: 'REGISTRATION_CASE_LIST_DENIED' }))
    fireEvent.click(screen.getByRole('button', { name: 'All registrations' }))
    expect(await screen.findByText('Only staff who approve registrations can see every registration at this facility. Showing your registrations instead.'))
      .toBeTruthy()
    await table()
    expect(api.listRegistrationCases).toHaveBeenLastCalledWith(DEMO_HOSPITAL_ID, { view: 'mine' })
    expect(screen.queryByRole('button', { name: 'All registrations' })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'My registrations' })).toBeTruthy()
    expectPlainScreen()
  })

  it('shows only the answer for the list chosen last', async () => {
    const first = deferred<unknown>()
    api.listRegistrationCases.mockReturnValueOnce(first.promise)
    renderDept(<PatientRegistration />)
    api.listRegistrationCases.mockResolvedValueOnce(page([TWO], null, 'facility'))
    fireEvent.click(await screen.findByRole('button', { name: 'All registrations' }))
    const region = await table('All registrations')
    await act(async () => { first.resolve(page([ONE])) })
    expect(within(region).queryByRole('button', { name: 'Patient One' })).toBeNull()
    expect(within(region).getByRole('button', { name: 'Patient Two' })).toBeTruthy()
  })
})

describe('Load more', () => {
  it('adds the next page under the rows while Identity sends one, then goes', async () => {
    api.listRegistrationCases.mockResolvedValueOnce(page([ONE], 'next-page_2')).mockResolvedValueOnce(page([TWO]))
    renderDept(<PatientRegistration />)
    await table()
    const more = screen.getByRole('button', { name: 'Load more' })
    more.focus()
    fireEvent.click(more)
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Load more|^Loading/ })).toBeNull())
    expect(api.listRegistrationCases).toHaveBeenLastCalledWith(DEMO_HOSPITAL_ID, { view: 'mine', cursor: 'next-page_2' })
    const rows = within(await table()).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(2)
    // The button is gone, so focus goes to the line that says every one is shown.
    const end = within(listSection()).getByText('Every registration in this list is shown.')
    await waitFor(() => expect(document.activeElement).toBe(end))
  })

  it('keeps the rows read when a page fails, and tries again', async () => {
    api.listRegistrationCases.mockResolvedValueOnce(page([ONE], 'next-page_2')).mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce(page([TWO], 'next-page_3'))
    renderDept(<PatientRegistration />)
    await table()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    // Under classic's title over every refusal after a read (Registration.tsx 301).
    const moreAlert = (await screen.findByText('We couldn’t load more registrations. Try again.')).closest('[role="alert"]')
    expect(moreAlert?.querySelector('.hid-ehr-dept-notice-title')?.textContent).toBe('That didn’t work')
    expect(within(await table()).getAllByRole('row').slice(1)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'My registrations' })).getAllByRole('row').slice(1)).toHaveLength(2))
    expect(screen.queryByText('We couldn’t load more registrations. Try again.')).toBeNull()
    expect(within(listSection()).getByText('More registrations added below.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy()
  })

  it('starts again from the top when Identity did not issue the page link, and says so in plain words', async () => {
    api.listRegistrationCases.mockResolvedValueOnce(page([ONE], 'next-page_2'))
      .mockRejectedValueOnce(new HidApiError(400, 'This page link is not valid. Start again from the first page.', { code: 'REGISTRATION_CASE_CURSOR_INVALID' }))
      .mockResolvedValueOnce(page([ONE, TWO]))
    renderDept(<PatientRegistration />)
    await table()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('The next page could not be loaded, so the list was loaded again from the first page.')).toBeTruthy()
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'My registrations' })).getAllByRole('row').slice(1)).toHaveLength(2))
    expect(api.listRegistrationCases.mock.calls.map(call => call[1])).toEqual([{ view: 'mine' }, { view: 'mine', cursor: 'next-page_2' }, { view: 'mine' }])
    expect(document.activeElement).toBe(screen.getByText('The next page could not be loaded, so the list was loaded again from the first page.').closest('.hid-ehr-dept-notice'))
    expect(screen.queryByText('Every registration in this list is shown.')).toBeNull()
    expectPlainScreen()
  })

  it('drops a page that answers after the list or a filter has changed', async () => {
    const later = deferred<unknown>()
    api.listRegistrationCases.mockResolvedValueOnce(page([ONE], 'next-page_2')).mockReturnValueOnce(later.promise)
      .mockResolvedValueOnce(page([THREE]))
    renderDept(<PatientRegistration />)
    await table()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByRole('button', { name: 'Loading…' })
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'pending_new_identity_approval' } })
    const region = await table()
    await waitFor(() => expect(within(region).getByRole('button', { name: 'Patient Three' })).toBeTruthy())
    await act(async () => { later.resolve(page([TWO])) })
    expect(within(region).queryByRole('button', { name: 'Patient Two' })).toBeNull()
    expect(within(region).getAllByRole('row').slice(1)).toHaveLength(1)
    expect(screen.queryByText('More registrations added below.')).toBeNull()
  })

  it('goes back to the member’s own registrations when Identity refuses a later page of all of them', async () => {
    session.permissions = [WRITE, APPROVE]
    renderDept(<PatientRegistration />)
    await table()
    const denied = new HidApiError(403, 'Only staff who approve registrations can see every case at this facility.', { code: 'REGISTRATION_CASE_LIST_DENIED' })
    api.listRegistrationCases.mockResolvedValueOnce(page([ONE], 'next-page_2', 'facility'))
      .mockResolvedValueOnce(page([TWO], 'next-page_2', 'facility')).mockRejectedValueOnce(denied).mockResolvedValueOnce(page([ONE]))
    fireEvent.click(screen.getByRole('button', { name: 'All registrations' }))
    await table('All registrations')
    fireEvent.change(screen.getByRole('combobox', { name: 'NIN' }), { target: { value: 'none' } })
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'All registrations' })).getByRole('button', { name: 'Patient Two' })).toBeTruthy())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('Only staff who approve registrations can see every registration at this facility. Showing your registrations instead.'))
      .toBeTruthy()
    expect(api.listRegistrationCases).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, { view: 'facility', evidence: 'none', cursor: 'next-page_2' })
    await table()
    // Their own, without the filter only approvers are offered.
    expect(api.listRegistrationCases).toHaveBeenLastCalledWith(DEMO_HOSPITAL_ID, { view: 'mine' })
    expect(screen.queryByRole('button', { name: 'All registrations' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'NIN' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expectPlainScreen()
  })
})

describe('a list that can’t be read', () => {
  const NO_ACCESS = 'You can’t see the registrations at this facility. Ask your facility administrator if you need to.'
  const FAILED = 'We couldn’t load registrations. Try again.'
  it.each([
    ['VALIDATION_FAILED', 400, FAILED],
    ['PURPOSE_OF_USE_REQUIRED', 400, FAILED],
    ['FACILITY_REQUIRED', 400, FAILED],
    ['AUTHENTICATION_REQUIRED', 401, 'Your session has ended. Please sign in again.'],
    ['FACILITY_ACCESS_DENIED', 403, NO_ACCESS],
    ['PATIENT_SCOPE_DENIED', 403, NO_ACCESS],
    ['NO_ACTIVE_FACILITY_MEMBERSHIP', 403, NO_ACCESS],
    ['PERMISSION_DENIED', 403, NO_ACCESS],
    ['INTERNAL_ERROR', 500, 'Health ID isn’t available right now. Please try again in a few minutes.'],
    ['NETWORK_ERROR', 0, 'We couldn’t reach Health ID. Check your connection and try again.'],
  ])('%s: says so in plain words, never the code, and tries again', async (code, status, words) => {
    api.listRegistrationCases.mockRejectedValueOnce(new HidApiError(status, 'Identity said something technical.', { code }))
    renderDept(<PatientRegistration />)
    expect(await screen.findByText(words)).toBeTruthy()
    expect(screen.getByText(words).closest('[role="alert"]')?.querySelector('.hid-ehr-dept-notice-title')?.textContent).toBe('That didn’t work')
    expect(document.body.textContent).not.toContain(code)
    expect(document.body.textContent).not.toContain('Identity said something technical.')
    expectPlainScreen()
    fireEvent.click(within(listSection()).getByRole('button', { name: 'Try again' }))
    expect(await table()).toBeTruthy()
    expect(screen.queryByText(words)).toBeNull()
  })

  it('an answer in another shape: its own words', async () => {
    api.listRegistrationCases.mockRejectedValueOnce(new Error('The registration list answered in a shape this page does not read.'))
    renderDept(<PatientRegistration />)
    expect(await screen.findByText(FAILED)).toBeTruthy()
    expect(screen.queryByText(/shape/)).toBeNull()
  })
})

describe('opening a registration from the list', () => {
  it('reads it by GET :caseId and opens it by the list’s name; Back returns to the same row, list and pages', async () => {
    api.listRegistrationCases.mockResolvedValueOnce(page([ONE], 'next-page_2')).mockResolvedValueOnce(page([TWO]))
    api.registrationCase.mockResolvedValue(detail(TWO))
    renderDept(<PatientRegistration />)
    await table()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    const region = await screen.findByRole('region', { name: 'My registrations' })
    await waitFor(() => expect(within(region).getAllByRole('row').slice(1)).toHaveLength(2))
    fireEvent.click(within(rowOf(region, 'Patient Two')).getByRole('button', { name: /^Open/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Two' })).toBeTruthy()
    expect(api.registrationCase).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, OTHER_CASE)
    // When it was started, as the list says.
    const facts = within(screen.getByRole('heading', { name: 'Saved record' }).closest('section') as HTMLElement)
    expect(facts.getByText('Started').nextElementSibling?.textContent).toMatch(/^19 Nov 2026, \d{2}:\d{2}$/)
    expect(facts.getByText('NIN').nextElementSibling?.textContent).toBe('NIN Not Verified')
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    const back = await table()
    expect(within(back).getAllByRole('row').slice(1)).toHaveLength(2)
    expect(document.activeElement).toBe(within(back).getByRole('button', { name: 'Patient Two' }))
    // Not read again, and not listed twice.
    expect(api.listRegistrationCases).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('region', { name: 'Opened on this visit' })).toBeNull()
    expect((screen.getByRole('textbox', { name: 'Registration ID' }) as HTMLInputElement).value).toBe('')
  })

  it('says a row could not be opened in plain words, and stays on the list', async () => {
    api.registrationCase.mockRejectedValueOnce(new Error('lost'))
    renderDept(<PatientRegistration />)
    const region = await table()
    fireEvent.click(within(region).getByRole('button', { name: 'Patient One' }))
    expect(await within(listSection()).findByText('We couldn’t open that registration.')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Patient registration')
    // Said no more once another filter is chosen.
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'rejected' } })
    await waitFor(() => expect(screen.queryByText('We couldn’t open that registration.')).toBeNull())
  })

  it('a decision made there is shown on its row', async () => {
    session.permissions = [WRITE, APPROVE]
    api.listRegistrationCases.mockResolvedValue(page([THREE]))
    api.registrationCase.mockResolvedValue(detail(THREE))
    api.approveNewRegistration.mockResolvedValue({ caseId: THIRD_CASE, status: 'approved_new_identity', version: 2, candidateCount: 0,
      patient: { patientId: PATIENT, hid: 'HID-ZDEMAAA2' } })
    renderDept(<PatientRegistration />)
    const region = await table()
    expect(within(rowOf(region, 'Patient Three')).getByText('Date of birth not given · Started by you')).toBeTruthy()
    fireEvent.click(within(region).getByRole('button', { name: 'Patient Three' }))
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Three' })
    const actions = screen.getByRole('heading', { name: 'Available actions' }).closest('section') as HTMLElement
    fireEvent.click(within(actions).getByRole('button', { name: 'Create Health ID' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Why (for the record)' }), { target: { value: 'Checked at the desk.' } })
    fireEvent.click(within(screen.getByRole('form', { name: 'Create Health ID' })).getByRole('button', { name: 'Create Health ID' }))
    await waitFor(() => expect(document.getElementById('registration-status')?.textContent).toBe('New Health ID created.'))
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    const row = rowOf(await table(), 'Patient Three')
    expect(within(row).getByText('New Health ID')).toBeTruthy()
    expect(within(row).getByText('HID-ZDEMAAA2')).toBeTruthy()
    // Updated when the decision was made, not when the list was read.
    expect(within(row).queryByText(dateText(THREE.updatedAt))).toBeNull()
    // The page writes the Lagos day (P2-4), so "today" is the Lagos day too: between 23:00 and 24:00 UTC the device's
    // own day is still the day before.
    const today = formatDate(Date.now())
    expect(within(row).getByText(new RegExp(`^${today}, \\d{2}:\\d{2}$`))).toBeTruthy()
    expect(api.listRegistrationCases).toHaveBeenCalledTimes(1)
  })

  it('a decision that takes a registration out of the Status chosen takes it out of that list', async () => {
    session.permissions = [WRITE, APPROVE]
    api.listRegistrationCases.mockResolvedValueOnce(page([THREE, ONE])).mockResolvedValueOnce(page([THREE]))
    api.registrationCase.mockResolvedValue(detail(THREE))
    api.approveNewRegistration.mockResolvedValue({ caseId: THIRD_CASE, status: 'approved_new_identity', version: 2, candidateCount: 0,
      patient: { patientId: PATIENT, hid: 'HID-ZDEMAAA2' } })
    renderDept(<PatientRegistration />)
    await table()
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'pending_new_identity_approval' } })
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'My registrations' })).queryByRole('button', { name: 'Patient One' })).toBeNull())
    fireEvent.click(within(await table()).getByRole('button', { name: 'Patient Three' }))
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Three' })
    const actions = screen.getByRole('heading', { name: 'Available actions' }).closest('section') as HTMLElement
    fireEvent.click(within(actions).getByRole('button', { name: 'Create Health ID' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Why (for the record)' }), { target: { value: 'Checked at the desk.' } })
    fireEvent.click(within(screen.getByRole('form', { name: 'Create Health ID' })).getByRole('button', { name: 'Create Health ID' }))
    await waitFor(() => expect(document.getElementById('registration-status')?.textContent).toBe('New Health ID created.'))
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    // No longer under "Needs approval": listed with the ones opened on this visit, where focus returns.
    expect(await screen.findByText('No matching registrations')).toBeTruthy()
    const visit = screen.getByRole('region', { name: 'Opened on this visit' })
    expect(within(visit).getByText('New Health ID')).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Registration for Patient Three'))
    expect(api.listRegistrationCases).toHaveBeenCalledTimes(2)
  })

  it('"Opening…" stays with the registration being opened when the list is read again meanwhile', async () => {
    const opening = deferred<unknown>()
    api.registrationCase.mockReturnValueOnce(opening.promise)
    renderDept(<PatientRegistration />)
    const region = await table()
    fireEvent.click(within(region).getByRole('button', { name: 'Patient One' }))
    expect(within(rowOf(region, 'Patient One')).getByRole('button', { name: /^Opening…/ })).toBeTruthy()
    api.listRegistrationCases.mockResolvedValueOnce(page([TWO, ONE]))
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'review_required' } })
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'My registrations' })).getAllByRole('button')[0]?.textContent).toBe('Patient Two'))
    const now = screen.getByRole('region', { name: 'My registrations' })
    expect(within(rowOf(now, 'Patient Two')).queryByText('Opening…')).toBeNull()
    expect(within(rowOf(now, 'Patient One')).getByText('Opening…')).toBeTruthy()
    await act(async () => { opening.resolve(detail(ONE)) })
    expect(await screen.findByRole('heading', { level: 1, name: 'Registration for Patient One' })).toBeTruthy()
  })

  it('a registration without a NIN this approver started waits for another approver, as the list says', async () => {
    session.permissions = [WRITE, APPROVE]
    const mine = { ...TWO, createdByMe: true }
    api.listRegistrationCases.mockResolvedValue(page([mine]))
    api.registrationCase.mockResolvedValue({ ...detail(mine), candidates: [] })
    renderDept(<PatientRegistration />)
    fireEvent.click(within(await table()).getByRole('button', { name: 'Patient Two' }))
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Two' })
    expect(screen.getByText('Sent for review. This may be someone who is already registered. An approver at this facility, other than the person who started it, will decide.'))
      .toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Give a new Health ID' })).toBeNull()
  })

  it('another member’s registration without a NIN is the approver’s to decide', async () => {
    session.permissions = [WRITE, APPROVE]
    api.listRegistrationCases.mockResolvedValue(page([TWO]))
    api.registrationCase.mockResolvedValue({ ...detail(TWO), candidates: [] })
    renderDept(<PatientRegistration />)
    fireEvent.click(within(await table()).getByRole('button', { name: 'Patient Two' }))
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Two' })
    expect(screen.getByRole('button', { name: 'Give a new Health ID' })).toBeTruthy()
  })
})

describe('a registration started here', () => {
  it('is read into the list again, so it is listed there once, not as one opened on this visit', async () => {
    api.listRegistrationCases.mockResolvedValueOnce(page([TWO])).mockResolvedValueOnce(page([ONE, TWO]))
    api.resolveNin.mockResolvedValueOnce(detail(ONE))
    api.registrationCase.mockResolvedValue(detail(ONE))
    renderDept(<PatientRegistration />)
    await table()
    fireEvent.click(screen.getByRole('button', { name: 'Create record' }))
    fireEvent.input(await screen.findByLabelText(/^NIN \(11 digits\)/), { target: { value: '00000000000' } })
    fireEvent.input(screen.getByLabelText(/^First name/), { target: { value: 'Patient' } })
    fireEvent.input(screen.getByLabelText(/^Last name/), { target: { value: 'One' } })
    fireEvent.input(screen.getByLabelText(/^Date of birth/), { target: { value: '1990-01-02' } })
    fireEvent.input(screen.getByLabelText(/^Phone/), { target: { value: '0803 123 4567' } })
    fireEvent.input(screen.getByLabelText(/^Address/), { target: { value: '3 Example Street' } })
    fireEvent.input(screen.getByLabelText(/^City or town/), { target: { value: 'Ikeja' } })
    fireEvent.change(screen.getByLabelText(/^State/), { target: { value: 'LA' } })
    fireEvent.input(screen.getByLabelText(/^Local government area/), { target: { value: 'Ikeja' } })
    fireEvent.change(screen.getByLabelText(/^Does the patient already have a Health ID/), { target: { value: 'no' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check NIN' }))
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient One' })
    await waitFor(() => expect(api.listRegistrationCases).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    const region = await table()
    expect(within(region).getAllByRole('row').slice(1)).toHaveLength(2)
    expect(document.activeElement).toBe(within(region).getByRole('button', { name: 'Patient One' }))
    expect(screen.queryByRole('region', { name: 'Opened on this visit' })).toBeNull()
  })
})

/*
 * hid-system 0177: a registration with a NIN that may be someone already registered. An approver who did not start it links
 * a listed patient or creates a new Health ID, with a written reason; the one who started it may only link.
 */
describe('a registration with a NIN and a possible match, as an approver reads it', () => {
  const FOUR = { ...TWO, ninStatus: 'verified', identityEvidence: 'nin', fullName: 'Patient Four', createdByMe: false }
  const MATCH = { patientId: PATIENT, fullName: 'Patient One', dateOfBirth: '2019-05-07' }
  /** The case as Identity reads it from 0177 on, while it is under review: it says who started it, and whose it is. */
  const read = (item: typeof FOUR, candidates: readonly object[] = [MATCH]) => ({ ...detail(item), createdByMe: item.createdByMe, fullName: item.fullName, dateOfBirth: item.dateOfBirth, candidates })
  const before = (item: typeof FOUR) => ({ ...detail(item), candidates: [MATCH] })

  beforeEach(() => { session.permissions = [WRITE, APPROVE] })

  async function openIt(item: typeof FOUR, candidates?: readonly object[]) {
    api.listRegistrationCases.mockResolvedValue(page([item]))
    api.registrationCase.mockResolvedValue(read(item, candidates))
    renderDept(<PatientRegistration />)
    fireEvent.click(within(await table()).getByRole('button', { name: 'Patient Four' }))
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Four' })
    return screen.getByRole('heading', { name: 'Available actions' }).closest('section') as HTMLElement
  }
  const saved = () => within(screen.getByRole('heading', { name: 'Saved record' }).closest('section') as HTMLElement)

  it('started by someone else: shows the person next to the match, and creates a new Health ID with a reason', async () => {
    api.approveNewRegistration.mockResolvedValue({ caseId: OTHER_CASE, status: 'approved_new_identity', version: 2, candidateCount: 1,
      patient: { patientId: 'a0000000-0000-4000-8000-000000000004', hid: 'HID-ZDEMAAB3' } })
    const actions = await openIt(FOUR)
    expect(screen.getByText('This person may already be on Health ID. Link them only if they are the same person. If none of these is them, create a new Health ID.')).toBeTruthy()
    expect(saved().getByText('Date of birth').nextElementSibling?.textContent).toBe('6 May 2019')
    expect(saved().getByText('Born 7 May 2019')).toBeTruthy()
    expect(within(actions).getByRole('button', { name: 'Link to this person' })).toBeTruthy()
    fireEvent.click(within(actions).getByRole('button', { name: 'Create Health ID' }))
    const form = screen.getByRole('form', { name: 'Create Health ID' })
    expect(within(form).getByText('Check each possible match first. A new Health ID can’t be undone.')).toBeTruthy()
    // Never without a reason.
    fireEvent.click(within(form).getByRole('button', { name: 'Create Health ID' }))
    expect(within(form).getByText('Enter a review reason between 8 and 500 characters.')).toBeTruthy()
    expect(api.approveNewRegistration).not.toHaveBeenCalled()
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Different person: born a day apart' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Create Health ID' }))
    await waitFor(() => expect(document.getElementById('registration-status')?.textContent).toBe('New Health ID created.'))
    expect(api.approveNewRegistration).toHaveBeenCalledTimes(1)
    expect(api.approveNewRegistration).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, expect.objectContaining({ caseId: OTHER_CASE, version: 1 }),
      'Different person: born a day apart', expect.any(String))
    expect(saved().getByText('Health ID').nextElementSibling?.textContent).toBe('HID-ZDEMAAB3')
  })

  it('started by this approver: offers the link only, and says another approver must create it', async () => {
    const actions = await openIt({ ...FOUR, createdByMe: true })
    expect(screen.getByText(/another approver at this facility must create their Health ID, because you started this registration\.$/)).toBeTruthy()
    expect(within(actions).getByRole('button', { name: 'Link to this person' })).toBeTruthy()
    expect(within(actions).queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  async function openById(says: object) {
    api.listRegistrationCases.mockResolvedValue(page([]))
    api.registrationCase.mockResolvedValue({ ...before(FOUR), ...says })
    renderDept(<PatientRegistration />)
    const field = await screen.findByRole('textbox', { name: 'Registration ID' })
    fireEvent.change(field, { target: { value: OTHER_CASE } })
    fireEvent.click(within(field.closest('form') as HTMLElement).getByRole('button', { name: 'Open' }))
  }

  it('opened by its Registration ID: the case says whose it is and who started it, so it is decided there too', async () => {
    await openById({ createdByMe: false, fullName: 'Patient Four', dateOfBirth: '2019-05-06' })
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Four' })
    expect(saved().getByText('Date of birth').nextElementSibling?.textContent).toBe('6 May 2019')
    expect(screen.getByRole('button', { name: 'Create Health ID' })).toBeTruthy()
  })

  it('opened by its Registration ID by the one who started it: the link only', async () => {
    await openById({ createdByMe: true, fullName: 'Patient Four', dateOfBirth: null })
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Four' })
    expect(screen.getByText(/because you started this registration\.$/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it.each([['by its Registration ID', false], ['from the list, which says who started it', true]])('opened %s on an Identity whose case doesn’t say: the link only, in the words it had', async (_how, listed) => {
    if (listed) {
      api.listRegistrationCases.mockResolvedValue(page([FOUR]))
      api.registrationCase.mockResolvedValue(before(FOUR))
      renderDept(<PatientRegistration />)
      fireEvent.click(within(await table()).getByRole('button', { name: 'Patient Four' }))
      await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Four' })
    } else {
      await openById({})
      await screen.findByRole('heading', { level: 1, name: 'Earlier registration' })
    }
    expect(screen.getByText('This person may already be on Health ID. Pick the right one to link them.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Link to this person' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it('with the matches not shown: never offers a new Health ID', async () => {
    const actions = await openIt(FOUR, [])
    expect(screen.getByText('Can’t show the matches')).toBeTruthy()
    expect(within(actions).queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it('for staff who do not approve registrations: offers no decision', async () => {
    session.permissions = [WRITE]
    const actions = await openIt(FOUR)
    expect(within(actions).queryByRole('button', { name: 'Create Health ID' })).toBeNull()
    expect(within(actions).queryByRole('button', { name: 'Link to this person' })).toBeNull()
    expect(screen.getByText('This person may already be on Health ID. Ask an approver at this facility to open this registration: they link it to the right person, or create a new Health ID.')).toBeTruthy()
  })

  it.each([
    ['REGISTRATION_REVIEW_SECOND_PERSON_REQUIRED', 403, 'Another approver must decide this registration, because you started it.'],
    ['REGISTRATION_CASE_ALREADY_DECIDED', 409, 'This registration has already been decided. Refresh it to see the decision.'],
    ['VERSION_CONFLICT', 412, 'This was changed somewhere else. Refresh the page and try again.'],
  ])('says a %s refusal in plain words', async (code, status, words) => {
    api.approveNewRegistration.mockRejectedValue(new HidApiError(status, 'Identity’s own text', { code }))
    const actions = await openIt(FOUR)
    fireEvent.click(within(actions).getByRole('button', { name: 'Create Health ID' }))
    const form = screen.getByRole('form', { name: 'Create Health ID' })
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Different person: born a day apart' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Create Health ID' }))
    expect((await within(form).findByRole('alert')).textContent).toContain(words)
    expect(document.body.textContent).not.toContain('Identity’s own text')
  })

  /*
   * hid-system 0177: when an approver opens an undecided registration, Identity looks again for people who match it and lists
   * them, which puts it under review; and it refuses a new Health ID while someone who matches is not listed yet.
   */
  const ALONE = { ...FOUR, status: 'pending_new_identity_approval', candidateCount: 0 }
  /** Nobody listed: the case says nothing of the person, or of who started it. */
  const alone = { ...detail(ALONE as typeof FOUR), candidates: [] }
  const SINCE = { patientId: 'a0000000-0000-4000-8000-000000000009', fullName: 'Patient Nine', dateOfBirth: '2019-05-06' }
  const now = (createdByMe: boolean, candidates: readonly object[] = [SINCE], version = 2) =>
    read({ ...FOUR, createdByMe, version, candidateCount: candidates.length }, candidates)
  const APPROVED = { caseId: OTHER_CASE, status: 'approved_new_identity', version: 3, candidateCount: 1,
    patient: { patientId: 'a0000000-0000-4000-8000-000000000004', hid: 'HID-ZDEMAAB3' } }
  const refusal = (status: number, code: string) => new HidApiError(status, 'Identity’s own text', { code })
  const available = () => screen.getByRole('heading', { name: 'Available actions' }).closest('section') as HTMLElement
  const refused = () => screen.findByRole('alert')
  const formIn = (name: string) => screen.queryByRole('form', { name })

  async function openFromList(item: typeof FOUR, reads: readonly object[]) {
    api.listRegistrationCases.mockResolvedValue(page([item]))
    for (const value of reads) api.registrationCase.mockResolvedValueOnce(value)
    renderDept(<PatientRegistration />)
    fireEvent.click(within(await table()).getByRole('button', { name: 'Patient Four' }))
    await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Four' })
  }
  function createWith(reason: string) {
    if (!formIn('Create Health ID')) fireEvent.click(within(available()).getByRole('button', { name: 'Create Health ID' }))
    const form = screen.getByRole('form', { name: 'Create Health ID' })
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: reason } })
    fireEvent.click(within(form).getByRole('button', { name: 'Create Health ID' }))
  }

  it.each([['from the list, which had nobody', true], ['by its Registration ID', false]])('opened %s: shows who is found on opening, and offers the link and a new Health ID', async (_how, listed) => {
    api.approveNewRegistration.mockResolvedValue(APPROVED)
    if (listed) await openFromList(ALONE as typeof FOUR, [now(false)])
    else {
      await openById({ ...now(false) })
      await screen.findByRole('heading', { level: 1, name: 'Registration for Patient Four' })
    }
    expect(screen.getByText('This person may already be on Health ID. Link them only if they are the same person. If none of these is them, create a new Health ID.')).toBeTruthy()
    expect(screen.queryByText(/^No match found/)).toBeNull()
    expect(saved().getByText('Patient Nine')).toBeTruthy()
    expect(saved().getByText('Possible matches').nextElementSibling?.textContent).toBe('1 possible existing patient.')
    expect(within(available()).getByRole('button', { name: 'Link to this person' })).toBeTruthy()
    createWith('Different person: seen with their card')
    await waitFor(() => expect(document.getElementById('registration-status')?.textContent).toBe('New Health ID created.'))
    // The version of the answer that listed them, not the list's.
    expect(api.approveNewRegistration.mock.calls[0]?.[1]).toMatchObject({ caseId: OTHER_CASE, version: 2 })
  })

  it('put under review by opening it, for the approver who started it: the link only', async () => {
    await openFromList({ ...ALONE, createdByMe: true } as typeof FOUR, [now(true)])
    expect(saved().getByText('Patient Nine')).toBeTruthy()
    expect(screen.getByText(/because you started this registration\.$/)).toBeTruthy()
    expect(within(available()).getByRole('button', { name: 'Link to this person' })).toBeTruthy()
    expect(within(available()).queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it('refused because someone else matches now: reads it again, shows them, and asks for the decision again', async () => {
    await openFromList(ALONE as typeof FOUR, [alone, now(false)])
    expect(screen.getByText('No match found. You can give them a new Health ID.')).toBeTruthy()
    api.approveNewRegistration.mockRejectedValueOnce(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND')).mockResolvedValueOnce(APPROVED)
    createWith('Nobody was found')
    expect((await refused()).textContent).toContain('No Health ID was created. A possible match has been found since, and must be checked first. Everyone found is listed here.')
    expect(document.body.textContent).not.toMatch(/Identity’s own text|REGISTRATION_NEW_MATCH_FOUND/)
    expect(api.registrationCase).toHaveBeenCalledTimes(2)
    expect(saved().getByText('Patient Nine')).toBeTruthy()
    expect(screen.queryByText(/^No match found/)).toBeNull()
    // The form went, with the reason written before anyone was listed: pressing the same button again creates nothing.
    expect(formIn('Create Health ID')).toBeNull()
    expect(document.activeElement?.tagName).toBe('H1')
    expect(within(available()).getByRole('button', { name: 'Link to this person' })).toBeTruthy()
    fireEvent.click(within(available()).getByRole('button', { name: 'Create Health ID' }))
    expect((within(screen.getByRole('form', { name: 'Create Health ID' })).getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
    createWith('Different person: seen with their card')
    await waitFor(() => expect(document.getElementById('registration-status')?.textContent).toBe('New Health ID created.'))
    expect(api.approveNewRegistration.mock.calls.map(call => call[1].version)).toEqual([1, 2])
    expect(api.approveNewRegistration.mock.calls[1]?.[3]).not.toBe(api.approveNewRegistration.mock.calls[0]?.[3])
  })

  it.each([
    ['REGISTRATION_NEW_MATCH_FOUND', 409],
    // Another approver opened it meanwhile, which listed them.
    ['REGISTRATION_REVIEW_SECOND_PERSON_REQUIRED', 403],
  ])('a %s refusal, for the approver who started it: shows them, and leaves a new Health ID to another approver', async (code, status) => {
    await openFromList({ ...ALONE, createdByMe: true } as typeof FOUR, [alone, now(true)])
    api.approveNewRegistration.mockRejectedValue(refusal(status, code))
    createWith('Nobody was found')
    expect((await refused()).textContent).toContain('No Health ID was created. A possible match has been found since, and must be checked first.')
    expect(saved().getByText('Patient Nine')).toBeTruthy()
    expect(screen.getByText(/another approver at this facility must create their Health ID, because you started this registration\.$/)).toBeTruthy()
    expect(within(available()).getByRole('button', { name: 'Link to this person' })).toBeTruthy()
    expect(within(available()).queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it.each([['REGISTRATION_NEW_MATCH_FOUND', 409], ['VERSION_CONFLICT', 412]])('under review already, a %s refusal shows the new match beside the first', async (code, status) => {
    await openFromList(FOUR, [now(false, [MATCH], 1), now(false, [SINCE, MATCH])])
    api.approveNewRegistration.mockRejectedValue(refusal(status, code))
    createWith('Different person: born a day apart')
    expect((await refused()).textContent).toContain('No Health ID was created. Another possible match has been found since, and must be checked first. Everyone found is listed here.')
    expect(saved().getByText('Patient Nine')).toBeTruthy()
    expect(saved().getByText('Patient One')).toBeTruthy()
    expect(formIn('Create Health ID')).toBeNull()
  })

  it('a link refused because the registration changed shows the new match too', async () => {
    await openFromList(FOUR, [now(false, [MATCH], 1), now(false, [SINCE, MATCH])])
    api.linkExistingRegistration.mockRejectedValue(refusal(412, 'VERSION_CONFLICT'))
    fireEvent.click(within(available()).getByRole('button', { name: 'Link to this person' }))
    const form = screen.getByRole('form', { name: 'Link to this person' })
    fireEvent.change(within(form).getByRole('combobox'), { target: { value: PATIENT } })
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'The same person' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Link to this person' }))
    expect((await refused()).textContent).toContain('They were not linked. Another possible match has been found since, and must be checked first.')
    expect(saved().getByText('Patient Nine')).toBeTruthy()
    expect(formIn('Link to this person')).toBeNull()
  })

  // The one chosen can't be linked, however often it is asked: why, and only what is left to do here.
  const NOT_THEM = 'They were not linked. This patient’s record already has a different NIN, so this is probably someone else.'
  const NOT_ACTIVE = 'They were not linked. This record is no longer active.'
  const ANOTHER = { ...MATCH, patientId: 'a0000000-0000-4000-8000-000000000008', fullName: 'Patient Eight' }
  function linkTo(patientId: string) {
    fireEvent.click(within(available()).getByRole('button', { name: 'Link to this person' }))
    const form = screen.getByRole('form', { name: 'Link to this person' })
    fireEvent.change(within(form).getByRole('combobox'), { target: { value: patientId } })
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'The same person' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Link to this person' }))
  }
  it.each([
    ['PATIENT_ALREADY_HAS_NIN', 'started by someone else, with another match', false, [MATCH, ANOTHER], `${NOT_THEM} Check the other matches, or create a new Health ID.`],
    ['PATIENT_ALREADY_HAS_NIN', 'started by someone else, with nobody else listed', false, [MATCH], `${NOT_THEM} You can create a new Health ID.`],
    ['PATIENT_ALREADY_HAS_NIN', 'started by this approver, with another match', true, [MATCH, ANOTHER], `${NOT_THEM} Check the other matches.`],
    ['PATIENT_ALREADY_HAS_NIN', 'started by this approver, with nobody else listed', true, [MATCH], NOT_THEM],
    ['PATIENT_NOT_A_REVIEW_CANDIDATE', 'with another match', false, [MATCH, ANOTHER], `${NOT_ACTIVE} Check the other matches.`],
    ['PATIENT_NOT_A_REVIEW_CANDIDATE', 'with nobody else listed', false, [MATCH], NOT_ACTIVE],
  ])('a link refused with %s, %s: says why, and only what can be done here', async (code, _with, createdByMe, candidates, words) => {
    await openFromList({ ...FOUR, createdByMe }, [now(createdByMe, candidates, 1), now(createdByMe, candidates, 1)])
    api.linkExistingRegistration.mockRejectedValue(refusal(409, code))
    linkTo(PATIENT)
    expect((await refused()).textContent).toBe(`That didn’t work${words}`)
    expect(formIn('Link to this person')).toBeTruthy()
    expect(within(available()).queryByRole('button', { name: 'Create Health ID' }) !== null).toBe(!createdByMe)
    expect(api.linkExistingRegistration).toHaveBeenCalledTimes(1)
  })

  it('a link refused as Identity only now says who started it: the words go by what the page still shows', async () => {
    const { createdByMe: _unsaid, ...older } = now(false, [MATCH, ANOTHER], 1)
    await openFromList(FOUR, [older, now(false, [MATCH, ANOTHER], 1)])
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'PATIENT_ALREADY_HAS_NIN'))
    linkTo(PATIENT)
    expect((await refused()).textContent).toBe(`That didn’t work${NOT_THEM} Check the other matches.`)
    expect(within(available()).queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it.each([['PATIENT_ALREADY_HAS_NIN', NOT_THEM], ['PATIENT_NOT_A_REVIEW_CANDIDATE', NOT_ACTIVE]])(
    'a link refused with %s, with someone found since: says both, and shows them', async (code, words) => {
      await openFromList(FOUR, [now(false, [MATCH], 1), now(false, [SINCE, MATCH])])
      api.linkExistingRegistration.mockRejectedValue(refusal(409, code))
      linkTo(PATIENT)
      expect((await refused()).textContent).toBe(`That didn’t work${words} Another possible match has been found since, and must be checked first. Everyone found is listed here.`)
      expect(saved().getByText('Patient Nine')).toBeTruthy()
    })

  it('a link refused for the one chosen, and the registration can’t be read again: says why, from what is listed', async () => {
    await openFromList(FOUR, [now(false, [MATCH, ANOTHER], 1)])
    api.registrationCase.mockRejectedValueOnce(refusal(503, 'UNAVAILABLE'))
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'PATIENT_ALREADY_HAS_NIN'))
    linkTo(PATIENT)
    expect((await refused()).textContent).toBe(`That didn’t work${NOT_THEM} Check the other matches, or create a new Health ID.`)
  })

  it('says to refresh where the registration can’t be read again, and Refresh then shows them', async () => {
    await openFromList(ALONE as typeof FOUR, [alone])
    api.approveNewRegistration.mockRejectedValue(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND'))
    api.registrationCase.mockRejectedValueOnce(refusal(503, 'UNAVAILABLE'))
    createWith('Nobody was found')
    expect((await refused()).textContent).toContain('No Health ID was created. A possible match has been found since, and must be checked first. Refresh to see them.')
    api.registrationCase.mockResolvedValue(now(false))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await saved().findByText('Patient Nine')).toBeTruthy()
    // What was typed when nobody was listed is not sent now by one press.
    expect(formIn('Create Health ID')).toBeNull()
  })

  it.each([
    ['nobody listed', ALONE as typeof FOUR, alone],
    ['a possible match', { ...FOUR, createdByMe: false }, now(false, [MATCH], 1)],
  ])('refused for another reason, with %s: says what it said, and stays as it was, form and all', async (_with, item, same) => {
    await openFromList(item, [same, same])
    api.approveNewRegistration.mockRejectedValue(refusal(409, 'CONFLICT'))
    createWith('Different person: born a day apart')
    expect((await refused()).textContent).toContain('This was changed somewhere else. Refresh the page and try again.')
    const form = formIn('Create Health ID') as HTMLElement
    expect(within(form).getByRole('alert')).toBeTruthy()
    expect((within(form).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Different person: born a day apart')
    expect(document.body.textContent).not.toContain('has been found since')
    expect(api.registrationCase).toHaveBeenCalledTimes(2)
  })

  it.each([['CONFLICT', 409], ['VERSION_CONFLICT', 412]])('someone else decided it first (%s): shows what they decided, and offers no decision', async (code, status) => {
    await openFromList(FOUR, [now(false, [MATCH], 1), { ...APPROVED, ninStatus: 'verified', identityEvidence: 'nin', candidates: [] }])
    api.approveNewRegistration.mockRejectedValue(refusal(status, code))
    createWith('Different person: born a day apart')
    expect((await refused()).textContent).toBe('That didn’t workThis registration has already been decided. The decision is shown here, and nothing was changed now.')
    expect(saved().getByText('Status').nextElementSibling?.textContent).toBe('New Health ID')
    expect(saved().getByText('Health ID').nextElementSibling?.textContent).toBe('HID-ZDEMAAB3')
    expect(formIn('Create Health ID')).toBeNull()
    expect(within(available()).queryByRole('button', { name: /^(Create Health ID|Link to this person)$/ })).toBeNull()
    expect(document.activeElement?.tagName).toBe('H1')
    // Its row says the same.
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    expect(within(rowOf(await table(), 'Patient Four')).getByText('HID-ZDEMAAB3')).toBeTruthy()
  })

  it('someone else decided one without a NIN first: shows that too', async () => {
    const item = { ...FOUR, identityEvidence: 'none', ninStatus: 'not_verified' }
    await openFromList(item, [read(item), { ...APPROVED, identityEvidence: 'none', ninStatus: 'not_verified', candidates: [] }])
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'REGISTRATION_CASE_ALREADY_DECIDED'))
    fireEvent.click(within(available()).getByRole('button', { name: 'Link to this person' }))
    const form = screen.getByRole('form', { name: 'Link to this person' })
    fireEvent.change(within(form).getByRole('combobox'), { target: { value: PATIENT } })
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'The same person' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Link to this person' }))
    expect((await refused()).textContent).toContain('This registration has already been decided. The decision is shown here')
    expect(saved().getByText('Health ID').nextElementSibling?.textContent).toBe('HID-ZDEMAAB3')
  })

  it('changed by someone else, with nobody new to show: the next decision is made on what it says now', async () => {
    await openFromList(FOUR, [now(false, [MATCH], 1), now(false, [MATCH], 2)])
    api.approveNewRegistration.mockRejectedValueOnce(refusal(412, 'VERSION_CONFLICT')).mockResolvedValueOnce(APPROVED)
    createWith('Different person: born a day apart')
    expect((await refused()).textContent).toContain('This was changed somewhere else.')
    createWith('Different person: seen with their card')
    await waitFor(() => expect(document.getElementById('registration-status')?.textContent).toBe('New Health ID created.'))
    expect(api.approveNewRegistration.mock.calls.map(call => call[1].version)).toEqual([1, 2])
  })

  it('opened again from the ones opened on this visit: reads it again before anything is offered, and says when it can’t', async () => {
    await openById(alone)
    await screen.findByRole('heading', { level: 1, name: 'Earlier registration' })
    expect(screen.getByText('No match found. You can give them a new Health ID.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    const again = async () => within(await screen.findByRole('region', { name: 'Opened on this visit' })).getByRole('button', { name: /^Open/ })
    api.registrationCase.mockRejectedValueOnce(refusal(503, 'UNAVAILABLE'))
    fireEvent.click(await again())
    expect((await refused()).textContent).toContain('Health ID isn’t available right now.')
    expect(screen.getByRole('heading', { level: 1, name: 'Patient registration' })).toBeTruthy()
    const reading = deferred<unknown>()
    api.registrationCase.mockReturnValueOnce(reading.promise)
    fireEvent.click(await again())
    expect((await again()).textContent).toBe('Opening…')
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { reading.resolve(now(false)) })
    await screen.findByRole('heading', { name: 'Available actions' })
    expect(saved().getByText('Patient Nine')).toBeTruthy()
    expect(screen.queryByText(/^No match found/)).toBeNull()
    expect(within(available()).getByRole('button', { name: 'Link to this person' })).toBeTruthy()
  })
})

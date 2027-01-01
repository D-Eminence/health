import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from './ehr-blue/departments/harness'
import { formsUsedOn, NewHealthIdForm } from '../ehr-blue/departments/pharmacy/newHealthId'
import { PatientRegistration } from '../ehr-blue/departments/registration/Registration'
import { Registration } from '../staff/routes/Registration'

/*
 * hid-system #472 on every page that decides a registration: "Close" for approvers, who is shown the possible matches, and a
 * record that is no longer active. An Identity before it sends none of candidatesShown, active or the close route, and each page
 * must be right with that one too (OLD). Every person, case and facility here is fictional.
 */

const session = vi.hoisted(() => ({ permissions: [] as string[], facilityId: 'facility-demo' }))
vi.mock('../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('./ehr-blue/departments/harness')
  return { useStaff: () => staffContext(fakeFacility(session.permissions, { id: session.facilityId, name: 'Demo Hospital' })) }
})
const api = vi.hoisted(() => ({
  registrationCapabilities: vi.fn(), listRegistrationCases: vi.fn(), registrationCase: vi.fn(), resolveNin: vi.fn(),
  approveNewRegistration: vi.fn(), linkExistingRegistration: vi.fn(), closeRegistration: vi.fn(), enrollRegistration: vi.fn(),
}))
// Each reading of a registration is an answer of its own.
vi.mock('../staff/api', () => ({ staffApi: { ...api, registrationCase: async (...asked: unknown[]) => ({ ...await api.registrationCase(...asked) }) } }))

const WRITE = 'identity.registration.write', APPROVE = 'identity.registration.approve'
const CASE = 'c0000000-0000-4000-8000-000000000001'
const ONE = { patientId: 'a0000000-0000-4000-8000-000000000001', fullName: 'Patient One', dateOfBirth: '1990-01-03' }
const TWO = { patientId: 'a0000000-0000-4000-8000-000000000002', fullName: 'Patient Two', dateOfBirth: '1990-01-02' }
const shown = (one: object, two: object) => [{ ...ONE, ...one }, { ...TWO, ...two }]
const WHO = { fullName: 'Ada Example', dateOfBirth: '1990-01-02' }
const NIN = { identityEvidence: 'nin', ninStatus: 'verified' }, NO_NIN = { identityEvidence: 'none', ninStatus: 'not_verified' }
/** As the live Identity (8bdcbf4b) answers one under review, and as #472 does. */
const OLD_REVIEW = { caseId: CASE, status: 'review_required', version: 1, candidateCount: 2, candidates: [ONE, TWO], ...NIN, ...WHO,
  createdByMe: false, createdByName: 'Staff One' }
const REVIEW = { ...OLD_REVIEW, candidates: shown({ active: true }, { active: true }), candidatesShown: true }
/** Nobody listed: both Identities answer the same. */
const PENDING = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0, candidates: [], ...NIN }
const CLOSED = { caseId: CASE, status: 'cancelled', version: 2, candidateCount: 2, candidates: [], ...NIN }
const refusal = (status: number, code: string, detail = 'Identity’s own text') => new HidApiError(status, 'Identity’s own text', { code, detail })
const REASON = 'Their slip was typed for the wrong person.'
const WHY = 'Checked with the person at the desk'
const TAKEN = 'A patient already has this NIN, so nobody can be linked and no Health ID can be made here.'
/** Identity finds the patient only by the name and date of birth on their own record, and answers any other with a 422. */
const FIND_THEM = 'Close this registration, then check their NIN again, with the name and date of birth on their Health ID, to find them.'
const NO_MATCH = 'Those details don’t match the NIN record. Check the NIN, name and date of birth, then try again. If this NIN is already on a Health ID, type the name and date of birth as they are on it.'
const mismatch = () => refusal(422, 'NIN_VERIFICATION_FAILED', 'The name or date of birth does not match the NIN record. Check the spelling and the date of birth.')

beforeEach(() => {
  vi.resetAllMocks()
  formsUsedOn.clear()
  session.permissions = [WRITE, APPROVE]
  session.facilityId = 'facility-demo'
  api.registrationCapabilities.mockResolvedValue({ nin: { enabled: true, state: 'test-only' }, newPatientRegistrationRequiresNin: true })
  api.listRegistrationCases.mockImplementation(async (_facility: string, { view }: { view: string }) => ({ view, nextCursor: null,
    cases: view === 'mine' ? [] : [{ ...PENDING, ...WHO, createdAt: '2026-12-01T09:00:00Z', updatedAt: '2026-12-01T09:00:00Z', createdByMe: false }] }))
  api.closeRegistration.mockResolvedValue(CLOSED)
})

type Surface = 'the hospital’s Patient registration' | 'classic registration' | 'the form in a pharmacy' | 'the form in a lab'
const SURFACES: readonly Surface[] = ['the hospital’s Patient registration', 'classic registration', 'the form in a pharmacy', 'the form in a lab']
const isForm = (on: Surface) => on.startsWith('the form')

function show(on: Surface) {
  if (on === 'classic registration') render(<MemoryRouter><Registration /></MemoryRouter>)
  else if (on === 'the hospital’s Patient registration') renderDept(<PatientRegistration />)
  else renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" place={on === 'the form in a lab' ? 'lab' : 'pharmacy'} billId="bill-1"
    subject="Counter sale · Bill B-000001" subjectPerson={{ name: 'Counter sale' }} otcFallback={false} onMade={vi.fn()} />)
}
/** Opens the registration by its Registration ID, as Identity answers it. */
async function open(on: Surface, item: object) {
  api.registrationCase.mockResolvedValue(item)
  show(on)
  if (isForm(on)) fireEvent.click(await screen.findByRole('button', { name: 'Open a registration' }))
  else if (on === 'classic registration') fireEvent.click(await screen.findByText('Continue a registration'))
  const field = await screen.findByLabelText(/^Registration ID/)
  fireEvent.change(field, { target: { value: CASE } })
  fireEvent.click(within(field.closest('form') as HTMLElement).getByRole('button', { name: 'Open' }))
  await waitFor(() => expect(api.registrationCase).toHaveBeenCalled())
  await waitFor(() => expect(screen.queryByText('Opening…')).toBeNull())
}
const closeButton = () => screen.queryByRole('button', { name: 'Close registration' })
const page = () => document.body.textContent ?? ''
const sheet = () => screen.getByRole('dialog', { name: 'Close this registration?' })
async function press(reason = REASON) {
  if (!screen.queryByRole('dialog')) fireEvent.click(await screen.findByRole('button', { name: 'Close registration' }))
  fireEvent.change(within(sheet()).getByRole('textbox'), { target: { value: reason } })
  await act(async () => { fireEvent.click(within(sheet()).getByRole('button', { name: 'Close registration' })) })
}
/** Decides it: a link to Patient One, or a new Health ID. */
async function link(on: Surface) {
  if (isForm(on)) {
    fireEvent.change(await screen.findByLabelText(/^Why/), { target: { value: WHY } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'This is them: Patient One' })) })
    return
  }
  if (on !== 'classic registration') fireEvent.click(screen.getByRole('button', { name: 'Link to this person' }))
  fireEvent.change(await screen.findByLabelText(/^Which person is it/), { target: { value: ONE.patientId } })
  fireEvent.change(screen.getByLabelText(/^Why/), { target: { value: WHY } })
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Link to this person' }).at(-1)!) })
}
async function create(on: Surface) {
  if (isForm(on)) {
    fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'ada@example.test' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send their Health ID' })) })
    return
  }
  if (on !== 'classic registration') fireEvent.click(screen.getByRole('button', { name: 'Create Health ID' }))
  fireEvent.change(await screen.findByLabelText(/^Why/), { target: { value: WHY } })
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Create Health ID' }).at(-1)!) })
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
/** The NIN form, filled in for Ada Example. */
async function fill(on: Surface = 'the form in a pharmacy') {
  await screen.findByLabelText(/^First name/)
  type(/^First name/, 'Ada'); type(/^Last name/, 'Example'); type(/^Date of birth/, '1990-01-02'); type(isForm(on) ? /^NIN/ : /^NIN \(11 digits\)/, '00000000000')
  type(/^Phone/, '0803 123 4567'); type(/^Address/, '3 Example Street'); type(/^City or town/, 'Ikeja'); type(/^State/, 'LA'); type(/^Local government area/, 'Ikeja')
  type(/^Does the patient already have a Health ID/, 'no')
  if (!isForm(on)) return
  type(/^Email/, 'ada@example.test')
  fireEvent.click(screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }))
}
/** Refresh, or Back and open it again. */
async function readAgain(on: Surface) {
  if (!isForm(on)) { await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Refresh/ })) }); return }
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Open a registration' }))
  await act(async () => { fireEvent.click(within(screen.getByLabelText(/^Registration ID/).closest('form') as HTMLElement).getByRole('button', { name: 'Open' })) })
}
const noDecision = () => expect(screen.queryAllByRole('button', { name: /^(Link to this person|This is them|Create Health ID|Someone new|Send their Health ID)/ })).toEqual([])
const plain = () => expect(page()).not.toMatch(/Identity’s own text|REGISTRATION_|_CONFLICT|NIN_ALREADY|cancelled/i)

describe.each(SURFACES)('closing a registration, on %s', on => {
  it.each([['under review', REVIEW], ['with nobody listed', PENDING], ['started by this approver', { ...REVIEW, createdByMe: true }]])(
    'an approver closes one %s: a reason, what it means, then it is closed', async (_how, item) => {
      await open(on, item)
      const opener = await screen.findByRole('button', { name: 'Close registration' })
      opener.focus()
      fireEvent.click(opener)
      const said = sheet().textContent
      expect(said).toContain('No Health ID will be made. The NIN can be registered again. This can’t be undone.')
      const box = within(sheet()).getByRole('textbox', { name: /^Why/ })
      expect(document.activeElement).toBe(box)
      // What it means is read out with the box, as that is where the focus is.
      expect(document.getElementById(box.getAttribute('aria-describedby')!.split(' ')[0]!)?.textContent).toContain('This can’t be undone.')
      for (const short of ['', 'too few', ' '.repeat(12)]) {
        await press(short)
        expect(within(sheet()).getByText('Write why, in 8 to 500 characters.')).toBeTruthy()
        expect(box.getAttribute('aria-invalid')).toBe('true')
        expect(document.activeElement).toBe(box)
      }
      expect(api.closeRegistration).not.toHaveBeenCalled()
      await press(`  ${REASON} `)
      expect(api.closeRegistration).toHaveBeenCalledTimes(1)
      expect(api.closeRegistration).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ caseId: CASE, version: 1 }), REASON, expect.stringMatching(/^[0-9a-f-]{36}$/))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(page()).toContain('No Health ID was made')
      expect(page()).toMatch(isForm(on) ? /can be registered again here/ : /The NIN can be registered again/)
      if (!isForm(on)) expect(screen.getAllByText('Closed').length).toBeGreaterThan(0)
      expect(closeButton()).toBeNull()
      if (!isForm(on)) noDecision()
      plain()
      // The button they were on is gone: the focus is where the work goes on.
      expect(document.activeElement).not.toBe(document.body)
    })

  it('Cancel and Escape close nothing, and give the focus back', async () => {
    await open(on, REVIEW)
    for (const leave of [() => fireEvent.click(within(sheet()).getByRole('button', { name: 'Cancel' })), () => fireEvent.keyDown(document, { key: 'Escape' })]) {
      const opener = await screen.findByRole('button', { name: 'Close registration' })
      opener.focus()
      fireEvent.click(opener)
      leave()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(closeButton())
    }
    expect(api.closeRegistration).not.toHaveBeenCalled()
  })

  it.each([
    ['without a NIN', { ...REVIEW, ...NO_NIN }],
    ['already closed', CLOSED],
    ['turned down', { ...CLOSED, status: 'rejected' }],
  ])('isn’t offered for one %s', async (_how, item) => {
    await open(on, item)
    expect(closeButton()).toBeNull()
  })

  it.each([['no connection', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })], ['no answer in time', refusal(504, 'UPSTREAM_TIMEOUT')], ['an answer that says nothing', refusal(503, 'UNAVAILABLE')], ['a request that took too long', refusal(408, 'REQUEST_TIMEOUT')]])(
    '%s: says that it isn’t known, and the same press again is the same request', async (_how, lost) => {
      api.closeRegistration.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost)
      await open(on, REVIEW)
      await press()
      expect(within(sheet()).getByRole('alert').textContent).toContain('We don’t know if it was closed. Press Close registration again. Nothing is done twice.')
      await press()
      // Also after the question was left and opened again. Until then the page says it, where it is seen.
      expect(document.querySelector('main, body')!.textContent!.match(/We don’t know if it was closed/g)).toHaveLength(1)
      await act(async () => { fireEvent.click(within(sheet()).getByRole('button', { name: 'Cancel' })) })
      const said = screen.getAllByRole('alert').find(alert => alert.textContent?.includes('We don’t know if it was closed. Press Close registration again.'))
      expect(said).toBeTruthy()
      expect(said!.textContent).not.toContain('Not closed')
      expect(document.activeElement).not.toBe(closeButton())
      fireEvent.click(closeButton()!)
      expect((within(sheet()).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON)
      await press()
      const keys = api.closeRegistration.mock.calls.map(call => call[3])
      expect(keys).toHaveLength(3)
      expect(new Set(keys).size).toBe(1)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(page()).toContain('No Health ID was made')
    })

  it('another reason is another request', async () => {
    api.closeRegistration.mockRejectedValueOnce(refusal(503, 'UNAVAILABLE'))
    await open(on, REVIEW)
    await press()
    // Left halfway through it, the first is still not known.
    fireEvent.change(within(sheet()).getByRole('textbox'), { target: { value: 'Another reason' } })
    await act(async () => { fireEvent.click(within(sheet()).getByRole('button', { name: 'Cancel' })) })
    expect(page()).toContain('We don’t know if it was closed.')
    await press('Another reason altogether')
    expect(page()).not.toContain('We don’t know if it was closed.')
    expect(new Set(api.closeRegistration.mock.calls.map(call => call[3])).size).toBe(2)
  })

  it('a reason that isn’t accepted (400) is said where it is written', async () => {
    api.closeRegistration.mockRejectedValue(refusal(400, 'VALIDATION_FAILED'))
    await open(on, REVIEW)
    await press()
    expect(within(sheet()).getByRole('alert').textContent).toContain('It wasn’t closed. Check what you wrote, then try again.')
    plain()
  })

  it.each([
    ['403', refusal(403, 'PERMISSION_DENIED'), REVIEW, 'It wasn’t closed. Only someone who approves registrations at this facility can close it.'],
    ['409, one without a NIN', refusal(409, 'REGISTRATION_CASE_HAS_NO_NIN'), { ...REVIEW, ...NO_NIN }, 'It wasn’t closed. Only a registration with a NIN can be closed.'],
    ['412', refusal(412, 'VERSION_CONFLICT'), { ...REVIEW, version: 2 }, 'It wasn’t closed. This registration changed since you opened it. Check it again first.'],
  ])('refused with %s: says why, and what it says now', async (_how, caught, now, words) => {
    await open(on, REVIEW)
    api.closeRegistration.mockRejectedValueOnce(caught)
    api.registrationCase.mockResolvedValue(now)
    await press()
    expect(screen.queryByRole('dialog')).toBeNull()
    const alert = screen.getAllByRole('alert').find(one => one.textContent?.includes(words))
    expect(alert).toBeTruthy()
    // The button they pressed can still be there, with the page scrolled to it: the focus goes to where it is said why.
    const at = document.activeElement
    if (on === 'classic registration') expect(at?.contains(alert!)).toBe(true)
    else expect(at?.tagName).toBe(isForm(on) ? 'H4' : 'H1')
    if (isForm(on)) expect(alert!.textContent).toContain('Not closed')
    plain()
    expect(closeButton() !== null).toBe(now.identityEvidence === 'nin')
    if (now.version !== 2) return
    await press()
    expect(api.closeRegistration.mock.calls.map(call => call[1].version)).toEqual([1, 2])
    expect(new Set(api.closeRegistration.mock.calls.map(call => call[3])).size).toBe(2)
  })

  it('refused with 404, and it isn’t at this facility: says so', async () => {
    await open(on, REVIEW)
    api.closeRegistration.mockRejectedValue(refusal(404, 'REGISTRATION_CASE_NOT_FOUND'))
    api.registrationCase.mockRejectedValue(refusal(404, 'REGISTRATION_CASE_NOT_FOUND'))
    await press()
    expect(page()).toContain('It wasn’t closed. We couldn’t find this registration at this facility.')
    plain()
  })

  it('refused with 404, and whether it is here can’t be read: can be tried again', async () => {
    await open(on, REVIEW)
    api.closeRegistration.mockRejectedValue(refusal(404, 'NOT_FOUND'))
    api.registrationCase.mockRejectedValue(refusal(503, 'UNAVAILABLE'))
    await press()
    expect(within(sheet()).getByRole('alert').textContent).toContain('It wasn’t closed. Try again.')
    expect(page()).not.toMatch(/couldn’t find|can’t be closed here yet/)
  })

  it('names the person, or the registration where nobody is named', async () => {
    await open(on, PENDING)
    fireEvent.click(await screen.findByRole('button', { name: 'Close registration' }))
    expect(sheet().textContent).toContain(isForm(on) ? 'Ada Example, born 2 Jan 1990' : `Registration ID ${CASE}`)
    cleanup()
    await open(on, REVIEW)
    fireEvent.click(await screen.findByRole('button', { name: 'Close registration' }))
    expect(sheet().textContent).toContain('Ada Example')
    expect(sheet().textContent).not.toContain('Registration ID')
  })

  it.each([
    ['closed', CLOSED, isForm(on) ? /This registration was closed.*They can be registered again here/ : /This registration was already closed\. Nothing was changed now\./],
    ['decided', { ...CLOSED, status: 'approved_new_identity', patient: { patientId: ONE.patientId, hid: 'HID-ZDEMAA' } }, /This registration has already been decided\. The decision is shown here, and nothing was changed now\./],
  ])('refused as it was %s already (409): shows that', async (_how, now, words) => {
    await open(on, REVIEW)
    api.closeRegistration.mockRejectedValue(refusal(409, 'REGISTRATION_CASE_ALREADY_DECIDED'))
    api.registrationCase.mockResolvedValue(now)
    await press()
    await waitFor(() => expect(page()).toMatch(words))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(closeButton()).toBeNull()
    plain()
  })

  it('refused as it was decided already, and it can’t be read again: says that, and that nothing was changed', async () => {
    await open(on, REVIEW)
    api.closeRegistration.mockRejectedValue(refusal(409, 'REGISTRATION_CASE_ALREADY_DECIDED'))
    api.registrationCase.mockRejectedValue(refusal(503, 'UNAVAILABLE'))
    await press()
    expect(page()).toContain('This registration has already been decided or closed. Nothing was changed now.')
  })
})

describe.each(SURFACES)('with the Identity that is live today, on %s', on => {
  it('under review: decided as before, with no Close', async () => {
    await open(on, OLD_REVIEW)
    expect(await screen.findByRole('button', { name: isForm(on) ? 'This is them: Patient One' : 'Link to this person' })).toBeTruthy()
    expect(screen.queryByText('No longer active')).toBeNull()
    expect(closeButton()).toBeNull()
  })

  it('with nobody listed: a Close it can’t do says so in plain words, and is offered again only once it is read again', async () => {
    await open(on, PENDING)
    api.closeRegistration.mockRejectedValue(refusal(404, 'NOT_FOUND'))
    await press()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(page()).toContain('Registrations can’t be closed here yet. Nothing was changed.')
    expect(page()).not.toMatch(/couldn’t find|isn’t here/i)
    expect(closeButton()).toBeNull()
    // It waits for its decision as before.
    expect(screen.getByRole('button', { name: isForm(on) ? 'Send their Health ID' : 'Create Health ID' })).toBeTruthy()
    // By then Identity may have it (hid-system #472): the page needn't be loaded again.
    await readAgain(on)
    expect(closeButton()).toBeTruthy()
  })
})

describe.each(SURFACES)('a NIN that a patient has already, on %s', on => {
  it.each([
    ['a link', 'NIN_ALREADY_LINKED', REVIEW, link],
    ['a new Health ID', 'NIN_ALREADY_LINKED', PENDING, create],
    // approve-new answers with the general code when it finds the NIN before it starts, and says which it is only in its text.
    ['a new Health ID, by its text', 'CONFLICT', PENDING, create],
  ])('%s refused for that (%s): Close is all that is left', async (_how, code, item, decide) => {
    const caught = refusal(409, code, 'This NIN is already linked to a canonical patient')
    api.linkExistingRegistration.mockRejectedValue(caught); api.approveNewRegistration.mockRejectedValue(caught)
    await open(on, item)
    await decide(on)
    await waitFor(() => expect(page()).toContain(TAKEN))
    expect(page()).toContain(FIND_THEM)
    noDecision(); plain()
    expect(page()).not.toMatch(/Pick the right one|You can give them a new Health ID|They can have a new Health ID|Pick them if they’re here|Someone else\?/)
    expect(document.activeElement).not.toBe(document.body)
    // Nobody can be registered with it: what Close leaves to do is to find them.
    fireEvent.click(closeButton()!)
    expect(sheet().textContent).toContain('No Health ID will be made. This can’t be undone. Then check their NIN again, with the name and date of birth on their Health ID, to find them.')
    await press()
    expect(api.closeRegistration).toHaveBeenCalledTimes(1)
    expect(page()).not.toContain(TAKEN)
    expect(page()).toMatch(/No Health ID was made.*Check their NIN again( here)?, with the name and date of birth on their Health ID, to find them\./)
    expect(page()).not.toMatch(/can be registered again/)
  })

  it('checked again after Close with other details than the patient’s own: says that they may be recorded with others', async () => {
    api.approveNewRegistration.mockRejectedValue(refusal(409, 'CONFLICT', 'This NIN is already linked to a canonical patient'))
    await open(on, PENDING)
    await create(on)
    await waitFor(() => expect(page()).toContain(TAKEN))
    await press()
    if (on === 'classic registration') fireEvent.click(screen.getByRole('button', { name: 'Check a NIN' }))
    if (on === 'the hospital’s Patient registration') {
      fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Create record' }))
    }
    await fill(on)
    api.resolveNin.mockRejectedValue(mismatch())
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: isForm(on) ? 'Create Health ID' : 'Check NIN' })) })
    expect(api.resolveNin).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('alert').some(alert => alert.textContent?.includes(NO_MATCH))).toBe(true)
    expect(page()).not.toMatch(/NIN_VERIFICATION|Check the spelling and the date of birth/)
    plain()
  })

  it('whoever is listed for it is still shown, and can’t be picked', async () => {
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'NIN_ALREADY_LINKED'))
    await open(on, REVIEW)
    // Read again, it lists one more, and one of them is no longer active.
    api.registrationCase.mockResolvedValue({ ...REVIEW, version: 2, candidateCount: 3, candidates: [...shown({ active: false }, { active: true }),
      { patientId: 'a0000000-0000-4000-8000-000000000009', fullName: 'Adaeze Sample', dateOfBirth: '1990-01-02', active: true }] })
    await link(on)
    await waitFor(() => expect(page()).toContain(TAKEN))
    expect(screen.getByText('Adaeze Sample').closest('li')?.textContent).toMatch(/Born (2 Jan 1990|1990-01-02)$/)
    expect(screen.getByText('Patient One').closest('li')?.textContent).toContain('No longer active')
    expect(screen.getByText('Patient Two')).toBeTruthy()
    if (isForm(on)) expect(page()).toContain('The patient who has this NIN may be one of these possible matches.')
    noDecision()
  })

  it('with nobody listed, no list is promised', async () => {
    api.approveNewRegistration.mockRejectedValue(refusal(409, 'NIN_ALREADY_LINKED'))
    await open(on, PENDING)
    await create(on)
    await waitFor(() => expect(page()).toContain(TAKEN))
    expect(page()).not.toContain('one of these possible matches')
  })

  it('decided by someone else meanwhile: shows that, and nothing of the NIN', async () => {
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'NIN_ALREADY_LINKED'))
    await open(on, REVIEW)
    api.registrationCase.mockResolvedValue({ ...CLOSED, status: 'linked_existing', patient: { patientId: TWO.patientId, hid: 'HID-ZDEMAA' } })
    await link(on)
    await waitFor(() => expect(page()).toContain('HID-ZDEMAA'))
    expect(page()).toContain('This registration has already been decided.')
    expect(page()).not.toContain(TAKEN)
    expect(closeButton()).toBeNull()
  })

  it('read before Identity could close one, and refused after: Close is offered at once', async () => {
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'NIN_ALREADY_LINKED'))
    await open(on, OLD_REVIEW)
    api.registrationCase.mockResolvedValue(REVIEW)
    await link(on)
    await waitFor(() => expect(page()).toContain(TAKEN))
    expect(page()).toContain(FIND_THEM)
    expect(closeButton()).toBeTruthy()
  })

  it('with the Identity that is live today, under review: neither is offered again, and Close isn’t promised', async () => {
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'NIN_ALREADY_LINKED'))
    await open(on, OLD_REVIEW)
    await link(on)
    await waitFor(() => expect(page()).toContain(TAKEN))
    expect(page()).not.toContain('Close this registration')
    expect(page()).toContain('It can’t be closed here yet. Open it again later to try.')
    expect(closeButton()).toBeNull()
    noDecision()
  })

  it('another conflict leaves the decision where it was', async () => {
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'CONFLICT', 'This registration case is not awaiting duplicate review'))
    await open(on, REVIEW)
    await link(on)
    expect(page()).not.toContain(TAKEN)
    expect(screen.getAllByRole('button', { name: isForm(on) ? 'This is them: Patient One' : 'Link to this person' }).length).toBeGreaterThan(0)
  })
})

describe.each(SURFACES)('a listed patient who is no longer active, on %s', on => {
  const linkable = () => isForm(on) ? screen.queryAllByRole('button', { name: /^This is them/ }).map(button => button.getAttribute('aria-label')!.replace('This is them: ', ''))
    : screen.queryAllByRole('option').map(option => option.textContent!.split(' · ')[0]!).filter(name => name.startsWith('Patient'))
  const openLinkIfAny = () => { if (on === 'the hospital’s Patient registration' && screen.queryByRole('button', { name: 'Link to this person' })) openLink() }
  const openLink = () => { if (on === 'the hospital’s Patient registration') fireEvent.click(screen.getByRole('button', { name: 'Link to this person' })) }

  it('says so, and offers no link for them', async () => {
    await open(on, { ...REVIEW, candidates: shown({ active: false }, { active: true }) })
    await screen.findByText('Patient One')
    expect(screen.getByText('Patient One').closest('li')?.textContent).toContain('No longer active')
    expect(screen.getByText('Patient Two').closest('li')?.textContent).not.toContain('No longer active')
    openLink()
    expect(linkable()).toEqual(['Patient Two'])
  })

  it('where nobody listed is active: offers no link, and asks nobody to pick one', async () => {
    await open(on, { ...REVIEW, candidateCount: 1, candidates: [{ ...ONE, active: false }] })
    await screen.findByText('Patient One')
    expect(linkable()).toEqual([])
    expect(screen.queryByRole('button', { name: 'Link to this person' })).toBeNull()
    expect(page()).not.toMatch(/Pick the right one|Pick them|Link them only/)
    expect(page()).toContain('the records listed here are no longer active, so nobody can be linked.')
    expect(closeButton()).toBeTruthy()
  })

  it('one who became so since: the refused link says it, marks them, and suggests no other who is no longer active', async () => {
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'PATIENT_NOT_A_REVIEW_CANDIDATE'))
    await open(on, REVIEW)
    // The version stays as it was.
    api.registrationCase.mockResolvedValue({ ...REVIEW, candidates: shown({ active: false }, { active: false }) })
    await link(on)
    await waitFor(() => expect(screen.getByText('Patient One').closest('li')?.textContent).toContain('No longer active'))
    expect(page()).toContain('They were not linked. This record is no longer active.')
    expect(page()).not.toContain('Check the other matches')
    openLinkIfAny()
    expect(linkable()).toEqual([])
  })
})

describe('who isn’t shown the possible matches', () => {
  const HIDDEN = { caseId: CASE, status: 'review_required', version: 1, candidates: [], candidatesShown: false, ...NIN, createdByMe: false, createdByName: 'Staff One' }
  const WRONG = /No possible existing patients|Can’t show the matches|Refresh to try again|Pick the right one|possible existing patient|Ask an approver/
  const pages = ['the hospital’s Patient registration', 'classic registration'] as const

  it.each(pages.flatMap(on => [[on, 'Staff One'], [on, null]] as const))('a colleague on %s, started by %s: it waits for an approver, and nothing is said of how many', async (on, by) => {
    session.permissions = [WRITE]
    await open(on, { ...HIDDEN, createdByName: by })
    await waitFor(() => expect(page()).toContain(`Waiting for an approver at this facility to decide.${by ? ' Started by Staff One.' : ''}`))
    if (!by) expect(page()).not.toContain('Started by')
    expect(page()).not.toContain('Possible matches')
    expect(page()).not.toMatch(WRONG)
    expect(closeButton()).toBeNull()
    noDecision()
  })

  it('nor in the table under “Continue a registration”', async () => {
    session.permissions = [WRITE]
    await open('the hospital’s Patient registration', HIDDEN)
    fireEvent.click(await screen.findByRole('button', { name: 'Back to list' }))
    const table = await screen.findByRole('region', { name: 'Opened on this visit' })
    expect(table.textContent).toContain('Waiting for an approver at this facility to decide. Started by Staff One.')
    expect(page()).not.toMatch(WRONG)
  })

  it.each(SURFACES)('the approver who started one without a NIN, on %s: someone else decides, whatever count came with it', async on => {
    await open(on, { ...HIDDEN, ...NO_NIN, ...WHO, candidateCount: 1, createdByMe: true, createdByName: 'Staff Two' })
    await waitFor(() => expect(page()).toContain(isForm(on)
      ? 'Someone else? Another approver must decideYou started this registration, so another approver here must create their Health ID.'
      : 'Waiting for an approver at this facility to decide. You started this registration, so it must be someone else.'))
    expect(page()).not.toMatch(WRONG)
    expect(closeButton()).toBeNull()
    noDecision()
  })

  it('a missing count alone is never read as none', async () => {
    const { candidateCount: _left, ...uncounted } = OLD_REVIEW
    await open('the hospital’s Patient registration', uncounted)
    await screen.findByText('Patient One')
    expect(page()).not.toContain('No possible existing patients reported.')
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    await screen.findByRole('region', { name: 'Opened on this visit' })
    expect(page()).not.toContain('No possible existing patients reported.')
  })

  it.each(pages)('with the Identity that is live today, on %s: as before', async on => {
    session.permissions = [WRITE]
    const { createdByMe: _by, createdByName: _name, fullName: _who, dateOfBirth: _born, ...before } = OLD_REVIEW
    await open(on, before)
    expect(await screen.findByText('Patient One')).toBeTruthy()
    if (on === 'the hospital’s Patient registration') expect(page()).toContain('2 possible existing patients.')
    expect(page()).not.toContain('Waiting for an approver')
  })

  it.each(pages)('Close isn’t offered to a colleague on %s, also where they started it and see the matches', async on => {
    session.permissions = [WRITE]
    for (const item of [{ ...REVIEW, createdByMe: true }, PENDING]) {
      await open(on, item)
      await waitFor(() => expect(page()).toMatch(/Patient One|No match found/))
      expect(closeButton()).toBeNull()
      cleanup()
    }
  })
})

it.each(['the hospital’s Patient registration', 'classic registration'] as const)('a date of birth that can’t be is said at its box, and no NIN check is spent on it, on %s', async on => {
  show(on)
  if (on !== 'classic registration') fireEvent.click(await screen.findByRole('button', { name: 'Create record' }))
  await fill(on)
  const born = screen.getByLabelText(/^Date of birth/)
  for (const [typed, said] of [['2999-01-02', 'The date of birth can’t be after today.'], ['0090-01-02', 'Type the year of birth in full, like 1990.']] as const) {
    fireEvent.change(born, { target: { value: typed } })
    fireEvent.submit(born.closest('form')!)
    expect(await screen.findByText(said)).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(born))
  }
  expect(api.resolveNin).not.toHaveBeenCalled()
})

describe('classic registration, at another facility by the time Close is answered', () => {
  it.each([['closed', null], ['refused', refusal(403, 'PERMISSION_DENIED')]])('%s: says nothing of it there', async (_how, refused) => {
    api.registrationCase.mockResolvedValue(REVIEW)
    const view = () => <MemoryRouter><Registration /></MemoryRouter>
    const { rerender } = render(view())
    fireEvent.click(await screen.findByText('Continue a registration'))
    fireEvent.change(screen.getByLabelText(/^Registration ID/), { target: { value: CASE } })
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    await screen.findByText('Patient One')
    let answer = () => {}
    api.closeRegistration.mockReturnValue(new Promise((done, no) => { answer = () => (refused ? no(refused) : done(CLOSED)) }))
    await press()
    session.facilityId = 'facility-other'
    await act(async () => { rerender(view()) })
    await act(async () => { answer() })
    expect(page()).not.toMatch(/closed|Patient One|Possible match/i)
  })
})

describe('where nobody listed is active, in the hospital’s Patient registration', () => {
  const GONE = { ...REVIEW, candidateCount: 1, candidates: [{ ...ONE, active: false }] }
  it.each([
    ['an approver', [WRITE, APPROVE], false, 'nobody can be linked. If none of these is them, create a new Health ID.'],
    ['the approver who started it', [WRITE, APPROVE], true, 'nobody can be linked. If none of these is them, another approver at this facility must create their Health ID, because you started this registration.'],
    ['the colleague who started it', [WRITE], true, 'nobody can be linked. Ask an approver at this facility to open this registration.'],
  ])('%s reads who can go on', async (_who, permissions, createdByMe, words) => {
    session.permissions = permissions
    await open('the hospital’s Patient registration', { ...GONE, createdByMe })
    await waitFor(() => expect(page()).toContain(words))
  })
})

describe('classic registration, after one was closed', () => {
  it.each([['here', REVIEW], ['already', CLOSED]])('closed %s: the NIN form is one press away', async (how, item) => {
    await open('classic registration', item)
    expect(screen.queryByLabelText(/^NIN/)).toBeNull()
    if (how === 'here') await press()
    fireEvent.click(await screen.findByRole('button', { name: 'Check a NIN' }))
    expect(document.activeElement).toBe(screen.getByLabelText(/^NIN/))
    expect(page()).not.toContain('Registration closed')
  })
  it('while NIN checks are off, it isn’t offered', async () => {
    api.registrationCapabilities.mockResolvedValue({ nin: { enabled: false, state: 'unavailable' }, newPatientRegistrationRequiresNin: true })
    await open('classic registration', CLOSED)
    await screen.findByText('Closed')
    expect(screen.queryByRole('button', { name: 'Check a NIN' })).toBeNull()
  })
})

describe('the word for one that was closed', () => {
  it('is “Closed” in the hospital’s list, its filter and its record', async () => {
    api.listRegistrationCases.mockResolvedValue({ view: 'mine', nextCursor: null, cases: [{ ...CLOSED, ...WHO, createdAt: '2026-12-01T09:00:00Z', updatedAt: '2026-12-01T09:00:00Z', createdByMe: true }] })
    show('the hospital’s Patient registration')
    const table = await screen.findByRole('region', { name: 'My registrations' })
    expect(within(table).getByText('Closed')).toBeTruthy()
    expect(within(screen.getByRole('combobox', { name: 'Status' })).getByRole('option', { name: 'Closed' })).toBeTruthy()
    api.registrationCase.mockResolvedValue(CLOSED)
    fireEvent.click(within(table).getByRole('button', { name: 'Ada Example' }))
    await screen.findByRole('heading', { name: 'Available actions' })
    expect(screen.getAllByText('Closed').length).toBeGreaterThan(0)
    expect(screen.getByText('Nothing else to do here.')).toBeTruthy()
    expect(page()).not.toMatch(/Cancelled/i)
  })
  it('is “Closed” on classic registration', async () => {
    await open('classic registration', CLOSED)
    expect(await screen.findByText('Closed')).toBeTruthy()
    expect(page()).not.toMatch(/Cancelled/i)
  })
})

describe('the New Health ID form, and one that was closed', () => {
  const makeOne = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create Health ID' })) }) }
  const SAYS = 'This registration was closed, and no Health ID was made. They can be registered again here.'

  it.each(['the form in a pharmacy', 'the form in a lab'] as const)('opened by its ID, on %s: says that it was closed, and that they can be registered again here', async on => {
    await open(on, CLOSED)
    expect(await screen.findByText(SAYS)).toBeTruthy()
    expect(page()).not.toMatch(/registration desk|Cancelled/i)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: 'Create Health ID' })).toBeTruthy()
  })

  it('one turned down keeps its own words', async () => {
    await open('the form in a pharmacy', { ...CLOSED, status: 'rejected' })
    expect(await screen.findByText('Health ID can’t make one for them. Send them to the registration desk.')).toBeTruthy()
  })

  it('while NIN checks are off, it doesn’t say that they can be registered here now', async () => {
    api.registrationCapabilities.mockResolvedValue({ nin: { enabled: false, state: 'unavailable' }, newPatientRegistrationRequiresNin: true })
    await open('the form in a lab', CLOSED)
    expect(await screen.findByText('This registration was closed, and no Health ID was made. They can be registered again here once NIN checks are back on.')).toBeTruthy()
  })

  it.each(['here', 'by a colleague'] as const)('closed %s: Create again is a new registration, not the closed one answered again', async by => {
    api.resolveNin.mockResolvedValue({ caseId: CASE, status: 'review_required', version: 1, candidateCount: 2 })
    api.registrationCase.mockResolvedValue({ ...REVIEW, createdByMe: true })
    show('the form in a pharmacy')
    await fill(); await makeOne()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    if (by === 'here') await press()
    else {
      api.registrationCase.mockResolvedValue(CLOSED)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check again' })) })
      expect(screen.getByText(SAYS)).toBeTruthy()
    }
    expect((screen.getByLabelText(/^First name/) as HTMLInputElement).value).toBe('Ada')
    // It isn't left waiting.
    expect(page()).not.toContain('registration isn’t finished')
    api.registrationCase.mockResolvedValue({ ...REVIEW, createdByMe: true })
    await makeOne()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    const [first, second] = api.resolveNin.mock.calls
    expect(second?.[1]).toEqual(first?.[1])
    expect(second?.[2]).not.toBe(first?.[2])
    // Said once, of the first one.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByLabelText(/^First name/)
    expect(page()).not.toContain('Registration closed')
  })

  it('a Create refused because their NIN is on a patient already leaves them on that registration, to close it', async () => {
    api.resolveNin.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
    api.registrationCase.mockResolvedValue(PENDING)
    api.approveNewRegistration.mockRejectedValue(refusal(409, 'CONFLICT', 'This NIN is already linked to a canonical patient'))
    show('the form in a pharmacy')
    await fill(); await makeOne()
    const heading = await screen.findByRole('heading', { name: 'This registration can’t be finished' })
    expect(document.activeElement).toBe(heading)
    noDecision()
    // Back keeps a way to it, and it says the same.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Go back to it/ }))
    await screen.findByRole('heading', { name: 'This registration can’t be finished' })
    noDecision()
    await press()
    expect(page()).toContain('No Health ID was made for Ada Example, born 2 Jan 1990. Check their NIN again here, with the name and date of birth on their Health ID, to find them.')
  })

  const HOLDER = { patientId: 'a0000000-0000-4000-8000-000000000009', fullName: 'Ada Example', dateOfBirth: '1990-01-02', active: true }
  const OTHER_NAME = { ...HOLDER, fullName: 'Adaeze Sample' }
  const NEXT = 'c0000000-0000-4000-8000-000000000002'
  it.each([
    ['a new Health ID', HOLDER, null], ['a link', HOLDER, null],
    // Identity compares what is typed with the holder's own record first, so this is only for a NIN that they get while it is being checked.
    ['a new Health ID', OTHER_NAME, 'Their NIN is already on this Health ID, for Adaeze Sample, born 2 Jan 1990.'],
    ['a link', OTHER_NAME, 'Their NIN is already on this Health ID, for Adaeze Sample, born 2 Jan 1990.'],
  ] as const)('after %s refused as the NIN is taken: closed and checked again, it finds them, and nobody is said to have decided it (%#)', async (how, holder, differs) => {
    const FOUND = { caseId: NEXT, status: 'resolved_existing_identity', version: 1, candidateCount: 0, ...NIN, patient: { patientId: holder.patientId, hid: 'HID-ZDEMAA' } }
    const before = how === 'a link' ? { ...REVIEW, createdByMe: true } : PENDING
    let first: object = before
    api.resolveNin.mockResolvedValueOnce({ ...before, candidates: undefined }).mockResolvedValueOnce(FOUND)
    api.registrationCase.mockImplementation(async (_facility: string, caseId: string) => (caseId === NEXT ? { ...FOUND, candidates: [] } : first))
    const refuse = async () => { first = { ...REVIEW, version: 2, createdByMe: true, candidates: [...REVIEW.candidates, holder] }; throw refusal(409, how === 'a link' ? 'NIN_ALREADY_LINKED' : 'CONFLICT', 'This NIN is already linked to a canonical patient') }
    api.approveNewRegistration.mockImplementation(refuse); api.linkExistingRegistration.mockImplementation(refuse)
    api.closeRegistration.mockImplementation(async () => { first = CLOSED; return CLOSED })
    show('the form in a pharmacy')
    await fill(); await makeOne()
    if (how === 'a link') await link('the form in a pharmacy')
    await screen.findByRole('heading', { name: 'This registration can’t be finished' })
    await press()
    expect(page()).toContain('No Health ID was made for Ada Example, born 2 Jan 1990. Check their NIN again here, with the name and date of birth on their Health ID, to find them.')
    await makeOne()
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(page()).not.toContain('Registration closed')
    const says = () => { expect(page()).not.toMatch(/approver|not the one you chose|This is not a new Health ID/); if (differs) expect(page()).toContain(`${differs} Check with them that it is theirs`) }
    says()
    if (!differs) expect(page()).not.toContain('Check with them')
    fireEvent.click(screen.getByRole('button', { name: 'Use HID-ZDEMAA without sending' }))
    await screen.findByRole('button', { name: /^Yes, put this sale under their name$/ })
    says()
  })

  it.each(['a new Health ID', 'a link'] as const)('after %s refused as the NIN is taken by a patient with another name: says why Create doesn’t find them, and finds them by the name that was listed', async how => {
    const FOUND = { caseId: NEXT, status: 'resolved_existing_identity', version: 1, candidateCount: 0, ...NIN, patient: { patientId: OTHER_NAME.patientId, hid: 'HID-ZDEMAA' } }
    const before = how === 'a link' ? { ...REVIEW, createdByMe: true } : PENDING
    let first: object = before
    // As Identity answers: the holder is found only by the name and date of birth on their record.
    api.resolveNin.mockResolvedValueOnce({ ...before, candidates: undefined }).mockImplementation(async (_facility: string, { firstName, lastName }: { firstName: string; lastName: string }) => {
      if (`${firstName} ${lastName}` !== OTHER_NAME.fullName) throw mismatch()
      return FOUND
    })
    api.registrationCase.mockImplementation(async (_facility: string, caseId: string) => (caseId === NEXT ? { ...FOUND, candidates: [] } : first))
    const refuse = async () => { first = { ...REVIEW, version: 2, createdByMe: true, candidates: [...REVIEW.candidates, OTHER_NAME] }; throw refusal(409, how === 'a link' ? 'NIN_ALREADY_LINKED' : 'CONFLICT', 'This NIN is already linked to a canonical patient') }
    api.approveNewRegistration.mockImplementation(refuse); api.linkExistingRegistration.mockImplementation(refuse)
    show('the form in a pharmacy')
    await fill(); await makeOne()
    if (how === 'a link') await link('the form in a pharmacy')
    await screen.findByRole('heading', { name: 'This registration can’t be finished' })
    expect(screen.getByText('Adaeze Sample').closest('li')?.textContent).toContain('Born 2 Jan 1990')
    await press()
    await makeOne()
    expect((await screen.findByText('No Health ID yet')).closest('[role="alert"]')?.textContent).toContain(NO_MATCH)
    type(/^First name/, 'Adaeze'); type(/^Last name/, 'Sample')
    // The email goes with whoever it was typed for.
    type(/^Email/, 'ada@example.test')
    const agreed = screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }) as HTMLInputElement
    if (!agreed.checked) fireEvent.click(agreed)
    await makeOne()
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(page()).toContain('For Adaeze Sample, born 2 Jan 1990')
    expect(page()).not.toMatch(/approver|not the one you chose|Check with them/)
  })
})

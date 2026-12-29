import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from './ehr-blue/departments/harness'
import { formsUsedOn, NewHealthIdForm } from '../ehr-blue/departments/pharmacy/newHealthId'
import { PatientRegistration } from '../ehr-blue/departments/registration/Registration'
import { identityCloses } from '../staff/registrationFlow'
import { Registration } from '../staff/routes/Registration'

/*
 * hid-system #472 on every page that decides a registration: "Close" for approvers, who is shown the possible matches, and a
 * record that is no longer active. An Identity before it sends none of candidatesShown, active or the close route, and each page
 * must be right with that one too (OLD). Every person, case and facility here is fictional.
 */

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('./ehr-blue/departments/harness')
  return { useStaff: () => staffContext(fakeFacility(session.permissions, { name: 'Demo Hospital' })) }
})
const api = vi.hoisted(() => ({
  registrationCapabilities: vi.fn(), listRegistrationCases: vi.fn(), registrationCase: vi.fn(), resolveNin: vi.fn(),
  approveNewRegistration: vi.fn(), linkExistingRegistration: vi.fn(), closeRegistration: vi.fn(), enrollRegistration: vi.fn(),
}))
vi.mock('../staff/api', () => ({ staffApi: api }))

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

beforeEach(() => {
  vi.resetAllMocks()
  formsUsedOn.clear()
  identityCloses.now = true
  session.permissions = [WRITE, APPROVE]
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

  it.each([['no connection', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })], ['no answer in time', refusal(504, 'UPSTREAM_TIMEOUT')], ['an answer that says nothing', refusal(503, 'UNAVAILABLE')]])(
    '%s: says that it isn’t known, and the same press again is the same request', async (_how, lost) => {
      api.closeRegistration.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost)
      await open(on, REVIEW)
      await press()
      expect(within(sheet()).getByRole('alert').textContent).toContain('We don’t know if it was closed. Press Close registration again. Nothing is done twice.')
      await press()
      // Also after the question was left and opened again.
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Cancel' }))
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
    await press('Another reason altogether')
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
    expect(screen.getAllByRole('alert').some(alert => alert.textContent?.includes(words))).toBe(true)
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

  it('with nobody listed: a Close it can’t do says so in plain words, and isn’t offered again', async () => {
    await open(on, PENDING)
    api.closeRegistration.mockRejectedValue(refusal(404, 'NOT_FOUND'))
    await press()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(page()).toContain('Registrations can’t be closed here yet. Nothing was changed.')
    expect(page()).not.toMatch(/couldn’t find|isn’t here/i)
    expect(closeButton()).toBeNull()
    // It waits for its decision as before.
    expect(screen.getByRole('button', { name: isForm(on) ? 'Send their Health ID' : 'Create Health ID' })).toBeTruthy()
  })
})

describe.each(SURFACES)('a NIN that a patient has already, on %s', on => {
  const TAKEN = 'A patient already has this NIN, so nobody can be linked and no Health ID can be made here.'
  async function link() {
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
  async function create() {
    if (isForm(on)) {
      fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'ada@example.test' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send their Health ID' })) })
      return
    }
    if (on !== 'classic registration') fireEvent.click(screen.getByRole('button', { name: 'Create Health ID' }))
    fireEvent.change(await screen.findByLabelText(/^Why/), { target: { value: WHY } })
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Create Health ID' }).at(-1)!) })
  }

  it.each([
    ['a link', 'NIN_ALREADY_LINKED', REVIEW, link],
    ['a new Health ID', 'NIN_ALREADY_LINKED', PENDING, create],
    // approve-new answers with the general code when it finds the NIN before it starts, and says which it is only in its text.
    ['a new Health ID, by its text', 'CONFLICT', PENDING, create],
  ])('%s refused for that (%s): Close is all that is left', async (_how, code, item, decide) => {
    const caught = refusal(409, code, 'This NIN is already linked to a canonical patient')
    api.linkExistingRegistration.mockRejectedValue(caught); api.approveNewRegistration.mockRejectedValue(caught)
    await open(on, item)
    await decide()
    await waitFor(() => expect(page()).toContain(TAKEN))
    expect(page()).toContain('Close this registration, then check their NIN again to find them.')
    noDecision(); plain()
    expect(page()).not.toMatch(/Pick the right one|You can give them a new Health ID|They can have a new Health ID|Pick them if they’re here|Someone else\?/)
    expect(document.activeElement).not.toBe(document.body)
    await press()
    expect(api.closeRegistration).toHaveBeenCalledTimes(1)
    expect(page()).not.toContain(TAKEN)
  })

  it('with the Identity that is live today, under review: neither is offered again, and Close isn’t promised', async () => {
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'NIN_ALREADY_LINKED'))
    await open(on, OLD_REVIEW)
    await link()
    await waitFor(() => expect(page()).toContain(TAKEN))
    expect(page()).not.toContain('Close this registration')
    expect(closeButton()).toBeNull()
    noDecision()
  })

  it('another conflict leaves the decision where it was', async () => {
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'CONFLICT', 'This registration case is not awaiting duplicate review'))
    await open(on, REVIEW)
    await link()
    expect(page()).not.toContain(TAKEN)
    expect(screen.getAllByRole('button', { name: isForm(on) ? 'This is them: Patient One' : 'Link to this person' }).length).toBeGreaterThan(0)
  })
})

describe.each(SURFACES)('a listed patient who is no longer active, on %s', on => {
  const linkable = () => isForm(on) ? screen.queryAllByRole('button', { name: /^This is them/ }).map(button => button.getAttribute('aria-label')!.replace('This is them: ', ''))
    : screen.queryAllByRole('option').map(option => option.textContent!.split(' · ')[0]!).filter(name => name.startsWith('Patient'))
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
    if (!isForm(on)) expect(page()).toContain('the records listed here are no longer active, so nobody can be linked.')
    expect(closeButton()).toBeTruthy()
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
  const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  async function fill() {
    await screen.findByLabelText(/^First name/)
    type(/^First name/, 'Ada'); type(/^Last name/, 'Example'); type(/^Date of birth/, '1990-01-02'); type(/^NIN/, '00000000000'); type(/^Email/, 'ada@example.test')
    type(/^Phone/, '0803 123 4567'); type(/^Address/, '3 Example Street'); type(/^City or town/, 'Ikeja'); type(/^State/, 'LA'); type(/^Local government area/, 'Ikeja')
    type(/^Does the patient already have a Health ID/, 'no')
    fireEvent.click(screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }))
  }
  const create = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create Health ID' })) }) }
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
    await fill(); await create()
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
    await create()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    const [first, second] = api.resolveNin.mock.calls
    expect(second?.[1]).toEqual(first?.[1])
    expect(second?.[2]).not.toBe(first?.[2])
  })

  it('a Create refused because their NIN is on a patient already leaves them on that registration, to close it', async () => {
    api.resolveNin.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
    api.registrationCase.mockResolvedValue(PENDING)
    api.approveNewRegistration.mockRejectedValue(refusal(409, 'CONFLICT', 'This NIN is already linked to a canonical patient'))
    show('the form in a pharmacy')
    await fill(); await create()
    const heading = await screen.findByRole('heading', { name: 'This registration can’t be finished' })
    expect(document.activeElement).toBe(heading)
    noDecision()
    // Back keeps a way to it, and it says the same.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Go back to it/ }))
    await screen.findByRole('heading', { name: 'This registration can’t be finished' })
    noDecision()
    await press()
    expect(page()).toContain('No Health ID was made for Ada Example, born 2 Jan 1990. They can be registered again here.')
  })
})

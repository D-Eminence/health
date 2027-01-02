import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { formsUsedOn, NewHealthIdForm } from '../../../../ehr-blue/departments/pharmacy/newHealthId'

/*
 * A pharmacy's new Health ID sends the NIN check (`nin/resolve`), which needs the desk's contact for the
 * patient and whether they already have a Health ID (hid-system 0114, hid-system docs/INTERFACE_CONTRACT.md section 43.3), as the
 * Registration page does. Every person and number here is fictional.
 */

/** Who is at the counter: the facility's administrator, unless a test says another role (the owner's answer Q375). */
const role = vi.hoisted(() => ({ is: 'org_admin' }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(['identity.registration.write', 'identity.registration.approve'], { roles: [role.is] })) }
})

const api = vi.hoisted(() => ({
  registrationCapabilities: vi.fn(), resolveNin: vi.fn(), registrationCase: vi.fn(), approveNewRegistration: vi.fn(),
  linkExistingRegistration: vi.fn(), enrollRegistration: vi.fn(), listRegistrationCases: vi.fn(),
}))
/** The member's own list, read as "Open a registration" is opened; `api.listRegistrationCases` answers the facility's. */
const ownList = vi.hoisted(() => vi.fn())
vi.mock('../../../../staff/api', () => ({ staffApi: { ...api,
  listRegistrationCases: (facility: string, query: { view: string }) => (query.view === 'mine' ? ownList(facility, query) : api.listRegistrationCases(facility, query)) } }))

const PATIENT = 'a0000000-0000-4000-8000-000000000001'
const CASE = 'c0000000-0000-4000-8000-000000000001'

beforeEach(() => {
  vi.resetAllMocks()
  role.is = 'org_admin'
  formsUsedOn.clear()
  ownList.mockResolvedValue({ view: 'mine', nextCursor: null, cases: [] })
  api.registrationCapabilities.mockResolvedValue({ nin: { enabled: true, state: 'test-only' }, newPatientRegistrationRequiresNin: true })
  api.resolveNin.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
  api.registrationCase.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
  api.approveNewRegistration.mockResolvedValue({ caseId: CASE, status: 'approved_new_identity', version: 2, candidateCount: 0,
    patient: { patientId: PATIENT, hid: 'HID-ZDEMAA' } })
  api.enrollRegistration.mockResolvedValue({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false })
})

const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

async function openForm(onMade = vi.fn()) {
  renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" billId="bill-600" subject="Counter sale · Bill B-000600" subjectPerson={{ name: 'Counter sale' }} otcFallback={false} onMade={onMade} />)
  await screen.findByLabelText(/^First name/)
  type(/^First name/, 'Ada')
  type(/^Last name/, 'Example')
  type(/^Date of birth/, '1990-01-02')
  type(/^NIN/, '00000000000')
  type(/^Email/, 'ada@example.test')
  fireEvent.click(screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }))
  return onMade
}

describe('a new Health ID at the pharmacy', () => {
  it('asks for the desk fields, and refuses a missing one in plain words before sending anything', async () => {
    await openForm()
    fireEvent.click(screen.getByRole('button', { name: 'Create Health ID' }))
    expect(await screen.findAllByText('This field is required.')).not.toHaveLength(0)
    expect(screen.getByText('Choose the state.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText(/^Phone/))
    expect(api.resolveNin).not.toHaveBeenCalled()
  })

  it('sends the desk fields with the NIN check', async () => {
    const onMade = await openForm()
    type(/^Phone/, '0803 123 4567')
    type(/^Address/, '3 Example Street')
    type(/^City or town/, 'Ikeja')
    type(/^State/, 'LA')
    type(/^Local government area/, 'Ikeja')
    type(/^Does the patient already have a Health ID/, 'yes')
    type(/^Existing Health ID/, 'hid-abc234')
    fireEvent.click(screen.getByRole('button', { name: 'Create Health ID' }))
    await waitFor(() => expect(onMade).toHaveBeenCalled())
    expect(api.resolveNin.mock.calls[0]?.[1]).toEqual({ firstName: 'Ada', lastName: 'Example', dateOfBirth: '1990-01-02',
      nin: '00000000000', phone: '+2348031234567', addressLine: '3 Example Street', city: 'Ikeja', stateCode: 'LA', lga: 'Ikeja',
      hasExistingHealthId: true, existingHealthId: 'HID-ABC234' })
  })
})

/** Identity's 503 for a NIN check at a desk where NIN checks are switched off (nin-verification.provider.ts). */
const switchedOff = () => new HidApiError(503, 'Service unavailable',
  { code: 'NIN_PROVIDER_UNAVAILABLE', detail: 'NIN verification is not configured' })
/** The same code from the NIN service breaker: a wait, not a setting. */
const notAnswering = () => new HidApiError(503, 'Service unavailable',
  { code: 'NIN_PROVIDER_UNAVAILABLE', detail: 'The NIN service is not answering right now. Please try again in a minute.' })

async function sendFilledForm() {
  const onMade = await openForm()
  type(/^Phone/, '0803 123 4567')
  type(/^Address/, '3 Example Street')
  type(/^City or town/, 'Ikeja')
  type(/^State/, 'LA')
  type(/^Local government area/, 'Ikeja')
  type(/^Does the patient already have a Health ID/, 'no')
  fireEvent.click(screen.getByRole('button', { name: 'Create Health ID' }))
  return onMade
}

describe('only the administrator makes one here (the owner’s answer Q375)', () => {
  const show = (otcFallback = false) => renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" billId="bill-600"
    subject="Counter sale · Bill B-000600" subjectPerson={{ name: 'Counter sale' }} otcFallback={otcFallback} onMade={vi.fn()} />)

  it.each(['pharmacist', 'lab_scientist', 'clinician'])('says so to a %s who holds both rights, asks for nothing, and still offers Open a registration', async is => {
    role.is = is
    show()
    expect(await screen.findByText(/^Only your facility administrator makes Health IDs here\. Ask them\.$/)).toBeTruthy()
    expect(screen.getByText('You can still open a registration that was already started, and finish it.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open a registration' })).toBeTruthy()
    expect(screen.queryByLabelText(/^First name/)).toBeNull()
    // The NIN check belongs to starting one, and nothing is asked of the server for somebody who may not.
    expect(api.registrationCapabilities).not.toHaveBeenCalled()
  })

  it('names the other way for over-the-counter items where there is one', async () => {
    role.is = 'pharmacist'
    show(true)
    expect(await screen.findByText(/^Only your facility administrator makes Health IDs here\. Ask them, or pick No details for over-the-counter items\.$/)).toBeTruthy()
  })

  it.each(['org_admin', 'org_admin_awaiting_review', 'admin'])('asks the administrator (%s) for the details as before', async is => {
    role.is = is
    show()
    expect(await screen.findByLabelText(/^First name/)).toBeTruthy()
    expect(screen.queryByText(/^Only the administrator/)).toBeNull()
  })
})

describe('NIN checks off at the facility (QA inventory, class A)', () => {
  it('says NIN checks are off at this facility while registration-capabilities answers them off', async () => {
    api.registrationCapabilities.mockResolvedValue({ nin: { enabled: false, state: 'unavailable', available: false },
      newPatientRegistrationRequiresNin: true })
    renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" billId="bill-600" subject="Counter sale · Bill B-000600" subjectPerson={{ name: 'Counter sale' }} otcFallback={false} onMade={vi.fn()} />)
    expect(await screen.findByText('NIN checks are off at this facility, so new Health IDs can’t be made here.')).toBeTruthy()
    expect(screen.queryByLabelText(/^NIN/)).toBeNull()
  })

  it.each(['on again', 'still off', 'not known'] as const)('“Check again” (NIN checks are %s) leaves the focus where the work goes on', async now => {
    const off = { nin: { enabled: false, state: 'unavailable' }, newPatientRegistrationRequiresNin: true }
    api.registrationCapabilities.mockResolvedValueOnce(off)
    if (now === 'not known') api.registrationCapabilities.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'UNAVAILABLE' }))
    else api.registrationCapabilities.mockResolvedValueOnce(now === 'still off' ? off : { nin: { enabled: true, state: 'test-only' }, newPatientRegistrationRequiresNin: true })
    renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" billId="bill-600" subject="Counter sale · Bill B-000600" subjectPerson={{ name: 'Counter sale' }} otcFallback={false} onMade={vi.fn()} />)
    const check = await screen.findByRole('button', { name: 'Check again' })
    check.focus()
    fireEvent.click(check)
    const next = now === 'on again' ? await screen.findByLabelText(/^First name/) : await screen.findByRole('button', { name: now === 'still off' ? 'Open a registration' : 'Try again' })
    await waitFor(() => expect(document.activeElement).toBe(next))
  })

  it('says a NIN check refused as switched off in its own words, not as Health ID being unavailable', async () => {
    api.resolveNin.mockRejectedValue(switchedOff())
    await sendFilledForm()
    expect(await screen.findByText('NIN checks are off at this facility.')).toBeTruthy()
    expect(screen.queryByText(/Health ID isn’t available/)).toBeNull()
  })

  it('says the NIN service not answering as a wait, under the same code', async () => {
    api.resolveNin.mockRejectedValue(notAnswering())
    await sendFilledForm()
    expect(await screen.findByText('NIN checks are not available right now. Try again in a minute.')).toBeTruthy()
    expect(screen.queryByText('NIN checks are off at this facility.')).toBeNull()
  })
})

/*
 * hid-system 0177: whoever fills in this form started the registration, so with a possible match only another approver may
 * say that this is someone new. A pharmacy of its own has no Registration page: they open it here, by its
 * Registration ID. The case itself says who started it (`createdByMe`); an Identity before 0177 doesn't.
 */
describe('a possible match at the pharmacy', () => {
  const MATCH = { patientId: PATIENT, fullName: 'Patient One', dateOfBirth: '1990-01-03' }
  const before = { caseId: CASE, status: 'review_required', version: 1, candidateCount: 1, candidates: [MATCH] }
  const mine = { ...before, createdByMe: true, fullName: 'Ada Example', dateOfBirth: '1990-01-02' }
  const theirs = { ...mine, createdByMe: false }
  const made = { caseId: CASE, status: 'approved_new_identity', version: 2, candidateCount: 1, patient: { patientId: PATIENT, hid: 'HID-ZDEMAA' } }
  const button = (name: string | RegExp) => screen.getByRole('button', { name })
  const WHY = 'Asked for the date of birth and the place they registered.'
  /** A decision on the possible matches, with why it was made. */
  const decide = async (name: string) => {
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    type(/^Why/, WHY)
    fireEvent.click(button(name))
  }
  const listed = (item: object) => ({ view: 'facility', nextCursor: null, cases: [{ createdAt: '2026-12-01T09:00:00Z', updatedAt: '2026-12-01T09:00:00Z', createdByMe: false, ...item }] })
  const note = (title: string) => screen.getByText(title).closest('[data-intent]') as HTMLElement

  async function toMatch(review: object = mine, onMade = vi.fn()) {
    api.resolveNin.mockResolvedValue({ caseId: CASE, status: 'review_required', version: 1, candidateCount: 1 })
    api.registrationCase.mockResolvedValue(review)
    await openForm(onMade)
    type(/^Phone/, '0803 123 4567')
    type(/^Address/, '3 Example Street')
    type(/^City or town/, 'Ikeja')
    type(/^State/, 'LA')
    type(/^Local government area/, 'Ikeja')
    type(/^Does the patient already have a Health ID/, 'no')
    fireEvent.click(button('Create Health ID'))
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    return onMade
  }

  it('says another approver must decide, where they open it, to write its ID down, and offers no new Health ID', async () => {
    await toMatch()
    const says = note('Someone else? Another approver must decide').textContent
    expect(says).toContain('In Sales & receipts they open any sale with no Health ID, choose “Give them a Health ID”, then “Open a registration”. At a hospital they can open it in Patient registration too, under All registrations.')
    expect(says).toContain('Copy the Registration ID, or write it down: they need it to open this registration. Once it is decided, you need it too. Until then you can also look under “Open a registration”.')
    expect(says).toContain(`Registration ID${CASE}`)
    // Whose it is, for whoever started it too: another person here may have the same name.
    expect(screen.getByText('Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect(screen.getByText('Born 3 Jan 1990')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Someone new' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it.each(['started here', 'opened by its ID'] as const)('one with a NIN, on an Identity that doesn’t say who started it (%s): only the link is offered, and another approver makes a new one', async from => {
    api.listRegistrationCases.mockResolvedValue(listed({ ...before, fullName: 'Ada Example', dateOfBirth: '1990-01-02' }))
    api.linkExistingRegistration.mockResolvedValue({ ...made, status: 'linked_existing', identityEvidence: 'nin' })
    if (from === 'started here') await toMatch({ ...before, identityEvidence: 'nin' }); else await openTheirs({ ...before, identityEvidence: 'nin' })
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    const says = note('Someone else? Another approver must decide').textContent
    expect(says).toContain('A new Health ID can’t be made for them here yet. Later, an approver who didn’t start this registration can make it.')
    expect(says).toContain('Copy the Registration ID, or write it down: they need it to open this registration.')
    expect(says).toContain(`Registration ID${CASE}`)
    // Only whoever started it finds it in the list of their own.
    expect(says?.includes('Until then you can also look under “Open a registration”')).toBe(from === 'started here')
    expect(screen.queryAllByRole('button', { name: /^(Create Health ID|Someone new|Check again)$/ })).toEqual([])
    expect(screen.getAllByText(CASE.slice(0, 9))).toHaveLength(1)
    await decide('This is them: Patient One')
    await waitFor(() => expect(api.linkExistingRegistration.mock.calls[0]?.[3]).toBe(WHY))
    expect(api.approveNewRegistration).not.toHaveBeenCalled()
  })

  it('one without a NIN, on an Identity that doesn’t say who started it: “Someone new” is there as before', async () => {
    const without = { ...before, identityEvidence: 'none', ninStatus: 'not_verified' }
    api.listRegistrationCases.mockResolvedValue(listed({ ...without, fullName: 'Ada Example', dateOfBirth: '1990-01-02' }))
    api.approveNewRegistration.mockRejectedValueOnce(refusal(409, 'CONFLICT')).mockResolvedValueOnce({ ...made, identityEvidence: 'none' })
    await openTheirs(without)
    await decide('Someone new')
    // Refused, it says so without asking for a refresh that would lose the form.
    await says('This couldn’t be done. Someone may have changed it, or they may already have a Health ID. Try again.')
    expect(screen.queryByText(/Another approver must decide|None of these is them/)).toBeNull()
    await decide('Someone new')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(api.approveNewRegistration.mock.calls[0]?.[2]).toBe(WHY)
  })

  it('still links the person who is listed', async () => {
    api.linkExistingRegistration.mockResolvedValue({ ...made, status: 'linked_existing' })
    const onMade = await toMatch()
    await decide('This is them: Patient One')
    await waitFor(() => expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' }))
  })

  const DECIDED = 'This registration has already been decided. The decision is shown here, and nothing was changed now.'
  /** A Health ID someone else decided on: shown, sent only when staff press it, and on the sale only once they say it is theirs. */
  async function sendFound(onMade: ReturnType<typeof vi.fn>, email = 'ada@example.test') {
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect(screen.getByText(`${DECIDED} A new Health ID was made for them.`)).toBeTruthy()
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe(email)
    expect(api.enrollRegistration).not.toHaveBeenCalled()
    fireEvent.click(button('Send their Health ID'))
    await screen.findByRole('heading', { name: 'Is this sale for Ada Example, born 2 Jan 1990?' })
    expect(screen.getByText('Their registration had already been decided, so nothing has been added yet. Putting this sale under their name can’t be undone.')).toBeTruthy()
    expect(onMade).not.toHaveBeenCalled()
    fireEvent.click(button('Yes, put this sale under their name'))
    expect(onMade).toHaveBeenCalledExactlyOnceWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email })
  }

  it('checks again: nobody has decided, then shows the Health ID the other approver made, to send and to add', async () => {
    const onMade = await toMatch()
    fireEvent.click(button('Check again'))
    expect(await screen.findByText('Nobody has decided yet.')).toBeTruthy()
    expect(onMade).not.toHaveBeenCalled()
    api.registrationCase.mockResolvedValue(made)
    fireEvent.click(button('Check again'))
    await sendFound(onMade)
    expect(api.enrollRegistration.mock.calls[0]?.[1]).toEqual(made)
    expect(api.approveNewRegistration).not.toHaveBeenCalled()
  })

  it('Back keeps a way to the registration left waiting, with an email put right since', async () => {
    const onMade = await toMatch()
    fireEvent.click(button('Back'))
    await screen.findByText('Ada Example’s registration isn’t finished')
    expect(note('Ada Example’s registration isn’t finished').textContent).toContain('Born 2 Jan 1990. It is waiting for a decision.')
    type(/^Email/, 'ada.new@example.test')
    api.registrationCase.mockResolvedValue(made)
    fireEvent.click(button('Go back to it: Ada Example, born 2 Jan 1990'))
    await sendFound(onMade, 'ada.new@example.test')
    // Its NIN was never sent a second time.
    expect(api.resolveNin).toHaveBeenCalledTimes(1)
  })

  it('says that the person’s registration was started already where Identity says so', async () => {
    api.resolveNin.mockRejectedValue(new HidApiError(409, 'Identity’s own text', { code: 'NIN_REGISTRATION_IN_PROGRESS' }))
    await sendFilledForm()
    expect(await screen.findByText('This person’s registration has already been started, here or at another facility, and isn’t finished. If it was started here, open it with its Registration ID.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Identity’s own text')
  })

  async function openTheirs(item: object = theirs, onMade = vi.fn()) {
    api.registrationCase.mockResolvedValue(item)
    renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" billId="bill-123" subject="Bola Example · Bill B-000123" subjectPerson={{ name: 'Bola Example' }} otcFallback={false} onMade={onMade} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open a registration' }))
    type(/^Registration ID/, `  ${CASE} `)
    fireEvent.click(button('Open'))
    return onMade
  }

  it('the other approver opens it by its Registration ID, compares, and creates the Health ID', async () => {
    api.approveNewRegistration.mockResolvedValue(made)
    const onMade = await openTheirs()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    expect(screen.getByText('Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect(screen.getByText('Born 3 Jan 1990')).toBeTruthy()
    expect(note('None of these is them?').textContent).toContain('A new Health ID can’t be undone.')
    await decide('Create Health ID')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(api.approveNewRegistration).toHaveBeenCalledWith('facility-demo', theirs, WHY, expect.any(String))
    // Where to send it isn't known here: asked, never guessed.
    fireEvent.click(button('Send their Health ID'))
    expect(screen.getByText('Type an email like ada@example.com.')).toBeTruthy()
    expect(api.enrollRegistration).not.toHaveBeenCalled()
    type(/^Email/, 'ada@example.test')
    fireEvent.click(button('Send their Health ID'))
    // Shown, with its slip; the sale on screen, made for someone else, is not put on it until staff say it is theirs.
    await screen.findByRole('heading', { name: 'Is this sale for Ada Example, born 2 Jan 1990?' })
    expect(screen.getByText('Sent to ada@example.test. They can sign in and see their records.')).toBeTruthy()
    expect(button('Print slip')).toBeTruthy()
    expect(screen.getByText('Bola Example · Bill B-000123')).toBeTruthy()
    expect(onMade).not.toHaveBeenCalled()
    // The safe answer is not the lesser one: the two buttons look the same.
    expect(button('No, leave this sale as it is').className).toBe(button('Yes, put this sale under their name').className)
    fireEvent.click(button('Yes, put this sale under their name'))
    expect(onMade).toHaveBeenCalledTimes(1)
    expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' })
    expect(api.approveNewRegistration).toHaveBeenCalledTimes(1)
  })

  it('the other approver may link the person listed instead, and leave the sending to whoever started it', async () => {
    api.linkExistingRegistration.mockResolvedValue({ ...made, status: 'linked_existing' })
    const onMade = await openTheirs()
    await decide('This is them: Patient One')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(api.linkExistingRegistration.mock.calls[0]?.[3]).toBe(WHY)
    fireEvent.click(button('Back'))
    expect(await screen.findByLabelText(/^First name/)).toBeTruthy()
    expect(screen.queryByText(/registration isn’t finished/)).toBeNull()
    expect(onMade).not.toHaveBeenCalled()
  })

  it('opened by the person who started it: they may link, not create', async () => {
    await openTheirs(mine)
    await screen.findByText('Someone else? Another approver must decide')
    expect(screen.queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it('with the matches not shown, offers no new Health ID', async () => {
    await openTheirs({ ...theirs, candidates: [] })
    expect(await screen.findByText('Can’t show the matches')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it('refuses what isn’t a Registration ID before asking, and says when one can’t be opened', async () => {
    renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" billId="bill-123" subject="Bola Example · Bill B-000123" subjectPerson={{ name: 'Bola Example' }} otcFallback={false} onMade={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open a registration' }))
    type(/^Registration ID/, 'HID-ZDEMAA')
    fireEvent.click(button('Open'))
    expect(screen.getByText('Type the Registration ID as it was shown.')).toBeTruthy()
    expect(api.registrationCase).not.toHaveBeenCalled()
    api.registrationCase.mockRejectedValue(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
    type(/^Registration ID/, CASE)
    fireEvent.click(button('Open'))
    expect(await screen.findByText('Not opened')).toBeTruthy()
  })

  /*
   * Identity looks again for people who match when an approver opens a registration, which puts it under review, and it
   * refuses a new Health ID while someone who matches is not listed yet.
   */
  const alone = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0, candidates: [] }
  const SINCE = { patientId: 'a0000000-0000-4000-8000-000000000009', fullName: 'Patient Nine', dateOfBirth: '1990-01-02' }
  const now = (createdByMe: boolean, candidates: readonly object[] = [SINCE]) => ({ ...mine, createdByMe, version: 2, candidateCount: candidates.length, candidates })
  const refusal = (status: number, code: string) => new HidApiError(status, 'Identity’s own text', { code })
  const says = async (words: string) => expect((await screen.findByText('Not done')).closest('[data-intent]')?.textContent).toContain(words)

  it('started here, and someone is found as it is opened: shows them, and makes nothing', async () => {
    api.registrationCase.mockResolvedValue(now(true))
    await sendFilledForm()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    expect(screen.getByText('Patient Nine')).toBeTruthy()
    expect(screen.getByText('Someone else? Another approver must decide')).toBeTruthy()
    expect(api.approveNewRegistration).not.toHaveBeenCalled()
  })

  it.each([
    ['REGISTRATION_NEW_MATCH_FOUND', 409],
    ['REGISTRATION_REVIEW_SECOND_PERSON_REQUIRED', 403],
  ])('started here, and refused with %s: shows who was found since, and leaves a new Health ID to another approver', async (code, status) => {
    api.registrationCase.mockResolvedValueOnce(alone).mockResolvedValue(now(true))
    api.approveNewRegistration.mockRejectedValue(refusal(status, code))
    await sendFilledForm()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    await says('No Health ID was created. A possible match has been found since, and must be checked first. Everyone found is listed here.')
    expect(screen.getByText('Patient Nine')).toBeTruthy()
    expect(screen.getByText('Someone else? Another approver must decide')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^(Create Health ID|Someone new)$/ })).toBeNull()
    expect(document.body.textContent).not.toContain('Identity’s own text')
    expect(api.enrollRegistration).not.toHaveBeenCalled()
    // The way back to it stays, as its NIN can't be started again.
    fireEvent.click(button('Back'))
    expect(await screen.findByText('Ada Example’s registration isn’t finished')).toBeTruthy()
  })

  it('opened by another approver, and refused: shows the new match beside the first, then creates it on a new decision', async () => {
    await openTheirs()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    api.registrationCase.mockResolvedValue(now(false, [SINCE, MATCH]))
    api.approveNewRegistration.mockRejectedValueOnce(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND')).mockResolvedValueOnce({ ...made, version: 3 })
    await decide('Create Health ID')
    await says('No Health ID was created. Another possible match has been found since, and must be checked first. Everyone found is listed here.')
    expect(screen.getByText('Patient Nine')).toBeTruthy()
    expect(screen.getByText('Patient One')).toBeTruthy()
    // Focus is on the list's heading, not on the button that decides.
    expect(document.activeElement?.textContent).toBe('They may already have a Health ID')
    await decide('Create Health ID')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(api.approveNewRegistration.mock.calls.map(call => call[1].version)).toEqual([1, 2])
    expect(api.approveNewRegistration.mock.calls[1]?.[3]).not.toBe(api.approveNewRegistration.mock.calls[0]?.[3])
  })

  it('opened by another approver, and the link refused because it changed: shows the new match', async () => {
    await openTheirs()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    api.registrationCase.mockResolvedValue(now(false, [SINCE, MATCH]))
    api.linkExistingRegistration.mockRejectedValue(refusal(412, 'VERSION_CONFLICT'))
    await decide('This is them: Patient One')
    await says('They were not linked. Another possible match has been found since, and must be checked first.')
    expect(button('This is them: Patient Nine')).toBeTruthy()
  })

  // The one chosen can't be linked, however often it is pressed: why, and only what is left to do here.
  const NOT_THEM = 'They were not linked. This patient’s record already has a different NIN, so this is probably someone else.'
  const NOT_ACTIVE = 'They were not linked. This record is no longer active.'
  it.each([
    ['PATIENT_ALREADY_HAS_NIN', 'with another match', theirs, [SINCE, MATCH], `${NOT_THEM} Check the other matches, or create a new Health ID.`],
    ['PATIENT_ALREADY_HAS_NIN', 'with nobody else listed', theirs, [MATCH], `${NOT_THEM} You can create a new Health ID.`],
    ['PATIENT_ALREADY_HAS_NIN', 'started here, with another match', mine, [SINCE, MATCH], `${NOT_THEM} Check the other matches.`],
    ['PATIENT_ALREADY_HAS_NIN', 'by an Identity that says nothing of who started it', { ...theirs, createdByMe: undefined }, [SINCE, MATCH], `${NOT_THEM} Check the other matches.`],
    ['PATIENT_NOT_A_REVIEW_CANDIDATE', 'with another match', theirs, [SINCE, MATCH], `${NOT_ACTIVE} Check the other matches.`],
    ['PATIENT_NOT_A_REVIEW_CANDIDATE', 'with nobody else listed', theirs, [MATCH], NOT_ACTIVE],
  ])('“This is them” refused with %s, %s: says why, and only what can be done here', async (code, _with, item, candidates, words) => {
    await openTheirs({ ...item, candidateCount: candidates.length, candidates })
    api.linkExistingRegistration.mockRejectedValue(refusal(409, code))
    await decide('This is them: Patient One')
    expect((await screen.findByText('Not done')).closest('[data-intent]')?.textContent).toBe(`Error: Not done${words}`)
    expect(screen.queryByRole('button', { name: 'Create Health ID' }) !== null).toBe(item.createdByMe === false)
    expect(api.linkExistingRegistration).toHaveBeenCalledTimes(1)
  })

  it('opened with nobody found, and refused as their Health ID is sent: shows who was found, and keeps the email typed', async () => {
    api.listRegistrationCases.mockResolvedValue(listed({ ...alone, fullName: 'Ada Example', dateOfBirth: '1990-01-02' }))
    const onMade = await openTheirs(alone)
    await screen.findByRole('heading', { name: 'They can have a new Health ID' })
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    type(/^Email/, 'ada@example.test')
    api.registrationCase.mockResolvedValue(now(false))
    api.approveNewRegistration.mockRejectedValueOnce(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND')).mockResolvedValueOnce({ ...made, version: 3 })
    fireEvent.click(button('Send their Health ID'))
    await says('No Health ID was created. A possible match has been found since, and must be checked first.')
    expect(screen.getByText('Patient Nine')).toBeTruthy()
    await decide('Create Health ID')
    // A new decision, so the email is shown again before anything goes.
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('ada@example.test')
    expect(api.enrollRegistration).not.toHaveBeenCalled()
    fireEvent.click(button('Send their Health ID'))
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, put this sale under their name' }))
    expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' })
  })

  it('says to try again where the registration can’t be read again, and that shows them', async () => {
    api.registrationCase.mockResolvedValueOnce(alone).mockRejectedValueOnce(refusal(503, 'UNAVAILABLE')).mockResolvedValue(now(true))
    api.approveNewRegistration.mockRejectedValue(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND'))
    await sendFilledForm()
    expect(await screen.findByText('No Health ID was created. A possible match has been found since, and must be checked first. Try again to see them.')).toBeTruthy()
    fireEvent.click(button('Create Health ID'))
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    expect(screen.getByText('Patient Nine')).toBeTruthy()
    expect(api.approveNewRegistration).toHaveBeenCalledTimes(1)
  })

  // ---- Going back to the form with a registration left waiting ----
  const CHIDI = 'c0000000-0000-4000-8000-000000000002'
  const chidi = { ...theirs, caseId: CHIDI, fullName: 'Chidi Example', dateOfBirth: '1985-04-05' }
  async function openById(id: string, item: object) {
    api.registrationCase.mockResolvedValueOnce(item)
    fireEvent.click(button('Open a registration'))
    type(/^Registration ID/, id)
    fireEvent.click(button('Open'))
  }

  it('someone else’s registration opened and decided here leaves one’s own waiting one where it was', async () => {
    const onMade = await toMatch()
    fireEvent.click(button('Back'))
    await screen.findByText('Ada Example’s registration isn’t finished')
    await openById(CHIDI, chidi)
    await screen.findByText('Chidi Example, born 5 Apr 1985')
    // Not decided yet, and not this person's to keep: it is reopened by its ID.
    fireEvent.click(button('Back'))
    await screen.findByText('Ada Example’s registration isn’t finished')
    expect(screen.queryByText('Chidi Example’s registration isn’t finished')).toBeNull()
    await openById(CHIDI, chidi)
    api.approveNewRegistration.mockResolvedValue({ ...made, caseId: CHIDI, patient: { patientId: PATIENT, hid: 'HID-ZDEMAB' } })
    await decide('Create Health ID')
    fireEvent.click(await screen.findByRole('button', { name: 'Use HID-ZDEMAB without sending' }))
    fireEvent.click(await screen.findByRole('button', { name: 'No, leave this sale as it is' }))
    expect(onMade).not.toHaveBeenCalled()
    expect(await screen.findByText('Ada Example’s registration isn’t finished')).toBeTruthy()
    api.registrationCase.mockResolvedValue(made)
    fireEvent.click(button('Go back to it: Ada Example, born 2 Jan 1990'))
    await sendFound(onMade)
  })

  it('keeps every registration started here and left waiting, and one of them opened by its ID keeps its name and email', async () => {
    const onMade = await toMatch()
    fireEvent.click(button('Back'))
    await screen.findByText('Ada Example’s registration isn’t finished')
    // Somebody else, with a NIN of her own: what was given for Ada is asked for again.
    type(/^First name/, 'Efe'); type(/^NIN/, '00000000002')
    for (const [label, value] of [[/^Email/, 'efe@example.test'], [/^Phone/, '0803 123 4567'], [/^Address/, '3 Example Street'], [/^City or town/, 'Ikeja'], [/^State/, 'LA'],
      [/^Local government area/, 'Ikeja'], [/^Does the patient already have a Health ID/, 'no']] as const) type(label, value)
    fireEvent.click(screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }))
    api.resolveNin.mockResolvedValue({ caseId: CHIDI, status: 'review_required', version: 1, candidateCount: 1 })
    api.registrationCase.mockResolvedValue({ ...mine, caseId: CHIDI, fullName: 'Efe Example' })
    fireEvent.click(button('Create Health ID'))
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    fireEvent.click(button('Back'))
    expect(await screen.findByText('Efe Example’s registration isn’t finished')).toBeTruthy()
    expect(screen.getByText('Ada Example’s registration isn’t finished')).toBeTruthy()
    await openById(CASE, made)
    await sendFound(onMade)
  })

  // ---- Sending it: already sent, not known, and while it is sent ----
  const conflict = () => refusal(409, 'PATIENT_ENROLLMENT_CONFLICT')

  it('checked again after the other approver sent it: says so, offers no Try again, and never says “Not sent”', async () => {
    const onMade = await toMatch()
    api.registrationCase.mockResolvedValue(made)
    api.enrollRegistration.mockRejectedValue(conflict())
    fireEvent.click(button('Check again'))
    fireEvent.click(await screen.findByRole('button', { name: 'Send their Health ID' }))
    expect((await screen.findByText('Their Health ID is made')).closest('[data-intent]')?.textContent)
      .toContain('Nothing was sent now. It has already been sent, there is already an account for them or for this email, or the registration has changed.')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/Refresh the page|not sent/i)
    fireEvent.click(button('Use HID-ZDEMAA without sending'))
    fireEvent.click(button('Yes, put this sale under their name'))
    expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: null, sent: 'maybe-sent' })
  })

  it.each([
    ['refused', refusal(403, 'PATIENT_ENROLLMENT_DENIED'), 'Health ID not sent', undefined],
    ['refused as changed', refusal(412, 'VERSION_CONFLICT'), 'Health ID not sent', undefined],
    ['answered by nobody', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), 'Their Health ID may not have been sent', 'maybe-sent'],
  ])('made now, and its sending %s: says what is known of it, and Try again sends it', async (_how, error, title, sent) => {
    api.enrollRegistration.mockRejectedValueOnce(error)
    const onMade = await sendFilledForm()
    expect(await screen.findByText(title)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Refresh the page/)
    fireEvent.click(button('Use HID-ZDEMAA without sending'))
    expect(onMade).toHaveBeenLastCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: null, sent })
    fireEvent.click(button('Try again'))
    await waitFor(() => expect(onMade).toHaveBeenLastCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' }))
    expect(api.enrollRegistration.mock.calls[1]?.[4]).toBe(api.enrollRegistration.mock.calls[0]?.[4])
  })

  it('made now for a registration opened by its ID, and its email refused (409): whoever started it may have sent it, so it says so', async () => {
    api.approveNewRegistration.mockResolvedValue(made)
    api.enrollRegistration.mockRejectedValueOnce(conflict())
    await openTheirs()
    await decide('Create Health ID')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(screen.getByText('Type their email to send it to them. If someone else started this registration, they can send it instead.')).toBeTruthy()
    type(/^Email/, 'family@example.test')
    fireEvent.click(button('Send their Health ID'))
    expect((await screen.findByText('Their Health ID is made')).closest('[data-intent]')?.textContent).toContain('It has already been sent, there is already an account')
    // Back is to their Health ID and its email, not to an empty form.
    fireEvent.click(button('Back'))
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    type(/^Email/, 'ada@example.test')
    fireEvent.click(button('Send their Health ID'))
    expect(await screen.findByText('Sent to ada@example.test. They can sign in and see their records.')).toBeTruthy()
    expect(api.approveNewRegistration).toHaveBeenCalledTimes(1)
  })

  it('found by the NIN check itself, as they are already on Health ID: says so, and neither sends nor adds it by itself', async () => {
    api.resolveNin.mockResolvedValue({ ...made, status: 'resolved_existing_identity', version: 1 })
    api.registrationCase.mockResolvedValue({ ...made, status: 'resolved_existing_identity', version: 1 })
    const onMade = await sendFilledForm()
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(screen.getByText('They already have a Health ID. It is shown here, and nothing was sent now.')).toBeTruthy()
    expect(screen.queryByText(DECIDED)).toBeNull()
    fireEvent.click(button('Use HID-ZDEMAA without sending'))
    expect(await screen.findByText(/^They already had a Health ID, so nothing has been added yet\./)).toBeTruthy()
    expect(api.enrollRegistration).not.toHaveBeenCalled()
    expect(onMade).not.toHaveBeenCalled()
  })

  it('says it is being sent, with the focus there, and shows no empty form meanwhile', async () => {
    api.approveNewRegistration.mockResolvedValue(made)
    let sent: (value: object) => void = () => {}
    api.enrollRegistration.mockReturnValue(new Promise(resolve => { sent = resolve }))
    await openTheirs()
    await decide('Create Health ID')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    type(/^Email/, 'ada@example.test')
    fireEvent.click(button('Send their Health ID'))
    const sending = await screen.findByText('Sending their Health ID…')
    expect(sending.getAttribute('role')).toBe('status')
    expect(document.activeElement).toBe(sending)
    expect(screen.queryByLabelText(/^First name/)).toBeNull()
    sent({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false })
    expect(await screen.findByRole('heading', { name: /^Is this sale for Ada Example/ })).toBe(document.activeElement)
    expect(screen.getByText('Health ID for Ada Example')).toBeTruthy()
  })

  // ---- Decided by someone else meanwhile ----
  it.each([['CONFLICT', 409], ['VERSION_CONFLICT', 412]])('another approver decided first (%s): shows the Health ID they made, not the old matches', async (code, status) => {
    await openTheirs()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    api.registrationCase.mockResolvedValue(made)
    api.approveNewRegistration.mockRejectedValue(refusal(status, code))
    await decide('Create Health ID')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(screen.getByText(`${DECIDED} A new Health ID was made for them.`)).toBeTruthy()
    // It is what this approver chose too, so nothing says otherwise.
    expect(document.body.textContent).not.toMatch(/you chose|not a new Health ID/)
    expect(screen.queryByRole('button', { name: /^(Create Health ID|This is them.*)$/ })).toBeNull()
    expect(document.body.textContent).not.toMatch(/Refresh the page/)
    // Whoever decided may have sent it too.
    fireEvent.click(button('Use HID-ZDEMAA without sending'))
    expect(await screen.findByText('It may have been sent to their email already. If they can’t sign in, they can ask the registration desk.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/not sent/i)
  })

  it('turned down meanwhile: leaves the old matches, and says who can help', async () => {
    await toMatch()
    api.registrationCase.mockResolvedValue({ ...before, status: 'rejected', version: 2, candidates: [] })
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'CONFLICT'))
    await decide('This is them: Patient One')
    expect(await screen.findByText('Health ID can’t make one for them. Send them to the registration desk.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'They may already have a Health ID' })).toBeNull()
    expect(screen.queryByText(/registration isn’t finished/)).toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText(/^First name/))
  })

  // ---- NIN checks off, no NIN, and an ID that isn't here ----
  it('while NIN checks are off, a registration already started is still opened, decided and sent', async () => {
    api.registrationCapabilities.mockResolvedValue({ nin: { enabled: false, state: 'unavailable', available: false }, newPatientRegistrationRequiresNin: true })
    api.approveNewRegistration.mockResolvedValue(made)
    const onMade = await openTheirs()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    fireEvent.click(button('Back'))
    expect(await screen.findByText('You can still open a registration that was already started.')).toBeTruthy()
    expect(screen.queryByLabelText(/^NIN/)).toBeNull()
    expect(document.activeElement).toBe(button('Open a registration'))
    await openById(CASE, theirs)
    await decide('Create Health ID')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    type(/^Email/, 'ada@example.test')
    fireEvent.click(button('Send their Health ID'))
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, put this sale under their name' }))
    expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' })
  })

  const NO_ACCOUNT = 'A patient account can’t be set up from a registration made without a NIN, even after a NIN is added.'
  it('made without a NIN: asks for no email, sends nothing, and says why, on the slip too', async () => {
    // The decision's own answer doesn't say everything the case does.
    api.approveNewRegistration.mockResolvedValue(made)
    const onMade = await openTheirs({ ...theirs, identityEvidence: 'none', ninStatus: 'not_verified' })
    await decide('Create Health ID')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(screen.getByText(NO_ACCOUNT)).toBeTruthy()
    expect(screen.queryByLabelText(/^Email/)).toBeNull()
    expect(screen.queryByRole('button', { name: /send/i })).toBeNull()
    fireEvent.click(button('Use HID-ZDEMAA'))
    expect(await screen.findByText(NO_ACCOUNT)).toBeTruthy()
    const slip = document.querySelector('[data-receipt-print="health-id"]')?.textContent
    expect(slip).toContain('HID-ZDEMAA')
    expect(slip).not.toContain('sign in')
    fireEvent.click(button('Yes, put this sale under their name'))
    expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: null, sent: 'no-nin' })
    expect(api.enrollRegistration).not.toHaveBeenCalled()
  })

  it.each([['Create Health ID', 'No Health ID was created.'], ['This is them: Patient One', 'They were not linked.']])('without a NIN, and refused at “%s” because someone else matches now: shows them beside the first, and decides nothing', async (name, refusedText) => {
    const without = { identityEvidence: 'none', ninStatus: 'not_verified' }
    const onMade = await openTheirs({ ...theirs, ...without })
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    api.registrationCase.mockResolvedValue({ ...now(false, [SINCE, MATCH]), ...without })
    api.approveNewRegistration.mockRejectedValueOnce(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND')).mockResolvedValueOnce({ ...made, version: 3 })
    api.linkExistingRegistration.mockRejectedValueOnce(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND'))
    await decide(name)
    await says(`${refusedText} Another possible match has been found since, and must be checked first. Everyone found is listed here.`)
    expect(button('This is them: Patient Nine')).toBeTruthy()
    expect(button('This is them: Patient One')).toBeTruthy()
    expect(api.approveNewRegistration.mock.calls.length + api.linkExistingRegistration.mock.calls.length).toBe(1)
    expect(onMade).not.toHaveBeenCalled()
  })

  it('made without a NIN and decided before it is opened: says whose it is, from the registration list', async () => {
    const item = { ...made, identityEvidence: 'none', ninStatus: 'not_verified' }
    api.listRegistrationCases.mockResolvedValue(listed({ ...item, fullName: 'Ada Example', dateOfBirth: '1990-01-02' }))
    const onMade = await openTheirs(item)
    await screen.findByText('For Ada Example, born 2 Jan 1990')
    expect(screen.queryByLabelText(/^Name/)).toBeNull()
    fireEvent.click(button('Use HID-ZDEMAA'))
    expect(await screen.findByRole('heading', { name: 'Is this sale for Ada Example, born 2 Jan 1990?' })).toBeTruthy()
    expect(onMade).not.toHaveBeenCalled()
    expect(api.enrollRegistration).not.toHaveBeenCalled()
  })

  it('says that no registration here has the ID typed', async () => {
    renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" billId="bill-123" subject="Bola Example · Bill B-000123" subjectPerson={{ name: 'Bola Example' }} otcFallback={false} onMade={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open a registration' }))
    api.registrationCase.mockRejectedValue(refusal(404, 'REGISTRATION_CASE_NOT_FOUND'))
    type(/^Registration ID/, CASE)
    fireEvent.click(button('Open'))
    expect((await screen.findByText('Not opened')).closest('[data-intent]')?.textContent).toContain('No registration here has that Registration ID. Check it and try again.')
  })

  // ---- Whose it is, for one opened by its ID ----
  const NOT_NAMED = 'We couldn’t see whose registration this is, so nothing can be done with it here. Try again. If it still doesn’t open, ask the person who started it.'
  const registered = { fullName: 'Ada Example', dateOfBirth: '1990-01-02' }
  const NAMELESS = [
    ['under review, on an Identity before 0177', { ...before, identityEvidence: 'nin' }, 'They may already have a Health ID', 'Ada Example, born 2 Jan 1990'],
    ['waiting, with nobody found', { ...alone, identityEvidence: 'nin' }, 'They can have a new Health ID', 'For Ada Example, born 2 Jan 1990'],
    ['made new', { ...made, identityEvidence: 'nin' }, 'Their Health ID is HID-ZDEMAA', 'For Ada Example, born 2 Jan 1990'],
    ['linked', { ...made, status: 'linked_existing', identityEvidence: 'none' }, 'Their Health ID is HID-ZDEMAA', 'The registration was for Ada Example, born 2 Jan 1990.'],
    ['found on Health ID already', { ...made, status: 'resolved_existing_identity', identityEvidence: 'nin' }, 'Their Health ID is HID-ZDEMAA', 'For Ada Example, born 2 Jan 1990'],
  ] as const

  it.each(NAMELESS)('%s, and it doesn’t say whose it is: the registration list does, and no name is asked for', async (_how, item, title, whose) => {
    api.listRegistrationCases.mockResolvedValue(listed({ ...item, ...registered }))
    await openTheirs(item)
    await screen.findByRole('heading', { name: title })
    expect(screen.getByText(whose)).toBeTruthy()
    expect(screen.queryByLabelText(/^Name/)).toBeNull()
    // Only what this one can be among: its own stage and kind.
    expect(api.listRegistrationCases.mock.calls).toEqual([['facility-demo', { view: 'facility', status: item.status, evidence: item.identityEvidence, limit: 100 }]])
  })

  it.each(NAMELESS.flatMap(([how, item]) => ([
    ['the list can’t be read', () => api.listRegistrationCases.mockRejectedValue(refusal(503, 'UNAVAILABLE'))],
    ['the list is refused', () => api.listRegistrationCases.mockRejectedValue(refusal(403, 'REGISTRATION_CASE_LIST_DENIED'))],
    ['it isn’t in the list', () => api.listRegistrationCases.mockResolvedValue(listed({ ...item, ...registered, caseId: 'c0000000-0000-4000-8000-000000000077' }))],
    ['the list has no name for it', () => api.listRegistrationCases.mockResolvedValue(listed({ ...item, ...registered, fullName: ' ' }))],
  ] as const).map(([why, given]) => [`${how}, and ${why}`, item, given] as const)))('%s: it doesn’t open, so nothing can be linked, made or sent', async (_how, item, given) => {
    given()
    const onMade = await openTheirs(item)
    expect((await screen.findByText('Not opened')).closest('[data-intent]')?.textContent).toContain(NOT_NAMED)
    expect(screen.queryAllByRole('button').map(one => one.textContent)).toEqual(['Back', 'Open'])
    expect(document.body.textContent).not.toMatch(/HID-ZDEMAA|Patient One/)
    // Nothing of it was shown, so it is nobody here: the next person started goes on by themselves.
    fireEvent.click(button('Back'))
    api.registrationCase.mockResolvedValue(alone)
    for (const [label, value] of [[/^First name/, 'Bola'], [/^Last name/, 'Example'], [/^Date of birth/, `${Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Africa/Lagos' }).format()) - 34}-01-01`], [/^NIN/, '00000000000'], [/^Email/, 'bola@example.test'],
      [/^Phone/, '0803 123 4567'], [/^Address/, '3 Example Street'], [/^City or town/, 'Ikeja'], [/^State/, 'LA'], [/^Local government area/, 'Ikeja'], [/^Does the patient already/, 'no']] as const) type(label, value)
    fireEvent.click(screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }))
    fireEvent.click(button('Create Health ID'))
    await waitFor(() => expect(onMade).toHaveBeenCalledTimes(1))
  })

  it('the list is read a page at a time, and no further than the page it is on', async () => {
    const page = (n: number) => ({ ...listed({ ...alone, ...registered, fullName: `Other ${n}`, caseId: `c0000000-0000-4000-8000-00000000010${n}` }), nextCursor: `page-${n + 1}` })
    api.listRegistrationCases.mockResolvedValueOnce(page(1)).mockResolvedValueOnce(page(2)).mockResolvedValueOnce({ ...listed({ ...alone, ...registered }), nextCursor: 'page-4' })
    await openTheirs(alone)
    await screen.findByText('For Ada Example, born 2 Jan 1990')
    expect(api.listRegistrationCases.mock.calls.map(call => call[1].cursor)).toEqual([undefined, 'page-2', 'page-3'])
    expect(document.body.textContent).not.toContain('Other')
  })

  it('where the case itself says whose it is, or nothing is left to do on it, the list isn’t read', async () => {
    await openTheirs()
    await screen.findByText('Ada Example, born 2 Jan 1990')
    fireEvent.click(button('Back'))
    await openById(CASE, { ...before, status: 'rejected', candidates: [] })
    expect(await screen.findByText('Health ID can’t make one for them. Send them to the registration desk.')).toBeTruthy()
    expect(api.listRegistrationCases).not.toHaveBeenCalled()
  })

  // ---- Its Registration ID ----
  it.each([['new', mine], ['live', before]] as const)('one started here shows its Registration ID, on the matches and in its notice (%s answers), to copy as it is', async (_answers, review) => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText }, configurable: true } }))
    try {
      await toMatch(review)
      for (const [step, name] of [['matches', 'Copy the Registration ID of Ada Example, born 2 Jan 1990'], ['notice', 'Copy the Registration ID of Ada Example, born 2 Jan 1990']] as const) {
        if (step === 'notice') { fireEvent.click(button('Back')); await screen.findByText('Ada Example’s registration isn’t finished') }
        const copy = button(name)
        const line = copy.parentElement!.previousElementSibling as HTMLElement
        expect(line.textContent).toBe(CASE)
        // It can break after its hyphens, and nowhere else.
        expect([...line.querySelectorAll('.whitespace-nowrap')].map(part => part.textContent)).toEqual(['c0000000-', '0000-', '4000-', '8000-', '000000000001'])
        expect(line.querySelectorAll('wbr')).toHaveLength(4)
        await act(async () => { fireEvent.click(copy) })
        expect(copy.nextElementSibling?.getAttribute('role')).toBe('status')
        expect(copy.nextElementSibling?.textContent).toBe('Copied.')
        // Said for a moment only: what is on the clipboard can be another one by then.
        await waitFor(() => expect(copy.nextElementSibling?.textContent).toBe(''), { timeout: 6000 })
      }
      expect(writeText.mock.calls).toEqual([[CASE], [CASE]])
      writeText.mockRejectedValue(new Error('not allowed'))
      await act(async () => { fireEvent.click(button(/^Copy the Registration ID/)) })
      expect(screen.getByText('It couldn’t be copied. Write it down.')).toBeTruthy()
    } finally { vi.unstubAllGlobals() }
  })

  // ---- Why, past a possible match ----
  it.each([['started here', 'This is them: Patient One', mine], ['opened by its ID', 'This is them: Patient One', theirs], ['opened by its ID', 'Create Health ID', theirs]] as const)(
    '%s, “%s”: asks why first, in 8 to 500 characters, and records just that', async (from, name, item) => {
      api.approveNewRegistration.mockResolvedValue(made)
      api.linkExistingRegistration.mockResolvedValue({ ...made, status: 'linked_existing' })
      if (from === 'started here') await toMatch(item); else await openTheirs(item)
      await screen.findByRole('heading', { name: 'They may already have a Health ID' })
      const why = screen.getByLabelText(/^Why/)
      for (const text of ['', '1234567', `${' '.repeat(20)}1234567`]) {
        fireEvent.change(why, { target: { value: text } })
        fireEvent.click(button(name))
        expect(screen.getByText('Write why, in 8 to 500 characters.')).toBeTruthy()
        expect(why.getAttribute('aria-invalid')).toBe('true')
        await waitFor(() => expect(document.activeElement).toBe(why))
      }
      expect([api.approveNewRegistration, api.linkExistingRegistration].flatMap(call => call.mock.calls)).toEqual([])
      fireEvent.change(why, { target: { value: '  Their mother knew the date and the clinic.  ' } })
      expect(screen.queryByText('Write why, in 8 to 500 characters.')).toBeNull()
      fireEvent.click(button(name))
      const call = name === 'Create Health ID' ? api.approveNewRegistration : api.linkExistingRegistration
      await waitFor(() => expect(call).toHaveBeenCalledTimes(1))
      expect(call.mock.calls[0]?.[name === 'Create Health ID' ? 2 : 3]).toBe('Their mother knew the date and the clinic.')
    })

  it('why is written again once someone else is listed: the first was about other people', async () => {
    await openTheirs()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    api.registrationCase.mockResolvedValue(now(false, [SINCE, MATCH]))
    api.approveNewRegistration.mockRejectedValueOnce(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND'))
    await decide('Create Health ID')
    await screen.findByText('Patient Nine')
    expect((screen.getByLabelText(/^Why/) as HTMLTextAreaElement).value).toBe('')
    fireEvent.click(button('Create Health ID'))
    expect(screen.getByText('Write why, in 8 to 500 characters.')).toBeTruthy()
    expect(api.approveNewRegistration).toHaveBeenCalledTimes(1)
  })

  it('refused for another reason, why stays as written, and the same try is the same request', async () => {
    await toMatch()
    api.linkExistingRegistration.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'UNAVAILABLE' })).mockResolvedValueOnce({ ...made, status: 'linked_existing' })
    await decide('This is them: Patient One')
    // No answer that says: it may be done.
    await screen.findByText('We don’t know yet if this was done')
    expect((screen.getByLabelText(/^Why/) as HTMLTextAreaElement).value).toBe(WHY)
    fireEvent.click(button('This is them: Patient One'))
    await waitFor(() => expect(api.linkExistingRegistration).toHaveBeenCalledTimes(2))
    expect(api.linkExistingRegistration.mock.calls[1]).toEqual(api.linkExistingRegistration.mock.calls[0])
  })

  it('one opened by its ID with nobody found: what is recorded never says that they asked for it here', async () => {
    api.listRegistrationCases.mockResolvedValue(listed({ ...alone, ...registered }))
    await openTheirs(alone)
    await screen.findByText('For Ada Example, born 2 Jan 1990')
    type(/^Email/, 'ada@example.test')
    fireEvent.click(button('Send their Health ID'))
    await screen.findByRole('heading', { name: 'Is this sale for Ada Example, born 2 Jan 1990?' })
    expect([api.approveNewRegistration.mock.calls[0]?.[2], api.enrollRegistration.mock.calls[0]?.[3]]).toEqual([
      'At the pharmacy: opened by its Registration ID. It listed no possible match.', 'At the pharmacy: opened by its Registration ID, to send them their Health ID.'])
  })

  // ---- An email Identity doesn't take ----
  it.each([400, 422])('the email isn’t accepted (%s): says so, with Back to another, and never that they have an account', async status => {
    api.enrollRegistration.mockRejectedValueOnce(refusal(status, 'VALIDATION_FAILED'))
    const onMade = await sendFilledForm()
    expect((await screen.findByText('Health ID not sent')).closest('[data-intent]')?.textContent)
      .toContain('Nothing was sent now. This email wasn’t accepted. Press Back to check it, or to type another.')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    // The way on is another email: Back is the main button, with the focus, and Return never gives up on sending.
    expect(document.activeElement).toBe(button('Back'))
    expect(button('Back').className).not.toBe(button('Use HID-ZDEMAA without sending').className)
    fireEvent.click(button('Use HID-ZDEMAA without sending'))
    expect(onMade).toHaveBeenLastCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: null, sent: undefined })
    fireEvent.click(button('Back'))
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    type(/^Email/, 'ada.right@example.test')
    fireEvent.click(button('Send their Health ID'))
    await waitFor(() => expect(onMade).toHaveBeenLastCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada.right@example.test' }))
  })

  // ---- A colleague decided otherwise ----
  it('a colleague linked someone else than was chosen here: ask them first, and sending is not the main button', async () => {
    await toMatch({ ...mine, candidates: [MATCH, SINCE], candidateCount: 2 })
    api.registrationCase.mockResolvedValue({ ...made, status: 'linked_existing', patient: { patientId: SINCE.patientId, hid: 'HID-ZDEMNN' } })
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'CONFLICT'))
    await decide('This is them: Patient One')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMNN' })
    expect(screen.getByText('This is another person’s Health ID, not the one you chose. It is for Patient Nine, born 2 Jan 1990. You chose Patient One, born 3 Jan 1990. Ask the approver who decided it first, before you send it or use it.')).toBeTruthy()
    const send = button('Send their Health ID')
    expect(send.className).toBe(button('Use HID-ZDEMNN without sending').className)
    // Return in the email doesn't send it either: only that button does.
    expect((send as HTMLButtonElement).type).toBe('button')
    fireEvent.submit(send.closest('form')!)
    expect(api.enrollRegistration).not.toHaveBeenCalled()
    fireEvent.click(send)
    await waitFor(() => expect(api.enrollRegistration).toHaveBeenCalledTimes(1))
  })

  it('a colleague decided the same as was chosen here: sending is the main button, as before', async () => {
    await toMatch()
    api.registrationCase.mockResolvedValue({ ...made, status: 'linked_existing' })
    api.linkExistingRegistration.mockRejectedValue(refusal(409, 'CONFLICT'))
    await decide('This is them: Patient One')
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(document.body.textContent).not.toContain('Ask the approver')
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('submit')
    expect(button('Send their Health ID').className).not.toBe(button('Use HID-ZDEMAA without sending').className)
  })
})

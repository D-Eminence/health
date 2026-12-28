import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { NewHealthIdForm } from '../../../../ehr-blue/departments/pharmacy/newHealthId'

/*
 * A pharmacy's or laboratory's new Health ID sends the NIN check (`nin/resolve`), which needs the desk's contact for the
 * patient and whether they already have a Health ID (hid-system 0114, hid-system docs/INTERFACE_CONTRACT.md section 43.3), as the
 * Registration page does. Every person and number here is fictional.
 */

vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(['identity.registration.write', 'identity.registration.approve'])) }
})

const api = vi.hoisted(() => ({
  registrationCapabilities: vi.fn(), resolveNin: vi.fn(), registrationCase: vi.fn(), approveNewRegistration: vi.fn(),
  linkExistingRegistration: vi.fn(), enrollRegistration: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const PATIENT = 'a0000000-0000-4000-8000-000000000001'
const CASE = 'c0000000-0000-4000-8000-000000000001'

beforeEach(() => {
  vi.resetAllMocks()
  api.registrationCapabilities.mockResolvedValue({ nin: { enabled: true, state: 'test-only' }, newPatientRegistrationRequiresNin: true })
  api.resolveNin.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
  api.registrationCase.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
  api.approveNewRegistration.mockResolvedValue({ caseId: CASE, status: 'approved_new_identity', version: 2, candidateCount: 0,
    patient: { patientId: PATIENT, hid: 'HID-ZDEMAA' } })
  api.enrollRegistration.mockResolvedValue({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false })
})

const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

async function openForm(onMade = vi.fn()) {
  renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" place="pharmacy" otcFallback={false} onMade={onMade} />)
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
  await openForm()
  type(/^Phone/, '0803 123 4567')
  type(/^Address/, '3 Example Street')
  type(/^City or town/, 'Ikeja')
  type(/^State/, 'LA')
  type(/^Local government area/, 'Ikeja')
  type(/^Does the patient already have a Health ID/, 'no')
  fireEvent.click(screen.getByRole('button', { name: 'Create Health ID' }))
}

describe('NIN checks off at the facility (QA inventory, class A)', () => {
  it('says NIN checks are off at this facility while registration-capabilities answers them off', async () => {
    api.registrationCapabilities.mockResolvedValue({ nin: { enabled: false, state: 'unavailable', available: false },
      newPatientRegistrationRequiresNin: true })
    renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" place="pharmacy" otcFallback={false} onMade={vi.fn()} />)
    expect(await screen.findByText('NIN checks are off at this facility, so new Health IDs can’t be made here.')).toBeTruthy()
    expect(screen.queryByLabelText(/^NIN/)).toBeNull()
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
 * say that this is someone new. A pharmacy or a lab of its own has no Registration page: they open it here, by its
 * Registration ID. The case itself says who started it (`createdByMe`); an Identity before 0177 doesn't.
 */
describe('a possible match at the pharmacy or the lab', () => {
  const MATCH = { patientId: PATIENT, fullName: 'Patient One', dateOfBirth: '1990-01-03' }
  const before = { caseId: CASE, status: 'review_required', version: 1, candidateCount: 1, candidates: [MATCH] }
  const mine = { ...before, createdByMe: true, fullName: 'Ada Example', dateOfBirth: '1990-01-02' }
  const theirs = { ...mine, createdByMe: false }
  const made = { caseId: CASE, status: 'approved_new_identity', version: 2, candidateCount: 1, patient: { patientId: PATIENT, hid: 'HID-ZDEMAA' } }
  const button = (name: string | RegExp) => screen.getByRole('button', { name })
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

  it('says another approver must decide, where they open it, and offers no new Health ID', async () => {
    await toMatch()
    expect(note('Someone else? Another approver must decide').textContent).toContain('They choose “Open a registration” where you made this one, and type its Registration ID.')
    expect(note('Someone else? Another approver must decide').textContent).toContain(`Registration ID: ${CASE}`)
    expect(screen.getByText('Born 3 Jan 1990')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Someone new' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create Health ID' })).toBeNull()
  })

  it('on an Identity that doesn’t say who started it, keeps “Someone new” and none of the new words', async () => {
    api.approveNewRegistration.mockResolvedValue(made)
    const onMade = await toMatch(before)
    expect(screen.queryByText(/Another approver must decide|None of these is them/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()
    fireEvent.click(button('Someone new'))
    await waitFor(() => expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' }))
    expect(api.approveNewRegistration.mock.calls[0]?.[2]).toBe('Walk-in at the pharmacy: the customer asked for a Health ID and agreed to get one.')
  })

  it('still links the person who is listed', async () => {
    api.linkExistingRegistration.mockResolvedValue({ ...made, status: 'linked_existing' })
    const onMade = await toMatch()
    fireEvent.click(button('This is them: Patient One'))
    await waitFor(() => expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' }))
  })

  it('checks again: nobody has decided, then sends the Health ID the other approver made', async () => {
    const onMade = await toMatch()
    fireEvent.click(button('Check again'))
    expect(await screen.findByText('Nobody has decided yet.')).toBeTruthy()
    expect(onMade).not.toHaveBeenCalled()
    api.registrationCase.mockResolvedValue(made)
    fireEvent.click(button('Check again'))
    await waitFor(() => expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' }))
    expect(api.enrollRegistration.mock.calls[0]?.[1]).toEqual(made)
    expect(api.approveNewRegistration).not.toHaveBeenCalled()
  })

  it('Back keeps a way to the registration left waiting, with an email put right since', async () => {
    const onMade = await toMatch()
    fireEvent.click(button('Back'))
    expect(await screen.findByText('Ada Example’s registration isn’t finished')).toBeTruthy()
    type(/^Email/, 'ada.new@example.test')
    api.registrationCase.mockResolvedValue(made)
    fireEvent.click(button('Go back to it'))
    await waitFor(() => expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada.new@example.test' }))
    // Its NIN was never sent a second time.
    expect(api.resolveNin).toHaveBeenCalledTimes(1)
  })

  it('says that the person’s registration was started already where Identity says so', async () => {
    api.resolveNin.mockRejectedValue(new HidApiError(409, 'Identity’s own text', { code: 'NIN_REGISTRATION_IN_PROGRESS' }))
    await sendFilledForm()
    expect(await screen.findByText('This person’s registration has already been started and isn’t finished. Open it with its Registration ID.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Identity’s own text')
  })

  async function openTheirs(item: object = theirs, onMade = vi.fn()) {
    api.registrationCase.mockResolvedValue(item)
    renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" place="lab" otcFallback={false} onMade={onMade} />)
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
    fireEvent.click(button('Create Health ID'))
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(api.approveNewRegistration).toHaveBeenCalledWith('facility-demo', theirs, 'At the lab: checked the possible matches, and none is this person.', expect.any(String))
    // Where to send it isn't known here: asked, never guessed.
    fireEvent.click(button('Send their Health ID'))
    expect(screen.getByText('Type an email like ada@example.com.')).toBeTruthy()
    expect(api.enrollRegistration).not.toHaveBeenCalled()
    type(/^Email/, 'ada@example.test')
    fireEvent.click(button('Send their Health ID'))
    await waitFor(() => expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' }))
    expect(api.approveNewRegistration).toHaveBeenCalledTimes(1)
  })

  it('the other approver may link the person listed instead, and leave the sending to whoever started it', async () => {
    api.linkExistingRegistration.mockResolvedValue({ ...made, status: 'linked_existing' })
    const onMade = await openTheirs()
    fireEvent.click(await screen.findByRole('button', { name: 'This is them: Patient One' }))
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(api.linkExistingRegistration.mock.calls[0]?.[3]).toBe('At the lab: checked the possible matches, and this is the same person.')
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
    renderDept(<NewHealthIdForm idBase="walk-in" facilityId="facility-demo" place="lab" otcFallback={false} onMade={vi.fn()} />)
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
    fireEvent.click(button('Create Health ID'))
    await says('No Health ID was created. Another possible match has been found since, and must be checked first. Everyone found is listed here.')
    expect(screen.getByText('Patient Nine')).toBeTruthy()
    expect(screen.getByText('Patient One')).toBeTruthy()
    // Focus is on the list's heading, not on the button that decides.
    expect(document.activeElement?.textContent).toBe('They may already have a Health ID')
    fireEvent.click(button('Create Health ID'))
    await screen.findByRole('heading', { name: 'Their Health ID is HID-ZDEMAA' })
    expect(api.approveNewRegistration.mock.calls.map(call => call[1].version)).toEqual([1, 2])
    expect(api.approveNewRegistration.mock.calls[1]?.[3]).not.toBe(api.approveNewRegistration.mock.calls[0]?.[3])
  })

  it('opened by another approver, and the link refused because it changed: shows the new match', async () => {
    await openTheirs()
    await screen.findByRole('heading', { name: 'They may already have a Health ID' })
    api.registrationCase.mockResolvedValue(now(false, [SINCE, MATCH]))
    api.linkExistingRegistration.mockRejectedValue(refusal(412, 'VERSION_CONFLICT'))
    fireEvent.click(button('This is them: Patient One'))
    await says('They were not linked. Another possible match has been found since, and must be checked first.')
    expect(button('This is them: Patient Nine')).toBeTruthy()
  })

  it('opened with nobody found, and refused as their Health ID is sent: shows who was found, and keeps the name and email typed', async () => {
    const onMade = await openTheirs(alone)
    await screen.findByRole('heading', { name: 'They can have a new Health ID' })
    type(/^Name/, 'Ada Example')
    type(/^Email/, 'ada@example.test')
    api.registrationCase.mockResolvedValue(now(false))
    api.approveNewRegistration.mockRejectedValueOnce(refusal(409, 'REGISTRATION_NEW_MATCH_FOUND')).mockResolvedValueOnce({ ...made, version: 3 })
    fireEvent.click(button('Send their Health ID'))
    await says('No Health ID was created. A possible match has been found since, and must be checked first.')
    expect(screen.getByText('Patient Nine')).toBeTruthy()
    fireEvent.click(button('Create Health ID'))
    await waitFor(() => expect(onMade).toHaveBeenCalledWith({ hid: 'HID-ZDEMAA', name: 'Ada Example', email: 'ada@example.test' }))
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

  it('on an Identity before 0177, which refuses “Someone new”, says what it said, with the same matches', async () => {
    api.approveNewRegistration.mockRejectedValue(refusal(409, 'CONFLICT'))
    const onMade = await toMatch(before)
    fireEvent.click(button('Someone new'))
    await says('This was changed somewhere else. Refresh the page and try again.')
    expect(button('Someone new')).toBeTruthy()
    expect(document.body.textContent).not.toContain('has been found since')
    expect(onMade).not.toHaveBeenCalled()
  })
})

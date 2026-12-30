import { HidApiError } from '@hid/http'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Registration } from './Registration'
import { MemoryRouter } from 'react-router-dom'

/** The desk's contact for the patient and whether they have a Health ID (hid-system 0114): fictional. */
function fillDesk() {
  fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: '0803 123 4567' } })
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: '3 Example Street' } })
  fireEvent.change(screen.getByLabelText(/^City or town/), { target: { value: 'Ikeja' } })
  fireEvent.change(screen.getByLabelText(/^State/), { target: { value: 'LA' } })
  fireEvent.change(screen.getByLabelText(/^Local government area/), { target: { value: 'Ikeja' } })
  fireEvent.change(screen.getByLabelText(/^Does the patient already have a Health ID/), { target: { value: 'no' } })
}


const api = vi.hoisted(() => ({
  registrationCapabilities: vi.fn(),
  registrationCase: vi.fn(),
  resolveNin: vi.fn(),
  linkExistingRegistration: vi.fn(),
  approveNewRegistration: vi.fn(),
  enrollRegistration: vi.fn(),
}))

vi.mock('../App', () => ({
  useStaff: () => ({ state: { status: 'ready', session: { actor: { facility: {
    id: 'facility-1', permissions: ['identity.registration.write', 'identity.registration.approve'],
  } } } } }),
}))
vi.mock('../api', () => ({ staffApi: api }))

const caseId = 'c0000000-0000-4000-8000-000000000001'
const patientId = 'a0000000-0000-4000-8000-000000000001'

beforeEach(() => {
  vi.clearAllMocks()
  api.registrationCapabilities.mockResolvedValue({
    nin: { enabled: false, state: 'deferred' }, newPatientRegistrationRequiresNin: true,
  })
})

describe('provider registration', () => {
  it('keeps NIN entry disabled when the backend reports deferred verification', async () => {
    render(<MemoryRouter><Registration /></MemoryRouter>)
    expect(await screen.findByText('NIN checks are off at this facility')).toBeTruthy()
    expect(screen.getByText(/New registrations can’t start until they’re back on/)).toBeTruthy()
    expect(screen.queryByLabelText(/NIN \(11 digits\)/)).toBeNull()
    expect(api.resolveNin).not.toHaveBeenCalled()
  })

  it('links only a server supplied review candidate with the case version', async () => {
    api.registrationCase.mockResolvedValue({
      caseId, status: 'review_required', version: 3, candidateCount: 1,
      candidates: [{ patientId, fullName: 'Amina Example', dateOfBirth: '1990-01-02' }],
    })
    api.linkExistingRegistration.mockResolvedValue({
      caseId, status: 'linked_existing', version: 4, candidateCount: 1,
      patient: { patientId, hid: 'HID-ABCDEFG' },
    })
    render(<MemoryRouter><Registration /></MemoryRouter>)
    await screen.findByText('NIN checks are off at this facility')
    // Continuing a registration from its ID is a small disclosure under the heading.
    fireEvent.click(screen.getByText('Continue a registration'))
    fireEvent.change(screen.getByRole('textbox', { name: /^Registration ID/ }), { target: { value: caseId } })
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    const candidate = await screen.findByRole('combobox', { name: /^Which person is it\?/ })
    expect(within(candidate).getAllByRole('option')).toHaveLength(2)
    fireEvent.change(candidate, { target: { value: patientId } })
    fireEvent.change(screen.getByRole('textbox', { name: /^Why \(for the record\)/ }), { target: { value: 'Identity match reviewed with patient' } })
    fireEvent.click(screen.getByRole('button', { name: 'Link to this person' }))
    await waitFor(() => expect(api.linkExistingRegistration).toHaveBeenCalledWith(
      'facility-1', expect.objectContaining({ caseId, status: 'review_required', version: 3 }),
      patientId, 'Identity match reviewed with patient', expect.any(String),
    ))
    expect(await screen.findByText('Linked to the existing patient.')).toBeTruthy()
    expect(api.approveNewRegistration).not.toHaveBeenCalled()
  })

  it.each([
    ['PATIENT_ALREADY_HAS_NIN', 2, 'They were not linked. This patient’s record already has a different NIN, so this is probably someone else. Check the other matches.'],
    ['PATIENT_NOT_A_REVIEW_CANDIDATE', 1, 'They were not linked. This record is no longer active.'],
  ])('a link refused with %s, of %i listed: says why, and only what can be done here', async (code, listed, words) => {
    // This page offers no new Health ID past a match, whoever started it.
    api.registrationCase.mockResolvedValue({ caseId, status: 'review_required', version: 3, candidateCount: listed, createdByMe: false,
      candidates: [{ patientId, fullName: 'Amina Example', dateOfBirth: '1990-01-02' },
        { patientId: 'a0000000-0000-4000-8000-000000000002', fullName: 'Amina Sample', dateOfBirth: '1990-01-03' }].slice(0, listed) })
    api.linkExistingRegistration.mockRejectedValue(new HidApiError(409, 'Identity’s own text', { code }))
    render(<MemoryRouter><Registration /></MemoryRouter>)
    fireEvent.click(await screen.findByText('Continue a registration'))
    fireEvent.change(screen.getByRole('textbox', { name: /^Registration ID/ }), { target: { value: caseId } })
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.change(await screen.findByRole('combobox', { name: /^Which person is it\?/ }), { target: { value: patientId } })
    fireEvent.change(screen.getByRole('textbox', { name: /^Why \(for the record\)/ }), { target: { value: 'Identity match reviewed with patient' } })
    fireEvent.click(screen.getByRole('button', { name: 'Link to this person' }))
    expect(await screen.findByText(words)).toBeTruthy()
  })

  it('reuses the resolve key on retry and clears the NIN after a successful response', async () => {
    api.registrationCapabilities.mockResolvedValue({
      nin: { enabled: true, state: 'test-only' }, newPatientRegistrationRequiresNin: true,
    })
    api.resolveNin.mockRejectedValueOnce(new Error('request failed'))
      .mockResolvedValueOnce({ caseId, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
    api.registrationCase.mockResolvedValue({ caseId, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
    render(<MemoryRouter><Registration /></MemoryRouter>)
    const nin = await screen.findByLabelText(/NIN \(11 digits\)/) as HTMLInputElement
    fireEvent.change(nin, { target: { value: '12345678901' } })
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: 'Amina' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'Example' } })
    fireEvent.change(screen.getByLabelText(/Date of birth/), { target: { value: '1990-01-02' } })
    fillDesk()
    fireEvent.click(screen.getByRole('button', { name: 'Check NIN' }))
    await waitFor(() => expect(api.resolveNin).toHaveBeenCalledTimes(1))
    await screen.findByText('We couldn’t check that NIN. Try again.')
    fireEvent.click(screen.getByRole('button', { name: 'Check NIN' }))
    await waitFor(() => expect(api.resolveNin).toHaveBeenCalledTimes(2))
    const [firstCall, secondCall] = api.resolveNin.mock.calls
    expect(firstCall?.[1]).toMatchObject({ phone: '+2348031234567', addressLine: '3 Example Street', city: 'Ikeja', stateCode: 'LA',
      lga: 'Ikeja', hasExistingHealthId: false, existingHealthId: null })
    expect(firstCall?.[2]).toBeTruthy()
    expect(firstCall?.[2]).toBe(secondCall?.[2])
    await screen.findByText('NIN checked. See the result below.')
    expect(nin.value).toBe('')
  })

  it('says NIN checks are off at this facility when Identity refuses the NIN check for that, and a wait when its NIN service is not answering', async () => {
    api.registrationCapabilities.mockResolvedValue({
      nin: { enabled: true, state: 'test-only' }, newPatientRegistrationRequiresNin: true,
    })
    api.resolveNin
      .mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'NIN_PROVIDER_UNAVAILABLE', detail: 'NIN verification is not configured' }))
      .mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'NIN_PROVIDER_UNAVAILABLE',
        detail: 'The NIN service is not answering right now. Please try again in a minute.' }))
    render(<MemoryRouter><Registration /></MemoryRouter>)
    fireEvent.change(await screen.findByLabelText(/NIN \(11 digits\)/), { target: { value: '12345678901' } })
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: 'Amina' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'Example' } })
    fireEvent.change(screen.getByLabelText(/Date of birth/), { target: { value: '1990-01-02' } })
    fillDesk()
    fireEvent.click(screen.getByRole('button', { name: 'Check NIN' }))
    expect(await screen.findByText('NIN checks are off at this facility.')).toBeTruthy()
    expect(screen.queryByText(/Health ID isn’t available/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Check NIN' }))
    expect(await screen.findByText('NIN checks are not available right now. Try again in a minute.')).toBeTruthy()
    expect(screen.queryByText('NIN checks are off at this facility.')).toBeNull()
  })
})

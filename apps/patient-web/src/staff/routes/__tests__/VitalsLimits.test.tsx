import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Clinical } from '../Clinical'

/**
 * EHR's VitalMeasurementsDto (hid-system ehr/shared/clinical.dto.ts) accepts
 * whole numbers for pulse, respirations and blood pressure, at most one decimal
 * for temperature, and a range for each. The form refuses anything else at its
 * box, which keeps what was typed, instead of a generic 400 from the server.
 */
const api = vi.hoisted(() => ({ lookupPatient: vi.fn(), consentStatus: vi.fn(), encounters: vi.fn(), records: vi.fn(), createRecord: vi.fn() }))
const staff = vi.hoisted(() => ({ activePatient: null as unknown }))

vi.mock('../../api', () => ({
  isAllowedPatientLookup: (lookup: { authorization: { decision: string }; patient?: unknown }) =>
    lookup.authorization.decision === 'allow' && !!lookup.patient,
  staffApi: api,
}))
vi.mock('../../App', () => ({
  useStaff: () => ({
    state: { status: 'ready', session: { actor: { displayName: 'Ada Clinician', facility: {
      id: 'facility-1', membershipId: 'member-1', name: 'General Hospital', roles: ['doctor'],
      permissions: ['ehr.encounter.read', 'ehr.vital.read', 'ehr.vital.write'],
    } } } },
    activePatient: staff.activePatient,
    setActivePatient: vi.fn(),
  }),
}))

const PATIENT = 'a0000000-0000-4000-8000-000000000001'
const lookup = { patient: { patientId: PATIENT, hid: 'HID-ABCDEF', fullName: 'Ada Patient', version: 1 },
  authorization: { decision: 'allow', consentGrantId: null, expiresAt: '2026-10-11T09:00:00.000Z', breakGlass: false } }

beforeEach(() => {
  vi.clearAllMocks()
  staff.activePatient = { hid: 'HID-ABCDEF', purpose: 'direct-care', lookup }
  api.lookupPatient.mockResolvedValue(lookup)
  api.consentStatus.mockResolvedValue({ patientId: PATIENT, facilityId: 'facility-1', purpose: 'direct-care', readAllowed: true, writeAllowed: true })
  api.encounters.mockResolvedValue({ items: [{ id: 'e0000000-0000-4000-8000-000000000001', patientId: PATIENT, facilityId: 'facility-1',
    encounterType: 'outpatient', status: 'in_progress', startedAt: '2026-10-10T08:00:00.000Z', chiefComplaint: null, rowVersion: 1 }], nextCursor: null })
  api.records.mockResolvedValue({ items: [], nextCursor: null })
  api.createRecord.mockResolvedValue({ id: 'v0000000-0000-4000-8000-000000000001' })
})

/** Whether the form sends this one measurement, or refuses it at its box and keeps it. */
async function sends(label: string, value: string): Promise<boolean> {
  const input = screen.getByLabelText(label) as HTMLInputElement
  const other = PAIR[label] ? screen.getByLabelText(PAIR[label]) as HTMLInputElement : null
  api.createRecord.mockClear()
  fireEvent.change(input, { target: { value } })
  if (other) fireEvent.change(other, { target: { value: '100' } })
  const save = screen.getByRole('button', { name: /^Save/ })
  fireEvent.click(save)
  await waitFor(() => { expect(api.createRecord.mock.calls.length > 0 || input.getAttribute('aria-invalid') === 'true').toBe(true); expect((save as HTMLButtonElement).disabled).toBe(false) })
  const sent = api.createRecord.mock.calls.length > 0
  if (!sent) expect(input.value).toBe(value)
  if (other) fireEvent.change(other, { target: { value: '' } })
  fireEvent.change(input, { target: { value: '' } })
  return sent
}
// EHR takes one blood pressure reading only with the other.
const PAIR: Readonly<Record<string, string>> = { 'Systolic BP (mmHg)': 'Diastolic BP (mmHg)', 'Diastolic BP (mmHg)': 'Systolic BP (mmHg)' }

// One row per VitalMeasurementsDto field: values EHR accepts, then values it refuses
// (outside the range, or one decimal place too many).
const LIMITS: ReadonlyArray<readonly [label: string, accepted: readonly string[], refused: readonly string[]]> = [
  ['Systolic BP (mmHg)', ['30', '120', '350'], ['29', '351', '120.5']],
  ['Diastolic BP (mmHg)', ['10', '80', '250'], ['9', '251', '80.5']],
  ['Pulse (bpm)', ['10', '72', '350'], ['9', '351', '72.5']],
  ['Temperature (°C)', ['20', '36.6', '50'], ['19.9', '50.1', '36.65']],
  ['Respirations / min', ['1', '16', '100'], ['0', '101', '16.5']],
  ['SpO₂ (%)', ['0', '97.25', '100'], ['-0.01', '100.01', '97.255']],
  ['Weight (kg)', ['0.2', '70.125', '700'], ['0.199', '700.001', '70.1255']],
  ['Height (cm)', ['20', '172.55', '300'], ['19.99', '300.01', '172.555']],
]

describe('the vitals form', () => {
  it('accepts only what EHR accepts for each measurement', async () => {
    render(<MemoryRouter><Clinical /></MemoryRouter>)
    await screen.findByLabelText('Pulse (bpm)')

    for (const [label, accepted, refused] of LIMITS) {
      for (const value of accepted) expect(await sends(label, value), `${label} ${value}`).toBe(true)
      for (const value of refused) expect(await sends(label, value), `${label} ${value}`).toBe(false)
    }
  })
})

import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EmergencyWorkspace } from '../../../ehr-blue/clinical/emergency/EmergencyWorkspace'
import { emergencyAllergies } from '../../../ehr-blue/clinical/emergency/emergencyAllergies'
import { EMERGENCY_REDIRECTED } from '../../../ehr-blue/clinical/parts/chart'
import { formatWhen } from '../../../ehr-blue/clinical/parts/format'
import { SEVERITY_TONES } from '../../../ehr-blue/clinical/patients/AllergiesCard'
import { OLD_VITALS_NOTE, OLD_VITALS_NOTE_LATE } from '../../../ehr-blue/clinical/nursing/observations'
import { TONE_OUTLINE } from '../../../kasuwa/ui'
import { SAID_REFUSED, SAID_UNAVAILABLE } from '../../said'
import { FACILITY_ID, PATIENT_HID, PATIENT_ID, PATIENT_NAME, activePatient, allowedLookup, renderPage } from './harness'

/**
 * emergency/summary: today's read-only emergency summary (staff/routes/Clinical.tsx EmergencySummary) in the redesign's
 * cards and plain words. The cases follow today's EmergencySummary tests, plus the states the page draws around it.
 */

const api = vi.hoisted(() => ({
  lookupPatient: vi.fn(), consentStatus: vi.fn(), breakGlass: vi.fn(), closeGrant: vi.fn(), emergencyRecords: vi.fn(),
  labReleasedResultsForOrder: vi.fn(), documentDownload: vi.fn(), allergies: vi.fn(), reportedHealthProfile: vi.fn(), allergyCheck: vi.fn(),
}))
const staff = vi.hoisted(() => ({ permissions: [] as string[], activePatient: null as unknown, setActivePatient: vi.fn((_value: unknown) => true) }))

vi.mock('../../../staff/api', async () => ({ staffApi: api, isAllowedPatientLookup: (await import('./harness')).isAllowedPatientLookup }))
vi.mock('../../../staff/App', async () => {
  const harness = await import('./harness')
  return { useStaff: () => harness.staffValue(staff as never) }
})
vi.mock('../../../staff/session', () => ({ staffSessionGeneration: () => 1, untilStaffSessionReady: async () => {} }))
vi.mock('../../../ehr-blue/clinical/sample/SampleWorkspace', () => ({
  SampleList: () => null, SampleCreate: () => null, SampleDetail: () => null,
}))

const ENCOUNTER = 'e0000000-0000-4000-8000-000000000001'
const EVERY_READ = ['identity.patient.read', 'identity.consent.write', 'identity.break-glass.write', 'ehr.encounter.read', 'ehr.note.read',
  'ehr.vital.read', 'ehr.diagnosis.read', 'ehr.prescription.read', 'ehr.lab-request.read', 'ehr.document.read']
const where = { encounterId: ENCOUNTER, facilityId: FACILITY_ID }
const encounter = (n: number) => ({ id: `encounter-${n}`, facilityId: FACILITY_ID, encounterType: 'emergency', status: 'completed',
  startedAt: '2026-10-01T08:00:00.000Z', endedAt: '2026-10-01T09:00:00.000Z' })
const note = (n: number) => ({ id: `note-${n}`, ...where, noteType: 'Triage', title: `Triage note ${n}`, status: 'signed', revisionNo: 1,
  content: 'Alert and oriented.\nNo distress.', signedAt: '2026-10-01T08:30:00.000Z' })
const diagnosis = (id: string, display: string, clinicalStatus: string, verificationStatus: string) => ({ id, ...where,
  codeSystem: 'ICD-10', code: 'X00', display, clinicalStatus, verificationStatus, onsetAt: null, abatementAt: null, notes: null })
const prescription = (id: string, medicationDisplay: string, status: string) => ({ id, ...where, medicationCodeSystem: null,
  medicationCode: null, medicationDisplay, doseQuantity: '500', doseUnit: 'mg', routeCode: 'oral', frequency: 'Twice daily',
  instructions: 'Take with food', startsOn: null, endsOn: null, status })
const labRequest = (id: string, testDisplay: string, status: string) => ({ id, ...where, testCodeSystem: 'LOINC', testCode: '718-7',
  testDisplay, priority: 'urgent', status, specimenTypeCode: null, clinicalInformation: null, externalOrderReference: null,
  createdAt: '2026-10-01T08:10:00.000Z' })
const documentRow = (id: string, fileName: string) => ({ id, ...where, fileName, mediaType: 'application/pdf', sizeBytes: '20480',
  classification: 'phi', status: 'uploaded', createdAt: '2026-10-01T08:20:00.000Z' })
// A vital as EHR's summary returns it: the values first recorded, whatever was corrected since.
const vital = { id: 'vital-1', ...where, recordedAt: '2026-10-01T08:05:00.000Z', heightCm: null, weightKg: null, temperatureC: '39.4',
  pulseBpm: 131, respiratoryRate: 24, systolicMmhg: 88, diastolicMmhg: 52, oxygenSaturationPercent: '91.00', source: 'manual' }

function summary(overrides: Record<string, unknown> = {}) {
  return {
    encounters: [encounter(1)], notes: [note(1)], vitals: [vital],
    diagnoses: [
      diagnosis('diagnosis-1', 'Recorded against the wrong patient', 'active', 'entered_in_error'),
      diagnosis('diagnosis-2', 'Old fracture', 'resolved', 'confirmed'),
      diagnosis('diagnosis-3', 'Severe malaria', 'active', 'confirmed'),
    ],
    prescriptions: [
      prescription('prescription-1', 'Paracetamol', 'cancelled'),
      prescription('prescription-2', 'Wrong drug', 'entered_in_error'),
      prescription('prescription-3', 'Artesunate', 'active'),
    ],
    labRequests: [labRequest('lab-1', 'Blood film', 'cancelled'), labRequest('lab-2', 'Haemoglobin', 'active'), labRequest('lab-3', 'Malaria smear', 'draft')],
    documents: [documentRow('document-1', 'referral-letter.pdf')],
    limit: 100,
    ...overrides,
  }
}

const SECTIONS = ['encounters', 'notes', 'vitals', 'diagnoses', 'prescriptions', 'labRequests', 'documents'] as const
const LIMITS: Record<string, number> = { encounters: 50, notes: 50, vitals: 100, diagnoses: 100, prescriptions: 100, labRequests: 100, documents: 100 }
const cleanDocument = (id: string, fileName: string) => ({ ...documentRow(id, fileName), status: 'available', scanStatus: 'clean' })

function releasedSummary(withheld: readonly string[] = [], truncated: Record<string, boolean> = {}, overrides: Record<string, unknown> = {}) {
  const shown = SECTIONS.filter(name => !withheld.includes(name))
  return summary({
    documents: [cleanDocument('document-1', 'referral-letter.pdf')],
    ...Object.fromEntries(withheld.map(name => [name, []])),
    released: shown, withheld: [...withheld],
    limits: Object.fromEntries(shown.map(name => [name, LIMITS[name]])),
    truncated: Object.fromEntries(shown.map(name => [name, truncated[name] ?? false])),
    limit: 50,
    ...overrides,
  })
}

const emergencyPatient = () => ({ ...activePatient('emergency'), lookup: { ...allowedLookup, authorization: { ...allowedLookup.authorization, breakGlass: true } } })

beforeEach(() => {
  vi.clearAllMocks()
  staff.permissions = [...EVERY_READ]
  staff.activePatient = emergencyPatient()
  staff.setActivePatient.mockImplementation(value => { staff.activePatient = value; return true })
  api.lookupPatient.mockResolvedValue(emergencyPatient().lookup)
  api.emergencyRecords.mockResolvedValue(summary())
  api.consentStatus.mockResolvedValue({ writeAllowed: true })
})

afterEach(() => { vi.unstubAllEnvs() })

function open(rest = '/summary') {
  return renderPage(<EmergencyWorkspace />, 'emergency', rest)
}

async function renderSummary() {
  open()
  await screen.findByRole('heading', { level: 2, name: 'Finished visits' })
}

const banner = () => screen.queryByRole('region', { name: `Patient: ${PATIENT_NAME}` })
const LEDE = 'View only. This facility’s finished visits, signed notes, diagnoses, prescriptions, lab tests and documents that your role may see. Every opening is recorded.'
const VITALS_NOTICE = 'Vital signs aren’t shown here: a recorded value may have been corrected since.'
const ASK = 'Ask the patient, or the person with them, about allergies before giving any medicine.'
const NOT_SHOWN = `Allergies can’t be shown here. ${ASK}`
const NONE_RECORDED = 'No allergies recorded by clinicians.'
const NOTHING_ENTERED = 'The patient has not entered any allergies in their Health ID portal.'
const PATIENT_SOURCE = 'Entered by the patient in their Health ID portal, not checked by a clinician.'

// The emergency read's allergies at hid-system#218 7fbb04aa, in its order: severe, not known, moderate, mild, newest
// first within each. Neither by name nor by date, so a sort on the page would show.
const recordedAllergy = (n: number, substance: string, severity: string, reaction: string | null, recordedHere: boolean, recordedOn: string) =>
  ({ source: 'recorded', id: `b0000000-0000-4000-8000-00000000000${n}`, substance, reaction, severity, recordedHere, recordedOn })
const PENICILLIN = recordedAllergy(1, 'Penicillin', 'severe', 'Anaphylaxis', false, '2026-03-03T10:15:00.000Z')
const LATEX = recordedAllergy(2, 'Latex', 'unknown', null, true, '2026-11-01T08:00:00.000Z')
const ASPIRIN = recordedAllergy(3, 'Aspirin', 'moderate', 'Wheeze', true, '2026-06-01T09:00:00.000Z')
const CODEINE = recordedAllergy(4, 'Codeine', 'mild', 'Itch', false, '2026-07-01T09:00:00.000Z')
const PATIENT_WORDS = 'Sulfa drugs\nPeanuts (swelling)'
const UPDATED_AT = '2026-10-02T12:00:00.000Z'
function allergies(recorded: unknown[] = [PENICILLIN, LATEX, ASPIRIN, CODEINE], text: string | null = PATIENT_WORDS, updatedAt: string | null = UPDATED_AT) {
  return { recorded, patientReported: { source: 'patient_reported', allergies: text, updatedAt } }
}

function section(name: string) {
  return screen.getByRole('heading', { level: 2, name }).closest<HTMLElement>('section')!
}

function entry(sectionName: string, text: string) {
  return within(section(sectionName)).getByText(text).closest<HTMLElement>('li')!
}

/** The names of a section's entries, in the order shown. */
function entries(name: string) {
  return Array.from(section(name).querySelectorAll(':scope > ul > li'))
    .map(item => item.firstElementChild?.firstChild?.textContent)
}

/** What an entry's closed "More details" line holds, without its summary; undefined when it has none. */
function moreDetails(item: HTMLElement) {
  const details = item.querySelector('details')
  if (!details) return undefined
  expect(details.open).toBe(false)
  expect(details.querySelector('summary')?.textContent).toMatch(/^More details/)
  return details.querySelector(':scope > div')?.textContent
}

describe('the emergency summary page', () => {
  it('re-checks access under the emergency purpose, then reads the emergency records', async () => {
    await renderSummary()
    expect(api.lookupPatient).toHaveBeenCalledWith(FACILITY_ID, PATIENT_HID, 'emergency')
    expect(api.emergencyRecords).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID)
    expect(api.lookupPatient.mock.invocationCallOrder[0]!).toBeLessThan(api.emergencyRecords.mock.invocationCallOrder[0]!)
    expect(api.consentStatus).not.toHaveBeenCalled()
  })

  it('has the page heading, the patient banner with its emergency access, and today’s words', async () => {
    await renderSummary()
    expect(screen.getByRole('heading', { level: 1, name: 'Emergency summary' })).toBeTruthy()
    const patient = banner()!
    expect(within(patient).getByText(PATIENT_NAME)).toBeTruthy()
    expect(patient.textContent).toContain(PATIENT_HID)
    expect(within(patient).getByText('Emergency access')).toBeTruthy()
    const lede = screen.getByText(/^View only\./)
    expect(lede.textContent).toMatch(new RegExp(`^${LEDE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} Access ends at \\d\\d:\\d\\d\\.$`))
  })

  it('shows loading while it reads', async () => {
    let answer: (value: unknown) => void = () => {}
    api.emergencyRecords.mockReturnValue(new Promise(resolve => { answer = resolve }))
    open()
    expect(await screen.findByRole('status', { name: 'Loading emergency summary' })).toBeTruthy()
    await act(async () => { answer(summary()) })
    expect(screen.queryByRole('status', { name: 'Loading emergency summary' })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Finished visits' })).toBeTruthy()
  })

  it('shows a failed read in an alert, with its words and a way to try again, and keeps the patient open', async () => {
    api.emergencyRecords.mockRejectedValue(new HidApiError(503, 'EHR is unavailable', { code: 'SERVICE_UNAVAILABLE' }))
    open()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Couldn’t load the emergency summary')
    expect(alert.textContent).toContain(SAID_UNAVAILABLE)
    expect(alert.textContent).not.toContain('EHR is unavailable')
    expect(staff.setActivePatient).not.toHaveBeenCalled()
    expect(banner()).toBeTruthy()
    api.emergencyRecords.mockResolvedValue(summary())
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: 'Try again' })) })
    expect(await screen.findByRole('heading', { level: 2, name: 'Finished visits' })).toBeTruthy()
    expect(api.emergencyRecords).toHaveBeenCalledTimes(2)
    expect(api.lookupPatient).toHaveBeenCalledTimes(2)
  })

  it('falls back to a plain sentence for a failure without words', async () => {
    api.emergencyRecords.mockRejectedValue('offline')
    open()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Couldn’t load the emergency summary')
    expect(alert.textContent).toContain('Please try again.')
  })

  it('shows a refused summary read in plain words', async () => {
    api.emergencyRecords.mockRejectedValue(new HidApiError(403, 'Emergency access is not permitted', { code: 'FORBIDDEN' }))
    open()
    expect((await screen.findByRole('alert')).textContent).toContain(SAID_REFUSED)
    expect(document.body.textContent).not.toMatch(/Emergency access is not permitted|FORBIDDEN/)
  })

  it.each([403, 404])('ends access when the re-check is refused with %s, and says so', async status => {
    api.lookupPatient.mockRejectedValue(new HidApiError(status, 'Patient access is not authorized'))
    open()
    const ended = await screen.findByRole('alert')
    expect(within(ended).getByText('Access to this patient ended')).toBeTruthy()
    expect(ended.textContent).toContain('Open the patient again to keep working.')
    expect(staff.setActivePatient).toHaveBeenCalledWith(null)
    expect(api.emergencyRecords).not.toHaveBeenCalled()
    expect(banner()).toBeNull()
  })

  it('keeps the patient open when Identity cannot answer the re-check', async () => {
    api.lookupPatient.mockRejectedValue(new HidApiError(503, 'Identity is unavailable'))
    open()
    expect((await screen.findByRole('alert')).textContent).toContain(SAID_UNAVAILABLE)
    expect(document.body.textContent).not.toContain('Identity is unavailable')
    expect(staff.setActivePatient).not.toHaveBeenCalled()
    expect(api.emergencyRecords).not.toHaveBeenCalled()
  })

  it('without an emergency patient open, shows the no-patient state and reads nothing', async () => {
    staff.activePatient = null
    open()
    expect(screen.getByText('Choose a patient first.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Find a patient' }).getAttribute('href')).toBe('/provider/patients')
    await act(async () => {})
    expect(api.lookupPatient).not.toHaveBeenCalled()
    expect(api.emergencyRecords).not.toHaveBeenCalled()
  })

  it('with a patient open in direct care, says no patient is open with emergency access and reads no emergency records', async () => {
    staff.activePatient = activePatient('direct-care')
    open()
    expect(screen.getByText('No patient open with emergency access')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Emergency access' }).getAttribute('href')).toBe('/provider/emergency')
    await act(async () => {})
    expect(api.emergencyRecords).not.toHaveBeenCalled()
    expect(banner()).toBeNull()
  })

  it('reads again on Refresh, which stays focused and busy while it reads', async () => {
    await renderSummary()
    let answer: (value: unknown) => void = () => {}
    api.emergencyRecords.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const refresh = screen.getByRole('button', { name: 'Refresh' })
    refresh.focus()
    await act(async () => { fireEvent.click(refresh) })
    expect(refresh.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(refresh)
    await act(async () => { fireEvent.click(refresh) })
    expect(api.emergencyRecords).toHaveBeenCalledTimes(2)
    expect(api.lookupPatient).toHaveBeenCalledTimes(2)
    await act(async () => { answer(summary()) })
    expect(refresh.getAttribute('aria-disabled')).toBeNull()
    expect(document.activeElement).toBe(refresh)
  })

  it('leads to Find a patient', async () => {
    await renderSummary()
    fireEvent.click(screen.getByRole('link', { name: 'Find another patient' }))
    expect(screen.getByTestId('elsewhere').textContent).toBe('/provider/patients')
  })

  it('offers no Find another patient to a role that cannot open Find a patient (it would land on Home)', async () => {
    staff.permissions = EVERY_READ.filter(permission => permission !== 'identity.patient.read')
    await renderSummary()
    expect(screen.queryByRole('link', { name: 'Find another patient' })).toBeNull()
  })

  it('names the tab after the workspace, never the patient', async () => {
    document.title = ''
    await renderSummary()
    expect(document.title).toBe('Emergency · Health ID EHR')
    for (const value of [PATIENT_NAME, PATIENT_HID, PATIENT_ID]) expect(document.title).not.toContain(value)
  })

  it('opened directly, by its address or from Emergency access’s Open summary, does not say it was reached from the Consultation list', async () => {
    await renderSummary()
    expect(screen.queryByText(EMERGENCY_REDIRECTED)).toBeNull()
    cleanup()
    open('')
    fireEvent.click(await screen.findByRole('link', { name: 'Open summary' }))
    await screen.findByRole('heading', { level: 2, name: 'Finished visits' })
    expect(screen.getByRole('heading', { level: 1, name: 'Emergency summary' })).toBeTruthy()
    expect(screen.queryByText(EMERGENCY_REDIRECTED)).toBeNull()
  })

  it('goes back to Emergency access from its back arrow', async () => {
    await renderSummary()
    fireEvent.click(screen.getByRole('link', { name: 'Back to emergency access' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Emergency access' })).toBeTruthy()
  })
})

describe('the summary is read-only', () => {
  it.each([
    ['with the allergies the emergency read carries', true],
    ['from an EHR whose emergency read has no allergies', false],
  ])('offers no control that creates, changes, signs or sends anything, %s', async (_case, withAllergies) => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read', 'ehr.note.write', 'ehr.prescription.write', 'ehr.lab-request.write']
    api.emergencyRecords.mockResolvedValue(withAllergies ? summary({ allergies: allergies() }) : summary())
    await renderSummary()
    // The allergies are shown (or said to be unavailable) with nothing to add, mark or change.
    const allergiesCard = section('Allergies')
    if (withAllergies) expect(within(allergiesCard).getByText('Penicillin')).toBeTruthy()
    else expect(within(allergiesCard).getByText(NOT_SHOWN)).toBeTruthy()
    expect(within(allergiesCard).queryAllByRole('button')).toEqual([])
    expect(within(allergiesCard).queryAllByRole('link')).toEqual([])
    const names = screen.getAllByRole('button').map(button => button.textContent)
    for (const name of names) expect(['Refresh', 'End emergency access', 'Show results']).toContain(name)
    expect(screen.queryAllByRole('textbox')).toEqual([])
    expect(screen.queryAllByRole('combobox')).toEqual([])
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    expect(document.querySelector('form')).toBeNull()
    expect(screen.getAllByRole('link')).toEqual([
      screen.getByRole('link', { name: 'Back to emergency access' }), screen.getByRole('link', { name: 'Find another patient' }),
    ])
  })
})

describe('allergies under emergency access', () => {
  // hid-system#218 at 7fbb04aa: the emergency read carries the active allergies recorded at every facility and the
  // patient's own words, read-only. The page shows them first, labelled by source, and never calls a direct-care route.
  // The same source labels as the chart's Allergies card (Ola, W5): its headings and its badges.
  const recordedList = () => screen.getByRole('heading', { level: 3, name: 'Recorded by clinicians' }).closest<HTMLElement>('section')!
  const reportedPart = () => screen.getByRole('heading', { level: 3, name: 'Reported by the patient' }).closest<HTMLElement>('section')!
  const rows = () => Array.from(recordedList().querySelectorAll('li'))
  const expectNoDirectCareRead = () => {
    expect(api.allergies).not.toHaveBeenCalled()
    expect(api.reportedHealthProfile).not.toHaveBeenCalled()
    expect(api.allergyCheck).not.toHaveBeenCalled()
    expect(api.emergencyRecords).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID)
  }

  it('shows them first, those recorded by clinicians in the EHR’s order and then the patient’s own words, each labelled, and reads no allergy route', async () => {
    api.emergencyRecords.mockResolvedValue(summary({ allergies: allergies() }))
    await renderSummary()
    await act(async () => {})
    const card = section('Allergies')
    expect(card.compareDocumentPosition(screen.getByRole('heading', { level: 2, name: 'Finished visits' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The interim note is gone.
    expect(document.body.textContent).not.toContain('Allergies aren’t shown in emergency access yet')
    expect(within(card).queryByText(NOT_SHOWN)).toBeNull()
    // Recorded by clinicians, most serious first as the EHR sent them: never sorted again here.
    expect(rows().map(row => row.querySelector('span')?.textContent)).toEqual(['Penicillin', 'Latex', 'Aspirin', 'Codeine'])
    const [penicillin, latex, aspirin, codeine] = rows()
    expect(within(penicillin!).getByText('Severe')).toBeTruthy()
    expect(within(penicillin!).getByText('Reaction: Anaphylaxis')).toBeTruthy()
    expect(within(penicillin!).getByText(`Recorded at another facility on ${formatWhen(PENICILLIN.recordedOn)}.`)).toBeTruthy()
    expect(within(latex!).getByText('Severity not known')).toBeTruthy()
    expect(within(latex!).queryByText(/^Reaction:/)).toBeNull()
    expect(within(latex!).getByText(`Recorded at this facility on ${formatWhen(LATEX.recordedOn)}.`)).toBeTruthy()
    expect(within(aspirin!).getByText('Moderate')).toBeTruthy()
    expect(within(aspirin!).getByText('Reaction: Wheeze')).toBeTruthy()
    expect(within(aspirin!).getByText(`Recorded at this facility on ${formatWhen(ASPIRIN.recordedOn)}.`)).toBeTruthy()
    expect(within(codeine!).getByText('Mild')).toBeTruthy()
    expect(within(codeine!).getByText(`Recorded at another facility on ${formatWhen(CODEINE.recordedOn)}.`)).toBeTruthy()
    expect(within(recordedList()).getByText('Clinician-recorded').className.split(' ')).toEqual(expect.arrayContaining(TONE_OUTLINE.info.split(' ')))
    // Reported by the patient: their words, whole, labelled as theirs and not checked by a clinician, with the date
    // their health profile was last changed (any field of it, not only the allergies: so it says which date it is).
    const reported = reportedPart()
    expect(within(reported).getByText('Patient-reported').className.split(' ')).toEqual(expect.arrayContaining(TONE_OUTLINE.warn.split(' ')))
    expect(within(reported).getByText(`${PATIENT_SOURCE} Health profile last updated ${formatWhen(UPDATED_AT)}.`)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Last updated')
    expect(within(reported).getByText((_, element) => element?.tagName === 'P' && element.textContent === PATIENT_WORDS)).toBeTruthy()
    expect(recordedList().compareDocumentPosition(reported) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expectNoDirectCareRead()
  })

  it('says each severity in words on a badge in the chart’s tone: severe in red, not known in amber as moderate, mild quiet', async () => {
    api.emergencyRecords.mockResolvedValue(summary({ allergies: allergies() }))
    await renderSummary()
    const badge = (words: string) => within(recordedList()).getByText(words).className.split(' ')
    for (const [words, severity] of [['Severe', 'severe'], ['Severity not known', 'unknown'], ['Moderate', 'moderate'], ['Mild', 'mild']] as const) {
      expect(badge(words)).toEqual(expect.arrayContaining(TONE_OUTLINE[SEVERITY_TONES[severity]].split(' ')))
    }
    expect(badge('Severe')).toEqual(expect.arrayContaining(TONE_OUTLINE.danger.split(' ')))
    expect(badge('Severity not known')).toEqual(expect.arrayContaining(TONE_OUTLINE.warn.split(' ')))
    expect(badge('Mild')).toEqual(expect.arrayContaining(TONE_OUTLINE.neutral.split(' ')))
  })

  it('with none recorded by clinicians, says so and still shows the patient’s own words', async () => {
    api.emergencyRecords.mockResolvedValue(summary({ allergies: allergies([]) }))
    await renderSummary()
    expect(within(recordedList()).getByText(NONE_RECORDED)).toBeTruthy()
    expect(rows()).toEqual([])
    expect(within(reportedPart()).getByText((_, element) => element?.tagName === 'P' && element.textContent === PATIENT_WORDS)).toBeTruthy()
    expect(screen.queryByText(NOT_SHOWN)).toBeNull()
    expectNoDirectCareRead()
  })

  it('with no words from the patient, says they entered none, and to ask about allergies, whether or not a clinician recorded one', async () => {
    // A profile row with its Allergies field empty still has a date: no date or "not checked" line is said for nothing.
    api.emergencyRecords.mockResolvedValue(summary({ allergies: allergies([PENICILLIN], null) }))
    await renderSummary()
    expect(within(reportedPart()).getByText(NOTHING_ENTERED)).toBeTruthy()
    expect(within(reportedPart()).queryByText(new RegExp(PATIENT_SOURCE))).toBeNull()
    expect(within(recordedList()).getByText('Penicillin')).toBeTruthy()
    // The clinician is asked to ask, also beside a recorded allergy: "none entered" is never the whole answer.
    expect(within(section('Allergies')).getByText(ASK)).toBeTruthy()

    api.emergencyRecords.mockResolvedValue(summary({ allergies: allergies([], '  ', null) }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })
    await waitFor(() => expect(within(recordedList()).getByText(NONE_RECORDED)).toBeTruthy())
    // A blank text is none.
    expect(within(reportedPart()).getByText(NOTHING_ENTERED)).toBeTruthy()
    expect(within(section('Allergies')).getByText(ASK)).toBeTruthy()
    expect(screen.queryByText(NOT_SHOWN)).toBeNull()
    expectNoDirectCareRead()
  })

  it('says that words their old Health ID kept are from there, whole and with that record’s date, never entered or reported by the patient', async () => {
    const text = `${'Rash after a meal, cause not known. '.repeat(60)}PENICILLIN: throat swelling`
    const answer = allergies([], text, '2024-03-02T09:00:00.000Z')
    api.emergencyRecords.mockResolvedValue(summary({ allergies: { ...answer, patientReported: { ...answer.patientReported, fromOldHealthId: true } } }))
    await renderSummary()
    const card = section('Allergies')
    const part = within(card).getByRole('heading', { level: 3, name: 'From the patient’s old Health ID' }).closest('section')!
    expect(within(part).getByText('Old Health ID')).toBeTruthy()
    expect(within(part).getByText(`Kept from the old Health ID, not checked by a clinician. Old record last updated ${formatWhen('2024-03-02T09:00:00.000Z')}.`)).toBeTruthy()
    expect(within(part).getByText(text)).toBeTruthy()
    expect(card.textContent).not.toMatch(/reported by the patient|patient-reported|entered by the patient/i)
    expectNoDirectCareRead()
  })

  it.each([
    ['today’s emergency read', () => summary()],
    ['the released and withheld emergency read', () => releasedSummary(['vitals', 'notes'])],
  ])('from an EHR whose emergency read has no allergies (%s), says they can’t be shown here and to ask, never “none”', async (_case, answer) => {
    api.emergencyRecords.mockResolvedValue(answer())
    await renderSummary()
    await act(async () => {})
    const card = section('Allergies')
    const notice = within(card).getByText(NOT_SHOWN)
    // A note, not an alert: said once, in the page, before the sections.
    expect(notice.closest('[role="note"]')).toBeTruthy()
    expect(notice.closest('[role="alert"], [role="status"], [aria-live]')).toBeNull()
    expect(card.compareDocumentPosition(screen.getByRole('heading', { level: 2, name: 'Finished visits' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Recorded by clinicians' })).toBeNull()
    expect(screen.queryByText('Clinician-recorded')).toBeNull()
    expect(screen.queryByText('Patient-reported')).toBeNull()
    expect(document.body.textContent).not.toMatch(/None recorded|no (known )?(drug )?allergies|allergies: none/i)
    expect(screen.queryByText(NOTHING_ENTERED)).toBeNull()
    expectNoDirectCareRead()
  })

  const ROW = { ...PENICILLIN }
  it.each<[string, unknown]>([
    ['allergies that are not an object', 'none'],
    ['allergies that are null', null],
    ['allergies that are a list', [ROW]],
    ['no recorded list', { patientReported: allergies().patientReported }],
    ['a recorded list that is not a list', { ...allergies(), recorded: 'none' }],
    ['no patient part', { recorded: [ROW] }],
    ['a patient text that is not a text', { recorded: [ROW], patientReported: { allergies: 42, updatedAt: null } }],
    ['a row that is not one', allergies([ROW, 'Latex'])],
    ['a row without its id', allergies([ROW, { ...LATEX, id: undefined }])],
    ['a row without its substance', allergies([ROW, { ...LATEX, substance: ' ' }])],
    ['a row whose reaction is not a text', allergies([ROW, { ...LATEX, reaction: 42 }])],
    ['a row that does not say where it was recorded', allergies([ROW, { ...LATEX, recordedHere: 'yes' }])],
  ])('with %s, says they can’t be shown here and shows none of them', async (_case, value) => {
    api.emergencyRecords.mockResolvedValue(summary({ allergies: value }))
    await renderSummary()
    const card = section('Allergies')
    expect(within(card).getByText(NOT_SHOWN)).toBeTruthy()
    // Never shown in part: a dropped line could be the severe one.
    expect(within(card).queryByText('Penicillin')).toBeNull()
    expect(within(card).queryByRole('listitem')).toBeNull()
    expect(document.body.textContent).not.toMatch(/None recorded|no (known )?(drug )?allergies|allergies: none/i)
    expectNoDirectCareRead()
  })
})

describe('the emergency read’s allergies, as read', () => {
  it('keeps each row’s fields, reads an odd severity as not known and a blank text as none, and trims', () => {
    expect(emergencyAllergies({ allergies: allergies([PENICILLIN, { ...LATEX, severity: 'extreme', recordedOn: 'not a time' }], ' Peanuts \n', null) })).toEqual({
      recorded: [
        { id: PENICILLIN.id, substance: 'Penicillin', reaction: 'Anaphylaxis', severity: 'severe', recordedHere: false, recordedOn: PENICILLIN.recordedOn },
        { id: LATEX.id, substance: 'Latex', reaction: null, severity: 'unknown', recordedHere: true, recordedOn: null },
      ],
      patientReported: { allergies: 'Peanuts', updatedAt: null },
    })
    expect(emergencyAllergies({ allergies: allergies([], '   ', UPDATED_AT) })).toEqual({ recorded: [], patientReported: { allergies: null, updatedAt: UPDATED_AT } })
    expect(emergencyAllergies(summary())).toBeNull()
    expect(emergencyAllergies(null)).toBeNull()
  })
})

describe('ending my emergency access', () => {
  /** Presses "End emergency access": as today, it ends at once, with no question in between. */
  async function end() {
    const button = screen.getByRole('button', { name: 'End emergency access' })
    button.focus()
    await act(async () => { fireEvent.click(button) })
    return button
  }

  it('ends the grant at once, as today: no dialog stands between the clinician and the close', async () => {
    await renderSummary()
    await end()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.closeGrant).toHaveBeenCalledTimes(1)
  })

  it('closes the grant once, with today’s reason, closes the patient and says so', async () => {
    let answer: (value: unknown) => void = () => {}
    api.closeGrant.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await renderSummary()
    const button = screen.getByRole('button', { name: 'End emergency access' })
    await act(async () => { fireEvent.click(button); fireEvent.click(button) })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(button) })
    expect(api.closeGrant).toHaveBeenCalledTimes(1)
    expect(api.closeGrant).toHaveBeenCalledWith(FACILITY_ID, 'grant-1', 'Clinician closed completed patient access')
    await act(async () => { answer({ consentGrantId: 'grant-1', status: 'closed' }) })
    expect(api.closeGrant).toHaveBeenCalledTimes(1)
    expect(staff.setActivePatient).toHaveBeenCalledWith(null)
    // Today's words once the grant is closed (Patients.tsx:243; parity 3.3-17).
    const said = await screen.findByText('Access was closed.')
    expect(said.closest('[role="status"]')).toBeTruthy()
    expect(document.activeElement).toBe(said)
    expect(screen.getByText('Choose a patient first.')).toBeTruthy()
  })

  it('shows a refused close in today’s words, with no title, and keeps the patient open (parity 3.3-17)', async () => {
    api.closeGrant.mockRejectedValue(new HidApiError(409, 'Consent command conflicts with grant state', { code: 'CONSENT_COMMAND_CONFLICT' }))
    await renderSummary()
    const button = await end()
    const alert = await screen.findByRole('alert')
    // Today maps no code here: the conflict reads in the plain words every refusal of its kind has.
    expect(alert.textContent).not.toContain('Couldn’t end access')
    expect(alert.textContent).toContain('This was changed somewhere else. Refresh the page and try again.')
    expect(alert.textContent).not.toMatch(/Consent command|CONSENT_COMMAND_CONFLICT/)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(button)
    expect(button.getAttribute('aria-disabled')).toBeNull()
    expect(staff.setActivePatient).not.toHaveBeenCalled()
    expect(banner()).toBeTruthy()
  })

  it('falls back to a plain sentence when a refused close has no words', async () => {
    api.closeGrant.mockRejectedValue('offline')
    await renderSummary()
    await end()
    expect((await screen.findByRole('alert')).textContent).toContain('Grant could not be closed.')
  })

  it('is not offered without a grant to close', async () => {
    staff.activePatient = { ...emergencyPatient(), lookup: { ...allowedLookup, authorization: { ...allowedLookup.authorization, consentGrantId: null } } }
    await renderSummary()
    expect(screen.queryByRole('button', { name: 'End emergency access' })).toBeNull()
  })

  it('is disabled, with the plain reason (no permission named), without identity.consent.write', async () => {
    staff.permissions = EVERY_READ.filter(permission => permission !== 'identity.consent.write')
    await renderSummary()
    const button = screen.getByRole('button', { name: 'End emergency access' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe('Your role at this facility can’t close this grant. Ask your facility administrator.')
    expect(document.body.textContent).not.toContain('identity.consent.write')
    fireEvent.click(button)
    expect(api.closeGrant).not.toHaveBeenCalled()
  })
})

describe('the emergency summary shows every section EHR returns that the role may read', () => {
  it('shows diagnoses, prescriptions, lab tests and documents alongside finished visits and notes', async () => {
    await renderSummary()
    for (const name of ['Finished visits', 'Signed notes', 'Diagnoses', 'Prescriptions', 'Lab tests', 'Documents']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy()
    }
    expect(entry('Finished visits', 'Emergency visit').textContent).toMatch(/\d{4}, \d\d:\d\d to \d/)
    const signed = entry('Signed notes', 'Triage note 1')
    expect(signed.textContent).toMatch(/Triage · Signed · version 1 · signed \d/)
    expect(signed.textContent).toContain('Alert and oriented.\nNo distress.')
    expect(within(section('Diagnoses')).getByText('Severe malaria')).toBeTruthy()
    expect(entry('Diagnoses', 'Severe malaria').textContent).toContain('Active · Confirmed')
    // The plain name leads; the ICD-10 code waits under More details (owner decision 33.4).
    expect(moreDetails(entry('Diagnoses', 'Severe malaria'))).toBe('Code: ICD-10 X00')
    expect(within(section('Prescriptions')).getByText('Artesunate')).toBeTruthy()
    const lab = entry('Lab tests', 'Haemoglobin')
    expect(within(lab).getByText('Urgent')).toBeTruthy()
    expect(lab.textContent).toMatch(/Priority: Urgent · Asked for \d/)
    expect(moreDetails(lab)).toBe('Code: LOINC 718-7')
    expect(entry('Documents', 'referral-letter.pdf').textContent).toMatch(/PDF document · 20 KB · added \d/)
  })

  it.each([
    ['ehr.diagnosis.read', 'Diagnoses', 'Severe malaria'],
    ['ehr.prescription.read', 'Prescriptions', 'Artesunate'],
    ['ehr.lab-request.read', 'Lab tests', 'Haemoglobin'],
    ['ehr.document.read', 'Documents', 'referral-letter.pdf'],
  ])('without %s the role sees no %s section, though the server sent it', async (permission, name, shown) => {
    staff.permissions = EVERY_READ.filter(item => item !== permission)
    await renderSummary()
    expect(screen.queryByRole('heading', { level: 2, name })).toBeNull()
    expect(screen.queryByText(shown)).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Signed notes' })).toBeTruthy()
  })

  it('puts current entries first and labels entered-in-error, ruled-out and cancelled ones', async () => {
    api.emergencyRecords.mockResolvedValue(summary({ diagnoses: [
      diagnosis('diagnosis-1', 'Recorded against the wrong patient', 'active', 'entered_in_error'),
      diagnosis('diagnosis-4', 'Ruled out typhoid', 'active', 'refuted'),
      diagnosis('diagnosis-2', 'Old fracture', 'resolved', 'confirmed'),
      diagnosis('diagnosis-3', 'Severe malaria', 'active', 'confirmed'),
    ] }))
    await renderSummary()
    expect(entries('Diagnoses')).toEqual(['Severe malaria', 'Old fracture', 'Ruled out typhoid', 'Recorded against the wrong patient'])
    expect(entries('Prescriptions')).toEqual(['Artesunate', 'Paracetamol', 'Wrong drug'])
    expect(entries('Lab tests')).toEqual(['Haemoglobin', 'Malaria smear', 'Blood film'])
    const wrongDiagnosis = entry('Diagnoses', 'Recorded against the wrong patient')
    expect(within(wrongDiagnosis).getAllByText('Entered in error').length).toBeGreaterThan(0)
    expect(wrongDiagnosis.textContent).toContain('Recorded in error: not a diagnosis of this patient.')
    expect(within(entry('Diagnoses', 'Ruled out typhoid')).getByText('Ruled out')).toBeTruthy()
    const wrongDrug = entry('Prescriptions', 'Wrong drug')
    expect(within(wrongDrug).getByText('Entered in error')).toBeTruthy()
    expect(wrongDrug.textContent).toContain('Recorded in error: not a prescription for this patient.')
    expect(within(entry('Prescriptions', 'Paracetamol')).getByText('Cancelled')).toBeTruthy()
    expect(within(entry('Lab tests', 'Blood film')).getByText('Cancelled')).toBeTruthy()
    expect(within(entry('Lab tests', 'Malaria smear')).getByText('Draft')).toBeTruthy()
  })

  it('gives each order status today’s tone: active success, on hold a warning, draft information (Clinical.tsx:1006-1013)', async () => {
    api.emergencyRecords.mockResolvedValue(summary({ prescriptions: [
      prescription('prescription-3', 'Artesunate', 'active'),
      prescription('prescription-5', 'Ceftriaxone', 'on_hold'),
      prescription('prescription-1', 'Paracetamol', 'cancelled'),
    ] }))
    await renderSummary()
    const badge = (sectionName: string, name: string, status: string) => within(entry(sectionName, name)).getByText(status)
    expect(badge('Prescriptions', 'Artesunate', 'Active').className).toContain(TONE_OUTLINE.success)
    expect(badge('Prescriptions', 'Ceftriaxone', 'On hold').className).toContain(TONE_OUTLINE.warn)
    expect(badge('Prescriptions', 'Paracetamol', 'Cancelled').className).toContain(TONE_OUTLINE.neutral)
    expect(badge('Lab tests', 'Malaria smear', 'Draft').className).toContain(TONE_OUTLINE.info)
  })

  it('item 5: says under an old "Vitals" nursing note’s text that it is a note, not in the vitals chart, and under no other note', async () => {
    api.emergencyRecords.mockResolvedValue(summary({
      notes: [
        { ...note(3), noteType: 'Nursing observation', title: 'Vitals', content: 'Fictional reading' },
        { ...note(4), noteType: 'Nursing observation', title: 'Handover', content: 'Fictional handover' },
        { ...note(5), title: 'Vitals', content: 'Fictional triage note' },
      ],
    }))
    await renderSummary()
    const old = within(section('Signed notes')).getByText('Fictional reading')
    expect(old.nextElementSibling?.textContent).toBe(OLD_VITALS_NOTE)
    expect(within(section('Signed notes')).getAllByText(OLD_VITALS_NOTE)).toHaveLength(1)
    expect(within(entry('Signed notes', 'Fictional handover')).queryByText(OLD_VITALS_NOTE)).toBeNull()
    expect(within(entry('Signed notes', 'Fictional triage note')).queryByText(OLD_VITALS_NOTE)).toBeNull()
  })

  it('item 5: names no save date under an old "Vitals" nursing note signed on or after 1 November', async () => {
    api.emergencyRecords.mockResolvedValue(summary({
      notes: [{ ...note(3), noteType: 'Nursing observation', title: 'Vitals', content: 'Fictional reading', signedAt: '2026-11-03T10:00:00.000Z' }],
    }))
    await renderSummary()
    const old = within(section('Signed notes')).getByText('Fictional reading')
    expect(old.nextElementSibling?.textContent).toBe(OLD_VITALS_NOTE_LATE)
    expect(within(section('Signed notes')).queryByText(OLD_VITALS_NOTE)).toBeNull()
  })

  it('says a note was amended, a diagnosis’s code system, and a lab test’s code and priority, routine too (Clinical.tsx:1130,1141,1158)', async () => {
    api.emergencyRecords.mockResolvedValue(summary({
      notes: [{ ...note(2), status: 'amended', revisionNo: 2 }],
      diagnoses: [{ ...diagnosis('diagnosis-5', 'Sepsis', 'active', 'provisional'), codeSystem: 'SNOMED', code: '91302008' }],
      labRequests: [{ ...labRequest('lab-4', 'Blood culture', 'active'), testCodeSystem: 'LOINC', testCode: '600-7', priority: 'routine' },
        { ...labRequest('lab-5', 'Troponin', 'active'), testCodeSystem: 'LOINC', testCode: '6598-7', priority: 'asap' }],
    }))
    await renderSummary()
    expect(entry('Signed notes', 'Triage note 2').textContent).toMatch(/Triage · Amended · version 2 · signed \d/)
    expect(entry('Diagnoses', 'Sepsis').textContent).toContain('Active · Provisional')
    expect(moreDetails(entry('Diagnoses', 'Sepsis'))).toBe('Code: SNOMED 91302008')
    const lab = entry('Lab tests', 'Blood culture')
    expect(lab.textContent).toMatch(/Priority: Routine · Asked for \d/)
    expect(moreDetails(lab)).toBe('Code: LOINC 600-7')
    expect(within(lab).queryByText('Routine')).toBeNull()
    // The priority is said in words, never as the raw value (the owner's rule).
    expect(entry('Lab tests', 'Troponin').textContent).toMatch(/Priority: As soon as possible · Asked for \d/)
    expect(moreDetails(entry('Lab tests', 'Troponin'))).toBe('Code: LOINC 6598-7')
    expect(entry('Lab tests', 'Troponin').textContent).not.toMatch(/asap/)
  })

  it('leads with plain names and keeps every clinical code under More details (owner decision 33.4)', async () => {
    api.emergencyRecords.mockResolvedValue(summary({
      diagnoses: [{ ...diagnosis('diagnosis-7', 'Asthma', 'active', 'confirmed'), code: 'J45' },
        { ...diagnosis('diagnosis-8', '', 'active', 'confirmed'), code: 'B54' }],
      prescriptions: [{ ...prescription('prescription-7', 'Salbutamol', 'active'), routeCode: 'PO', medicationCodeSystem: 'RxNorm', medicationCode: '435' },
        { ...prescription('prescription-8', 'Paracetamol', 'active'), routeCode: 'NG tube' },
        { ...prescription('prescription-9', 'Amoxicillin', 'active'), routeCode: 'by mouth' }],
      labRequests: [{ ...labRequest('lab-7', 'Glucose', 'active'), testCode: '2345-7' }],
    }))
    await renderSummary()
    const asthma = entry('Diagnoses', 'Asthma')
    expect(moreDetails(asthma)).toBe('Code: ICD-10 J45')
    expect(within(asthma).getByText('More details').textContent).toBe('More details: Asthma')
    // A diagnosis recorded with no name shows its code as its name (all there is), with nothing more under it.
    expect(moreDetails(entry('Diagnoses', 'ICD-10 B54'))).toBeUndefined()
    const salbutamol = entry('Prescriptions', 'Salbutamol')
    expect(salbutamol.textContent).toMatch(/· by mouth · Twice daily/)
    expect(salbutamol.textContent).not.toMatch(/route PO/)
    expect(moreDetails(salbutamol)).toBe('Route code: POMedicine code: RxNorm 435')
    // A route with no plain words here is shown as the prescriber wrote it.
    expect(entry('Prescriptions', 'Paracetamol').textContent).toMatch(/· route NG tube · Twice daily/)
    expect(moreDetails(entry('Prescriptions', 'Paracetamol'))).toBeUndefined()
    // A route already in plain words has no code to add.
    expect(moreDetails(entry('Prescriptions', 'Amoxicillin'))).toBeUndefined()
    const glucose = entry('Lab tests', 'Glucose')
    expect(glucose.textContent).not.toContain('2345-7 ·')
    expect(moreDetails(glucose)).toBe('Code: LOINC 2345-7')
  })

  it('says a lab test entered in error is not this patient’s', async () => {
    api.emergencyRecords.mockResolvedValue(summary({ labRequests: [labRequest('lab-9', 'Wrong test', 'entered_in_error')] }))
    await renderSummary()
    expect(entry('Lab tests', 'Wrong test').textContent).toContain('Recorded in error: not a test for this patient.')
  })

  it('shows a prescription’s dose with its unit, route, frequency and instructions, and says what was not recorded', async () => {
    api.emergencyRecords.mockResolvedValue(summary({ prescriptions: [
      prescription('prescription-3', 'Artesunate', 'active'),
      { ...prescription('prescription-4', 'Oral rehydration salts', 'active'), doseQuantity: null, routeCode: null },
    ] }))
    await renderSummary()
    const item = entry('Prescriptions', 'Artesunate')
    expect(item.textContent).toMatch(/Dose\s*500\s*mg\s*· by mouth · Twice daily/)
    expect(moreDetails(item)).toBe('Route code: oral')
    expect(item.textContent).toContain('Take with food')
    expect(entry('Prescriptions', 'Oral rehydration salts').textContent).toMatch(/Dose not recorded\s*· route not recorded · Twice daily/)
  })

  it.each([
    ['in UTC', '2026-10-12T00:00:00.000Z', '2026-10-19T00:00:00.000Z'],
    ['an hour east of UTC (Africa/Lagos)', '2026-10-11T23:00:00.000Z', '2026-10-18T23:00:00.000Z'],
    ['five hours west of UTC', '2026-10-12T05:00:00.000Z', '2026-10-19T05:00:00.000Z'],
    ['as plain dates', '2026-10-12', '2026-10-19'],
  ])('shows the calendar days a prescription runs, sent from a service %s', async (_where, startsOn, endsOn) => {
    api.emergencyRecords.mockResolvedValue(summary({ prescriptions: [{ ...prescription('prescription-3', 'Artesunate', 'active'), startsOn, endsOn }] }))
    await renderSummary()
    const item = entry('Prescriptions', 'Artesunate')
    expect(within(item).getByText(/^Starts/).textContent).toBe('Starts 12 Oct 2026 · Ends 19 Oct 2026')
    expect(item.textContent).not.toMatch(/T\d\d:\d\d|Z\b/)
  })

  it('shows a prescription with only a start date, and one with neither, without inventing the other', async () => {
    api.emergencyRecords.mockResolvedValue(summary({ prescriptions: [
      { ...prescription('prescription-3', 'Artesunate', 'active'), startsOn: '2026-10-12T00:00:00.000Z' },
      prescription('prescription-1', 'Paracetamol', 'active'),
    ] }))
    await renderSummary()
    expect(within(entry('Prescriptions', 'Artesunate')).getByText(/^Starts/).textContent).toBe('Starts 12 Oct 2026')
    expect(within(entry('Prescriptions', 'Paracetamol')).queryByText(/Starts|Ends/)).toBeNull()
  })

  it('lists documents without offering to open, download or extract any', async () => {
    await renderSummary()
    const documents = section('Documents')
    expect(within(documents).queryAllByRole('button')).toEqual([])
    expect(within(documents).queryAllByRole('link')).toEqual([])
    expect(screen.queryByRole('button', { name: 'Open file' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Extract with OCR' })).toBeNull()
    expect(documents.textContent).toContain('Listed only: documents can’t be opened here, and they may not have been checked for viruses.')
    expect(api.documentDownload).not.toHaveBeenCalled()
  })

  it('shows no vital signs, and says why', async () => {
    await renderSummary()
    expect(screen.queryByRole('heading', { name: /Vital/ })).toBeNull()
    for (const value of ['131', '88/52', '39.4', '91.00']) expect(document.body.textContent).not.toContain(value)
    expect(screen.getByText(VITALS_NOTICE)).toBeTruthy()
  })

  it.each([
    ['encounters', 'Finished visits', 'No finished visits at this facility.'],
    ['notes', 'Signed notes', 'No signed notes at this facility.'],
    ['diagnoses', 'Diagnoses', 'No diagnoses at this facility.'],
    ['prescriptions', 'Prescriptions', 'No prescriptions at this facility.'],
    ['labRequests', 'Lab tests', 'No lab tests at this facility.'],
    ['documents', 'Documents', 'No documents at this facility.'],
  ])('says when %s holds nothing', async (key, title, empty) => {
    api.emergencyRecords.mockResolvedValue(summary({ [key]: [] }))
    await renderSummary()
    expect(within(section(title)).getByText(empty)).toBeTruthy()
  })
})

describe('each section says when the backend cut it short', () => {
  it('flags finished visits and notes at their cap of 50, though the summary reports a limit of 100', async () => {
    api.emergencyRecords.mockResolvedValue(summary({
      encounters: Array.from({ length: 50 }, (_, n) => encounter(n)), notes: Array.from({ length: 50 }, (_, n) => note(n)),
    }))
    await renderSummary()
    expect(within(section('Finished visits')).getByText('Only the 50 most recent are shown.')).toBeTruthy()
    expect(within(section('Signed notes')).getByText(/50 most recent/)).toBeTruthy()
    expect(within(section('Diagnoses')).queryByText(/most recent/)).toBeNull()
  })

  it('flags the other sections at their cap of 100, and none below it', async () => {
    api.emergencyRecords.mockResolvedValue(summary({
      diagnoses: Array.from({ length: 100 }, (_, n) => diagnosis(`diagnosis-${n}`, `Diagnosis ${n}`, 'active', 'confirmed')),
      prescriptions: Array.from({ length: 99 }, (_, n) => prescription(`prescription-${n}`, `Medicine ${n}`, 'active')),
    }))
    await renderSummary()
    expect(within(section('Diagnoses')).getByText(/100 most recent/)).toBeTruthy()
    expect(within(section('Prescriptions')).queryByText(/most recent/)).toBeNull()
  })

  it('shows a section the server left out as unavailable, not as empty', async () => {
    const older = summary()
    delete (older as Record<string, unknown>).diagnoses
    api.emergencyRecords.mockResolvedValue(older)
    await renderSummary()
    expect(within(section('Diagnoses')).getByText('Diagnoses aren’t available in this summary.')).toBeTruthy()
    expect(within(section('Diagnoses')).queryByText(/No diagnoses/)).toBeNull()
  })
})

describe('a summary that names what EHR withheld and what it cut short', () => {
  it('never calls a withheld section empty, though the role may read it here', async () => {
    api.emergencyRecords.mockResolvedValue(releasedSummary(['diagnoses']))
    await renderSummary()
    expect(screen.queryByText('No diagnoses at this facility.')).toBeNull()
    expect(within(section('Diagnoses')).getByText('Diagnoses aren’t shared with your role here.')).toBeTruthy()
    api.emergencyRecords.mockResolvedValue(releasedSummary([], {}, { prescriptions: [] }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })
    expect(await within(section('Prescriptions')).findByText('No prescriptions at this facility.')).toBeTruthy()
  })

  it('says a section was cut short only when EHR says so', async () => {
    api.emergencyRecords.mockResolvedValue(releasedSummary([], { notes: true }, {
      encounters: Array.from({ length: 50 }, (_, n) => encounter(n)),
      notes: Array.from({ length: 50 }, (_, n) => note(n)),
      prescriptions: Array.from({ length: 100 }, (_, n) => prescription(`prescription-${n}`, `Medicine ${n}`, 'active')),
    }))
    await renderSummary()
    expect(within(section('Prescriptions')).queryByText(/most recent/)).toBeNull()
    expect(within(section('Finished visits')).queryByText(/most recent/)).toBeNull()
    expect(within(section('Signed notes')).getByText('Only the 50 most recent are shown; older ones exist and are not shown.')).toBeTruthy()
  })

  it('says a section with fewer rows than its limit was cut short when EHR says so', async () => {
    api.emergencyRecords.mockResolvedValue(releasedSummary([], { diagnoses: true }))
    await renderSummary()
    expect(within(section('Diagnoses')).getByText(/100 most recent/)).toBeTruthy()
  })

  it('says older entries exist only when EHR reports the section cut short (Clinical.tsx:1070-1072)', async () => {
    api.emergencyRecords.mockResolvedValue(releasedSummary([], { diagnoses: true }))
    await renderSummary()
    expect(within(section('Diagnoses')).getByText('Only the 100 most recent are shown; older ones exist and are not shown.')).toBeTruthy()
    api.emergencyRecords.mockResolvedValue(summary({ encounters: Array.from({ length: 50 }, (_, n) => encounter(n)) }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })) })
    expect(await within(section('Finished visits')).findByText('Only the 50 most recent are shown.')).toBeTruthy()
    expect(screen.queryByText(/older ones exist/)).toBeNull()
  })

  it('says listed documents passed the virus check', async () => {
    api.emergencyRecords.mockResolvedValue(releasedSummary())
    await renderSummary()
    const documents = section('Documents')
    expect(documents.textContent).not.toMatch(/may not have been checked for viruses/)
    expect(documents.textContent).toContain('Listed only: documents can’t be opened here. Only files that passed the virus check are listed.')
    expect(within(documents).queryAllByRole('button')).toEqual([])
  })

  it('says nothing about vital signs when EHR withheld them', async () => {
    api.emergencyRecords.mockResolvedValue(releasedSummary(['vitals']))
    await renderSummary()
    expect(screen.queryByText(VITALS_NOTICE)).toBeNull()
  })

  it('still explains the vital signs it does not show when EHR released them', async () => {
    api.emergencyRecords.mockResolvedValue(releasedSummary())
    await renderSummary()
    expect(screen.getByText(VITALS_NOTICE)).toBeTruthy()
    for (const value of ['131', '88/52', '39.4']) expect(document.body.textContent).not.toContain(value)
  })

  it('keeps a section the role may not read hidden, whatever EHR released', async () => {
    staff.permissions = EVERY_READ.filter(item => item !== 'ehr.document.read')
    api.emergencyRecords.mockResolvedValue(releasedSummary())
    await renderSummary()
    expect(screen.queryByRole('heading', { level: 2, name: 'Documents' })).toBeNull()
    expect(screen.queryByText('referral-letter.pdf')).toBeNull()
  })
})

describe('released Lab results in the emergency summary', () => {
  const released = (results: unknown[] = []) => ({ workItemId: 'work-item-1', sourceEhrOrderId: 'lab-2', sourceEhrOrderVersion: 1,
    patientId: PATIENT_ID, acceptedAt: '2026-10-01T08:15:00.000Z', test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, results })

  it('reads a lab test’s released results only when asked, under the emergency purpose', async () => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read']
    api.labReleasedResultsForOrder.mockResolvedValue(released())
    await renderSummary()
    const request = entry('Lab tests', 'Haemoglobin')
    expect(api.labReleasedResultsForOrder).not.toHaveBeenCalled()
    const view = within(request).getByRole('button', { name: 'Show results' })
    expect(view.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { fireEvent.click(view) })
    expect(await within(request).findByText('No results released yet.')).toBeTruthy()
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledWith(FACILITY_ID, 'lab-2', 'emergency')
    expect(within(request).getByRole('button', { name: 'Hide results' }).getAttribute('aria-expanded')).toBe('true')
    await act(async () => { fireEvent.click(within(request).getByRole('button', { name: 'Refresh' })) })
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
  })

  it('keeps Refresh focusable while the results are read again, says it is busy, and a press then reads nothing (Clinical.tsx:930-931)', async () => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read']
    api.labReleasedResultsForOrder.mockResolvedValue(released())
    await renderSummary()
    const request = entry('Lab tests', 'Haemoglobin')
    await act(async () => { fireEvent.click(within(request).getByRole('button', { name: 'Show results' })) })
    await within(request).findByText('No results released yet.')
    let answer: (value: unknown) => void = () => {}
    api.labReleasedResultsForOrder.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    const refresh = within(request).getByRole('button', { name: 'Refresh' }) as HTMLButtonElement
    refresh.focus()
    await act(async () => { fireEvent.click(refresh) })
    await waitFor(() => expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2))
    expect(refresh.getAttribute('aria-disabled')).toBe('true')
    expect(refresh.disabled).toBe(false)
    expect(document.activeElement).toBe(refresh)
    await act(async () => { fireEvent.click(refresh) })
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
    await act(async () => { answer(released()) })
    expect(await within(request).findByText('No results released yet.')).toBeTruthy()
    expect(refresh.getAttribute('aria-disabled')).toBeNull()
    expect(document.activeElement).toBe(refresh)
  })

  it('shows each released result and its versions, with the flag in words, and one marked entered in error', async () => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read']
    const revision = (version: number) => ({ version, resultType: 'numeric', numericValue: 9.1, textValue: null, unit: 'g/dL', referenceRange: '12-16',
      abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-01T09:00:00.000Z',
      releasedAt: '2026-10-01T09:30:00.000Z', correctionReason: version > 1 ? 'Recalibrated analyser' : null })
    api.labReleasedResultsForOrder.mockResolvedValue(released([
      { id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 3, currentReleasedVersion: 3, revisions: [revision(1), revision(3)] },
      { id: 'result-2', executionId: 'execution-1', status: 'entered_in_error', verificationStatus: 'entered_in_error', currentVersion: 1, currentReleasedVersion: 1, revisions: [revision(1)] },
    ]))
    await renderSummary()
    const request = entry('Lab tests', 'Haemoglobin')
    await act(async () => { fireEvent.click(within(request).getByRole('button', { name: 'Show results' })) })
    expect(await within(request).findByText('Result 1')).toBeTruthy()
    expect(request.textContent).toContain('Haemoglobin · accepted by the lab ')
    expect(request.textContent).not.toContain('Haemoglobin · LOINC')
    // The lab's test code waits under its own More details, after the request's.
    const disclosures = [...request.querySelectorAll('details')]
    expect(disclosures.map(item => item.querySelector(':scope > div')?.textContent)).toEqual(['Code: LOINC 718-7', 'Code: LOINC 718-7'])
    expect(disclosures.every(item => !item.open)).toBe(true)
    expect(request.textContent).toMatch(/9\.1\s*g\/dL\s*Low/)
    expect(request.textContent).toContain('Normal range: 12-16')
    expect(request.textContent).toContain('Why it changed: Recalibrated analyser')
    expect(request.textContent).toContain('Versions that were never released are not shown.')
    expect(request.textContent).toContain('The latest version was marked entered in error. Don’t use it.')
  })

  it('says where each version is in friendly words, never the raw status (review)', async () => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read']
    const revision = (version: number, releaseStatus: string) => ({ version, resultType: 'numeric', numericValue: 9.1, textValue: null, unit: 'g/dL',
      referenceRange: '12-16', abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'verified', releaseStatus, enteredAt: '2026-10-01T09:00:00.000Z',
      releasedAt: releaseStatus === 'released' ? '2026-10-01T09:30:00.000Z' : null, correctionReason: null })
    api.labReleasedResultsForOrder.mockResolvedValue(released([
      { id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 2, currentReleasedVersion: 1,
        revisions: [revision(1, 'released'), revision(2, 'verified_not_released')] },
    ]))
    await renderSummary()
    const request = entry('Lab tests', 'Haemoglobin')
    await act(async () => { fireEvent.click(within(request).getByRole('button', { name: 'Show results' })) })
    expect(await within(request).findByText('Checked, not released')).toBeTruthy()
    expect(within(request).getAllByText('Released').length).toBeGreaterThan(0)
    expect(request.textContent).not.toMatch(/verified not released|verified_not_released/)
  })

  it('says what Lab sent: the test’s code and Released on each released result, with the flags in main’s friendly labels and no raw values (Clinical.tsx:935,938)', async () => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read']
    const revision = (version: number, abnormalFlag: string, verificationStatus: string) => ({ version, resultType: 'numeric', numericValue: 9.1 + version,
      textValue: null, unit: 'g/dL', referenceRange: '12-16', abnormalFlag, entrySource: 'manual', verificationStatus, releaseStatus: 'released',
      enteredAt: '2026-10-01T09:00:00.000Z', releasedAt: '2026-10-01T09:30:00.000Z', correctionReason: null })
    api.labReleasedResultsForOrder.mockResolvedValue(released([
      { id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 3, currentReleasedVersion: 3,
        revisions: [revision(1, 'normal', 'unverified'), revision(2, 'unknown', 'verified'), revision(3, 'critical_candidate', 'verified')] },
    ]))
    await renderSummary()
    const request = entry('Lab tests', 'Haemoglobin')
    await act(async () => { fireEvent.click(within(request).getByRole('button', { name: 'Show results' })) })
    expect(await within(request).findByText('Result 1')).toBeTruthy()
    expect(request.textContent).toContain('Haemoglobin · accepted by the lab ')
    expect(request.textContent).not.toContain('Haemoglobin · LOINC')
    const result = within(request).getByText('Result 1').closest('li')!
    expect(within(result).getByText('Result 1').parentElement!.textContent).toBe('Result 1Released')
    // Main's labels: a critical candidate is "Possibly critical" with the critical mark; normal, unknown and the verification are not shown as raw values.
    expect(result.textContent).toMatch(/12\.1\s*g\/dL\s*Possibly critical/)
    expect(within(result).getByText('Possibly critical').className).toContain('text-danger-ink')
    expect(result.textContent).toMatch(/10\.1\s*g\/dL\s*Normal range: /)
    expect(result.textContent).toMatch(/11\.1\s*g\/dL\s*Normal range: /)
    for (const raw of ['· normal', 'unknown', 'critical candidate', 'critical_candidate', 'unverified', '· verified']) {
      expect(result.textContent).not.toContain(raw)
    }
  })

  it('lists a possibly critical result first, but not one since entered in error', async () => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read']
    const result = (id: string, numericValue: number, abnormalFlag: string, status = 'released') => ({ id, executionId: id, status, verificationStatus: 'verified',
      currentVersion: 1, currentReleasedVersion: 1, revisions: [{ version: 1, resultType: 'numeric', numericValue, textValue: null, unit: 'g/dL', referenceRange: null,
        abnormalFlag, entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-01T09:00:00.000Z',
        releasedAt: '2026-10-01T09:30:00.000Z', correctionReason: null }] })
    api.labReleasedResultsForOrder.mockResolvedValue(released([result('r1', 12, 'normal'), result('r2', 3, 'critical_candidate', 'entered_in_error'), result('r3', 4, 'critical_candidate')]))
    await renderSummary()
    const request = entry('Lab tests', 'Haemoglobin')
    await act(async () => { fireEvent.click(within(request).getByRole('button', { name: 'Show results' })) })
    await within(request).findByText('Result 1')
    expect([1, 2, 3].map(at => /(\d+)\s*g\/dL/.exec(within(request).getByText(`Result ${at}`).closest('li')!.textContent ?? '')?.[1])).toEqual(['4', '12', '3'])
  })

  it('says why released results could not be read', async () => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read']
    api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'LAB_WORK_ITEM_NOT_FOUND' }))
    await renderSummary()
    const request = entry('Lab tests', 'Haemoglobin')
    await act(async () => { fireEvent.click(within(request).getByRole('button', { name: 'Show results' })) })
    await waitFor(() => expect(within(request).getByRole('alert').textContent).toContain('The lab hasn’t taken this test here yet, or your access doesn’t cover it.'))
  })

  it('offers no released results for a draft, or without lab.result.released.read', async () => {
    staff.permissions = [...EVERY_READ, 'lab.result.released.read']
    const first = open()
    await screen.findByRole('heading', { level: 2, name: 'Lab tests' })
    expect(within(entry('Lab tests', 'Malaria smear')).queryByRole('button')).toBeNull()
    first.unmount()
    staff.permissions = [...EVERY_READ]
    await renderSummary()
    expect(screen.queryByRole('button', { name: 'Show results' })).toBeNull()
  })
})

/** Owner, 2 November: a refusal never shows Lab's code in brackets ("... (LAB_ACCESS_DENIED)"). */
describe('released results refusal', () => {
  it('says why in plain words, without the code', async () => {
    const { releasedResultsRefusal } = await import('../../../ehr-blue/clinical/emergency/ReleasedResults')
    const text = releasedResultsRefusal(new HidApiError(403, 'Forbidden', { code: 'LAB_ACCESS_DENIED' }))
    expect(text).toBe('You can’t see this test’s results here.')
    expect(text).not.toMatch(/LAB_|\(/)
  })
})

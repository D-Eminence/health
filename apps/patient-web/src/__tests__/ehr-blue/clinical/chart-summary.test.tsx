import type * as Contracts from '@hid/contracts'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PatientsWorkspace } from '../../../ehr-blue/clinical/patients/PatientsWorkspace'
import {
  LAB_PROGRESS_UNAVAILABLE, LEFT_OUT_PERMISSION, LEFT_OUT_UNAVAILABLE, PHARMACY_PROGRESS_UNAVAILABLE, courseState, parseChartSummary, shortText,
} from '../../../ehr-blue/clinical/patients/chartSummary'
import { PROGRESS_UNAVAILABLE, progressTime } from '../../../ehr-blue/clinical/consult/orders/progress'
import { consultationLabel } from '../../../plainLabels'
import { ENCOUNTER_ID, FACILITY_ID, FACILITY_NAME, PATIENT_ID, activePatient, allowedLookup, renderPage } from './harness'

/**
 * The patient page's chart summary (EHR-C4, GET chart-summary as hid-system 4c843270 serves it): one call for the
 * chart, each section the answer gives shown with its link, each section left out said in the contract's words where
 * it would be, and the visits on their own read above it, whatever becomes of the call. Everything is fictional.
 */

const api = vi.hoisted(() => ({
  lookupPatient: vi.fn(), consentStatus: vi.fn(), closeGrant: vi.fn(), encounters: vi.fn(), chartSummary: vi.fn(),
  reportedHealthProfile: vi.fn(), allergies: vi.fn(), sharedWithMe: vi.fn(), staffShareInvitations: vi.fn(),
}))
const staff = vi.hoisted(() => ({ permissions: [] as string[], activePatient: null as unknown, setActivePatient: vi.fn((_value: unknown) => true), facilityId: undefined as string | undefined, roles: undefined as string[] | undefined }))
const session = vi.hoisted(() => ({
  staffSessionGeneration: vi.fn(() => 5), untilStaffSessionReady: vi.fn(async (_sentIn: number) => {}),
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
/**
 * The real boundary, but for the one call that is held back in it (packages/contracts/src/boundaries.ts): `boundary.open`
 * stands for the day that 'ehr.chartSummary' is let through there.
 */
const boundary = vi.hoisted(() => ({ open: true }))
vi.mock('@hid/contracts', async original => {
  const real = await original<typeof Contracts>()
  return { ...real, assertEndpointAllowed: (app: Parameters<typeof real.assertEndpointAllowed>[0], name: string) => {
    if (!(boundary.open && name === 'ehr.chartSummary')) real.assertEndpointAllowed(app, name)
  } }
})

const READS = ['ehr.encounter.read', 'ehr.diagnosis.read', 'ehr.prescription.read', 'ehr.lab-request.read', 'ehr.vital.read', 'ehr.note.read']
const ALL = ['identity.patient.read', ...READS, 'lab.result.released.read']
const NOT_FOUND = new HidApiError(404, 'Cannot GET', { code: 'NOT_FOUND' })
const CONSENT = { patientId: PATIENT_ID, facilityId: FACILITY_ID, purpose: 'direct-care', readAllowed: true, writeAllowed: true }
const ENCOUNTER = { id: ENCOUNTER_ID, patientId: PATIENT_ID, facilityId: FACILITY_ID, encounterType: 'ambulatory', status: 'in_progress', startedAt: '2026-11-18T08:00:00.000Z', chiefComplaint: 'Fever for two days', rowVersion: 1 }

const PROBLEM_ID = 'd0000000-0000-4000-8000-000000000001'
const MEDICINE_ID = 'f0000000-0000-4000-8000-000000000001'
const LAB_ID = 'b0000000-0000-4000-8000-000000000001'
const VITAL_ID = 'c0000000-0000-4000-8000-000000000001'
const RESULT_ID = 'a1000000-0000-4000-8000-000000000001'
const ALLERGY_ID = 'a2000000-0000-4000-8000-000000000001'

/** An item's ORD-3 progress: a status and its times, each an ISO time or null. */
type Progress = { status: string } & Record<string, string | null>

/** A full answer, shaped as the contract's example (EHR-C4), with fictional values. */
function fullAnswer() {
  return {
    patientId: PATIENT_ID,
    facilityId: FACILITY_ID,
    purposeOfUse: 'direct-care',
    limits: { recentVisits: 10, problems: 50, medications: 50, openLabRequests: 50, allergies: 200, recentResults: 10 },
    sections: {
      demographics: { patientId: PATIENT_ID, fullName: 'Patient One', firstName: 'Patient', lastName: 'One', dateOfBirth: '1990-04-12', gender: 'female' },
      problems: { items: [{ id: PROBLEM_ID, encounterId: ENCOUNTER_ID, codeSystem: 'ICD-10', code: 'B50.9', display: 'Malaria', clinicalStatus: 'active', verificationStatus: 'confirmed', onsetAt: null, notes: null, createdAt: '2026-11-18T08:10:00.000Z' }], more: false },
      medications: { items: [{ id: MEDICINE_ID, encounterId: ENCOUNTER_ID, medicationDisplay: 'Artemether and lumefantrine', medicationCodeSystem: null, medicationCode: null, doseQuantity: '4.0000', doseUnit: 'tablet', routeCode: 'oral', frequency: 'Twice a day', instructions: 'After food', startsOn: '2026-11-18', endsOn: null, status: 'active', createdAt: '2026-11-18T08:20:00.000Z', ownProgress: { status: 'dispensed', receivedAt: '2026-11-18T09:00:00.000Z', dispensedAt: '2026-11-18T10:05:00.000Z', reversedAt: null } as Progress | undefined }], more: false },
      allergies: { recorded: [{ source: 'recorded', id: ALLERGY_ID, substance: 'Penicillin', reaction: 'Rash', severity: 'severe', recordedHere: true, recordedOn: '2026-11-01T08:00:00.000Z' }], patientReported: { source: 'patient_reported', allergies: null, updatedAt: null } },
      latestVitals: { facilityId: FACILITY_ID, measures: {
        bloodPressure: { value: { systolicMmhg: 128, diastolicMmhg: 84 }, recordedAt: '2026-11-18T08:05:00.000Z', vitalId: VITAL_ID, encounterId: ENCOUNTER_ID, corrected: false },
        pulseBpm: { value: 76, recordedAt: '2026-11-18T08:05:00.000Z', vitalId: VITAL_ID, encounterId: ENCOUNTER_ID, corrected: true },
      } },
      recentVisits: { items: [{ id: ENCOUNTER_ID, encounterNumber: 'ENC-0001', encounterType: 'ambulatory', status: 'in_progress', startedAt: ENCOUNTER.startedAt, endedAt: null, chiefComplaint: 'Fever for two days', importedPaperRecords: false }], more: false },
      openLabRequests: { items: [{ id: LAB_ID, encounterId: ENCOUNTER_ID, testCodeSystem: 'HID-LAB', testCode: 'MP-SMEAR', testDisplay: 'Malaria parasite smear', priority: 'urgent', status: 'active', specimenTypeCode: null, clinicalInformation: null, createdAt: '2026-11-18T08:15:00.000Z', ownProgress: { status: 'sample_collected', receivedAt: '2026-11-18T08:30:00.000Z', collectedAt: '2026-11-18T09:30:00.000Z', lastResultAt: null } as Progress }], more: false },
      recentResults: { items: [{ id: RESULT_ID, version: '1', title: 'Full blood count', recordedAt: '2026-11-17T11:05:00.000Z', effectiveAt: null, fields: { test: 'Full blood count', codeSystem: 'HID-LAB', code: 'FBC', specimen: 'blood', resultType: 'numeric', numericValue: '12.1' as string | null, textValue: null as string | null, unit: 'g/dL' as string | null, referenceRange: '12 to 16' as string | null, recordedFlag: 'normal', revisionKind: 'original', correctionReason: null as string | null } }], more: false, complete: true },
    },
    leftOut: [] as { section: string; reason: string; message: string }[],
  }
}

type Full = ReturnType<typeof fullAnswer>
/** An answer some of whose sections may be left out. */
type Answer = Omit<Full, 'sections'> & { sections: Partial<Full['sections']> }

/** The EHR's own `permission` sentence (chart-summary.service.ts LEFT_OUT_MESSAGES), never shown on a staff screen. */
const EHR_PERMISSION_SENTENCE = 'You do not have permission to see this part of the chart.'

/** The answer with `section` left out as the EHR lists it. */
function without(answer: Answer, section: keyof Full['sections'], reason: 'permission' | 'unavailable'): Answer {
  const { [section]: _dropped, ...sections } = answer.sections
  return { ...answer, sections, leftOut: [...answer.leftOut, { section, reason, message: reason === 'permission' ? EHR_PERMISSION_SENTENCE : LEFT_OUT_UNAVAILABLE }] }
}

beforeEach(() => {
  vi.clearAllMocks()
  boundary.open = true
  staff.permissions = [...ALL]
  staff.activePatient = activePatient()
  staff.facilityId = undefined
  staff.roles = undefined
  staff.setActivePatient.mockImplementation(value => { staff.activePatient = value; return true })
  api.lookupPatient.mockResolvedValue(allowedLookup)
  api.consentStatus.mockResolvedValue(CONSENT)
  api.encounters.mockResolvedValue({ items: [ENCOUNTER], nextCursor: null })
  api.chartSummary.mockResolvedValue(fullAnswer())
  api.reportedHealthProfile.mockResolvedValue(null)
  api.allergies.mockResolvedValue({ recorded: [], patientReported: { allergies: null, updatedAt: null } })
  api.sharedWithMe.mockRejectedValue(NOT_FOUND)
  api.staffShareInvitations.mockRejectedValue(NOT_FOUND)
})

function openPatient() {
  return renderPage(<PatientsWorkspace />, 'patients', '/open')
}

/** The chart summary's card. */
function summaryCard(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Chart summary' }).closest('section') as HTMLElement
}

/** The summary's section named `title` (each is a labelled region in the summary's card). */
function section(title: string): HTMLElement {
  return within(summaryCard()).getByRole('region', { name: title })
}

async function summaryShown() {
  await screen.findByRole('heading', { level: 2, name: 'Chart summary' })
  await within(summaryCard()).findByRole('button', { name: 'Refresh' })
}

/** The visits' own card, above the summary. */
function visitsCard(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Visits here' }).closest('section') as HTMLElement
}

const visitRow = () => within(visitsCard()).findByRole('button', { name: new RegExp(`^${consultationLabel(ENCOUNTER)}`) })

describe('The chart summary on the patient page', () => {
  it('opens the chart with one call and shows every section the answer gives, each with its link', async () => {
    openPatient()
    await summaryShown()
    expect(api.chartSummary).toHaveBeenCalledTimes(1)
    expect(api.chartSummary).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, expect.any(AbortSignal))

    const problems = section('Active problems')
    expect(within(problems).getByRole('link', { name: /^Malaria/ }).getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}`)
    expect(problems.textContent).toContain('Active · Confirmed · Recorded 18 Nov 2026')

    const medicines = section('Current medicines')
    const medicine = within(medicines).getByRole('link', { name: /^Artemether and lumefantrine/ })
    expect(medicine.getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}/orders/pharmacy/${MEDICINE_ID}`)
    expect(medicine.textContent).toContain('4 tablet · by mouth · Twice a day · from 18 Nov 2026')
    expect(medicine.textContent).toMatch(/Dispensed 18 Nov 2026, \d\d:05/)

    const vitals = section('Latest vitals')
    expect(vitals.textContent).toContain('Blood pressure: 128/84 mmHg')
    expect(vitals.textContent).toContain('Pulse: 76 bpm')
    expect(vitals.textContent).toContain('Corrected')
    expect(within(vitals).getAllByRole('link')[0]!.getAttribute('href')).toBe(`/provider/triage/${ENCOUNTER_ID}~${VITAL_ID}`)

    const labs = section('Open lab requests')
    const lab = within(labs).getByRole('link', { name: /^Malaria parasite smear/ })
    expect(lab.getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}/orders/laboratory/${LAB_ID}`)
    expect(lab.textContent).toContain('Urgent')
    expect(lab.textContent).toMatch(/Sample taken 18 Nov 2026, \d\d:30/)

    const results = section('Recent lab results')
    expect(results.textContent).toMatch(/Full blood count.*Released 17 Nov 2026/)

    // The visits are their own card's, first, and not said twice.
    expect(await visitRow()).toBeTruthy()
    expect(visitsCard().compareDocumentPosition(summaryCard())).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(summaryCard().textContent).not.toContain('Fever for two days')

    // Allergies are the Allergies card's (its own read, which its changes need): not said twice in the summary.
    expect(within(summaryCard()).queryByRole('region', { name: 'Allergies' })).toBeNull()
  })

  it('says that the lists are this facility’s alone, with rows and without', async () => {
    const answer = fullAnswer()
    openPatient()
    await summaryShown()
    expect(summaryCard().textContent).toContain('Only what this facility recorded, and only what your role may see. Ask the patient about anything from elsewhere, on paper or in an old Health ID.')
    cleanup()

    const none = { items: [], more: false }
    api.chartSummary.mockResolvedValue({ ...answer, sections: { ...answer.sections, problems: none, medications: none, openLabRequests: none,
      recentResults: { ...none, complete: true }, latestVitals: { facilityId: FACILITY_ID, measures: {} } } })
    openPatient()
    await summaryShown()
    expect(summaryCard().textContent).toContain('Ask the patient about anything from elsewhere')
    expect(section('Active problems').textContent).toBe('Active problemsNo active problems recorded at this facility.')
    expect(section('Current medicines').textContent).toBe('Current medicinesNo current medicines prescribed at this facility. Ask what the patient is taking.')
    expect(section('Latest vitals').textContent).toBe('Latest vitalsNo vitals recorded at this facility yet.')
    expect(section('Open lab requests').textContent).toBe('Open lab requestsNo open lab requests from this facility.')
    expect(section('Recent lab results').textContent)
      .toBe('Recent lab resultsNo results released by this facility’s laboratory yet. A result from another laboratory is on its lab request.')
  })

  it.each([['unconfirmed', 'Unconfirmed'], ['provisional', 'Provisional'], ['differential', 'Differential']])('says that a problem is %s', async (verificationStatus, words) => {
    const answer = fullAnswer()
    answer.sections.problems.items[0]!.verificationStatus = verificationStatus
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    expect(section('Active problems').textContent).toContain(`Active · ${words} · Recorded 18 Nov 2026`)
  })

  it.each([
    ['2026-03-03', '2026-03-08', '3 Mar 2026 to 8 Mar 2026'], ['2026-03-03', null, 'from 3 Mar 2026'],
    [null, '2026-03-08', 'until 8 Mar 2026'], [null, null, 'written 3 Mar 2026'],
  ])('says when a medicine is for: %s to %s', async (startsOn, endsOn, words) => {
    const answer = fullAnswer()
    Object.assign(answer.sections.medications.items[0]!, { startsOn, endsOn, createdAt: '2026-03-03T08:20:00.000Z' })
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    // One that is over is listed apart, with the same words.
    expect(section(endsOn ? 'Course should have ended' : 'Current medicines').textContent).toContain(`Twice a day · ${words}`)
  })

  it('QA 1 Dec 2026: says an open lab request is Ordered, and sent to this hospital’s laboratory, as the Orders card does', async () => {
    const answer = fullAnswer()
    const receivedAt = '2026-11-18T08:30:00.000Z'
    answer.sections.openLabRequests.items[0]!.ownProgress = { status: 'received', receivedAt, collectedAt: null, lastResultAt: null }
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const lab = within(section('Open lab requests')).getByRole('link', { name: /^Malaria parasite smear/ })
    // orderStatusLabel and ownProgressWords with the laboratory (ownDepartment), as the visit's Orders and History cards say it.
    expect(within(lab).getByText('Ordered')).toBeTruthy()
    expect(within(lab).getByText(`Sent to ${FACILITY_NAME} laboratory at ${progressTime(receivedAt)}`)).toBeTruthy()
    expect(lab.textContent).not.toContain('Active')
    expect(lab.textContent).not.toContain('Received')
  })

  it('says an open lab request is not received by the laboratory only when the answer says it went nowhere else', async () => {
    const notReceived = { status: 'not_received', receivedAt: null, collectedAt: null, lastResultAt: null }
    // The summary sends no route today, so a request sent to another laboratory reads the same as one that reached no one.
    const answer = fullAnswer()
    answer.sections.openLabRequests.items[0]!.ownProgress = notReceived
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    expect(section('Open lab requests').textContent).not.toContain('Not received')
    cleanup()

    Object.assign(answer.sections.openLabRequests.items[0]!, { orderRoute: null })
    openPatient()
    await summaryShown()
    expect(within(section('Open lab requests')).getByText(`Not received by ${FACILITY_NAME} laboratory yet`).className).toContain('text-warn-ink')
    cleanup()

    // One that went to another laboratory, which declined it, is with nobody; one that waits there is as it should be.
    const route = { id: 'route-1', effectiveState: 'declined', acceptedAt: null, receivingFacility: { id: null, name: 'Demo Laboratory', available: true } }
    for (const [effectiveState, said] of [['declined', true], ['sent', false]] as const) {
      Object.assign(answer.sections.openLabRequests.items[0]!, { orderRoute: { ...route, effectiveState } })
      openPatient()
      await summaryShown()
      expect(section('Open lab requests').textContent?.includes('Not received by')).toBe(said)
      cleanup()
    }
  })

  it('says an open lab request whose progress the laboratory could not give is Ordered, with its progress not available', async () => {
    const answer = fullAnswer()
    answer.sections.openLabRequests.items[0]!.ownProgress = { status: 'unknown', receivedAt: null, collectedAt: null, lastResultAt: null }
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const lab = within(section('Open lab requests')).getByRole('link', { name: /^Malaria parasite smear/ })
    // ownProgressWords' `unknown`, under orderStatusLabel's Ordered, as today.
    expect(within(lab).getByText('Ordered')).toBeTruthy()
    expect(within(lab).getByText(PROGRESS_UNAVAILABLE)).toBeTruthy()
    expect(lab.textContent).not.toContain('Sent to')
  })

  it('says an open lab request put on hold is On hold, never Ordered, with where it was sent', async () => {
    const answer = fullAnswer()
    const receivedAt = '2026-11-18T08:30:00.000Z'
    const item = answer.sections.openLabRequests.items[0]!
    item.status = 'on_hold'
    item.ownProgress = { status: 'received', receivedAt, collectedAt: null, lastResultAt: null }
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const lab = within(section('Open lab requests')).getByRole('link', { name: /^Malaria parasite smear/ })
    // orderStatusLabel says Ordered only for an active request: on hold keeps its own words.
    expect(within(lab).getByText('On hold')).toBeTruthy()
    expect(within(lab).getByText(`Sent to ${FACILITY_NAME} laboratory at ${progressTime(receivedAt)}`)).toBeTruthy()
    expect(lab.textContent).not.toContain('Ordered')
  })

  it('QA 1 Dec 2026: shows the latest vitals without padded decimals, with their High/Low flags and the BMI from one reading', async () => {
    const answer = fullAnswer()
    const reading = { recordedAt: '2026-11-18T08:05:00.000Z', vitalId: VITAL_ID, encounterId: ENCOUNTER_ID, corrected: false }
    answer.sections.latestVitals.measures = {
      ...answer.sections.latestVitals.measures,
      bloodPressure: { ...reading, value: { systolicMmhg: 150, diastolicMmhg: 84 } },
      temperatureC: { ...reading, value: 37.5 },
      pulseBpm: { ...reading, value: 45 },
      oxygenSaturationPercent: { ...reading, value: 97 },
      weightKg: { ...reading, value: 70.5 },
      heightCm: { ...reading, value: 165 },
    } as typeof answer.sections.latestVitals.measures
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const vitals = section('Latest vitals')
    const titled = (text: string) => within(vitals).getByText(text)
    expect(titled('Blood pressure: 150/84 mmHg').textContent).toBe('Blood pressure: 150/84 mmHg High')
    expect(titled('Pulse: 45 bpm').textContent).toBe('Pulse: 45 bpm Low')
    expect(titled('Temperature: 37.5 °C').textContent).toBe('Temperature: 37.5 °C')
    expect(titled('SpO₂: 97%').textContent).toBe('SpO₂: 97%')
    expect(vitals.textContent).toContain('Weight: 70.5 kg')
    fireEvent.click(within(vitals).getByRole('button', { name: /^Show all \(7\)/ }))
    expect(vitals.textContent).toContain('Height: 165 cm')
    // As the vitals form works it out (70.5 / 1.65²), linked to the reading it came from.
    const bmi = within(vitals).getByRole('link', { name: /^BMI: 25\.9 kg\/m²/ })
    expect(bmi.textContent).toContain('Worked out from weight and height')
    expect(bmi.getAttribute('href')).toBe(`/provider/triage/${ENCOUNTER_ID}~${VITAL_ID}`)
  })

  it('flags a latest SpO₂ below 90% Critical, and a temperature and a respiratory rate above the range High', async () => {
    const answer = fullAnswer()
    const reading = { recordedAt: '2026-11-18T08:05:00.000Z', vitalId: VITAL_ID, encounterId: ENCOUNTER_ID, corrected: false }
    answer.sections.latestVitals.measures = {
      ...answer.sections.latestVitals.measures,
      temperatureC: { ...reading, value: 39.5 },
      respiratoryRate: { ...reading, value: 30 },
      oxygenSaturationPercent: { ...reading, value: 88 },
    } as typeof answer.sections.latestVitals.measures
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const vitals = section('Latest vitals')
    const titled = (text: string) => within(vitals).getByText(text)
    // As the vitals entry flags them (ranges.ts): 39.5 °C is at or above 38, 30 breaths/min above 20, 88% below 90.
    expect(titled('Temperature: 39.5 °C').textContent).toBe('Temperature: 39.5 °C High')
    expect(titled('Respiratory rate: 30 breaths/min').textContent).toBe('Respiratory rate: 30 breaths/min High')
    expect(titled('SpO₂: 88%').textContent).toBe('SpO₂: 88% Critical')
    expect(within(titled('SpO₂: 88%')).getByText('Critical')).toBeTruthy()
  })

  it.each([['a child', '2020-04-12', true], ['an adult', '1990-04-12', false], ['someone whose date of birth is not known', undefined, false]])(
    'marks a value and works out the BMI by adults’ ranges, so not for %s', async (_who, dateOfBirth, child) => {
      const answer = fullAnswer()
      const reading = { recordedAt: '2026-11-18T08:05:00.000Z', vitalId: VITAL_ID, encounterId: ENCOUNTER_ID, corrected: false }
      answer.sections.latestVitals.measures = { ...answer.sections.latestVitals.measures, pulseBpm: { ...reading, value: 120 },
        weightKg: { ...reading, value: 20 }, heightCm: { ...reading, value: 110 } } as typeof answer.sections.latestVitals.measures
      api.chartSummary.mockResolvedValue(answer)
      const patient = activePatient()
      const known = { ...patient, lookup: { ...patient.lookup, patient: { ...patient.lookup.patient, dateOfBirth } } }
      staff.activePatient = known
      openPatient()
      await summaryShown()
      const vitals = section('Latest vitals').textContent
      expect(vitals).toContain(child ? 'Pulse: 120 bpm18 Nov' : 'Pulse: 120 bpm High')
      expect(vitals?.includes('BMI: ')).toBe(!child)
      expect(vitals?.includes('High and Low aren’t marked for a child, and the BMI isn’t worked out: the ranges here are for adults.')).toBe(child)
    })

  it('says Corrected on the BMI when the weight or height it comes from was corrected, as their rows say', async () => {
    const answer = fullAnswer()
    const reading = { recordedAt: '2026-11-18T08:05:00.000Z', vitalId: VITAL_ID, encounterId: ENCOUNTER_ID }
    answer.sections.latestVitals.measures = {
      ...answer.sections.latestVitals.measures,
      weightKg: { ...reading, value: 70, corrected: true },
      heightCm: { ...reading, value: 165, corrected: false },
    } as typeof answer.sections.latestVitals.measures
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const bmi = within(section('Latest vitals')).getByRole('link', { name: /^BMI: 25\.7 kg\/m²/ })
    expect(bmi.textContent).toContain('Corrected · Worked out from weight and height')
  })

  it('works out no BMI from a weight and a height taken in different readings', async () => {
    const answer = fullAnswer()
    const reading = { recordedAt: '2026-11-18T08:05:00.000Z', encounterId: ENCOUNTER_ID, corrected: false }
    answer.sections.latestVitals.measures = {
      ...answer.sections.latestVitals.measures,
      weightKg: { ...reading, vitalId: VITAL_ID, value: 70 },
      heightCm: { ...reading, vitalId: 'c0000000-0000-4000-8000-000000000002', value: 165 },
    } as typeof answer.sections.latestVitals.measures
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const vitals = section('Latest vitals')
    expect(vitals.textContent).toContain('Weight: 70 kg')
    expect(vitals.textContent).not.toContain('BMI')
  })

  it('shows no ID, code or permission word anywhere on the page', async () => {
    openPatient()
    await summaryShown()
    const text = document.body.textContent ?? ''
    for (const hidden of [PATIENT_ID, ENCOUNTER_ID, PROBLEM_ID, MEDICINE_ID, LAB_ID, VITAL_ID, RESULT_ID, ALLERGY_ID, FACILITY_ID,
      'B50.9', 'ICD', 'HID-LAB', 'MP-SMEAR', 'ENC-0001', 'ehr.', 'lab.result', 'permission_', 'unavailable', 'leftOut', 'sample_collected']) {
      expect(text).not.toContain(hidden)
    }
    // No en or em dash: each is named by its code point, so none is written here either.
    for (const dash of [0x2013, 0x2014]) expect(text).not.toContain(String.fromCodePoint(dash))
  })

  it('leaves the old Health ID’s allergies to the Allergies card beside it, which says where they come from', async () => {
    const own = { allergies: 'Peanuts', updatedAt: '2024-03-02T09:00:00.000Z', fromOldHealthId: true }
    const answer = fullAnswer()
    Object.assign(answer.sections.allergies!, { patientReported: { source: 'patient_reported', ...own } })
    api.chartSummary.mockResolvedValue(answer)
    api.allergies.mockResolvedValue({ recorded: [], patientReported: own })
    openPatient()
    await summaryShown()
    const card = (await screen.findByRole('heading', { level: 2, name: 'Allergies' })).closest('section')!
    expect(within(card).getByRole('heading', { level: 3, name: 'From the patient’s old Health ID' })).toBeTruthy()
    expect(within(card).getByText('Peanuts')).toBeTruthy()
    expect(summaryCard().textContent).not.toMatch(/Peanuts|reported/i)
  })

  it('keeps the Allergies card on the page when its read is refused, and says to ask the patient', async () => {
    api.allergies.mockRejectedValue(new HidApiError(403, 'Consent required', { code: 'CONSENT_REQUIRED' }))
    openPatient()
    await summaryShown()
    const card = (await screen.findByRole('heading', { level: 2, name: 'Allergies' })).closest('section')!
    expect(within(card).getByText('Allergies can’t be shown. Ask the patient about their allergies.')).toBeTruthy()
  })

  it('says once which parts the role can’t see, and shows none of them empty', async () => {
    api.chartSummary.mockResolvedValue(without(without(fullAnswer(), 'problems', 'permission'), 'allergies', 'permission'))
    openPatient()
    await summaryShown()
    expect(summaryCard().textContent).toContain('Not shown for your role: active problems, allergies.')
    for (const title of ['Active problems', 'Allergies']) expect(within(summaryCard()).queryByRole('region', { name: title })).toBeNull()
    expect(summaryCard().textContent).not.toContain(LEFT_OUT_PERMISSION)
    // The other sections are still shown.
    expect(within(section('Current medicines')).getByRole('link', { name: /^Artemether/ })).toBeTruthy()
  })

  it('gives a receptionist the visits, and one line for the rest', async () => {
    staff.permissions = ['identity.patient.read', 'ehr.encounter.read']
    staff.roles = ['receptionist']
    api.chartSummary.mockResolvedValue((['problems', 'medications', 'allergies', 'latestVitals', 'openLabRequests', 'recentResults'] as const)
      .reduce<Answer>((answer, part) => without(answer, part, 'permission'), fullAnswer()))
    openPatient()
    await summaryShown()
    expect(await visitRow()).toBeTruthy()
    expect(within(summaryCard()).queryAllByRole('region')).toEqual([])
    expect(summaryCard().textContent).toContain('Not shown for your role: active problems, current medicines, allergies, latest vitals, open lab requests, recent lab results.')
  })

  it('says that the results could not be loaded where the laboratory refused them to a role that may see them', async () => {
    // The EHR says 'permission' for any refusal of Lab's, one for this patient alone included.
    api.chartSummary.mockResolvedValue(without(fullAnswer(), 'recentResults', 'permission'))
    openPatient()
    await summaryShown()
    expect(section('Recent lab results').textContent).toBe(`Recent lab results${LEFT_OUT_UNAVAILABLE}`)
    expect(summaryCard().textContent).not.toContain('Not shown for your role')
    cleanup()

    staff.permissions = READS
    openPatient()
    await summaryShown()
    expect(within(summaryCard()).queryByRole('region', { name: 'Recent lab results' })).toBeNull()
    expect(summaryCard().textContent).toContain('Not shown for your role: recent lab results.')
  })

  it('says a section that failed in the contract’s words, and progress that could not be read', async () => {
    const answer = without(fullAnswer(), 'recentResults', 'unavailable')
    answer.sections.medications!.items[0]!.ownProgress = { status: 'unknown', receivedAt: null, dispensedAt: null, reversedAt: null }
    answer.leftOut.push({ section: 'medications.ownProgress', reason: 'unavailable', message: PHARMACY_PROGRESS_UNAVAILABLE })
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    expect(section('Recent lab results').textContent).toBe(`Recent lab results${LEFT_OUT_UNAVAILABLE}`)
    const medicines = section('Current medicines')
    expect(medicines.textContent).toContain(PHARMACY_PROGRESS_UNAVAILABLE)
    expect(within(medicines).getByRole('link', { name: /^Artemether/ }).textContent).toContain(PROGRESS_UNAVAILABLE)
    expect(section('Open lab requests').textContent).not.toContain(LAB_PROGRESS_UNAVAILABLE)
  })

  it('says a section it can’t read as could not be loaded, never in part', async () => {
    const answer = fullAnswer()
    ;(answer.sections.problems.items as unknown[]).push({ id: 'p2' })
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    expect(section('Active problems').textContent).toBe(`Active problems${LEFT_OUT_UNAVAILABLE}`)
  })

  it('says when a list holds only the newest, and where the rest are', async () => {
    const answer = fullAnswer()
    answer.sections.problems.more = true
    answer.sections.recentResults.more = true
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    expect(section('Active problems').textContent).toContain('Only the newest 50 problems are listed here. Open a visit to see all its diagnoses.')
    expect(section('Recent lab results').textContent).toContain('Only the newest 10 results are listed here. Each lab request lists its own results.')
    expect(section('Current medicines').textContent).not.toContain('Only the newest')
    cleanup()

    // Where Lab had more than the summary reads, those listed may not be the newest: never said to be.
    answer.sections.recentResults.complete = false
    openPatient()
    await summaryShown()
    expect(section('Recent lab results').textContent)
      .toContain('This patient has more lab results than the summary can read, so newer ones may be missing here. Each lab request lists its own results.')
    expect(section('Recent lab results').textContent).not.toContain('Only the newest')
  })

  it('shows five rows of a part, and the rest from the keyboard', async () => {
    const answer = fullAnswer()
    const [first] = answer.sections.problems.items
    answer.sections.problems.items = Array.from({ length: 7 }, (_, at) => ({ ...first!, id: `problem-${at}`, display: `Problem ${at + 1}` }))
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const problems = section('Active problems')
    expect(within(problems).getAllByRole('listitem')).toHaveLength(5)
    const show = within(problems).getByRole('button', { name: 'Show all (7) Active problems' })
    expect(show.getAttribute('aria-expanded')).toBe('false')
    show.focus()
    fireEvent.click(show)
    expect(within(problems).getAllByRole('listitem')).toHaveLength(7)
    // The focus goes on from where the list ended: the sixth row.
    expect(document.activeElement).toBe(within(problems).getByRole('link', { name: /^Problem 6/ }))
    fireEvent.click(within(problems).getByRole('button', { name: 'Show less Active problems' }))
    expect(within(problems).getAllByRole('listitem')).toHaveLength(5)
    // Five or fewer have no button.
    expect(within(section('Current medicines')).queryByRole('button')).toBeNull()
  })

  it.each([
    ['404 from an EHR before the chart summary', NOT_FOUND],
    ['a 503', new HidApiError(503, 'Service Unavailable', { code: 'SERVICE_UNAVAILABLE' })],
    ['no answer in time', new HidApiError(408, 'Timeout', { code: 'REQUEST_TIMEOUT' })],
    ['an answer for another patient', null],
  ])('keeps the visits, says that the summary could not be loaded and offers Try again on %s', async (_case, failure) => {
    if (failure) api.chartSummary.mockRejectedValue(failure)
    else api.chartSummary.mockResolvedValue({ ...fullAnswer(), patientId: 'another-patient' })
    openPatient()
    expect(await screen.findByText('Couldn’t load the chart summary')).toBeTruthy()
    expect(await visitRow()).toBeTruthy()
    expect(summaryCard().textContent).not.toContain('Read at')
    // Asked once: the page asks again only when it is told to, after today's access re-check.
    expect(api.chartSummary).toHaveBeenCalledTimes(1)
    api.chartSummary.mockResolvedValue(fullAnswer())
    api.lookupPatient.mockClear()
    const again = within(summaryCard()).getByRole('button', { name: 'Try again' })
    again.focus()
    fireEvent.click(again)
    await summaryShown()
    expect(api.lookupPatient).toHaveBeenCalledTimes(1)
    expect(section('Active problems').textContent).toContain('Malaria')
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Chart summary'))
  })

  it('shows the visits while the summary is still being read', async () => {
    api.chartSummary.mockReturnValue(new Promise(() => {}))
    openPatient()
    expect(await visitRow()).toBeTruthy()
    expect(within(summaryCard()).getByRole('status', { name: 'Loading the chart summary' })).toBeTruthy()
  })

  it('shows no card, and asks for nothing, while the staff site may not make the call', async () => {
    boundary.open = false
    openPatient()
    expect(await visitRow()).toBeTruthy()
    expect(api.chartSummary).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Chart summary' })).toBeNull()
    expect(document.body.textContent).not.toContain('chart summary')
  })

  it('Refresh re-checks access, then reads the summary again', async () => {
    openPatient()
    await summaryShown()
    await visitRow()
    api.lookupPatient.mockClear()
    const answer = fullAnswer()
    answer.sections.problems.items[0]!.display = 'Typhoid fever'
    api.chartSummary.mockResolvedValue(answer)
    fireEvent.click(within(summaryCard()).getByRole('button', { name: 'Refresh' }))
    expect(await within(section('Active problems')).findByRole('link', { name: /^Typhoid fever/ })).toBeTruthy()
    expect(api.lookupPatient).toHaveBeenCalledTimes(1)
    expect(api.lookupPatient.mock.invocationCallOrder[0]!).toBeLessThan(api.chartSummary.mock.invocationCallOrder[1]!)
  })

  it('says when it was read, and with its day once that day is over; a failed Refresh stands under the title and says it too', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-18T07:34:10Z'), toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      openPatient()
      await summaryShown()
      expect(within(summaryCard()).getByText('Read at 08:34')).toBeTruthy()

      vi.setSystemTime(new Date('2026-11-18T10:10:00Z'))
      api.chartSummary.mockRejectedValue(new HidApiError(503, 'Service Unavailable', { code: 'SERVICE_UNAVAILABLE' }))
      fireEvent.click(within(summaryCard()).getByRole('button', { name: 'Refresh' }))
      const failed = (await screen.findByText('Couldn’t refresh the chart summary')).closest('[role="alert"]') as HTMLElement
      expect(failed.textContent).toContain('The chart below was read at 08:34.')
      // The chart stays, below the message, and still says when it was read.
      expect(failed.compareDocumentPosition(section('Active problems'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      expect(within(section('Active problems')).getByRole('link', { name: /^Malaria/ })).toBeTruthy()
      expect(within(summaryCard()).getByText('Read at 08:34')).toBeTruthy()

      vi.setSystemTime(new Date('2026-11-19T06:00:00Z'))
      act(() => { vi.advanceTimersByTime(60_000) })
      expect(within(summaryCard()).getByText('Read at 18 Nov 2026, 08:34')).toBeTruthy()
    } finally { vi.useRealTimers() }
  })

  it.each([['CONSENT_REQUIRED', 403], ['NOT_FOUND', 404]])('takes the chart away where Refresh is refused: %s', async (code, status) => {
    openPatient()
    await summaryShown()
    api.chartSummary.mockRejectedValue(new HidApiError(status, 'Refused', { code }))
    fireEvent.click(within(summaryCard()).getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('Couldn’t load the chart summary')).toBeTruthy()
    expect(within(summaryCard()).queryAllByRole('region')).toEqual([])
    expect(summaryCard().textContent).not.toContain('Read at')
    expect(within(summaryCard()).getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('asks nothing of a role the call is not open to, and keeps today’s page for it', async () => {
    staff.permissions = ['identity.patient.read', 'identity.consent.write']
    openPatient()
    await screen.findByText('You have access')
    await act(async () => {})
    expect(api.chartSummary).not.toHaveBeenCalled()
    expect(api.encounters).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Chart summary' })).toBeNull()
  })

  it('asks nothing under emergency access', async () => {
    staff.activePatient = activePatient('emergency')
    openPatient()
    await screen.findByText('Emergency access')
    await act(async () => {})
    expect(api.chartSummary).not.toHaveBeenCalled()
  })

  it.each([
    ['a diagnosis-only role', 'ehr.diagnosis.read'],
    ['a laboratory role', 'ehr.lab-request.read'],
  ])('shows %s its rows with no link into Consultation, which it cannot open', async (_role, permission) => {
    staff.permissions = ['identity.patient.read', permission]
    const answer = fullAnswer()
    answer.sections.problems.more = true
    answer.sections.openLabRequests.more = true
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    for (const [title, row] of [['Active problems', 'Malaria'], ['Current medicines', 'Artemether and lumefantrine'],
      ['Open lab requests', 'Malaria parasite smear'], ['Recent lab results', 'Full blood count']] as const) {
      expect(section(title).textContent).toContain(row)
      expect(within(section(title)).queryAllByRole('link')).toEqual([])
    }
    // Where the rest are is not said as a visit to open: Consultation does not open for this role.
    expect(section('Active problems').textContent).toContain('Only the newest 50 problems are listed here.')
    expect(section('Active problems').textContent).not.toContain('Open a visit')
    expect(section('Open lab requests').textContent).not.toContain('Open a visit')
    expect(api.encounters).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Visits here' })).toBeNull()
  })

  it.each([
    ['withdrawn', 'Changed or stopped by the prescribing team'],
    ['sent_elsewhere', 'Sent to another pharmacy by the prescribing team'],
    ['accepted', 'Received'],
  ])('says a medicine the pharmacy answered %s in plain words, not as progress not available', async (status, words) => {
    const answer = fullAnswer()
    answer.sections.medications.items[0]!.status = 'on_hold'
    answer.sections.medications.items[0]!.ownProgress = { status, receivedAt: '2026-11-18T09:00:00.000Z', acceptedAt: null, dispensedAt: null, reversedAt: null }
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const medicine = within(section('Current medicines')).getByRole('link', { name: /^Artemether/ })
    expect(medicine.textContent).toContain(words)
    expect(medicine.textContent).not.toContain(PROGRESS_UNAVAILABLE)
    expect(section('Current medicines').textContent).not.toContain(status)
  })

  it('says a medicine a pharmacist accepted (ORD-4, Release B) as Accepted with its time', async () => {
    const answer = fullAnswer()
    answer.sections.medications.items[0]!.ownProgress = { status: 'accepted', receivedAt: '2026-11-18T09:00:00.000Z',
      acceptedAt: '2026-11-18T09:52:00.000Z', dispensedAt: null, reversedAt: null }
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    const medicine = within(section('Current medicines')).getByRole('link', { name: /^Artemether/ })
    expect(medicine.textContent).toContain('Accepted')
    expect(medicine.textContent).not.toContain(PROGRESS_UNAVAILABLE)
  })

  describe('an order sent to another facility', () => {
    const NONE = { status: 'not_received', receivedAt: null, collectedAt: null, lastResultAt: null }
    const ROUTE = { id: 'route-1', reference: 'AB12CD34', kind: 'lab_request', version: 1, effectiveState: 'sent', createdAt: null,
      receivingFacility: { id: 'facility-2', name: 'Corner Laboratory', available: true }, respondBy: '2026-11-25T08:00:00.000Z', acceptedAt: null as string | null,
      completedAt: null as string | null, endedAt: null as string | null, endedKind: null as string | null, declineReason: null as string | null, acceptLocked: false, resendAllowed: false }
    const accepted = { acceptedAt: '2026-11-19T08:00:00.000Z' }
    const ended = { ...accepted, effectiveState: 'completed', completedAt: '2026-11-20T08:00:00.000Z' }

    it.each([
      ['sent', {}, 'Sent to Corner Laboratory: waiting for it to accept, until 25 Nov 2026, 09:00.', false],
      ['accepted', { ...accepted, effectiveState: 'accepted' }, 'Accepted by Corner Laboratory on 19 Nov 2026.', false],
      ['released', ended, 'Results released by Corner Laboratory on 20 Nov 2026.', false],
      ['released for someone else', { ...ended, endedKind: 'wrong_patient' }, 'Corner Laboratory reports that the results it released belong to someone else, and has ended it. Do not use them.', true],
      ['declined', { effectiveState: 'declined', declineReason: 'test_not_offered' }, 'Declined by Corner Laboratory: This test isn’t offered. Send it elsewhere.', true],
    ])('says a lab request %s in the Orders card’s words', async (_state, change, words, caution) => {
      const answer = fullAnswer()
      Object.assign(answer.sections.openLabRequests.items[0]!, { ownProgress: NONE, orderRoute: { ...ROUTE, ...change } })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      const row = within(section('Open lab requests')).getByRole('link', { name: /^Malaria parasite smear/ })
      expect(within(row).getByText(words).className.includes('text-warn-ink')).toBe(caution)
      expect(row.textContent).not.toContain('AB12CD34')
    })

    it.each([['no route', null], ['a route left out', undefined], ['a route it can’t read', { effectiveState: 'sent' }]])('says nothing of another facility for %s', async (_case, orderRoute) => {
      const answer = fullAnswer()
      Object.assign(answer.sections.openLabRequests.items[0]!, { orderRoute })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      expect(section('Open lab requests').textContent).toMatch(/^Open lab requestsMalaria parasite smearUrgentSample taken [^S]*Ordered$/)
    })

    it.each([['left out', undefined], ['it can’t read', { effectiveState: 'sent' }]])(
      'says that where it was sent could not be loaded for a route %s, unless this hospital’s laboratory has it', async (_case, orderRoute) => {
        const answer = fullAnswer()
        const [first] = answer.sections.openLabRequests.items
        answer.sections.openLabRequests.items = [NONE, { ...NONE, status: 'unknown' }, { ...NONE, status: 'received' }]
          .map((ownProgress, at) => ({ ...first!, id: `request-${at}`, ownProgress, ...(orderRoute ? { orderRoute } : {}) }))
        api.chartSummary.mockResolvedValue(answer)
        openPatient()
        await summaryShown()
        const rows = within(section('Open lab requests')).getAllByRole('listitem')
        expect(rows.map(row => row.textContent?.includes('Where this was sent could not be loaded. Open the request to check.'))).toEqual([true, true, false])
      })

    it('never folds away a lab request with a warning', async () => {
      const answer = fullAnswer()
      const [first] = answer.sections.openLabRequests.items
      const change: Record<number, object> = { 6: { ownProgress: NONE, orderRoute: { ...ROUTE, ...ended, endedKind: 'wrong_patient' } }, 7: { ownProgress: NONE, orderRoute: null } }
      answer.sections.openLabRequests.items = Array.from({ length: 8 }, (_, at) => ({ ...first!, id: `request-${at}`, testDisplay: `Test ${at + 1}`, ...change[at] }))
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      const labs = section('Open lab requests')
      expect(within(labs).getAllByRole('listitem').map(row => /^Test \d/.exec(row.textContent ?? '')?.[0])).toEqual(['Test 1', 'Test 2', 'Test 3', 'Test 4', 'Test 5', 'Test 7', 'Test 8'])
      expect(labs.textContent).toContain('Do not use them.')
      expect(within(labs).getByRole('button', { name: /^Show all \(8\)/ })).toBeTruthy()
    })

    it('never folds away a medicine that another pharmacy gave to someone else', async () => {
      const answer = fullAnswer()
      const [first] = answer.sections.medications.items
      answer.sections.medications.items = Array.from({ length: 7 }, (_, at) => ({ ...first!, id: `medicine-${at}`,
        orderRoute: at === 6 ? { ...ROUTE, ...ended, kind: 'prescription', endedKind: 'wrong_patient' } : null }))
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      expect(within(section('Current medicines')).getAllByRole('listitem')).toHaveLength(6)
      expect(section('Current medicines').textContent).toContain('dispensed this to someone who was not')
    })

    it('says where a medicine went once the answer carries its route', async () => {
      const answer = fullAnswer()
      Object.assign(answer.sections.medications.items[0]!, { ownProgress: { status: 'sent_elsewhere' },
        orderRoute: { ...ROUTE, ...ended, kind: 'prescription', receivingFacility: { ...ROUTE.receivingFacility, name: 'Corner Pharmacy' } } })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      expect(section('Current medicines').textContent).toContain('Dispensed by Corner Pharmacy on 20 Nov 2026.')
      expect(section('Current medicines').textContent).toContain('Sent to Corner Pharmacy by the prescribing team')
    })
  })

  describe('a recent result', () => {
    type Result = Full['sections']['recentResults']['items'][number]
    async function shown(change: Partial<Result['fields']>, item: Record<string, unknown> = {}) {
      const answer = fullAnswer()
      const [result] = answer.sections.recentResults.items
      Object.assign(result!, { fields: { ...result!.fields, ...change } }, item)
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      return section('Recent lab results').querySelector('li') as HTMLElement
    }

    it.each([['critical_candidate', 'Critical'], ['high', 'High'], ['low', 'Low'], ['abnormal', 'Abnormal'], ['panic', 'Flagged']])(
      'shows its value, unit, range and the laboratory’s own flag: %s', async (recordedFlag, words) => {
        const row = await shown({ numericValue: '7.9', unit: 'mmol/L', referenceRange: '3.5 to 5.1', recordedFlag })
        expect(row.textContent).toMatch(new RegExp(`^Full blood count7.9mmol/L${words}Reference range: 3.5 to 5.1Released 17 Nov 2026, \\d\\d:05$`))
      })

    it.each([['normal', ''], ['unknown', 'Flag not set'], [undefined, 'Flag not set']])('never works out a flag of its own: %s', async (recordedFlag, words) => {
      const row = await shown({ numericValue: '99', recordedFlag })
      expect(row.textContent).toMatch(new RegExp(`^Full blood count99g/dL${words}Reference range: 12 to 16Released`))
    })

    it('says that a number has no unit, and nothing of it for a text', async () => {
      expect((await shown({ numericValue: '7.9', unit: null })).textContent).toMatch(/^Full blood count7.9unit not recordedReference range/)
      cleanup()
      expect((await shown({ numericValue: null, textValue: 'Not seen', unit: null })).textContent).toMatch(/^Full blood countNot seenReference range/)
    })

    it('says that it was corrected, and why', async () => {
      const row = await shown({ revisionKind: 'correction', correctionReason: 'Sample was mislabelled' })
      expect(row.textContent).toContain('Corrected: Sample was mislabelled')
    })

    it('says that only the start of a long text is shown', async () => {
      const row = await shown({ resultType: 'text', numericValue: null, unit: null, referenceRange: null, textValue: `Growth of ${'organism '.repeat(30)}not seen` })
      expect(row.textContent).toContain('organism …')
      expect(row.textContent).toContain('Only the start is shown. Read all of it on its lab request.')
      expect(row.textContent).not.toContain('not seen')
    })

    it('has no link today, as the answer names no lab request, and one once it does', async () => {
      expect(within(await shown({})).queryByRole('link')).toBeNull()
      cleanup()
      const row = await shown({}, { labRequestId: LAB_ID, encounterId: ENCOUNTER_ID })
      expect(within(row).getByRole('link').getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}/orders/laboratory/${LAB_ID}`)
    })

    it('says that one is being corrected, and never its value', async () => {
      const row = await shown({ numericValue: '2.1', recordedFlag: 'critical_candidate' }, { underCorrection: true })
      expect(row.textContent).toMatch(/^Full blood countThe lab is correcting this result. Check with the lab before you use it.Released 17 Nov 2026/)
      expect(row.textContent).not.toContain('2.1')
      expect(row.textContent).not.toContain('Critical')
    })

    it.each(['critical_candidate', 'critical_high'])('never folds away one that is critical, or has a flag not known here: %s', async recordedFlag => {
      const answer = fullAnswer()
      const [first] = answer.sections.recentResults.items
      answer.sections.recentResults.items = Array.from({ length: 8 }, (_, at) => ({ ...first!, id: `result-${at}`, title: `Test ${at + 1}`,
        fields: { ...first!.fields, recordedFlag: at === 6 ? recordedFlag : 'normal' } }))
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      const results = section('Recent lab results')
      expect(within(results).getAllByRole('listitem').map(row => /^Test \d/.exec(row.textContent ?? '')?.[0])).toEqual(['Test 1', 'Test 2', 'Test 3', 'Test 4', 'Test 5', 'Test 7'])
      fireEvent.click(within(results).getByRole('button', { name: /^Show all \(8\)/ }))
      expect(document.activeElement?.textContent).toMatch(/^Test 6/)
    })
  })

  it('lists apart a medicine that starts later and one whose course should have ended', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-20T08:00:00Z'), toFake: ['Date'] })
    try {
      const answer = fullAnswer()
      const [first] = answer.sections.medications.items
      const medicine = (display: string, change: object) => ({ ...first!, id: display, medicationDisplay: display, startsOn: null as never, ...change })
      answer.sections.medications = { more: true, items: [medicine('Later', { startsOn: '2026-12-01' }), medicine('Now', {}),
        medicine('Ended', { endsOn: '2026-11-19' }), medicine('Seven days', { createdAt: '2025-11-04T08:00:00.000Z', durationValue: 7, durationUnit: 'day', refillsAllowed: 0 })] }
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      expect(within(section('Current medicines')).getAllByRole('listitem').map(row => row.textContent?.slice(0, 3))).toEqual(['Now'])
      expect(section('Starts 1 Dec 2026').textContent).toContain('Later')
      const over = section('Course should have ended')
      expect(within(over).getByRole('link', { name: /^Ended/ })).toBeTruthy()
      expect(over.textContent).toContain('written 4 Nov 2025 · for 7 days')
      // Said once, where one not listed would matter.
      expect(summaryCard().textContent?.match(/Only the newest 50 prescriptions are listed here/g)).toHaveLength(1)
      expect(section('Current medicines').textContent).toContain('Only the newest 50 prescriptions are listed here')
      cleanup()

      // With none current among them, an older one may be: never said as none.
      answer.sections.medications.items = answer.sections.medications.items.filter(item => item.id !== 'Now')
      openPatient()
      await summaryShown()
      expect(section('Current medicines').textContent).toBe('Current medicinesNone of the newest 50 prescriptions is current. Older ones are not listed here. '
        + 'Open a visit to see them, and ask what the patient is taking.')
      cleanup()

      answer.sections.medications.more = false
      openPatient()
      await summaryShown()
      expect(section('Current medicines').textContent).toContain('No current medicines prescribed at this facility.')
    } finally { vi.useRealTimers() }
  })

})

describe('Reading the chart summary', () => {
  it('takes a course as over the day after its last, and never by the length of one fill', () => {
    const course = { startsOn: '2026-03-01', endsOn: null, createdAt: '2026-02-20T08:00:00.000Z', length: { durationValue: 7, durationUnit: 'day' as const } }
    expect(courseState(course, '2026-02-28')).toBe('later')
    expect(courseState(course, '2026-03-07')).toBe('current')
    expect(courseState(course, '2026-03-08')).toBe('ended')
    expect(courseState({ ...course, length: null }, '2027-03-08')).toBe('current')
    expect(courseState({ ...course, length: null, endsOn: '2026-03-08' }, '2026-03-08')).toBe('current')
    for (const refillsAllowed of [3, undefined]) {
      const answer = fullAnswer()
      Object.assign(answer.sections.medications.items[0]!, { durationValue: 7, durationUnit: 'day', refillsAllowed })
      const summary = parseChartSummary(answer, PATIENT_ID)
      expect(summary.medications.shown && summary.medications.value.items[0]!.length).toBeNull()
    }
  })

  it('never cuts a text result inside a word or a number', () => {
    expect(shortText('No growth after 48 hours')).toEqual({ text: 'No growth after 48 hours', cut: false })
    expect(shortText('Hb 12\nWBC 5\nPLT 200\nMCV 80')).toEqual({ text: 'Hb 12\nWBC 5\nPLT 200 …', cut: true })
    const { text, cut } = shortText(`${'a'.repeat(157)} 12345`)
    expect([text, cut]).toEqual([`${'a'.repeat(157)} …`, true])
    expect(shortText('b'.repeat(400)).text).toBe(`${'b'.repeat(160)} …`)
  })

  it('reads a section neither answered nor listed as left out as could not be loaded', () => {
    const { recentResults: _dropped, ...sections } = fullAnswer().sections
    const summary = parseChartSummary({ ...fullAnswer(), sections }, PATIENT_ID)
    expect(summary.recentResults).toEqual({ shown: false, message: LEFT_OUT_UNAVAILABLE })
  })

  it('shows the contract’s sentence by reason when the answer’s own is not one of them', () => {
    const answer = { ...without(fullAnswer(), 'problems', 'permission') }
    answer.leftOut = [{ section: 'problems', reason: 'permission', message: 'PERMISSION_DENIED ehr.diagnosis.read' }]
    expect(parseChartSummary(answer, PATIENT_ID).problems).toEqual({ shown: false, message: LEFT_OUT_PERMISSION })
  })

  it('reads an item’s progress not known here as not available, and none before ORD-3 as nothing', () => {
    const answer = fullAnswer()
    answer.sections.openLabRequests.items[0]!.ownProgress = { status: 'teleported', receivedAt: null, collectedAt: null, lastResultAt: null }
    answer.sections.medications.items[0]!.ownProgress = undefined
    const summary = parseChartSummary(answer, PATIENT_ID)
    expect(summary.openLabRequests.shown && summary.openLabRequests.value.items[0]!.ownProgress?.status).toBe('unknown')
    expect(summary.medications.shown && summary.medications.value.items[0]!.ownProgress).toBeNull()
  })

  it.each(['withdrawn', 'sent_elsewhere', 'accepted'])('reads the live pharmacy answer %s as itself, not as unknown', status => {
    const answer = fullAnswer()
    answer.sections.medications.items[0]!.ownProgress = { status, receivedAt: '2026-11-18T09:00:00.000Z', dispensedAt: null, reversedAt: null }
    const summary = parseChartSummary(answer, PATIENT_ID)
    expect(summary.medications.shown && summary.medications.value.items[0]!.ownProgress).toEqual(
      { status, receivedAt: '2026-11-18T09:00:00.000Z', acceptedAt: null, dispensedAt: null, reversedAt: null })
  })

  it('throws on an answer that is not a chart summary for this patient', () => {
    expect(() => parseChartSummary(null, PATIENT_ID)).toThrow()
    expect(() => parseChartSummary({ patientId: PATIENT_ID }, PATIENT_ID)).toThrow()
    expect(() => parseChartSummary({ ...fullAnswer(), patientId: 'another-patient' }, PATIENT_ID)).toThrow()
  })
})

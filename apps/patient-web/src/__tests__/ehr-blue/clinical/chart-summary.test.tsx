import type * as Contracts from '@hid/contracts'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PatientsWorkspace } from '../../../ehr-blue/clinical/patients/PatientsWorkspace'
import {
  LAB_PROGRESS_UNAVAILABLE, LEFT_OUT_PERMISSION, LEFT_OUT_UNAVAILABLE, PHARMACY_PROGRESS_UNAVAILABLE, courseState, noEndRecorded, parseChartSummary, shortText, timeMayHavePassed,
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

/** What Lane D's fields add where nothing is being corrected and every request was checked. */
const CORRECTING_NONE = { beingCorrected: { items: [], more: false } }
const ALL_CHECKED = { finished: { items: [], count: 0, more: false }, finishedKnown: true, allRead: true }

/** A full answer as today's backend gives it, shaped as the contract's example (EHR-C4), with fictional values. */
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
      recentResults: { items: [{ id: RESULT_ID, version: '1', title: 'Full blood count', recordedAt: '2026-11-17T11:05:00.000Z', effectiveAt: '2026-11-17T08:05:00.000Z' as string | null, fields: { test: 'Full blood count', codeSystem: 'HID-LAB', code: 'FBC', specimen: 'blood', resultType: 'numeric', numericValue: '12.1' as string | null, textValue: null as string | null, unit: 'g/dL' as string | null, referenceRange: '12 to 16' as string | null, recordedFlag: 'normal', revisionKind: 'original', correctionReason: null as string | null } }], more: false, complete: true },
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
    api.chartSummary.mockResolvedValue({ ...answer, sections: { ...answer.sections, problems: none, medications: none, openLabRequests: { ...none, ...ALL_CHECKED },
      recentResults: { ...none, complete: true, ...CORRECTING_NONE }, latestVitals: { facilityId: FACILITY_ID, measures: {} } } })
    openPatient()
    await summaryShown()
    expect(summaryCard().textContent).toContain('Ask the patient about anything from elsewhere')
    expect(section('Active problems').textContent).toBe('Active problemsNo active problems recorded at this facility.')
    expect(section('Current medicines').textContent).toBe('Current medicinesNo current medicines prescribed at this facility. Ask what the patient is taking.')
    expect(section('Latest vitals').textContent).toBe('Latest vitalsNo vitals recorded at this facility yet.')
    expect(section('Open lab requests').textContent).toBe('Open lab requestsNo open lab requests from this facility.')
    expect(section('Recent lab results').textContent)
      .toBe('Recent lab resultsNo released lab result to show from this facility’s laboratory. A result from another laboratory is on its lab request.')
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
    ['2026-03-03', '2026-03-08', 'Twice a day · 3 Mar 2026 to 8 Mar 2026'], ['2026-03-03', null, 'Twice a day · from 3 Mar 2026'],
    [null, '2026-03-08', 'Twice a day · until 8 Mar 2026'], [null, null, 'Twice a day'],
  ])('says when a medicine is for, and always when it was written: %s to %s', async (startsOn, endsOn, words) => {
    const answer = fullAnswer()
    Object.assign(answer.sections.medications.items[0]!, { startsOn, endsOn, createdAt: '2026-03-03T08:20:00.000Z' })
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    // One that is over is listed apart, with the same words.
    expect(section(endsOn ? 'Prescribed time has passed' : 'Current medicines').textContent).toContain(`${words}Written 3 Mar 2026After food`)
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
      .toContain('Not all lab results could be read, so newer ones may be missing here. Each lab request lists its own results.')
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
      expect(within(summaryCard()).getByText('Read on 18 Nov at 08:34')).toBeTruthy()
      expect(failed.textContent).toContain('The chart below was read on 18 Nov at 08:34.')

      vi.setSystemTime(new Date('2027-01-01T06:00:00Z'))
      act(() => { vi.advanceTimersByTime(60_000) })
      expect(within(summaryCard()).getByText('Read on 18 Nov 2026 at 08:34')).toBeTruthy()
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
      // Still open: the other laboratory may have marked all its results as errors.
      ['back', ended, 'Results came back from Corner Laboratory on 20 Nov 2026. Open the request to check them.', false],
      ['back on a day not known', { ...ended, completedAt: null }, 'Results came back from Corner Laboratory. Open the request to check them.', false],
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

    it('never says that results are ready on an open request whose route is completed, but to check them; a finished one says only that they came back', async () => {
      const answer = fullAnswer()
      const [first] = answer.sections.openLabRequests.items
      const orderRoute = { ...ROUTE, ...ended }
      Object.assign(answer.sections.openLabRequests, { ...ALL_CHECKED, items: [{ ...first!, ownProgress: NONE, orderRoute }],
        finished: { items: [{ ...first!, id: 'done-1', testDisplay: 'Finished 1', ownProgress: NONE, orderRoute }], count: 1, more: false } })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      const open = within(section('Open lab requests')).getByRole('link', { name: /^Malaria parasite smear/ })
      expect(open.textContent).toContain('Results came back from Corner Laboratory on 20 Nov 2026. Open the request to check them.')
      expect(open.textContent).not.toMatch(/results? (released|ready|are back)/i)
      const finished = within(section('Open lab requests')).getByRole('link', { name: /^Finished 1/ })
      expect(finished.textContent).toContain('Results came back from Corner Laboratory on 20 Nov 2026.')
      expect(finished.textContent).not.toContain('Open the request')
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
      answer.sections.medications.items = Array.from({ length: 22 }, (_, at) => ({ ...first!, id: `medicine-${at}`,
        orderRoute: at === 21 ? { ...ROUTE, ...ended, kind: 'prescription', endedKind: 'wrong_patient' } : null }))
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      expect(within(section('Current medicines')).getAllByRole('listitem')).toHaveLength(21)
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

    it.each([
      ['another day', '2026-11-12T11:05:00.000Z', /Sample taken 12 Nov 2026Released 17 Nov 2026/],
      ['the day before by the clock in Lagos, the same day in UTC', '2026-11-16T22:30:00.000Z', /Sample taken 16 Nov 2026Released 17 Nov 2026/],
      ['no recorded day', null, /Sample date not recordedReleased 17 Nov 2026/],
      ['the day of its release', '2026-11-16T23:30:00.000Z', null],
      ['a day the answer doesn’t say', undefined, null],
      ['a day that can’t be read', 'soon', null],
    ])('says when its sample was taken: %s', async (_case, effectiveAt, words) => {
      const row = await shown({}, { effectiveAt })
      if (words) expect(row.textContent).toMatch(words)
      else expect(row.textContent).not.toMatch(/sample/i)
    })

    it.each([['critical_candidate', 'Possibly critical'], ['high', 'High'], ['low', 'Low'], ['abnormal', 'Abnormal'], ['panic', 'Flagged. Ask the lab.']])(
      'shows its value, unit, range and the laboratory’s own flag: %s', async (recordedFlag, words) => {
        const row = await shown({ numericValue: '7.9', unit: 'mmol/L', referenceRange: '3.5 to 5.1', recordedFlag })
        expect(row.textContent).toMatch(new RegExp(`^Full blood count7.9mmol/L${words}Reference range: 3.5 to 5.1Released 17 Nov 2026, \\d\\d:05$`))
        if (recordedFlag === 'critical_candidate') expect(within(row).getByText(words).className).toContain('text-danger-ink')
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

    it('keeps its red mark without a value', async () => {
      const row = await shown({ numericValue: null, textValue: null, recordedFlag: 'critical_candidate' })
      expect(row.textContent).toMatch(/^Full blood countNot recordedPossibly criticalReference range/)
      expect(within(row).getByText('Possibly critical').className).toContain('text-danger-ink')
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

    it('sends to its lab request only where that opens for the role', async () => {
      const long = { numericValue: null, unit: null, textValue: 'organism '.repeat(30), recordedFlag: 'panic' }
      const ids = { labRequestId: LAB_ID, encounterId: ENCOUNTER_ID }
      const row = await shown(long, ids)
      expect(within(row).getByRole('link').textContent).toContain('Flagged. Open the result.')
      expect(row.textContent).toContain('Read all of it on its lab request.')
      cleanup()

      staff.permissions = ALL.filter(permission => permission !== 'ehr.encounter.read')
      const closed = await shown(long, ids)
      expect(within(closed).queryByRole('link')).toBeNull()
      expect(closed.textContent).toContain('Flagged. Ask the lab.')
      expect(closed.textContent).toContain('Only the start is shown. Ask the lab for all of it.')
    })

    it('has no link today, as the answer names no lab request, and one once it does', async () => {
      expect(within(await shown({})).queryByRole('link')).toBeNull()
      cleanup()
      const row = await shown({}, { labRequestId: LAB_ID, encounterId: ENCOUNTER_ID })
      expect(within(row).getByRole('link').getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}/orders/laboratory/${LAB_ID}`)
    })

    it.each([
      ['possibly critical, which comes first', { recordedFlag: 'critical_candidate' }, ['Test 7', 'Test 1', 'Test 2', 'Test 3', 'Test 4']],
      ['with a flag not known here', { recordedFlag: 'critical_high' }, ['Test 1', 'Test 2', 'Test 3', 'Test 4', 'Test 5', 'Test 7']],
      ['without a flag', { recordedFlag: undefined }, ['Test 1', 'Test 2', 'Test 3', 'Test 4', 'Test 5', 'Test 7']],
      ['whose flag is not set', { recordedFlag: 'unknown' }, ['Test 1', 'Test 2', 'Test 3', 'Test 4', 'Test 5', 'Test 7']],
      ['without a unit', { unit: null }, ['Test 1', 'Test 2', 'Test 3', 'Test 4', 'Test 5', 'Test 7']],
    ])('never folds away one %s', async (_case, change, titles) => {
      const answer = fullAnswer()
      const [first] = answer.sections.recentResults.items
      answer.sections.recentResults.items = Array.from({ length: 8 }, (_, at) => ({ ...first!, id: `result-${at}`, title: `Test ${at + 1}`,
        fields: { ...first!.fields, ...(at === 6 ? change as object : {}) } }))
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      const results = section('Recent lab results')
      expect(within(results).getAllByRole('listitem').map(row => /^Test \d/.exec(row.textContent ?? '')?.[0])).toEqual(titles)
      fireEvent.click(within(results).getByRole('button', { name: /^Show all \(8\)/ }))
      expect(document.activeElement?.textContent).toMatch(titles[0] === 'Test 7' ? /^Test 5/ : /^Test 6/)
    })
  })

  describe('a result being corrected', () => {
    const CORRECTING = { id: 'c1', title: 'Potassium', recordedAt: '2026-11-16T11:05:00.000Z', releasedInError: false, labRequestId: LAB_ID, encounterId: ENCOUNTER_ID }
    async function shown(recentResults: object) {
      const answer = fullAnswer()
      Object.assign(answer.sections.recentResults, recentResults)
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      return section('Recent lab results')
    }

    it('stands apart from the released ones, opens its request and never shows a value', async () => {
      const results = await shown({ beingCorrected: { items: [{ ...CORRECTING, fields: { numericValue: '6.9', recordedFlag: 'critical_candidate' } }], more: false } })
      const apart = within(results).getByRole('list', { name: 'Results being corrected' })
      expect(apart.textContent).toMatch(/^PotassiumBeing corrected. The lab is correcting this result. Check with the lab before you use it.Released 16 Nov 2026, \d\d:05$/)
      expect(within(apart).getByRole('link').getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}/orders/laboratory/${LAB_ID}`)
      expect(apart.textContent).not.toContain('Full blood count')
      expect(results.textContent).toContain('Full blood count')
      expect(results.textContent).not.toMatch(/6\.9|critical|may be missing/i)
    })

    it.each([['2026-11-12T11:05:00.000Z', /Sample taken 12 Nov 2026Released 16 Nov 2026/], [null, /Sample date not recordedReleased 16 Nov 2026/]])(
      'says when its sample was taken: %s', async (collectedAt, words) => {
        const results = await shown({ beingCorrected: { items: [{ ...CORRECTING, collectedAt }], more: false } })
        expect(within(results).getByRole('list', { name: 'Results being corrected' }).textContent).toMatch(words)
      })

    it('says that a released version marked as an error is not to be used', async () => {
      const results = await shown({ beingCorrected: { items: [{ ...CORRECTING, releasedInError: true }], more: true } })
      expect(results.textContent).toContain('PotassiumThe lab has marked this result as an error and is preparing a new one. Don’t use the old one.')
      expect(results.textContent).toContain('More results are being corrected than are listed here.')
      cleanup()
      expect((await shown({ items: [], beingCorrected: { items: [], more: true } })).textContent).toMatch(/More results are being corrected than are listed here\.(?!.*No released lab result)/)
    })

    it.each([
      ['while there is one', { beingCorrected: { items: [CORRECTING], more: false } }, 'Being corrected.'],
      ['while the answer doesn’t say, as today’s backend', {}, 'No result is listed here. A result that the lab is correcting may be missing here. If one you expect isn’t listed, ask the lab.'],
      ['while the laboratory had more than could be read', { ...CORRECTING_NONE, complete: false }, 'Not all lab results could be read, so newer ones may be missing here. Each lab request lists its own results.'],
      ['while neither is known', { complete: false }, 'Each lab request lists its own results. A result that the lab is correcting may be missing here. If one you expect isn’t listed, ask the lab.'],
    ])('never says that there is no released result to show %s', async (_case, change, words) => {
      const results = await shown({ items: [], more: false, ...change })
      expect(results.textContent).toContain(words)
      expect(results.textContent).not.toContain('No released lab result')
    })

    it('says beside the released ones that today’s backend may leave one out', async () => {
      expect((await shown({})).textContent).toContain('A result that the lab is correcting may be missing here. If one you expect isn’t listed, ask the lab.')
    })

    it('says under the released ones that not all could be read', async () => {
      const results = await shown({ ...CORRECTING_NONE, more: true, complete: false })
      expect(results.textContent).toContain('Not all lab results could be read, so newer ones may be missing here. Each lab request lists its own results.')
      expect(results.textContent).not.toMatch(/more lab results than|Only the newest/)
    })

    it('is never shown in part where its list can’t be read, and never takes a released result with it', async () => {
      const [first] = fullAnswer().sections.recentResults.items
      const critical = { ...first!, title: 'Sodium', fields: { ...first!.fields, numericValue: '7.9', recordedFlag: 'critical_candidate' } }
      const unread = { beingCorrected: { items: [CORRECTING, { id: 'c2', test: 'Calcium' }], more: false } }
      const results = await shown({ items: [critical], ...unread })
      expect(results.textContent).toMatch(/Sodium7\.9g\/dLPossibly critical/)
      expect(results.textContent).toContain('A result that the lab is correcting may be missing here. If one you expect isn’t listed, ask the lab.')
      expect(results.textContent).not.toMatch(/Potassium|Calcium/)
      expect(results.textContent).not.toContain(LEFT_OUT_UNAVAILABLE)
      cleanup()
      expect((await shown({ items: [], ...unread })).textContent).toMatch(/No result is listed here\. A result that the lab is correcting may be missing here\. If one(?!.*No released lab result)/)
    })

    it('says that there is no released result to show only where the answer says that all were read', async () => {
      expect((await shown({ items: [], ...CORRECTING_NONE, complete: true })).textContent).toContain('No released lab result to show from this facility’s laboratory.')
      cleanup()
      const results = await shown({ items: [], ...CORRECTING_NONE, complete: undefined })
      expect(results.textContent).toContain('No result is listed here.')
      expect(results.textContent).not.toMatch(/No released lab result|Not all lab results/)
    })

    it('is said on its open request in place of Sample taken, which is never folded away', async () => {
      const answer = fullAnswer()
      const [first] = answer.sections.openLabRequests.items
      answer.sections.openLabRequests.items = Array.from({ length: 7 }, (_, at) => ({ ...first!, id: `request-${at}`,
        ownProgress: { ...first!.ownProgress, ...(at === 6 ? { correctionPending: true } : {}) } as unknown as Progress }))
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      const rows = within(section('Open lab requests')).getAllByRole('listitem')
      expect(rows).toHaveLength(6)
      expect(within(rows[5]!).getByText('The lab is correcting this result.').className).toContain('text-warn-ink')
      expect(rows[5]!.textContent).not.toContain('Sample taken')
      expect(rows[0]!.textContent).toContain('Sample taken')
    })

    it('is said as another result of the request where some are ready', async () => {
      const answer = fullAnswer()
      Object.assign(answer.sections.openLabRequests.items[0]!, { ownProgress: { status: 'some_results_ready', lastResultAt: '2026-11-18T10:05:00.000Z', correctionPending: true } })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      expect(section('Open lab requests').textContent).toMatch(/Some results ready .*11:05\. The lab is correcting another result of this request\./)
    })
  })

  describe('a result whose request or visit was marked as entered in error', () => {
    const IN_ERROR = 'The request or visit for this result was marked as entered in error. Check that it is this patient’s result before you use it.'
    const IDS = { labRequestId: LAB_ID, encounterId: ENCOUNTER_ID }
    async function shown(change: Record<number, object>, beingCorrected: object[] = []) {
      const answer = fullAnswer()
      const [first] = answer.sections.recentResults.items
      Object.assign(answer.sections.recentResults, { beingCorrected: { items: beingCorrected, more: false },
        items: Array.from({ length: 7 }, (_, at) => ({ ...first!, id: `result-${at}`, title: `Test ${at + 1}`, ...change[at] })) })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      return section('Recent lab results')
    }

    it('says so as a warning, has no link and is never folded away', async () => {
      const results = await shown({ 0: IDS, 6: { ...IDS, requestInError: true } })
      const rows = within(results).getAllByRole('listitem')
      expect(rows.map(row => /^Test \d/.exec(row.textContent ?? '')?.[0])).toEqual(['Test 1', 'Test 2', 'Test 3', 'Test 4', 'Test 5', 'Test 7'])
      expect(within(rows[5]!).getByText(IN_ERROR).className).toContain('text-warn-ink')
      expect(within(rows[5]!).queryByRole('link')).toBeNull()
      expect(within(rows[0]!).getByRole('link')).toBeTruthy()
      expect(within(results).getAllByText(IN_ERROR)).toHaveLength(1)
    })

    it('says so too of one being corrected', async () => {
      const results = await shown({}, [{ id: 'c1', title: 'Potassium', recordedAt: '2026-11-16T11:05:00.000Z', releasedInError: false, ...IDS, requestInError: true }])
      const apart = within(results).getByRole('list', { name: 'Results being corrected' })
      expect(within(apart).getByText(IN_ERROR).className).toContain('text-warn-ink')
      expect(apart.textContent).toContain('Being corrected.')
      expect(within(apart).queryByRole('link')).toBeNull()
    })

    it.each([['the key is missing, with the request', undefined], ['the key is false', false], ['the key is null', null], ['the key can’t be read', 'true'], ['the key is a number', 1]])('says nothing where %s', async (_case, requestInError) => {
      const results = await shown({ 0: { requestInError } }, [{ id: 'c1', title: 'Potassium', recordedAt: null, requestInError }])
      expect(results.textContent).not.toContain('entered in error')
    })

    it('says it beside all else that it says: corrected, possibly critical, of a linked record, and released in error', async () => {
      const { fields } = fullAnswer().sections.recentResults.items[0]!
      const change = { ...IDS, requestInError: true, fromMergedRecord: true }
      const results = await shown({ 6: { ...change, fields: { ...fields, recordedFlag: 'critical_candidate', revisionKind: 'correction', correctionReason: 'Wrong unit' } } },
        [{ id: 'c1', title: 'Potassium', recordedAt: null, releasedInError: true, ...change }])
      const [corrected, first] = within(results).getAllByRole('listitem')
      expect(corrected!.textContent).toBe(`Potassium${IN_ERROR}The lab has marked this result as an error and is preparing a new one. Don’t use the old one.From a linked record of this patient`)
      expect(first!.textContent).toMatch(new RegExp(`^Test 7${IN_ERROR}12.1g/dLPossibly criticalReference range: 12 to 16Corrected: Wrong unit.*From a linked record of this patient$`))
      for (const row of [corrected!, first!]) expect(within(row).queryByRole('link')).toBeNull()
    })

    it('never sends anyone to a page that doesn’t open for it', async () => {
      const { fields } = fullAnswer().sections.recentResults.items[0]!
      const results = await shown({ 0: { requestInError: true, fields: { ...fields, numericValue: null, textValue: 'organism '.repeat(30), recordedFlag: 'panic' } } })
      const [row] = within(results).getAllByRole('listitem')
      expect(row!.textContent).toContain('Flagged. Ask the lab.')
      expect(row!.textContent).toContain('Only the start is shown. Ask the lab for all of it.')
      expect(row!.textContent).not.toMatch(/Open the result|on its lab request/)
    })
  })

  describe('a row from a linked record', () => {
    const LINKED = 'From a linked record of this patient'
    const ROUTE = { id: 'route-1', kind: 'lab_request', effectiveState: 'completed', receivingFacility: { id: 'facility-2', name: 'Corner Laboratory' }, completedAt: '2026-11-20T08:00:00.000Z' }
    async function shown(fromMergedRecord: unknown) {
      const answer = fullAnswer()
      const { problems, medications, latestVitals, openLabRequests, recentResults } = answer.sections
      const ids = { labRequestId: LAB_ID, encounterId: ENCOUNTER_ID }
      const [request] = openLabRequests.items
      Object.assign(latestVitals.measures, { weightKg: { ...latestVitals.measures.pulseBpm, value: 70 }, heightCm: { ...latestVitals.measures.pulseBpm, value: 175 } })
      Object.assign(openLabRequests, { ...ALL_CHECKED, finished: { items: [{ ...request!, id: 'done-1' }], count: 1, more: false } })
      Object.assign(recentResults, { beingCorrected: { items: [{ id: 'c1', title: 'Potassium', recordedAt: null, ...ids }], more: false } })
      Object.assign(recentResults.items[0]!, ids)
      const marked = [...problems.items, ...medications.items, ...Object.values(latestVitals.measures), ...openLabRequests.items,
        ...(openLabRequests as unknown as { finished: { items: object[] } }).finished.items, ...recentResults.items,
        ...(recentResults as unknown as { beingCorrected: { items: object[] } }).beingCorrected.items]
      for (const row of marked) Object.assign(row, { fromMergedRecord })
      for (const row of [...medications.items, ...openLabRequests.items]) Object.assign(row, { ownProgress: { status: 'not_received' } })
      Object.assign(openLabRequests.items[0]!, { orderRoute: ROUTE })
      Object.assign(answer.sections, { importedRecords: { count: 0, more: false, newestAt: null, paperVisits: [] } })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      return within(summaryCard()).getAllByRole('listitem')
    }

    it('says so in every part, and has no link or word to open it', async () => {
      const rows = await shown(true)
      // A problem, a medicine, four vitals with the BMI, two lab requests, a result and one being corrected.
      expect(rows).toHaveLength(11)
      for (const row of rows) {
        expect(within(row).getByText(LINKED)).toBeTruthy()
        expect(within(row).queryByRole('link')).toBeNull()
        expect(row.textContent).not.toMatch(/Open the/)
      }
      expect(section('Current medicines').textContent).toContain('Where this was sent could not be loaded.')
      expect(section('Open lab requests').textContent).toContain('Results came back from Corner Laboratory on 20 Nov 2026.')
    })

    it.each([undefined, false, null, 'true', 1])('is not guessed for %s', async fromMergedRecord => {
      const rows = await shown(fromMergedRecord)
      expect(summaryCard().textContent).not.toContain(LINKED)
      for (const row of rows) expect(within(row).getByRole('link')).toBeTruthy()
    })
  })

  it.each([['labRequestId', { encounterId: ENCOUNTER_ID }], ['encounterId', { labRequestId: LAB_ID }]])('doesn’t open a result whose %s is missing', async (_missing, ids) => {
    const answer = fullAnswer()
    Object.assign(answer.sections.recentResults.items[0]!, ids)
    api.chartSummary.mockResolvedValue(answer)
    openPatient()
    await summaryShown()
    expect(within(section('Recent lab results')).queryByRole('link')).toBeNull()
  })

  describe('a medicine', () => {
    type Change = Record<string, unknown>
    const WRITTEN = '2026-12-20T08:00:00.000Z'
    beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-28T08:00:00Z'), toFake: ['Date'] }) })
    afterEach(() => { vi.useRealTimers() })

    async function shown(changes: readonly Change[], { more = false, limits = {} }: { more?: boolean; limits?: object } = {}) {
      const answer = fullAnswer()
      const [first] = answer.sections.medications.items
      Object.assign(answer.limits, limits)
      answer.sections.medications = { more, items: changes.map((change, at) => ({ ...first!, id: `medicine-${at}`, medicationDisplay: `Medicine ${at + 1}`, startsOn: null as never,
        createdAt: WRITTEN, ...change })) }
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
    }

    /** The numbers of the medicines a list shows. */
    const listed = (list: HTMLElement) => within(list).getAllByRole('listitem').map(row => Number(row.querySelector('a')!.textContent!.match(/^Medicine (\d+?)(?=4 tablet)/)![1]))
    const FIRST_20 = Array.from({ length: 20 }, (_, at) => at + 1)

    it('shows its length, the day it was written and its instructions in full', async () => {
      const instructions = `Take with food.\n${'Drink plenty of water. '.repeat(20)}Stop if a rash appears.`
      await shown([{ durationValue: 7, durationUnit: 'day', refillsAllowed: 0, instructions }, { durationValue: 1, durationUnit: 'month', refillsAllowed: 2 }])
      const [first, second] = within(section('Current medicines')).getAllByRole('listitem')
      expect(first!.textContent).toContain(`For 7 days · Written 20 Dec 2026${instructions}`)
      expect(second!.textContent).toContain('For 1 month · 2 refills · Written 20 Dec 2026')
    })

    it('stands apart once the EHR says that its prescribed time has passed', async () => {
      const week = { durationValue: 7, durationUnit: 'day', refillsAllowed: 0, orderRoute: null }
      await shown([{ ...week, prescribedTimePassed: true, countedFrom: 'dispensed' }, { ...week, prescribedTimePassed: true, countedFrom: 'prescribed' },
        { ...week, prescribedTimePassed: false, countedFrom: 'dispensed' }, { ...week, prescribedTimePassed: null }, { endsOn: '2026-12-24', prescribedTimePassed: true }])
      const passed = within(section('Prescribed time has passed')).getAllByRole('listitem').map(row => row.textContent)
      expect(passed).toHaveLength(3)
      expect(passed[0]).toContain('Prescribed for 7 days; that time has passed. Ask if the patient still takes it.')
      expect(passed[0]).not.toContain('Counted from')
      expect(passed[1]).toContain('Ask if the patient still takes it. Counted from the day it was prescribed.')
      expect(passed[2]).toContain('Prescribed until 24 Dec 2026; that time has passed. Ask if the patient still takes it.')
      expect(within(section('Current medicines')).getAllByRole('listitem').map(row => row.textContent?.slice(0, 10))).toEqual(['Medicine 3', 'Medicine 4'])
    })

    it('may have passed its time where the EHR can’t tell, and stays under the current ones', async () => {
      const words = 'Its prescribed time may have passed. Ask if the patient still takes it.'
      const week = { durationValue: 7, durationUnit: 'day', refillsAllowed: 0, prescribedTimePassed: null, createdAt: '2026-12-01T08:00:00.000Z' }
      const cases: [string, Change, boolean][] = [
        ['over', week, true],
        ['its refills still run', { ...week, refillsAllowed: 3 }, false],
        ['its refills are over too', { ...week, refillsAllowed: 2 }, true],
        ['counted from its start', { ...week, startsOn: '2026-12-24' }, false],
        ['refills not known', { ...week, refillsAllowed: undefined }, false],
        ['refills null', { ...week, refillsAllowed: null }, false],
        ['length not known', { ...week, durationValue: undefined }, false],
        ['the EHR says that it has not', { ...week, prescribedTimePassed: false }, false],
        ['the EHR says nothing, as today’s backend', { ...week, prescribedTimePassed: undefined }, false],
      ]
      await shown(cases.map(([, change]) => change))
      const rows = within(section('Current medicines')).getAllByRole('listitem')
      expect(rows.map((row, at) => [cases[at]![0], row.textContent?.includes(words)])).toEqual(cases.map(([name, , said]) => [name, said]))
      expect(within(rows[0]!).getByText(words).className).toContain('text-warn-ink')
      expect(within(summaryCard()).queryByRole('region', { name: 'Prescribed time has passed' })).toBeNull()
    })

    it('says a start in the future', async () => {
      await shown([{ startsOn: '2027-01-03' }])
      expect(section('Not started yet').textContent).toContain('Starts 3 Jan 2027. Not started yet.')
    })

    it('says that no end was recorded only for an old one without an end or a length', async () => {
      const old = '2026-11-01T08:00:00.000Z'
      await shown([{ createdAt: old }, { createdAt: old, durationValue: 3, durationUnit: 'month' }, { createdAt: old, endsOn: '2027-02-01' }, {}])
      expect(within(section('Current medicines')).getAllByRole('listitem')
        .map(row => row.textContent?.includes('No end date recorded. Check whether the patient still takes it.'))).toEqual([true, false, false, false])
    })

    it('says that none listed is current without a number, and never as none', async () => {
      const passed = { durationValue: 7, durationUnit: 'day', prescribedTimePassed: true }
      await shown([passed], { more: true, limits: { medications: 100 } })
      expect(section('Current medicines').textContent).toBe('Current medicinesNo prescription listed here is still within its prescribed time, and older ones are not listed. '
        + 'Open a visit to see them, and ask what the patient is taking.')
      cleanup()
      await shown([passed])
      expect(section('Current medicines').textContent).toBe('Current medicinesNo prescription listed here is still within its prescribed time. Ask what the patient is taking.')
    })

    it.each([[100, 100], [50, 50]])('takes the length of its list from the answer: %i', async (medications, listed) => {
      await shown([{}], { more: true, limits: { medications } })
      expect(section('Current medicines').textContent).toContain(`Only ${listed} prescriptions are listed here. Older ones, long-term medicines included, may be missing. Open a visit to see all its prescriptions.`)
    })

    it('says that some may be missing, and no visit to open, for a role that can’t open one', async () => {
      staff.permissions = ['identity.patient.read', 'ehr.prescription.read']
      await shown([{}], { more: true, limits: { medications: 100 } })
      expect(section('Current medicines').textContent).toMatch(/Only 100 prescriptions are listed here\. Older ones, long-term medicines included, may be missing\.$/)
    })

    describe('dispensed by another pharmacy', () => {
      const orderRoute = { id: 'route-1', kind: 'prescription', effectiveState: 'completed', receivingFacility: { id: 'facility-2', name: 'Corner Pharmacy', available: true },
        acceptedAt: '2026-12-21T08:00:00.000Z', completedAt: '2026-12-22T08:00:00.000Z', endedKind: null }
      const own = { ownProgress: { status: 'not_received' }, orderRoute }

      it('says that it was reversed in place of who dispensed it, as a warning, and is never folded away', async () => {
        await shown([...Array.from({ length: 21 }, () => own), { ...own, routeDispensingReversed: true }])
        const medicines = section('Current medicines')
        expect(listed(medicines)).toEqual([...FIRST_20, 22])
        const row = within(medicines).getAllByRole('listitem')[20]!
        expect(within(row).getByText('Dispensing reversed. Contact Corner Pharmacy. The patient may not have this medicine.').className).toContain('text-warn-ink')
        expect(row.textContent).not.toContain('Dispensed by')
        expect(within(medicines).getByRole('button', { name: /^Show all \(22\)/ })).toBeTruthy()
      })

      it('is never folded away once its prescribed time has passed either', async () => {
        const passed = { ...own, prescribedTimePassed: true }
        await shown([...Array.from({ length: 6 }, () => passed), { ...passed, routeDispensingReversed: true }])
        expect(listed(section('Prescribed time has passed'))).toEqual([1, 2, 3, 4, 5, 7])
      })

      it.each([
        ['names no pharmacy', { ...orderRoute, receivingFacility: { id: 'facility-2', name: null } }],
        ['is left out', undefined],
      ])('says that it was another pharmacy, not this hospital’s own, where the route %s', async (_case, route) => {
        await shown([{ ...own, orderRoute: route, routeDispensingReversed: true }])
        expect(within(section('Current medicines')).getByText('Dispensing reversed at another pharmacy. Contact that pharmacy. The patient may not have this medicine.').className).toContain('text-warn-ink')
      })

      it('says it too of one on hold, beside what this hospital’s own pharmacy did', async () => {
        await shown([{ ...own, status: 'on_hold', routeDispensingReversed: true, ownProgress: { status: 'dispensing_reversed', reversedAt: null } }])
        const [row] = within(section('Current medicines')).getAllByRole('listitem')
        expect(row!.textContent).toMatch(/Dispensing reversed\. Contact Corner Pharmacy\. The patient may not have this medicine\.Dispensing reversedOn hold$/)
      })

      it('does not say that the patient may not have it where this hospital’s own pharmacy dispensed it', async () => {
        await shown([{ ...own, routeDispensingReversed: true, ownProgress: { status: 'dispensed', dispensedAt: null } }])
        const [row] = within(section('Current medicines')).getAllByRole('listitem')
        expect(within(row!).getByText('Dispensing reversed. Contact Corner Pharmacy.').className).toContain('text-warn-ink')
        expect(row!.textContent).not.toContain('may not have')
        expect(row!.textContent).toMatch(/DispensedActive$/)
      })

      it('keeps the pharmacy’s report that it was given to someone else', async () => {
        await shown([{ ...own, orderRoute: { ...orderRoute, endedKind: 'wrong_patient' }, routeDispensingReversed: true }])
        expect(section('Current medicines').textContent).toContain('dispensed this to someone who was not')
      })

      it('says who dispensed it, and no more, where the answer has no such key', async () => {
        await shown([own])
        const [row] = within(section('Current medicines')).getAllByRole('listitem')
        expect(within(row!).getByText('Dispensed by Corner Pharmacy on 22 Dec 2026.').className).not.toContain('text-warn-ink')
        expect(row!.textContent).not.toMatch(/reversed|couldn’t check|Ask the patient/)
      })

      describe('that nobody could check', () => {
        const NOT_CHECKED = 'We couldn’t check whether that was reversed since.'
        const ASK = 'Ask the patient whether they have this medicine.'
        const FROM_CORNER = `Dispensed by Corner Pharmacy on 22 Dec 2026. ${NOT_CHECKED}`
        const unchecked = { ...own, routeDispensingReversed: null }
        const { completedAt: _completedAt, ...undated } = orderRoute
        const unnamed = { ...orderRoute, receivingFacility: { id: 'facility-2', name: null } }
        const here = { status: 'dispensed', dispensedAt: null }

        it.each([
          ['with a name and a date', {}, `${FROM_CORNER} ${ASK}`],
          ['with a name and a date that is null', { orderRoute: { ...orderRoute, completedAt: null } }, `Dispensed by Corner Pharmacy. ${NOT_CHECKED} ${ASK}`],
          ['with a name and no date', { orderRoute: undated }, `Dispensed by Corner Pharmacy. ${NOT_CHECKED} ${ASK}`],
          ['without a name', { orderRoute: unnamed }, `Dispensed at another pharmacy. ${NOT_CHECKED} ${ASK}`],
          ['with an empty name', { orderRoute: { ...orderRoute, receivingFacility: { id: 'facility-2', name: ' ' } } }, `Dispensed at another pharmacy. ${NOT_CHECKED} ${ASK}`],
          ['without its route', { orderRoute: undefined }, `Dispensed at another pharmacy. ${NOT_CHECKED} ${ASK}`],
          ['where this hospital’s own pharmacy dispensed it too', { ownProgress: here }, FROM_CORNER],
          ['where this hospital’s own did too, without a name', { ownProgress: here, orderRoute: unnamed }, `Dispensed at another pharmacy. ${NOT_CHECKED}`],
          ['where this hospital’s own pharmacy took its own back', { ownProgress: { status: 'dispensing_reversed', reversedAt: null } }, `${FROM_CORNER} ${ASK}`],
          ['where this hospital’s own progress isn’t known', { ownProgress: { status: 'unknown' } }, `${FROM_CORNER} ${ASK}`],
        ])('says so as a warning %s', async (_case, change, words) => {
          await shown([{ ...unchecked, ...change }])
          const [row] = within(section('Current medicines')).getAllByRole('listitem')
          expect(within(row!).getByText(words).className).toContain('text-warn-ink')
          expect(row!.textContent!.match(/Dispensed (by|at)/g)).toHaveLength(1)
        })

        it('is never folded away, current or with its prescribed time passed', async () => {
          await shown([...Array.from({ length: 21 }, () => own), unchecked])
          expect(listed(section('Current medicines'))).toEqual([...FIRST_20, 22])
          cleanup()
          const passed = { prescribedTimePassed: true }
          await shown([...Array.from({ length: 6 }, () => ({ ...own, ...passed })), { ...unchecked, ...passed }])
          expect(listed(section('Prescribed time has passed'))).toEqual([1, 2, 3, 4, 5, 7])
        })

        it('stands beside what is said of its prescribed time, and of one on hold', async () => {
          const week = { durationValue: 7, durationUnit: 'day', refillsAllowed: 0 }
          await shown([{ ...unchecked, ...week, prescribedTimePassed: true }, { ...unchecked, ...week, prescribedTimePassed: null, createdAt: '2026-12-01T08:00:00.000Z' },
            { ...unchecked, status: 'on_hold' }])
          expect(section('Prescribed time has passed').textContent).toContain(`Prescribed for 7 days; that time has passed. Ask if the patient still takes it.${FROM_CORNER} ${ASK}`)
          const [may, held] = within(section('Current medicines')).getAllByRole('listitem')
          expect(may!.textContent).toContain(`Its prescribed time may have passed. Ask if the patient still takes it.${FROM_CORNER} ${ASK}`)
          expect(held!.textContent).toMatch(/Ask the patient whether they have this medicine\.On hold$/)
        })

        it.each([
          ['given to someone else', { endedKind: 'wrong_patient' }, 'dispensed this to someone who was not'],
          ['cancelled there because the order was in error', { effectiveState: 'cancelled', endedKind: 'entered_in_error' }, 'Cancelled at Corner Pharmacy because the order was marked entered in error.'],
          ['still waiting there', { effectiveState: 'sent', acceptedAt: null, completedAt: null, respondBy: '2026-12-29T08:00:00.000Z' }, 'Sent to Corner Pharmacy: waiting for it to accept, until 29 Dec 2026, 09:00.'],
          ['accepted there', { effectiveState: 'accepted', completedAt: null }, 'Accepted by Corner Pharmacy on 21 Dec 2026.'],
        ])('never says that one was dispensed whose route says that it was %s', async (_case, change, words) => {
          await shown([{ ...unchecked, orderRoute: { ...orderRoute, ...change } }])
          expect(section('Current medicines').textContent).toContain(words)
          expect(section('Current medicines').textContent).not.toMatch(/Dispensed (by|at)|couldn’t check/)
        })

        it('says nothing of another pharmacy for one that was never sent', async () => {
          await shown([{ ...unchecked, orderRoute: null }])
          expect(section('Current medicines').textContent).not.toMatch(/Dispensed|couldn’t check/)
        })

        it.each([false, 'true', 'false', '', 0, 1, {}])('reads a value that the EHR never sends (%j) as not checked', async routeDispensingReversed => {
          await shown([{ ...own, routeDispensingReversed }])
          expect(within(section('Current medicines')).getByText(`${FROM_CORNER} ${ASK}`).className).toContain('text-warn-ink')
        })
      })
    })

    it('says that where it was sent could not be loaded for a missing route, never for none', async () => {
      const words = 'Where this was sent could not be loaded. Open the prescription to check.'
      const nowhere = { ownProgress: { status: 'not_received' } }
      await shown([nowhere, { ...nowhere, orderRoute: null }, { ownProgress: { status: 'sent_elsewhere' } }, { ownProgress: { status: 'received' } }])
      expect(within(section('Current medicines')).getAllByRole('listitem').map(row => row.textContent?.includes(words))).toEqual([true, false, true, false])
    })

    it('is never folded away where a pharmacy did not give it, or can’t', async () => {
      const route = { id: 'route-1', kind: 'prescription', receivingFacility: { id: 'facility-2', name: 'Corner Pharmacy', available: true }, acceptedAt: '2026-12-21T08:00:00.000Z', endedAt: '2026-12-22T08:00:00.000Z' }
      await shown([...Array.from({ length: 21 }, () => ({})), { ownProgress: { status: 'dispensing_reversed', reversedAt: '2026-12-21T08:00:00.000Z' } },
        { orderRoute: { ...route, effectiveState: 'cancelled', endedKind: 'receiving_unable' } }, { orderRoute: { ...route, effectiveState: 'declined', declineReason: 'out_of_stock' } }])
      const medicines = section('Current medicines')
      expect(listed(medicines)).toEqual([...FIRST_20, 22, 23, 24])
      expect(within(medicines).getByText(/^Dispensing reversed/).className).toContain('text-warn-ink')
      expect(medicines.textContent).toContain('couldn’t complete it.')
    })

    it('is never folded away where its prescribed time may have passed', async () => {
      const week = { durationValue: 7, durationUnit: 'day', refillsAllowed: 0, prescribedTimePassed: null, createdAt: '2026-12-27T08:00:00.000Z' }
      const old = { ...week, createdAt: '2026-01-01T08:00:00.000Z' }
      await shown([...Array.from({ length: 21 }, () => week), old, { ...old, endsOn: '2027-01-05' }])
      expect(listed(section('Current medicines'))).toEqual([...FIRST_20, 22, 23])
      const rows = within(section('Current medicines')).getAllByRole('listitem')
      expect(rows[20]!.textContent).toContain('Its prescribed time may have passed. Ask if the patient still takes it.')
      expect(rows[21]!.textContent).toContain('may be over, but its end date isn’t.')
    })

    it.each([
      ['its end date is still to come', { endsOn: '2027-01-05' }, 'Its length (7 days) may be over, but its end date isn’t. Ask if the patient still takes it.'],
      ['its end date is today', { endsOn: '2026-12-28' }, 'Its length (7 days) may be over, but its end date isn’t. Ask if the patient still takes it.'],
      ['its one refill may be too', { endsOn: '2027-01-05', refillsAllowed: 1 }, 'Its length (7 days and 1 refill) may be over, but its end date isn’t. Ask if the patient still takes it.'],
      // Given two days ago for 7 days: the last fill still runs.
      ['its last refill was given late', { endsOn: '2027-01-05', refillsAllowed: 2, ownProgress: { status: 'dispensed', dispensedAt: '2026-12-26T12:30:00.000Z' } },
        'Its length (7 days and 2 refills) may be over, but its end date isn’t. Ask if the patient still takes it.'],
      ['its end date is over', { endsOn: '2026-12-27' }, 'Its prescribed time may have passed. Ask if the patient still takes it.'],
    ])('says which of the two is over where its length is and %s', async (_case, change, words) => {
      await shown([{ durationValue: 7, durationUnit: 'day', refillsAllowed: 0, prescribedTimePassed: null, createdAt: '2026-12-01T08:00:00.000Z', ...change }])
      const row = section('Current medicines').querySelector('li') as HTMLElement
      expect(within(row).getByText(words).className).toContain('text-warn-ink')
      expect(row.textContent?.match(/Ask if the patient still takes it/g)).toHaveLength(1)
      expect(row.textContent).toMatch(/until \d+ (Dec|Jan) \d{4}/)
    })

    it('shows the first 20 current ones, then all; the other lists stay at five', async () => {
      const passed = { durationValue: 7, durationUnit: 'day', prescribedTimePassed: true }
      await shown([...Array.from({ length: 21 }, () => ({})), ...Array.from({ length: 6 }, () => passed)])
      const medicines = section('Current medicines')
      expect(listed(medicines)).toEqual(FIRST_20)
      expect(listed(section('Prescribed time has passed'))).toEqual([22, 23, 24, 25, 26])
      fireEvent.click(within(medicines).getByRole('button', { name: /^Show all \(21\)/ }))
      expect(listed(medicines)).toEqual([...FIRST_20, 21])
      expect(document.activeElement?.textContent).toMatch(/^Medicine 21/)
      cleanup()
      await shown(Array.from({ length: 20 }, () => ({})))
      expect(within(section('Current medicines')).queryByRole('button')).toBeNull()
    })

    it('says nothing of its time while it is on hold, and is never folded away then', async () => {
      const over = { durationValue: 7, durationUnit: 'day', refillsAllowed: 0, prescribedTimePassed: null, createdAt: '2026-11-01T08:00:00.000Z' }
      const held = [over, { ...over, endsOn: '2027-01-05' }, { createdAt: '2026-11-01T08:00:00.000Z' }].map(change => ({ ...change, status: 'on_hold' }))
      await shown([...Array.from({ length: 21 }, () => ({})), ...held])
      const medicines = section('Current medicines')
      expect(listed(medicines)).toEqual([...FIRST_20, 22, 23, 24])
      expect(medicines.textContent).not.toMatch(/may have passed|is over|No end date recorded|still takes it/)
    })

    it('says that its prescribed time has passed also on hold, where the EHR says so, and never folds it away', async () => {
      const passed = { durationValue: 7, durationUnit: 'day', prescribedTimePassed: true }
      await shown([...Array.from({ length: 6 }, () => passed), { ...passed, status: 'on_hold' }])
      const list = section('Prescribed time has passed')
      expect(listed(list)).toEqual([1, 2, 3, 4, 5, 7])
      expect(within(list).getAllByRole('listitem')[5]!.textContent).toContain('Prescribed for 7 days; that time has passed. Ask if the patient still takes it.')
    })
  })

  describe('the open lab requests', () => {
    async function shown(change: object, limits: object = {}) {
      const answer = fullAnswer()
      Object.assign(answer.sections.openLabRequests, change)
      Object.assign(answer.limits, limits)
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      return section('Open lab requests')
    }
    const [REQUEST] = fullAnswer().sections.openLabRequests.items
    const finished = (count: number) => ({ count, more: count > 5, items: Array.from({ length: Math.min(count, 5) }, (_, at) => ({ ...REQUEST!, id: `done-${at}`, testDisplay: `Finished ${at + 1}`,
      ownProgress: { status: 'results_ready', lastResultAt: '2026-11-18T10:00:00.000Z' } })) })

    it('keep the finished tests apart, and never say that anyone read them', async () => {
      const labs = await shown({ ...ALL_CHECKED, finished: finished(12) })
      expect(labs.textContent).toContain('Results are back for 12 tests.')
      expect(within(within(labs).getByRole('list', { name: 'Tests with results back' })).getAllByRole('listitem')).toHaveLength(5)
      expect(labs.textContent).toContain('Only the newest 5 are listed here. Open a visit to see the others.')
      expect(labs.textContent).not.toMatch(/\bdone\b|reviewed/i)
      cleanup()
      expect((await shown({ ...ALL_CHECKED, finished: finished(1) })).textContent).toContain('Results are back for 1 test.')
    })

    it.each([
      ['nothing waits and all were checked', ALL_CHECKED, true],
      ['the laboratory could not be reached', { ...ALL_CHECKED, finishedKnown: false }, false],
      ['not every request was read', { ...ALL_CHECKED, allRead: false }, false],
      ['the answer doesn’t say, as today’s backend', {}, false],
    ])('are said as none only where all is known: %s', async (_case, change, none) => {
      const labs = await shown({ items: [], more: false, ...change })
      expect(labs.textContent?.includes('No open lab requests')).toBe(none)
      expect(labs.textContent?.includes('No open lab request is listed here, but there may be others.')).toBe(!none)
    })

    it.each([
      ['one is back', { resultPending: true }, 'Results ready 18 Nov 2026, 11:00. Another sample of this test has no released result yet.'],
      ['and another is being corrected', { resultPending: true, correctionPending: true }, 'Results ready 18 Nov 2026, 11:00. Another sample of this test has no released result yet. The lab is correcting another result of this request.'],
      ['the answer doesn’t say, as today’s backend', {}, 'Results ready 18 Nov 2026, 11:00'],
      ['the answer can’t be read', { resultPending: 'yes' }, 'Results ready 18 Nov 2026, 11:00'],
    ])('never say that all results are back while another sample still waits for one: %s', async (_case, change, words) => {
      const labs = await shown({ ...ALL_CHECKED, items: [{ ...REQUEST!, ownProgress: { status: 'results_ready', lastResultAt: '2026-11-18T10:00:00.000Z', ...change } }] })
      expect(within(labs).getByText(words)).toBeTruthy()
      expect(labs.textContent).not.toContain('Results are back')
    })

    it('still say how many results are back where none waits', async () => {
      const labs = await shown({ items: [], more: false, ...ALL_CHECKED, finished: finished(2) })
      expect(labs.textContent).toMatch(/No open lab requests from this facility\.Results are back for 2 tests\./)
    })

    it.each([[3, 'Results are back for at least 3 tests.'], [1, 'Results are back for at least 1 test.']])('say at least how many are back unless every one was checked: %i', async (count, words) => {
      for (const finishedKnown of [false, undefined, 'x']) {
        expect((await shown({ ...ALL_CHECKED, finishedKnown, finished: finished(count) })).textContent).toContain(words)
        cleanup()
      }
      expect((await shown({ ...ALL_CHECKED, finished: finished(count) })).textContent).toContain(words.replace('at least ', ''))
    })

    it.each([
      ['without a count', { items: [], count: null, more: false }, false],
      ['with a row that can’t be read', { ...finished(2), items: [...finished(2).items, { id: 'done-9' }] }, true],
    ])('keep the ones waiting where the finished tests come %s', async (_case, unread, finishedKnown) => {
      const labs = await shown({ ...ALL_CHECKED, finished: unread, finishedKnown })
      expect(labs.textContent).toContain('Malaria parasite smear')
      expect(labs.textContent).toContain('Tests with results back could not be loaded just now.')
      expect(labs.textContent).not.toMatch(/Finished 1|Results are back for/)
      expect(labs.textContent?.includes('We couldn’t check every test with the laboratory')).toBe(!finishedKnown)
      cleanup()
      const none = await shown({ items: [], ...ALL_CHECKED, finished: unread, finishedKnown })
      expect(none.textContent).toContain('No open lab request is listed here, but there may be others.')
      expect(none.textContent).not.toContain('No open lab requests')
    })

    it('say what could not be checked, with the number the answer gives', async () => {
      const change = { ...ALL_CHECKED, finishedKnown: false, allRead: false }
      const labs = await shown(change, { labRequestsRead: 200 })
      expect(labs.textContent).toContain('We couldn’t check every test with the laboratory, so some of these may already have results.')
      expect(labs.textContent).toContain('Only the newest 200 requests were checked. Open a visit to see older ones.')
      cleanup()
      expect((await shown(change)).textContent).toContain('Only the newest requests were checked. Open a visit to see older ones.')
    })
  })

  describe('the older records', () => {
    const IMPORTED = { count: 3, more: false, newestAt: '2025-09-12T08:00:00.000Z', paperVisits: [{ encounterId: ENCOUNTER_ID, signedNotes: 2, unsignedNotes: 1 }] }
    afterEach(() => { vi.unstubAllEnvs() })
    async function shown(importedRecords: object | null, leftOut: Answer['leftOut'] = []) {
      const answer = fullAnswer()
      answer.leftOut.push(...leftOut)
      if (importedRecords) Object.assign(answer.sections, { importedRecords })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      return within(summaryCard()).queryByRole('region', { name: 'Older records' })
    }

    it('are counted, with a link only in a build whose chart lists them', async () => {
      const older = await shown(IMPORTED)
      expect(older!.textContent).toBe('Older records3 records from the old Health ID system, newest 12 Sep 2025.'
        + '2 signed notes from paper records. 1 isn’t signed yet: check it against the paper.')
      expect(within(older!).queryByRole('link')).toBeNull()
      cleanup()

      vi.stubEnv('VITE_HID_IMPORTED_HISTORY_ENABLED', 'true')
      const link = within((await shown(IMPORTED))!).getByRole('link')
      expect(link.getAttribute('href')).toBe('/provider/clinical')
      expect(link.textContent).toContain('old Health ID system')
    })

    it.each([
      [{ ...IMPORTED, count: 1, more: false, paperVisits: [] }, '1 record from the old Health ID system, newest 12 Sep 2025.'],
      [{ ...IMPORTED, more: true, newestAt: null, paperVisits: [] }, 'More than 3 records from the old Health ID system.'],
      [{ ...IMPORTED, count: 0, paperVisits: [{ signedNotes: 0, unsignedNotes: 2 }] }, '2 notes from paper records aren’t signed yet: check them against the paper.'],
    ])('are said as they are: %o', async (importedRecords, words) => {
      expect((await shown(importedRecords))!.textContent).toBe(`Older records${words}`)
    })

    it.each([[[{ signed: 2, unsigned: 1 }]], [[{ signedNotes: 2, unsignedNotes: 0 }, { signedNotes: 1 }]], [{ signedNotes: 2 }]])(
      'keep their count where the notes from paper can’t be read: %o', async paperVisits => {
        expect((await shown({ ...IMPORTED, paperVisits }))!.textContent).toBe('Older records3 records from the old Health ID system, newest 12 Sep 2025.'
          + 'Notes from paper records could not be loaded just now.')
      })

    const PAPER_LEFT_OUT = { section: 'importedRecords.paperVisits', reason: 'permission', message: EHR_PERMISSION_SENTENCE }
    const NOT_CHECKED = 'Older records were not checked.'
    const NOT_FOR_ROLE = 'Notes from paper records aren’t shown for your role.'
    const { paperVisits: _paperVisits, ...NO_PAPER } = IMPORTED
    const OLD = '3 records from the old Health ID system, newest 12 Sep 2025.'

    it.each([
      ['with old records', NO_PAPER, `${OLD}${NOT_FOR_ROLE}`],
      ['with none', { ...NO_PAPER, count: 0, newestAt: null }, NOT_FOR_ROLE],
      ['with an empty list beside it', { ...NO_PAPER, count: 0, newestAt: null, paperVisits: [] }, NOT_FOR_ROLE],
    ])('say that the notes from paper are not for the role, %s', async (_case, importedRecords, words) => {
      expect((await shown(importedRecords, [PAPER_LEFT_OUT]))!.textContent).toBe(`Older records${words}`)
      expect(summaryCard().textContent).not.toMatch(/permission/i)
    })

    it.each([
      ['are missing without a word', NO_PAPER, [], OLD],
      ['are missing where there are no old records', { ...NO_PAPER, count: 0, newestAt: null }, [], ''],
      ['are null', { ...IMPORTED, paperVisits: null }, [], OLD],
      ['could not be read by the EHR', NO_PAPER, [{ ...PAPER_LEFT_OUT, reason: 'unavailable', message: LEFT_OUT_UNAVAILABLE }], OLD],
    ])('never read the notes from paper as none where they %s', async (_case, importedRecords, leftOut, old) => {
      expect((await shown(importedRecords, leftOut))!.textContent).toBe(`Older records${old}Notes from paper records could not be loaded just now.`)
    })

    const importedLeftOut = (reason: 'permission' | 'unavailable') => ({ section: 'importedRecords', reason, message: reason === 'permission' ? EHR_PERMISSION_SENTENCE : LEFT_OUT_UNAVAILABLE })
    it.each([
      ['the answer says nothing else of them', null, [], `${NOT_CHECKED} Ask the patient about past illnesses, medicines and allergies.${NOT_FOR_ROLE}`],
      ['they are left out for the role too', null, [importedLeftOut('permission')], NOT_FOR_ROLE],
      ['they could not be loaded', null, [importedLeftOut('unavailable')], `${LEFT_OUT_UNAVAILABLE}${NOT_FOR_ROLE}`],
      ['they can’t be read', { count: 'x' }, [], `${LEFT_OUT_UNAVAILABLE}${NOT_FOR_ROLE}`],
    ])('say that the notes from paper are not for the role where %s', async (_case, importedRecords, leftOut, words) => {
      expect((await shown(importedRecords, [...leftOut, PAPER_LEFT_OUT]))!.textContent).toBe(`Older records${words}`)
    })

    it('could not be loaded where the answer says only that their notes from paper could not', async () => {
      expect((await shown(null, [{ ...PAPER_LEFT_OUT, reason: 'unavailable', message: LEFT_OUT_UNAVAILABLE }]))!.textContent).toBe(`Older records${LEFT_OUT_UNAVAILABLE}`)
    })

    it('were not checked where the answer says nothing of them, with a link only where the chart lists them', async () => {
      const older = await shown(null)
      expect(older!.textContent).toBe(`Older records${NOT_CHECKED} Ask the patient about past illnesses, medicines and allergies.`)
      expect(within(older!).queryByRole('link')).toBeNull()
      cleanup()

      vi.stubEnv('VITE_HID_IMPORTED_HISTORY_ENABLED', 'true')
      const link = within((await shown(null))!).getByRole('link')
      expect(link.textContent).toBe(`${NOT_CHECKED} Open the chart to see if there are any.`)
      expect(link.getAttribute('href')).toBe('/provider/clinical')
      cleanup()

      // Consultation doesn't open for this role.
      staff.permissions = ['identity.patient.read', 'ehr.note.read']
      expect((await shown(null))!.textContent).toBe(`Older records${NOT_CHECKED} Ask the patient about past illnesses, medicines and allergies.`)
    })

    it.each([['a role that may not read them', ['ehr.encounter.read', 'ehr.diagnosis.read'], null],
      ['a count of 0', ALL, { count: 0, more: false, newestAt: null, paperVisits: [] }]])('are not spoken of for %s', async (_case, permissions, importedRecords) => {
      staff.permissions = ['identity.patient.read', ...permissions]
      expect(await shown(importedRecords)).toBeNull()
      expect(summaryCard().textContent).not.toMatch(/older records|old Health ID system/i)
    })

    it.each([['permission', false], ['unavailable', true]] as const)('left out as %s', async (reason, inPlace) => {
      const answer = fullAnswer()
      answer.leftOut.push({ section: 'importedRecords', reason, message: '' })
      api.chartSummary.mockResolvedValue(answer)
      openPatient()
      await summaryShown()
      expect(summaryCard().textContent?.includes('Not shown for your role: older records.')).toBe(!inPlace)
      expect(summaryCard().textContent?.includes(`Older records${LEFT_OUT_UNAVAILABLE}`)).toBe(inPlace)
    })

    it('name the visit that holds them, never by its day', async () => {
      api.encounters.mockResolvedValue({ items: [ENCOUNTER, { ...ENCOUNTER, id: 'imported', status: 'completed', startedAt: '2026-10-01T09:00:00.000Z', chiefComplaint: 'Imported paper records (Migrate)', importedPaperRecords: true }], nextCursor: null })
      openPatient()
      await visitRow()
      const [, imported] = within(visitsCard()).getAllByRole('listitem')
      expect(imported!.textContent).toBe('Imported paper recordsCompleted')
    })
  })

})

describe('Reading the chart summary', () => {
  it('takes the EHR’s word for whether a prescribed time has passed, and an end date’s where it says nothing', () => {
    const course = { startsOn: '2026-03-01', endsOn: '2026-03-08', prescribedTimePassed: undefined }
    expect(courseState(course, '2026-02-28')).toBe('later')
    expect(courseState(course, '2026-03-08')).toBe('current')
    expect(courseState(course, '2026-03-09')).toBe('passed')
    expect(courseState({ ...course, prescribedTimePassed: null }, '2026-03-09')).toBe('current')
    expect(courseState({ ...course, endsOn: null, prescribedTimePassed: true }, '2026-03-05')).toBe('passed')
    expect(courseState({ ...course, endsOn: null }, '2027-03-09')).toBe('current')
  })

  it('counts a course and its refills in Lagos days, a month as the EHR’s 30, and is over only after its last day', () => {
    // Written at 00:30 on 2 March in Lagos.
    const course = { prescribedTimePassed: null, length: { durationValue: 7, durationUnit: 'day' as const }, refills: 0, startsOn: null, createdAt: '2026-03-01T23:30:00.000Z' }
    expect(timeMayHavePassed(course, '2026-03-09')).toBe(false)
    expect(timeMayHavePassed(course, '2026-03-10')).toBe(true)
    const months = { ...course, length: { durationValue: 1, durationUnit: 'month' as const }, refills: 2, startsOn: '2026-03-01' }
    expect(timeMayHavePassed(months, '2026-05-30')).toBe(false)
    expect(timeMayHavePassed(months, '2026-05-31')).toBe(true)
    expect(timeMayHavePassed({ ...course, length: { durationValue: 2, durationUnit: 'week' } }, '2026-03-17')).toBe(true)
    expect(timeMayHavePassed({ ...course, createdAt: null }, '2027-03-10')).toBe(false)
    expect(timeMayHavePassed(course)).toBe(true)
  })

  it('counts more than 30 days from the day it was written', () => {
    const medicine = { endsOn: null, length: null, createdAt: '2026-03-01T08:00:00.000Z' }
    expect(noEndRecorded(medicine, '2026-03-31')).toBe(false)
    expect(noEndRecorded(medicine, '2026-04-01')).toBe(true)
    expect(noEndRecorded({ ...medicine, createdAt: null }, '2026-04-01')).toBe(false)
  })

  it('reads every field that today’s backend doesn’t send as not known', () => {
    const { medications, openLabRequests, recentResults, importedRecords } = parseChartSummary(fullAnswer(), PATIENT_ID)
    expect(medications.shown && medications.value.items[0]).toMatchObject({ length: null, refills: null, prescribedTimePassed: undefined, countedFrom: null, orderRoute: undefined })
    expect(openLabRequests.shown && openLabRequests.value).toMatchObject({ finished: null, finishedKnown: null, allRead: null })
    expect(recentResults.shown && recentResults.value.beingCorrected).toBeNull()
    expect(importedRecords).toBeNull()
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

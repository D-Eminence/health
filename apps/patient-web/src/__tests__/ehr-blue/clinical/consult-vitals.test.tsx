import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { MemoryRouter, Route, Routes, useLocation, type InitialEntry } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConsultWorkspace } from '../../../ehr-blue/clinical/consult/ConsultWorkspace'
import { formatWhen } from '../../../ehr-blue/clinical/parts/format'
import { TriageWorkspace } from '../../../ehr-blue/clinical/triage/TriageWorkspace'
import { MARKS_BEFORE_18_BY_AGE, MARKS_BY_A_CHILDS_AGE, MARKS_WITHOUT_AN_AGE, NO_MARKS_BEFORE_18, NO_MARKS_FOR_A_CHILD } from '../../../ehr-blue/clinical/triage/ranges'
import { CORRECTION_UNREAD, LOADING_CORRECTION, RETRACTED_TEXT } from '../../../ehr-blue/clinical/triage/vitals'
import { TONE_OUTLINE } from '../../../kasuwa/ui'
import { consultationLabel } from '../../../plainLabels'
import { ENCOUNTER_ID, FACILITY_ID, PATIENT_HID, PATIENT_ID, activePatient, allowedLookup, labelled, renderPage } from './harness'

/**
 * Consultation, one encounter: the Vitals card, today's Vitals tab (staff/routes/Clinical.tsx:1849-1858) on the
 * encounter page: each vital's values with units, its status and time, its current correction, record pages past the
 * first 50, and the way to the vitals form. Everything is fictional.
 */

const api = vi.hoisted(() => ({
  lookupPatient: vi.fn(), consentStatus: vi.fn(), encounters: vi.fn(), encounter: vi.fn(), records: vi.fn(), noteRevisions: vi.fn(),
  documents: vi.fn(), vitalCorrections: vi.fn(), reportedHealthProfile: vi.fn(), createRecord: vi.fn(),
}))
const staff = vi.hoisted(() => ({ permissions: [] as string[], activePatient: null as unknown, setActivePatient: vi.fn((_value: unknown) => true), facilityId: undefined as string | undefined }))

vi.mock('../../../staff/api', async () => ({ staffApi: api, isAllowedPatientLookup: (await import('./harness')).isAllowedPatientLookup }))
vi.mock('../../../staff/App', async () => {
  const harness = await import('./harness')
  return { useStaff: () => harness.staffValue(staff as never) }
})
vi.mock('../../../staff/session', () => ({ staffSessionGeneration: () => 1, untilStaffSessionReady: async () => {} }))
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ name: 'test' }) }))
vi.mock('../../../ehr-blue/clinical/consult/orders', () => ({
  EncounterOrders: () => <p>Connected orders</p>,
  EncounterOrderPages: () => <p>Order pages part</p>,
  orderPath: (encounterId: string, kind: string, orderId: string) => `${encounterId}/orders/${kind}/${orderId}`,
}))

const READS = ['ehr.encounter.read', 'ehr.vital.read']
const ENCOUNTER = {
  id: ENCOUNTER_ID, patientId: PATIENT_ID, facilityId: FACILITY_ID, encounterType: 'ambulatory', status: 'in_progress',
  startedAt: '2026-10-30T08:00:00.000Z', chiefComplaint: 'Fever for two days', rowVersion: 3,
}
const OTHER = { ...ENCOUNTER, id: 'e2222222-0000-4000-8000-000000000002', status: 'completed', startedAt: '2026-10-20T08:00:00.000Z' }
const VITAL = {
  id: 'vital-1', patientId: PATIENT_ID, encounterId: ENCOUNTER_ID, createdAt: '2026-10-30T08:05:00.000Z', status: 'final',
  systolicMmhg: 120, diastolicMmhg: 80, pulseBpm: 80, temperatureC: '36.60', oxygenSaturationPercent: '97.50', currentCorrectionNo: 0, rowVersion: '1',
}
const CORRECTED = { ...VITAL, currentCorrectionNo: 1, rowVersion: '2' }
const CORRECTION = {
  id: 'correction-1', vitalId: 'vital-1', correctionNo: 1, replacementValues: { systolicMmhg: 118, diastolicMmhg: 76, pulseBpm: 92 },
  reason: 'Repeat reading', createdAt: '2026-10-30T08:20:00.000Z',
}

let vitals: unknown[]

beforeEach(() => {
  vi.clearAllMocks()
  staff.facilityId = undefined
  staff.permissions = [...READS]
  staff.activePatient = activePatient()
  staff.setActivePatient.mockImplementation(value => { staff.activePatient = value; return true })
  vitals = [VITAL]
  api.lookupPatient.mockResolvedValue(allowedLookup)
  api.consentStatus.mockResolvedValue({ patientId: PATIENT_ID, facilityId: FACILITY_ID, purpose: 'direct-care', readAllowed: true, writeAllowed: true })
  api.encounter.mockResolvedValue(ENCOUNTER)
  api.encounters.mockResolvedValue({ items: [ENCOUNTER, OTHER], nextCursor: null })
  api.records.mockImplementation(async (_f: string, _p: string, _e: string, kind: string) => ({ items: kind === 'vitals' ? vitals : [], nextCursor: null }))
  api.noteRevisions.mockResolvedValue([])
  api.documents.mockResolvedValue({ items: [], nextCursor: null })
  api.vitalCorrections.mockResolvedValue([CORRECTION])
  api.reportedHealthProfile.mockResolvedValue(null)
})

async function openEncounter() {
  renderPage(<ConsultWorkspace />, 'consult', `/${ENCOUNTER_ID}`)
  expect(await screen.findByRole('heading', { level: 1, name: consultationLabel(ENCOUNTER) })).toBeTruthy()
  return within(await screen.findByRole('heading', { level: 2, name: 'Vitals' }).then(heading => heading.closest('section') as HTMLElement))
}

function vitalsReads() {
  return api.records.mock.calls.filter(call => call[3] === 'vitals')
}

/** The memory router's address (window.location never moves under MemoryRouter). */
function Address() {
  const location = useLocation()
  return <p data-testid="address">{`${location.pathname}${location.search}${location.hash}`}</p>
}

/** The visit page with Triage & Vitals beside it, under the address shown. */
function renderWithTriage(entry: InitialEntry = `/provider/clinical/${ENCOUNTER_ID}`) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Address />
      <Routes>
        <Route path="/provider/clinical/*" element={<ConsultWorkspace />} />
        <Route path="/provider/triage/*" element={<TriageWorkspace />} />
      </Routes>
    </MemoryRouter>,
  )
}

/** The Vitals card, once shown. */
async function vitalsCard() {
  return within(await screen.findByRole('heading', { level: 2, name: 'Vitals' }).then(heading => heading.closest('section') as HTMLElement))
}

describe('Consultation record: Vitals card', () => {
  it('row 3: titles each vital as classic ("Vitals recorded"), with classic’s one-line summary and when it was recorded, no status badge, reading the vitals once', async () => {
    const card = await openEncounter()
    const link = await card.findByRole('link', { name: 'Vitals recorded' })
    expect(link.getAttribute('href')).toBe(`/provider/triage/${ENCOUNTER_ID}~vital-1`)
    const row = link.closest('li') as HTMLElement
    // Classic's vitalSummary (staff/routes/Clinical.tsx:403-413), values without padded decimals (QA, 1 Dec 2026).
    expect(within(row).getByText('BP 120/80 mmHg · 36.6 °C · 80 bpm · SpO₂ 97.5%')).toBeTruthy()
    // Classic's row has a badge only for vitals entered in error (Clinical.tsx:779).
    expect(within(row).queryByText('Final')).toBeNull()
    expect(within(row).getByText(`Recorded: ${formatWhen(VITAL.createdAt)}`)).toBeTruthy()
    expect(card.queryByRole('link', { name: `Vitals · ${formatWhen(VITAL.createdAt)}` })).toBeNull()
    // The card shows the encounter page's own vitals list: no second read, and no correction read for an uncorrected vital.
    expect(vitalsReads()).toEqual([[FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'vitals']])
    expect(api.vitalCorrections).not.toHaveBeenCalled()
    for (const href of screen.getAllByRole('link').map(item => item.getAttribute('href') ?? '')) {
      expect(href).not.toContain(PATIENT_HID)
      expect(href).not.toContain(PATIENT_ID)
    }
  })

  it('QA 1 Dec 2026: shows each value without padded decimals, keeps real decimals, and carries the High/Low flags and the BMI', async () => {
    vitals = [{
      ...VITAL, systolicMmhg: '150.00', diastolicMmhg: '95.00', temperatureC: '37.50', pulseBpm: '45.00',
      oxygenSaturationPercent: '97.00', weightKg: '70.000', heightCm: '165.00',
    }]
    const card = await openEncounter()
    const row = (await card.findByRole('link', { name: 'Vitals recorded' })).closest('li') as HTMLElement
    const line = within(row).getByText(/^BP 150\/95 mmHg/)
    // As the vitals entry flags them (ranges.ts): blood pressure High, pulse Low; BMI 70 / 1.65² from the same reading.
    expect(line.textContent).toBe('BP 150/95 mmHg High · 37.5 °C · 45 bpm Low · SpO₂ 97% · 70 kg · 165 cm · BMI 25.7 kg/m²')
    expect(within(line).getByText('High')).toBeTruthy()
    expect(within(line).getByText('Low')).toBeTruthy()
    expect(row.textContent).not.toMatch(/\d\.0+\b/)
  })

  it('flags SpO₂ below 90% Critical, and a temperature and a respiratory rate above the range High', async () => {
    vitals = [{ ...VITAL, temperatureC: '39.50', respiratoryRate: '30.00', oxygenSaturationPercent: '88.00' }]
    const card = await openEncounter()
    const row = (await card.findByRole('link', { name: 'Vitals recorded' })).closest('li') as HTMLElement
    const line = within(row).getByText(/^BP 120\/80 mmHg/)
    // As the vitals entry flags them (ranges.ts): 39.5 °C is at or above 38, 30 breaths/min above 20, 88% below 90.
    expect(line.textContent).toBe('BP 120/80 mmHg · 39.5 °C High · 80 bpm · 30 breaths/min High · SpO₂ 88% Critical')
    expect(within(line).getAllByText('High')).toHaveLength(2)
    expect(within(line).getByText('Critical')).toBeTruthy()
  })

  it('keeps a real decimal of a weight and works the BMI out from it', async () => {
    vitals = [{ ...VITAL, systolicMmhg: undefined, diastolicMmhg: undefined, temperatureC: undefined, pulseBpm: undefined,
      oxygenSaturationPercent: undefined, weightKg: '70.500', heightCm: '165.00' }]
    const card = await openEncounter()
    const row = (await card.findByRole('link', { name: 'Vitals recorded' })).closest('li') as HTMLElement
    expect(within(row).getByText('70.5 kg · 165 cm · BMI 25.9 kg/m²')).toBeTruthy()
  })

  it('says, in the card, while the vitals are read and when they can’t be', async () => {
    let fail!: (reason: unknown) => void
    api.records.mockImplementation((_f: string, _p: string, _e: string, kind: string) => kind === 'vitals'
      ? new Promise((_resolve, reject) => { fail = reject })
      : Promise.resolve({ items: [], nextCursor: null }))
    const card = await openEncounter()
    expect(card.getByText('Loading records…')).toBeTruthy()
    await act(async () => fail(new HidApiError(503, 'EHR is unavailable.', { code: 'UNAVAILABLE' })))
    // The card's own error box (History says it too), not an empty card.
    expect(card.getByRole('alert').textContent).not.toBe('')
    expect(card.queryByText('Loading records…')).toBeNull()
    expect(card.queryByText('No vitals for this encounter.')).toBeNull()
  })

  it('comes first, before the note, so the doctor sees the readings before writing (owner, 18 Nov 2026)', async () => {
    staff.permissions = [...READS, 'ehr.note.read', 'ehr.diagnosis.read']
    await openEncounter()
    const titles = screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)
    expect(titles.indexOf('Vitals')).toBeGreaterThanOrEqual(0)
    expect(titles.indexOf('Vitals')).toBeLessThan(titles.indexOf('Note'))
    expect(titles.slice(titles.indexOf('Notes'), titles.indexOf('Notes') + 2)).toEqual(['Notes', 'Diagnoses'])
  })

  it('says today’s sentence when the visit has no vitals', async () => {
    vitals = []
    const card = await openEncounter()
    expect(await card.findByText('No vitals for this encounter.')).toBeTruthy()
  })

  it('shows a corrected vital’s current correction, its reason and time, and what was first recorded', async () => {
    vitals = [CORRECTED]
    const card = await openEncounter()
    expect(await card.findByText('Corrected (correction 1): BP 118/76 mmHg · 92 bpm')).toBeTruthy()
    expect(card.getByText('Reason: Repeat reading')).toBeTruthy()
    expect(card.getByText(`Corrected at: ${formatWhen(CORRECTION.createdAt)}`)).toBeTruthy()
    expect(card.getByText('Originally recorded: BP 120/80 mmHg · 36.6 °C · 80 bpm · SpO₂ 97.5%')).toBeTruthy()
    expect(card.getAllByText(/BP 120\/80 mmHg/)).toHaveLength(1)
    // Today's read of the corrections, no access re-check of its own.
    expect(api.vitalCorrections).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'vital-1')
  })

  it('QA 1 Dec 2026: flags the corrected and the first values, without padded decimals, with the BMI of each', async () => {
    vitals = [{ ...CORRECTED, pulseBpm: '45.00', weightKg: '70.000', heightCm: '165.00' }]
    api.vitalCorrections.mockResolvedValue([{
      ...CORRECTION, replacementValues: { systolicMmhg: '160.00', diastolicMmhg: '90.00', pulseBpm: '130.00', weightKg: '70.500', heightCm: '165.00' },
    }])
    const card = await openEncounter()
    const corrected = await card.findByText(/^Corrected \(correction 1\):/)
    expect(corrected.textContent).toBe('Corrected (correction 1): BP 160/90 mmHg High · 130 bpm High · 70.5 kg · 165 cm · BMI 25.9 kg/m²')
    expect(within(corrected).getAllByText('High')).toHaveLength(2)
    const original = card.getByText(/^Originally recorded:/)
    expect(original.textContent).toBe('Originally recorded: BP 120/80 mmHg · 36.6 °C · 45 bpm Low · SpO₂ 97.5% · 70 kg · 165 cm · BMI 25.7 kg/m²')
    expect(within(original).getByText('Low')).toBeTruthy()
  })

  describe('High and Low go by the age when the reading was taken', () => {
    const FIRST = { ...VITAL, systolicMmhg: 150, diastolicMmhg: 95, pulseBpm: '45.00', weightKg: '20.000', heightCm: '110.00' }
    const SECOND = { systolicMmhg: '85.00', diastolicMmhg: '50.00', pulseBpm: '130.00', oxygenSaturationPercent: '88.00', weightKg: '20.500', heightCm: '110.00' }

    /** 85/50 and a pulse of 130 are in range at 6; at 17 and for an adult they are not. Only an adult has a BMI. */
    const AT_6 = { pressure: '', pulse: '', high: 2, bmi: false }, AT_17 = { pressure: ' Low', pulse: ' High', high: 3, bmi: false }, ADULT = { ...AT_17, bmi: true }

    it.each([
      ['a child', '2020-04-12', FIRST.createdAt, AT_6, [MARKS_BY_A_CHILDS_AGE]],
      ['an adult, on a reading from before 18', '2008-06-01', '2026-03-02T08:05:00.000Z', AT_17, [MARKS_BEFORE_18_BY_AGE]],
      ['an adult', '1990-04-12', FIRST.createdAt, ADULT, []],
      ['someone whose age isn’t known', undefined, FIRST.createdAt, ADULT, [MARKS_WITHOUT_AN_AGE]],
    ])('in the recorded, the corrected and the first values, and in the correction, for %s', async (_who, dateOfBirth, createdAt, marks, sentence) => {
      staff.permissions = [...READS, 'ehr.vital.write']
      const patient = activePatient()
      staff.activePatient = { ...patient, lookup: { ...patient.lookup, patient: { ...patient.lookup.patient, dateOfBirth } } }
      vitals = [{ ...FIRST, createdAt }, { ...FIRST, createdAt, id: 'vital-2', currentCorrectionNo: 1, rowVersion: '2' }]
      api.vitalCorrections.mockResolvedValue([{ ...CORRECTION, vitalId: 'vital-2', replacementValues: SECOND }])
      const card = await openEncounter()
      const corrected = await card.findByText(/^Corrected \(correction 1\):/)
      const [first, second] = marks.bmi ? [' · BMI 16.5 kg/m²', ' · BMI 16.9 kg/m²'] : ['', '']
      const recorded = `BP 150/95 mmHg High · 36.6 °C · 45 bpm Low · SpO₂ 97.5% · 20 kg · 110 cm${first}`
      expect(card.getByText(/^BP 150\/95 mmHg/).textContent).toBe(recorded)
      expect(card.getByText(/^Originally recorded:/).textContent).toBe(`Originally recorded: ${recorded}`)
      expect(corrected.textContent).toBe(`Corrected (correction 1): BP 85/50 mmHg${marks.pressure} · 130 bpm${marks.pulse} · SpO₂ 88% Critical · 20.5 kg · 110 cm${second}`)

      fireEvent.click((await card.findAllByRole('button', { name: 'Correct these vitals' }))[0]!)
      const form = card.getByRole('group', { name: 'Corrected vital measurements' })
      const group = within(form)
      fireEvent.change(group.getByLabelText(labelled('Pulse (bpm)')), { target: { value: '130' } })
      // 150/95 and the pulse just typed.
      expect(group.queryAllByText('High')).toHaveLength(marks.high)
      expect(group.queryAllByText(/^BMI /)).toHaveLength(marks.bmi ? 1 : 0)
      // One sentence for the card's two readings, and one in the form, above its measurements.
      const said = (scope: HTMLElement) => [MARKS_BY_A_CHILDS_AGE, MARKS_BEFORE_18_BY_AGE, NO_MARKS_FOR_A_CHILD, NO_MARKS_BEFORE_18, MARKS_WITHOUT_AN_AGE].flatMap(text => within(scope).queryAllByText(text).map(() => text))
      expect(said(form.closest('form')!)).toEqual(sentence)
      expect(said(document.body)).toEqual([...sentence, ...sentence])
    })

    it('says in the correction what is about its own reading: nothing for the later one of an adult with one from before 18', async () => {
      staff.permissions = [...READS, 'ehr.vital.write']
      const patient = activePatient()
      staff.activePatient = { ...patient, lookup: { ...patient.lookup, patient: { ...patient.lookup.patient, dateOfBirth: '2008-06-01' } } }
      vitals = [FIRST, { ...FIRST, createdAt: '2026-03-02T08:05:00.000Z', id: 'vital-2' }]
      const card = await openEncounter()
      await card.findByText(MARKS_BEFORE_18_BY_AGE)
      const [later, before] = card.getAllByRole('button', { name: 'Correct these vitals' })
      fireEvent.click(later!)
      fireEvent.click(before!)
      const forms = card.getAllByRole('group', { name: 'Corrected vital measurements' }).map(group => group.closest('form')!)
      expect(forms.map(form => within(form).queryAllByText(MARKS_BEFORE_18_BY_AGE).length)).toEqual([0, 1])
    })
  })

  it('says it is loading the correction, and never shows the first values as current meanwhile', async () => {
    vitals = [CORRECTED]
    let answer!: (value: unknown) => void
    api.vitalCorrections.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const card = await openEncounter()
    expect(await card.findByText(LOADING_CORRECTION)).toBeTruthy()
    expect(card.queryByText(/^Corrected \(correction 1\):/)).toBeNull()
    // The first values show only as what was first recorded, never as the current ones.
    expect(card.getAllByText(/BP 120\/80 mmHg/)).toHaveLength(1)
    expect(card.getByText(/^Originally recorded: BP 120\/80 mmHg/)).toBeTruthy()
    await act(async () => answer([CORRECTION]))
    expect(card.queryByText(LOADING_CORRECTION)).toBeNull()
    expect(card.getByText(/^Corrected \(correction 1\):/)).toBeTruthy()
  })

  it('says when a correction can’t be read, and shows what was first recorded', async () => {
    vitals = [CORRECTED]
    api.vitalCorrections.mockRejectedValue(new HidApiError(503, 'EHR is unavailable.', { code: 'UNAVAILABLE' }))
    const card = await openEncounter()
    const alert = await card.findByRole('alert')
    expect(alert.textContent?.startsWith(`${CORRECTION_UNREAD} `)).toBe(true)
    expect(card.getByText(/^Originally recorded: BP 120\/80 mmHg/)).toBeTruthy()
    expect(card.queryByText(/^Corrected \(correction 1\):/)).toBeNull()
  })

  it('marks vitals entered in error with today’s warning', async () => {
    vitals = [{ ...VITAL, status: 'entered_in_error' }]
    const card = await openEncounter()
    expect(await card.findByText(RETRACTED_TEXT)).toBeTruthy()
    // Today's warning badge (Clinical.tsx VitalPanel), not the shared map's neutral tone.
    const badge = card.getByText('Entered in error')
    expect(badge.className).toContain(TONE_OUTLINE.warn)
    expect(badge.className).not.toContain(TONE_OUTLINE.neutral)
  })

  it('pages past the first 50 vitals with the card’s Record pages, History following the page shown', async () => {
    const later = { ...VITAL, id: 'vital-2', createdAt: '2026-10-29T08:05:00.000Z', pulseBpm: 88 }
    api.records.mockImplementation(async (_f: string, _p: string, _e: string, kind: string, page?: { cursor?: string }) => {
      if (kind !== 'vitals') return { items: [], nextCursor: null }
      return page?.cursor === 'vitals-2' ? { items: [later], nextCursor: null } : { items: [VITAL], nextCursor: 'vitals-2' }
    })
    renderWithTriage()
    const card = await vitalsCard()
    const pager = await card.findByRole('navigation', { name: 'Record pages' })
    expect(within(pager).getByText('Page 1')).toBeTruthy()
    fireEvent.click(within(pager).getByRole('button', { name: 'Next page' }))
    expect(await card.findByText(/· 88 bpm/)).toBeTruthy()
    const link = card.getByRole('link', { name: 'Vitals recorded' })
    expect(link.getAttribute('href')).toBe(`/provider/triage/${ENCOUNTER_ID}~vital-2`)
    expect(api.records).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'vitals', { cursor: 'vitals-2', fresh: false })
    expect(within(pager).getByText('Page 2')).toBeTruthy()
    expect(card.queryByText(/· 80 bpm/)).toBeNull()
    // History lists the page the card shows, with no pager of its own for it.
    const history = within(screen.getByRole('heading', { level: 2, name: 'History' }).closest('section') as HTMLElement)
    expect(history.getByRole('link', { name: `Vitals · ${formatWhen(later.createdAt)}` })).toBeTruthy()
    expect(history.queryByRole('navigation', { name: 'Record pages' })).toBeNull()
    // The page move never reaches the address (a navigation lands after the render that asked for it).
    await act(async () => {})
    expect(screen.getByTestId('address').textContent).toBe(`/provider/clinical/${ENCOUNTER_ID}`)
  })

  it('is not shown, and nothing is read, for a role that can’t read vitals', async () => {
    staff.permissions = ['ehr.encounter.read', 'ehr.note.read']
    renderPage(<ConsultWorkspace />, 'consult', `/${ENCOUNTER_ID}`)
    expect(await screen.findByRole('heading', { level: 1, name: consultationLabel(ENCOUNTER) })).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 2, name: 'Vitals' })).toBeNull()
    expect(vitalsReads()).toEqual([])
  })

  it('links "Record vitals" only for a role that may record vitals, with write access to the patient', async () => {
    let card = await openEncounter()
    expect(card.queryByRole('link', { name: 'Record vitals' })).toBeNull()
    cleanup()
    staff.permissions = [...READS, 'ehr.vital.write']
    card = await openEncounter()
    expect((await card.findByRole('link', { name: 'Record vitals' })).getAttribute('href')).toBe('/provider/triage/new')
    cleanup()
    // The write check is asked once per open patient (chart.tsx): a read-only grant is a patient opened again.
    staff.activePatient = activePatient()
    api.consentStatus.mockResolvedValue({ patientId: PATIENT_ID, facilityId: FACILITY_ID, purpose: 'direct-care', readAllowed: true, writeAllowed: false })
    card = await openEncounter()
    await screen.findByText('You can view this record but not change it.')
    expect(card.queryByRole('link', { name: 'Record vitals' })).toBeNull()
  })

  it('opens the vitals form from "Record vitals" with this visit chosen, the visit going in router state only', async () => {
    staff.permissions = [...READS, 'ehr.vital.write']
    renderWithTriage()
    const card = await vitalsCard()
    fireEvent.click(await card.findByRole('link', { name: 'Record vitals' }))
    // Today's Add vitals saves to the encounter shown (staff/routes/Clinical.tsx:1898).
    const visit = await screen.findByLabelText(labelled('Visit')) as HTMLSelectElement
    expect(visit.value).toBe(ENCOUNTER_ID)
    expect(screen.getByTestId('address').textContent).toBe('/provider/triage/new')
  })

  it('chooses the visit it was handed only when it is one of this patient’s visits read', async () => {
    staff.permissions = [...READS, 'ehr.vital.write']
    renderWithTriage({ pathname: '/provider/triage/new', state: { visitId: OTHER.id } })
    expect((await screen.findByLabelText(labelled('Visit')) as HTMLSelectElement).value).toBe(OTHER.id)
    cleanup()
    renderWithTriage({ pathname: '/provider/triage/new', state: { visitId: 'e9999999-0000-4000-8000-000000000009' } })
    // Not one of them: the clinician chooses, as before.
    expect((await screen.findByLabelText(labelled('Visit')) as HTMLSelectElement).value).toBe('')
  })
})

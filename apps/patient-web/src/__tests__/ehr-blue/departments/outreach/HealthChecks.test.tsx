import { act, cleanup, configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, renderDept } from '../harness'
import { CHECK_WEIGHT_HEIGHT, HealthChecks, leaveHealthChecks, REFER_TODAY, savedOverText, SEE_CLINICIAN, SCREENING_CLASH, SCREENING_MERGED, SCREENING_NO_SIGNAL, SCREENING_RELOAD_OFFLINE, SCREENING_INCOMPLETE, SCREENING_INVALID, SCREENING_KEPT, SCREENING_NOT_FOUND, SCREENING_OFFLINE,
  SCREENING_REDACTED, SCREENING_RELOADED } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore, type HealthChecksStore, type PendingHealthChecks } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { claimChecks, forgetOutreachSendOrder, outreachQueueStore, sendWaitingOutreachEntriesFor } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { CHECKS_GONE, CHECKS_UNREADABLE, KEEP_WAIT_TRIES, SCREENING_BUSY, SCREENING_EARLIER_UNAVAILABLE, SCREENING_QUEUED_SESSION, SCREENING_QUEUED_UNAVAILABLE } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { CLASH_NEEDS_SIGNAL, checksClashText, forgetLastReadChecks, lastLoadedText, queuedAfterText, SCREENING_EARLIER_UNKNOWN, SCREENING_QUEUED, SCREENING_QUEUED_PAGE,
  SCREENING_SAVED } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { listenForReports, withoutRandom } from '../../../reports'
import { REGISTRATION_NOTICE_VERSION, registrationNotice, registrationNotice20261114, registrationNotice20261114b, registrationNotice20261101, registrationNotice20261217 } from '../../../../outreachTerms'

/*
 * "Health checks" on a registration (outreach-api 0118): hidden while Outreach does not serve the route, the whole
 * screening saved with a key per save attempt and If-Match after the first save, every refusal in plain words, nothing
 * typed lost without signal. With the registration's area and the list's "Health checks recorded". Fictional data only.
 */
// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })

const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const CASE_ID = 'case-1'
const session = vi.hoisted(() => ({ permissions: ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write'] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(session.permissions,
      { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Ajegunle Health Volunteers', roles: ['outreach_volunteer'] })),
  }
})

const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), createOutreachCase: vi.fn(),
  linkExistingOutreachCase: vi.fn(), outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(),
  outreachInvitations: vi.fn(), createOutreachInvitation: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const CAMPAIGN = { id: 'campaign-1', name: 'Ajegunle health week', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', rowVersion: 2 }
const pending = (id: string, extra: Record<string, unknown> = {}) => ({ id, campaignId: 'campaign-1', status: 'identity_resolution_pending',
  fullName: 'Kemi Balogun', ageYears: 30, sex: 'female', temporaryPatientId: `tmp_${id}`, createdAt: '2026-11-14T09:00:00.000Z', rowVersion: 1, ...extra })

const NULLS = {
  bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
  glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
  seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
}
const saved = (version: number, values: Record<string, unknown>) => ({ ...NULLS, ...values, caseId: CASE_ID, version,
  recordedAt: '2026-11-14T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-11-14T09:30:00.000Z' })

afterEach(() => { clockBack() })
beforeEach(() => {
  // What Outreach serves is remembered for the session (outreachServed.ts): each test starts knowing nothing.
  forgetOutreachServed()
  // The list's first read (hid-system#247) is today's request; an Outreach before paging answers it with no cursor.
  api.outreachCasesPage.mockImplementation(async (facilityId: string) => ({ items: await api.outreachCases(facilityId), nextCursor: null }))
  vi.clearAllMocks()
  session.permissions = ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write']
  setOutreachQueueStore(memoryQueueStore())
  api.outreachCampaigns.mockResolvedValue([CAMPAIGN])
  api.outreachCases.mockResolvedValue([])
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockResolvedValue([{ id: 'm-1', campaignId: 'campaign-1', membershipId: 'membership-demo-1', role: 'member', createdAt: '2026-11-01T00:00:00.000Z' }])
  api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'member', people: [] })
  api.outreachInvitations.mockResolvedValue({ members: [], invitations: [] })
  api.outreachScreening.mockResolvedValue({ screening: null })
  sessionStorage.clear()
  localStorage.clear()
})

async function press(button: HTMLElement) {
  await act(async () => { fireEvent.click(button) })
}

function renderChecks(canWrite = true) {
  return renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite={canWrite} />)
}

const region = () => screen.getByRole('region', { name: 'Health checks' })
const box = (name: RegExp | string) => within(region()).getByRole('textbox', { name }) as HTMLInputElement
const type = (name: RegExp | string, value: string) => fireEvent.change(box(name), { target: { value } })
const choose = (name: RegExp | string, value: string) =>
  fireEvent.change(within(region()).getByRole('combobox', { name }), { target: { value } })
const saveButton = () => within(region()).getByRole('button', { name: 'Save health checks' })

describe('Health checks', () => {
  it.each(['NOT_FOUND', 'API_ROUTE_NOT_FOUND'])('is not shown while Outreach does not serve the route (404 %s)', async code => {
    api.outreachScreening.mockRejectedValue(new HidApiError(404, 'x', { code }))
    renderChecks()
    await waitFor(() => expect(api.outreachScreening).toHaveBeenCalledWith(GROUP_ID, CASE_ID, expect.anything()))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Health checks' })).toBeNull())
  })

  it('is on the case view after a registration is saved, with its groups', async () => {
    api.createOutreachCase.mockResolvedValue(pending(CASE_ID))
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await waitFor(() => expect(screen.getByRole('option', { name: 'Ajegunle health week' })).toBeTruthy())
    fireEvent.change(screen.getByRole('textbox', { name: /Full name/ }), { target: { value: 'Kemi Balogun' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /Age in years/ }), { target: { value: '30' } })
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(await screen.findByText('Registration saved')).toBeTruthy()
    await screen.findByRole('button', { name: 'Save health checks' })
    for (const group of ['Vital signs', 'Blood sugar', 'Malaria test', 'Hearing', 'Consultation', 'Medicines given', 'Referral']) {
      expect(within(region()).getByRole('group', { name: group })).toBeTruthy()
    }
  })

  it.each([['waiting for a Health ID', {}], ['with nothing more to do', { status: 'identity_resolved' }]])(
    '“Next person” is the one way to a new registration, also for one %s: with readings typed it saves them and stays for a warning', async (_which, extra) => {
      api.createOutreachCase.mockResolvedValue(pending(CASE_ID, extra))
      renderDept(<Outreach />)
      await press(await screen.findByRole('button', { name: 'New registration' }))
      await waitFor(() => expect(screen.getByRole('option', { name: 'Ajegunle health week' })).toBeTruthy())
      fireEvent.change(screen.getByRole('textbox', { name: /Full name/ }), { target: { value: 'Kemi Balogun' } })
      fireEvent.change(screen.getByRole('spinbutton', { name: /Age in years/ }), { target: { value: '30' } })
      await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
      await press(screen.getByRole('button', { name: 'Save registration' }))
      await screen.findByRole('button', { name: 'Save health checks' })
      expect(screen.queryByRole('button', { name: 'Register another person' })).toBeNull()
      api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { bpSystolic: 182, bpDiastolic: 117 }) })
      type(/top number/, '182')
      type(/bottom number/, '117')
      aSecondLater()
      await press(screen.getByRole('button', { name: 'Next person' }))
      const held = await screen.findByRole('group', { name: 'Before the next person' })
      expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('heading', { level: 1, name: 'New registration' })).toBeNull()
      // First what is for them today, then what the save came to.
      expect(held.compareDocumentPosition(document.querySelector('[data-save-result]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })
  it('saves the whole screening the first time with a new key and no version, then with its version', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { bpSystolic: 128, bpDiastolic: 84, weightKg: 70, heightCm: 170,
      glucoseValue: 6.1, glucoseUnit: 'mmol/L', glucoseTiming: 'random', malariaRdt: 'negative', medicinesGiven: [{ name: 'Paracetamol', dose: '500 mg' }] }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    const systolic = box(/Blood pressure, top number/)
    expect(systolic.inputMode).toBe('numeric')
    expect(box(/^Temperature/).inputMode).toBe('decimal')
    type(/Blood pressure, top number/, '128')
    type(/Blood pressure, bottom number/, '84')
    type(/^Weight/, '70')
    type(/^Height/, '170')
    expect(within(region()).getByText(/BMI about/).textContent).toContain('24.2')
    type(/^Reading/, '6.1')
    choose(/^Unit/, 'mmol/L')
    choose(/Fasting or random/, 'random')
    choose(/Malaria rapid test/, 'negative')
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    type(/^Medicine 1/, 'Paracetamol')
    type(/Dose of medicine 1/, '500 mg')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    const [facility, caseId, body, write] = api.saveOutreachScreening.mock.calls[0]!
    expect([facility, caseId]).toEqual([GROUP_ID, CASE_ID])
    expect(body).toEqual({ ...NULLS, bpSystolic: 128, bpDiastolic: 84, weightKg: 70, heightCm: 170, glucoseValue: 6.1, glucoseUnit: 'mmol/L',
      glucoseTiming: 'random', malariaRdt: 'negative', medicinesGiven: [{ name: 'Paracetamol', dose: '500 mg' }] })
    expect(write.version).toBeUndefined()
    expect(write.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()

    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(2, { bpSystolic: 130, bpDiastolic: 84 }) })
    type(/Blood pressure, top number/, '130')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    const second = api.saveOutreachScreening.mock.calls[1]![3]
    expect(second.version).toBe(1)
    expect(second.idempotencyKey).not.toBe(write.idempotencyKey)
  })

  it('fills the form from a saved screening, and says when it was saved', async () => {
    api.outreachScreening.mockResolvedValue({ screening: saved(3, { temperatureC: 37.4, seenByClinician: true, clinicianName: 'Dr Demo', referred: true,
      referredTo: 'General Hospital', medicinesGiven: [{ name: 'ACT', dose: null }] }) })
    renderChecks()
    await waitFor(() => expect(box(/^Temperature/).value).toBe('37.4'))
    expect(box(/Clinician’s name/).value).toBe('Dr Demo')
    expect(box(/Referred to/).value).toBe('General Hospital')
    expect(box(/^Medicine 1/).value).toBe('ACT')
    expect(region().textContent).toContain('Last saved')
  })

  it('checks every field before sending anything, focus on the first refused', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    await press(saveButton())
    expect(within(region()).getByText('Enter at least one health check before saving.')).toBeTruthy()
    type(/Blood pressure, top number/, '120')
    type(/^Temperature/, '36.55')
    type(/^Reading/, '5.65')
    await press(saveButton())
    expect(within(region()).getByText('Enter both blood pressure numbers, or neither.')).toBeTruthy()
    expect(within(region()).getByText('Enter a temperature from 30.0 to 45.0 °C, with one decimal place at most.')).toBeTruthy()
    expect(within(region()).getByText('Enter the reading as a number, with one decimal place at most.')).toBeTruthy()
    // Nothing left empty is marked (owner, 17 Dec 2026): not fasting or random. A blood sugar typed without its unit is
    // marked, as one blood pressure number is: alone it means nothing (the clinical lead, hid-system#258, 17 Dec 2026).
    expect(within(region()).queryByText('Choose fasting or random.')).toBeNull()
    expect(within(region()).getByText('Choose the unit of the blood sugar reading.')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(box(/Blood pressure, bottom number/)))
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it('shows the clinician’s name only when seen, and where to only when referred', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    expect(within(region()).queryByRole('textbox', { name: /Clinician’s name/ })).toBeNull()
    expect(within(region()).queryByRole('textbox', { name: /Referred to/ })).toBeNull()
    choose(/Seen by a clinician/, 'yes')
    choose(/^Referred$/, 'yes')
    expect(box(/Clinician’s name/)).toBeTruthy()
    expect(box(/Referred to/)).toBeTruthy()
  })

  it('adds and removes medicines, up to 10', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    for (let index = 0; index < 10; index += 1) await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    expect(within(region()).queryByRole('button', { name: 'Add a medicine' })).toBeNull()
    expect(within(region()).getByText('Up to 10 medicines.')).toBeTruthy()
    await press(within(region()).getByRole('button', { name: 'Remove medicine 3' }))
    expect(within(within(region()).getByRole('list', { name: 'Medicines given' })).getAllByRole('listitem')).toHaveLength(9)
  })

  it('a case opened with no signal says so, and to write the readings on paper', async () => {
    api.outreachScreening.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderChecks()
    expect(await screen.findByText(SCREENING_NO_SIGNAL)).toBeTruthy()
    expect(SCREENING_NO_SIGNAL).toBe('Health checks can’t be opened without signal. Write the readings on paper and add them here when you have signal.')
  })

  it('without signal, says so, keeps everything typed, and sends the same key when saved again', async () => {
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
      .mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 80 }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_OFFLINE)).toBeTruthy()
    expect(SCREENING_OFFLINE).toBe('No signal, so we can’t tell if the health checks were saved. Your typing is still here while this page stays open. Write the readings on paper before you move on. Press Save again when you have signal. Nothing is saved twice.')
    expect(box(/^Pulse/).value).toBe('80')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachScreening.mock.calls[1]![3].idempotencyKey).toBe(api.saveOutreachScreening.mock.calls[0]![3].idempotencyKey)
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
  })

  it.each([[412, 'VERSION_CONFLICT'], [409, 'OUTREACH_SCREENING_EXISTS'], [428, 'IF_MATCH_REQUIRED']])(
    'on %s %s reads their checks and saves only this volunteer’s changes on top, with a new key, saying so (owner, 17 Dec 2026)', async (status, code) => {
      api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 70, malariaRdt: 'negative', temperatureC: 36.5 }) })
        .mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 90, malariaRdt: 'positive', temperatureC: 36.5 }) })
      api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(status, 'x', { code }))
        .mockResolvedValueOnce({ screening: saved(3, { pulseBpm: 75, malariaRdt: 'positive', temperatureC: 37.0 }) })
      renderChecks()
      await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
      type(/^Pulse/, '75')
      type(/^Temperature/, '37.0')
      await press(saveButton())
      await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
      // Every field is sent, so one station never erases another's entries.
      expect(api.saveOutreachScreening.mock.calls[0]![2]).toEqual({ ...NULLS, pulseBpm: 75, malariaRdt: 'negative', temperatureC: 37 })
      expect(api.saveOutreachScreening.mock.calls[0]![3].version).toBe(1)
      // Their malaria result is kept, with this volunteer's pulse and temperature, on their version, with a new key.
      expect(api.saveOutreachScreening.mock.calls[1]![2]).toEqual({ ...NULLS, pulseBpm: 75, malariaRdt: 'positive', temperatureC: 37 })
      expect(api.saveOutreachScreening.mock.calls[1]![3].version).toBe(2)
      expect(api.saveOutreachScreening.mock.calls[1]![3].idempotencyKey).not.toBe(api.saveOutreachScreening.mock.calls[0]![3].idempotencyKey)
      // Both changed the pulse: this volunteer's was kept, and the page says which.
      expect(await within(region()).findByText(savedOverText(['pulse']))).toBeTruthy()
      expect(savedOverText(['pulse'])).toBe('Someone else saved health checks for this person too. Your changes are saved on top of theirs. You both changed pulse: yours replaced theirs.')
      expect(box(/^Pulse/).value).toBe('75')
      expect(within(region()).queryByText(SCREENING_RELOADED)).toBeNull()
    })

  it('after a clash, keeps a blood sugar typed in mmol/L whole against their mg/dL reading, and says so', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: null })
      .mockResolvedValueOnce({ screening: saved(1, { glucoseValue: 100, glucoseUnit: 'mg/dL' }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' }))
      .mockResolvedValueOnce({ screening: saved(2, { glucoseValue: 20, glucoseUnit: 'mmol/L' }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    choose(/^Unit/, 'mmol/L')
    type(/^Reading/, '20.0')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    // 20 mmol/L (a high sugar), never 20 mg/dL (a severe low): the reading goes with its own unit.
    expect(api.saveOutreachScreening.mock.calls[1]![2]).toEqual({ ...NULLS, glucoseValue: 20, glucoseUnit: 'mmol/L' })
    expect(await within(region()).findByText(savedOverText(['blood sugar']))).toBeTruthy()
  })

  it('after a clash, keeps a blood pressure whole when only its top number was changed here', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { bpSystolic: 120, bpDiastolic: 80 }) })
      .mockResolvedValueOnce({ screening: saved(2, { bpSystolic: 160, bpDiastolic: 100 }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      .mockResolvedValueOnce({ screening: saved(3, { bpSystolic: 140, bpDiastolic: 80 }) })
    renderChecks()
    await waitFor(() => expect(box(/Blood pressure, top number/).value).toBe('120'))
    type(/Blood pressure, top number/, '140')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachScreening.mock.calls[1]![2]).toEqual({ ...NULLS, bpSystolic: 140, bpDiastolic: 80 })
    expect(await within(region()).findByText(savedOverText(['blood pressure']))).toBeTruthy()
  })

  it('after a clash, does not say a pulse both stations changed to the same value was replaced', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 70 }) })
      .mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 80, malariaRdt: 'negative' }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      .mockResolvedValueOnce({ screening: saved(3, { pulseBpm: 80, malariaRdt: 'negative', temperatureC: 37 }) })
    renderChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
    type(/^Pulse/, '80')
    type(/^Temperature/, '37.0')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachScreening.mock.calls[1]![2]).toEqual({ ...NULLS, pulseBpm: 80, malariaRdt: 'negative', temperatureC: 37 })
    expect(await within(region()).findByText(savedOverText([]))).toBeTruthy()
  })

  it('after a clash, a failed read of their checks keeps the typing and the way to try again', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 70, malariaRdt: 'negative' }) })
      .mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
      .mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 90, malariaRdt: 'positive' }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      .mockResolvedValueOnce({ screening: saved(3, { pulseBpm: 75, malariaRdt: 'positive' }) })
    renderChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
    type(/^Pulse/, '75')
    await press(saveButton())
    // Their checks are read at once; with no signal for that, it says so, and the way to read them again stays.
    expect(await within(region()).findByText(SCREENING_RELOAD_OFFLINE)).toBeTruthy()
    // Nothing replaced: the typing and the form are still here, and leaving still asks.
    expect(box(/^Pulse/).value).toBe('75')
    expect(saveButton()).toBeTruthy()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(leaveHealthChecks()).toBe(false)
    confirm.mockRestore()
    // With signal again, their checks come in under the typing.
    await press(within(region()).getByRole('button', { name: 'Show their checks' }))
    expect(await within(region()).findByText(SCREENING_MERGED)).toBeTruthy()
    expect(box(/^Pulse/).value).toBe('75')
    expect((within(region()).getByRole('combobox', { name: /Malaria rapid test/ }) as HTMLSelectElement).value).toBe('positive')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachScreening.mock.calls[1]![2]).toEqual({ ...NULLS, pulseBpm: 75, malariaRdt: 'positive' })
    expect(api.saveOutreachScreening.mock.calls[1]![3].version).toBe(2)
  })

  it('after clashing again and again, keeps the typing and the way to see their checks', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 70 }) })
      .mockResolvedValue({ screening: saved(2, { pulseBpm: 90 }) })
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
    renderChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
    type(/^Pulse/, '75')
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_RELOADED)).toBeTruthy()
    expect(SCREENING_RELOADED).toBe('Someone else saved checks for this person while you were typing. Press Show their checks: your typing stays.')
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(3)
    expect(box(/^Pulse/).value).toBe('75')
    expect(within(region()).getByRole('button', { name: 'Show their checks' })).toBeTruthy()
  })

  it('after a clash, keeps the other station’s medicines: this station saved a medicine earlier, then only typed a pulse', async () => {
    const paracetamol = { name: 'Paracetamol', dose: '1 g' }
    const antimalarial = { name: 'Artemether-lumefantrine', dose: '4 tablets twice a day' }
    api.outreachScreening.mockResolvedValueOnce({ screening: null })
      .mockResolvedValueOnce({ screening: saved(2, { medicinesGiven: [paracetamol, antimalarial] }) })
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { medicinesGiven: [paracetamol] }) })
      .mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      .mockResolvedValueOnce({ screening: saved(3, { pulseBpm: 88, medicinesGiven: [paracetamol, antimalarial] }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    type(/^Medicine 1/, 'Paracetamol')
    type(/^Dose of medicine 1/, '1 g')
    await press(saveButton())
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
    // Meanwhile another station adds an antimalarial (version 2). This station types a pulse only.
    type(/^Pulse/, '88')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(3))
    expect(api.saveOutreachScreening.mock.calls[2]![2]).toEqual({ ...NULLS, pulseBpm: 88, medicinesGiven: [paracetamol, antimalarial] })
    expect(api.saveOutreachScreening.mock.calls[2]![3].version).toBe(2)
    expect(await within(region()).findByText(savedOverText([]))).toBeTruthy()
    await waitFor(() => expect(box(/^Medicine 2/).value).toBe('Artemether-lumefantrine'))
  })

  it('after a clash, keeps the medicines both stations added', async () => {
    const paracetamol = { name: 'Paracetamol', dose: '1 g' }
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { medicinesGiven: [paracetamol] }) })
      .mockResolvedValueOnce({ screening: saved(2, { medicinesGiven: [paracetamol, { name: 'Artemether-lumefantrine', dose: null }] }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' }))
      .mockResolvedValueOnce({ screening: saved(3, {}) })
    renderChecks()
    await waitFor(() => expect(box(/^Medicine 1/).value).toBe('Paracetamol'))
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    type(/^Medicine 2/, 'ORS')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachScreening.mock.calls[1]![2].medicinesGiven).toEqual([paracetamol, { name: 'Artemether-lumefantrine', dose: null }, { name: 'ORS', dose: null }])
  })

  it('a case with a saved medicine is not “not saved”: after loading it, and after saving', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { medicinesGiven: [{ name: 'Paracetamol', dose: '1 g' }] }) })
      renderChecks()
      await waitFor(() => expect(box(/^Medicine 1/).value).toBe('Paracetamol'))
      expect(leaveHealthChecks()).toBe(true)
      type(/^Pulse/, '72')
      api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 72, medicinesGiven: [{ name: 'Paracetamol', dose: '1 g' }] }) })
      await press(saveButton())
      expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
      await act(async () => { await Promise.resolve() })
      expect(leaveHealthChecks()).toBe(true)
      expect(confirm).not.toHaveBeenCalled()
    } finally {
      confirm.mockRestore()
    }
  })

  it('after a lost answer, a line break or double space in a text is no false clash: text is sent as Outreach keeps it', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 70 }) })
      .mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 70, outcome: 'Rest and fluids. Come back if worse.' }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ screening: saved(3, { pulseBpm: 72, outcome: 'Rest and fluids. Come back if worse.' }) })
    renderChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
    type(/Outcome or advice/, 'Rest and fluids.\nCome back  if worse.')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2].outcome).toBe('Rest and fluids. Come back if worse.')
    // That save did land (version 2): the next one goes on version 2, not as a clash on 1.
    type(/^Pulse/, '72')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachScreening.mock.calls[1]![3].version).toBe(2)
    expect(within(region()).queryByText(SCREENING_RELOADED)).toBeNull()
  })

  it.each([[503, 'SERVICE_UNAVAILABLE'], [502, 'BAD_GATEWAY'], [408, 'REQUEST_TIMEOUT'], [429, 'RATE_LIMITED']])(
    'after %s %s on a save that Outreach did store, the next save is no false clash', async (status, code) => {
      api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 70 }) })
        .mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 75 }) })
      api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(status, 'x', { code }))
        .mockResolvedValueOnce({ screening: saved(3, { pulseBpm: 75, temperatureC: 37.2 }) })
      renderChecks()
      await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
      type(/^Pulse/, '75')
      await press(saveButton())
      await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
      type(/^Temperature/, '37.2')
      await press(saveButton())
      await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
      expect(api.saveOutreachScreening.mock.calls[1]![3].version).toBe(2)
      expect(within(region()).queryByText(SCREENING_RELOADED)).toBeNull()
    })

  it('after a save whose answer was lost, checks what Outreach holds before saving again (no false conflict)', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 70 }) })
      .mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 75 }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ screening: saved(3, { pulseBpm: 75, temperatureC: 37.2 }) })
    renderChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
    type(/^Pulse/, '75')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    // The first save did land (version 2 holds pulse 75): the next one goes on version 2, not as a conflict on 1.
    type(/^Temperature/, '37.2')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachScreening.mock.calls[1]![3].version).toBe(2)
    expect(within(region()).queryByText(SCREENING_RELOADED)).toBeNull()
  })

  it('saves nothing when only a unit or timing is chosen', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    const unit = within(region()).getByRole('combobox', { name: /unit/i }) as HTMLSelectElement
    fireEvent.change(unit, { target: { value: unit.options[1]!.value } })
    await press(saveButton())
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it('rounds a height to whole centimetres as the field is left', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Height/, '165.6')
    fireEvent.blur(box(/^Height/))
    expect(box(/^Height/).value).toBe('166')
    expect(region().textContent).toContain('Whole centimetres')
  })

  it('says the hearing results, the meter’s unit and HI or LO, and an invalid malaria test in plain words', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    const left = within(region()).getByRole('combobox', { name: /Left ear/ })
    expect(within(left).getAllByRole('option').map(option => option.textContent)).toEqual(
      expect.arrayContaining(['Passed', 'Didn’t pass (needs a full hearing test)', 'Not done']))
    expect(region().textContent).toContain('Choose the unit shown on the meter. If it shows HI or LO, leave the reading empty, write HI or LO in Outcome or advice and tell a clinician.')
    expect(region().textContent).toContain('If the test was invalid (no control line), do it again with a new test. If you can’t, choose Not done.')
  })

  it('saved checks emptied are not sent: it says how to mark checks entered on the wrong person', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 80 }) })
    renderChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('80'))
    type(/^Pulse/, '')
    await press(saveButton())
    expect(await within(region()).findByText('To remove these checks, write why in Outcome or advice (for example, entered on the wrong person), then save.')).toBeTruthy()
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it.each([
    ['a blood pressure of 182/117', (t: typeof type) => { t(/top number/, '182'); t(/bottom number/, '117') }],
    ['a pulse of 130', (t: typeof type) => t(/^Pulse/, '130')],
    ['a temperature of 38.6', (t: typeof type) => t(/^Temperature/, '38.6')],
    ['a blood sugar of 3.2 mmol/L', (t: typeof type) => { t(/^Reading/, '3.2'); choose(/^Unit/, 'mmol/L') }],
    ['a blood sugar of 250 mg/dL', (t: typeof type) => { t(/^Reading/, '250'); choose(/^Unit/, 'mg/dL') }],
  ])('asks for a clinician to see the person after %s, and not for usual readings', async (_name, enter) => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/top number/, '124')
    type(/bottom number/, '78')
    type(/^Pulse/, '72')
    type(/^Temperature/, '36.8')
    expect(within(region()).queryByText(SEE_CLINICIAN)).toBeNull()
    enter(type)
    expect(within(region()).getByText(SEE_CLINICIAN)).toBeTruthy()
    expect(SEE_CLINICIAN).toBe('This reading is outside the usual range. Make sure a clinician sees this person before they leave.')
  })

  it('refers today for a typed blood sugar under 3.0 mmol/L or of 20.0 mmol/L or more, with the meter’s LO or HI advice (final check of #399)', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    // No unit is chosen until the volunteer chooses one: a reading typed alone gets no advice, so a mg/dL meter's severe
    // low (20 to 40 mg/dL) is never judged as a very high mmol/L reading (the clinical lead, hid-system#258, 17 Dec 2026).
    expect((within(region()).getByRole('combobox', { name: /^Unit/ }) as HTMLSelectElement).value).toBe('')
    type(/^Reading/, '30')
    expect(within(region()).queryByText(REFER_TODAY)).toBeNull()
    expect(within(region()).queryByText(FINDING_TEXT.glucoseHigh)).toBeNull()
    expect(within(region()).queryByText(FINDING_TEXT.glucoseLow)).toBeNull()
    choose(/^Unit/, 'mg/dL')
    expect(within(region()).getByText(REFER_TODAY)).toBeTruthy()
    expect(within(region()).getByText(FINDING_TEXT.glucoseLow)).toBeTruthy()
    expect(within(region()).queryByText(FINDING_TEXT.glucoseHigh)).toBeNull()
    choose(/^Unit/, 'mmol/L')
    type(/^Reading/, '2.8')
    expect(within(region()).getByText(REFER_TODAY)).toBeTruthy()
    expect(within(region()).getByText(FINDING_TEXT.glucoseLow)).toBeTruthy()
    expect(within(region()).queryByText(SEE_CLINICIAN)).toBeNull()
    type(/^Reading/, '20.0')
    expect(within(region()).getByText(FINDING_TEXT.glucoseHigh)).toBeTruthy()
    choose(/^Unit/, 'mg/dL')
    type(/^Reading/, '360')
    expect(within(region()).getByText(FINDING_TEXT.glucoseHigh)).toBeTruthy()
  })

  it('never asks for a clinician while a usual reading is being typed, nor for 70 mg/dL', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    const steps: Array<[RegExp, string]> = [[/top number/, '1'], [/top number/, '12'], [/top number/, '120'], [/bottom number/, '8'], [/bottom number/, '80'],
      [/^Pulse/, '7'], [/^Pulse/, '72'], [/^Temperature/, '3'], [/^Temperature/, '36'], [/^Temperature/, '36.8']]
    for (const [name, value] of steps) {
      type(name, value)
      expect(within(region()).queryByText(SEE_CLINICIAN)).toBeNull()
    }
    choose(/^Unit/, 'mg/dL')
    type(/^Reading/, '70')
    expect(within(region()).queryByText(SEE_CLINICIAN)).toBeNull()
    type(/^Reading/, '69')
    expect(within(region()).getByText(SEE_CLINICIAN)).toBeTruthy()
  })

  it('shows a baby’s BMI as it is: the weight-and-height check is for adults', async () => {
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite ageYears={0} />)
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Weight/, '2.2')
    type(/^Height/, '50')
    expect(region().textContent).toContain('BMI about')
    expect(within(region()).queryByText(CHECK_WEIGHT_HEIGHT)).toBeNull()
  })

  it('says to check weight and height when they give a BMI no one has, instead of showing it', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Weight/, '165')
    type(/^Height/, '64')
    expect(region().textContent).not.toContain('BMI about')
    expect(within(region()).getByText(CHECK_WEIGHT_HEIGHT)).toBeTruthy()
    type(/^Weight/, '64')
    type(/^Height/, '165')
    expect(region().textContent).toContain('BMI about')
    expect(within(region()).queryByText(CHECK_WEIGHT_HEIGHT)).toBeNull()
  })

  it('tells the case view once saved, so the list and the slip know health checks were recorded', async () => {
    const onSaved = vi.fn()
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 80 }) })
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite onSaved={onSaved} />)
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    expect(onSaved).not.toHaveBeenCalled()
    await press(saveButton())
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('leaves a height typed in metres as typed, and says to use centimetres', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Height/, '1.65')
    fireEvent.blur(box(/^Height/))
    expect(box(/^Height/).value).toBe('1.65')
    await press(saveButton())
    expect(await within(region()).findByText('Enter a height from 30 to 250 cm, in whole numbers. In centimetres: 1.65 m is 165.')).toBeTruthy()
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it('marks the field a 422 OUTREACH_SCREENING_OUT_OF_RANGE names', async () => {
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(422, 'x', { code: 'OUTREACH_SCREENING_OUT_OF_RANGE', detail: 'heightCm is out of range' }))
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Height/, '170')
    await press(saveButton())
    expect(await within(region()).findByText('Height is outside what Health ID accepts. Check it and try again.')).toBeTruthy()
    expect(box(/^Height/).getAttribute('aria-invalid')).toBe('true')
  })

  it.each([
    [422, 'OUTREACH_SCREENING_OUT_OF_RANGE', 'A value is outside what Health ID accepts. Check the numbers and try again.'],
    [422, 'OUTREACH_SCREENING_INCOMPLETE', SCREENING_INCOMPLETE],
    [400, 'VALIDATION_FAILED', SCREENING_INVALID],
    [409, 'IDEMPOTENCY_CONFLICT', SCREENING_CLASH],
    [404, 'OUTREACH_REGISTRATION_NOT_FOUND', SCREENING_NOT_FOUND],
  ])('says %s %s in plain words', async (status, code, words) => {
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(status, 'x', { code }))
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await press(saveButton())
    expect(await within(region()).findByText(words)).toBeTruthy()
    expect(box(/^Pulse/).value).toBe('80')
  })

  it('a new key after 409 IDEMPOTENCY_CONFLICT', async () => {
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'IDEMPOTENCY_CONFLICT' }))
      .mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 80 }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await press(saveButton())
    await within(region()).findByText(SCREENING_CLASH)
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(2))
    expect(api.saveOutreachScreening.mock.calls[1]![3].idempotencyKey).not.toBe(api.saveOutreachScreening.mock.calls[0]![3].idempotencyKey)
  })

  it('says the details were deleted (409 OUTREACH_REGISTRATION_REDACTED), and offers no save', async () => {
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_REGISTRATION_REDACTED' }))
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_REDACTED)).toBeTruthy()
    expect(within(region()).queryByRole('button', { name: 'Save health checks' })).toBeNull()
  })

  it('is read only without registration write', async () => {
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { pulseBpm: 72 }) })
    renderChecks(false)
    await waitFor(() => expect(box(/^Pulse/).value).toBe('72'))
    expect(box(/^Pulse/).readOnly).toBe(true)
    expect(within(region()).queryByRole('button', { name: 'Save health checks' })).toBeNull()
    expect(within(region()).queryByRole('button', { name: 'Add a medicine' })).toBeNull()
  })
})

/*
 * A reload never loses health checks typed (the owner's "no hassle" rule, 14 November 2026): what is typed and not saved
 * is kept for this tab (sessionStorage, never localStorage), brought back on top of the checks as saved, and dropped once
 * saved; the browser no longer asks before a reload; a save whose answer was lost is still checked after one. Fictional.
 */
describe('Health checks through a reload', () => {
  /** The page goes and comes back: everything in memory is lost, the tab's own storage is not. */
  function reload() {
    cleanup()
    return renderChecks()
  }
  const kept = () => Object.keys(sessionStorage).filter(key => key.includes('health-checks:'))

  it('brings back what was typed and not saved, kept for this tab only, and drops it once saved', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    choose(/Malaria rapid test/, 'negative')
    await waitFor(() => expect(kept()).toHaveLength(1))
    expect(kept()[0]).toContain(`staff-demo-1:${GROUP_ID}:${CASE_ID}`)
    expect(JSON.stringify({ ...localStorage })).not.toContain('80')

    reload()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('80'))
    expect((within(region()).getByRole('combobox', { name: /Malaria rapid test/ }) as HTMLSelectElement).value).toBe('negative')
    expect(within(region()).getByText(SCREENING_KEPT)).toBeTruthy()

    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 80, malariaRdt: 'negative' }) })
    await press(saveButton())
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toEqual({ ...NULLS, pulseBpm: 80, malariaRdt: 'negative' })
    await waitFor(() => expect(kept()).toEqual([]))
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { pulseBpm: 80, malariaRdt: 'negative' }) })
    reload()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('80'))
    expect(within(region()).queryByText(SCREENING_KEPT)).toBeNull()
  })

  it('brings back medicines typed before a reload merged with medicines someone else saved meanwhile', async () => {
    const paracetamol = { name: 'Paracetamol', dose: '1 g' }
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { medicinesGiven: [paracetamol] }) })
    renderChecks()
    await waitFor(() => expect(box(/^Medicine 1/).value).toBe('Paracetamol'))
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    type(/^Medicine 2/, 'ORS')
    await waitFor(() => expect(kept()).toHaveLength(1))
    // Meanwhile another station saves an antimalarial (version 2); then this tab reloads.
    api.outreachScreening.mockResolvedValue({ screening: saved(2, { medicinesGiven: [paracetamol, { name: 'Artemether-lumefantrine', dose: null }] }) })
    reload()
    await waitFor(() => expect(box(/^Medicine 3/).value).toBe('ORS'))
    expect(box(/^Medicine 2/).value).toBe('Artemether-lumefantrine')
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(3, {}) })
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2].medicinesGiven).toEqual([paracetamol,
      { name: 'Artemether-lumefantrine', dose: null }, { name: 'ORS', dose: null }])
  })

  it('a medicine added after a reload is its own row, not tied to one brought back', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    type(/^Medicine 1/, 'Amoxicillin')
    type(/^Dose of medicine 1/, '250 mg')
    await waitFor(() => expect(kept()).toHaveLength(1))
    // A real reload starts the row counter again, so a kept row's key is one a new row may get: give it such a key.
    const stored = kept()[0]!
    sessionStorage.setItem(stored, sessionStorage.getItem(stored)!.replace(/"key":"m\d+"/, '"key":"m1"'))
    reload()
    await waitFor(() => expect(box(/^Medicine 1/).value).toBe('Amoxicillin'))
    expect(document.getElementById(`outreach-screening-${CASE_ID}-medicine-m1-name`)).toBeNull()
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    type(/^Medicine 2/, 'Paracetamol')
    expect(box(/^Medicine 1/).value).toBe('Amoxicillin')
    expect(box(/^Dose of medicine 1/).value).toBe('250 mg')
    expect(box(/^Medicine 2/).value).toBe('Paracetamol')
  })

  it('brings typing back on top of checks someone else saved meanwhile', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await waitFor(() => expect(kept()).toHaveLength(1))
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { malariaRdt: 'positive' }) })
    reload()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('80'))
    expect((within(region()).getByRole('combobox', { name: /Malaria rapid test/ }) as HTMLSelectElement).value).toBe('positive')
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 80, malariaRdt: 'positive' }) })
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toEqual({ ...NULLS, pulseBpm: 80, malariaRdt: 'positive' })
    expect(api.saveOutreachScreening.mock.calls[0]![3].version).toBe(1)
  })

  it('asks before the page closes or reloads while checks aren’t saved (closing the tab loses what it keeps), and not once saved', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await waitFor(() => expect(kept()).toHaveLength(1))
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 80 }) })
    await press(saveButton())
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })

  it('after a reload, still checks a save whose answer was lost before saving again', async () => {
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { pulseBpm: 70 }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    renderChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
    type(/^Pulse/, '75')
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_OFFLINE)).toBeTruthy()
    await waitFor(() => expect(kept()).toHaveLength(1))
    expect(JSON.stringify({ ...localStorage })).not.toContain('75')

    // That save did land (version 2 holds pulse 75), and the page was reloaded before anyone knew.
    api.outreachScreening.mockResolvedValue({ screening: saved(2, { pulseBpm: 75 }) })
    reload()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('75'))
    await press(saveButton())
    // Outreach is asked what it holds, finds that save, and nothing is sent again.
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(kept()).toEqual([]))
  })
})

describe('the registration’s area and the list', () => {
  it('asks for no area while Outreach does not serve health checks yet (its registrations carry no hasScreening)', async () => {
    api.outreachCases.mockResolvedValue([pending('case-old')])
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await waitFor(() => expect(screen.getByRole('option', { name: 'Ajegunle health week' })).toBeTruthy())
    expect(screen.queryByRole('textbox', { name: /Area, town or LGA/ })).toBeNull()
  })

  it('sends the area typed, and shows it on the case', async () => {
    api.outreachCases.mockResolvedValue([pending('case-old', { hasScreening: false })])
    api.createOutreachCase.mockResolvedValue(pending(CASE_ID, { area: 'Ajegunle, Ajeromi-Ifelodun' }))
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await waitFor(() => expect(screen.getByRole('option', { name: 'Ajegunle health week' })).toBeTruthy())
    fireEvent.change(screen.getByRole('textbox', { name: /Full name/ }), { target: { value: 'Kemi Balogun' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /Age in years/ }), { target: { value: '30' } })
    const area = screen.getByRole('textbox', { name: /Area, town or LGA/ }) as HTMLInputElement
    expect(area.maxLength).toBe(100)
    fireEvent.change(area, { target: { value: '  Ajegunle,   Ajeromi-Ifelodun ' } })
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    expect(api.createOutreachCase.mock.calls[0]![1].area).toBe('Ajegunle, Ajeromi-Ifelodun')
    expect(await screen.findByText('Ajegunle, Ajeromi-Ifelodun')).toBeTruthy()
  })

  it('sends no area when none is typed', async () => {
    api.createOutreachCase.mockResolvedValue(pending(CASE_ID))
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await waitFor(() => expect(screen.getByRole('option', { name: 'Ajegunle health week' })).toBeTruthy())
    fireEvent.change(screen.getByRole('textbox', { name: /Full name/ }), { target: { value: 'Kemi Balogun' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /Age in years/ }), { target: { value: '30' } })
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    expect('area' in api.createOutreachCase.mock.calls[0]![1]).toBe(false)
  })

  it('says “Health checks recorded” on a registration that has them', async () => {
    api.outreachCases.mockResolvedValue([pending('case-a', { hasScreening: true }), pending('case-b', { fullName: 'Ada Obi', hasScreening: false })])
    renderDept(<Outreach />)
    const kemi = await screen.findByRole('button', { name: /Kemi Balogun/ })
    expect(kemi.textContent).toContain('Health checks recorded')
    expect(screen.getByRole('button', { name: /Ada Obi/ }).textContent).not.toContain('Health checks recorded')
  })

  it('reads the owner’s one-line notice (Q76) with the sentence that covers the sensitive tests (17 Dec 2026) and who can see them (30 Dec 2026), and keeps earlier notices for the record', () => {
    expect(registrationNotice('Ajegunle Health Volunteers')).toEqual([
      'Ajegunle Health Volunteers will write down your details and today\'s health check results, to care for you and follow up and assign a Health ID for you. Hospitals can see them through your Health ID. Today\'s checks can include tests such as HIV, hepatitis, syphilis, pregnancy and genotype, and their results are written down too.',
    ])
    expect(REGISTRATION_NOTICE_VERSION).toBe('outreach-notice-2026-12-30')
    expect(registrationNotice20261217('Ajegunle Health Volunteers')).toEqual([
      'Ajegunle Health Volunteers will write down your details and today\'s health check results, to care for you and follow up and assign a Health ID for you. Only this team and Health ID can see them. Today\'s checks can include tests such as HIV, hepatitis, syphilis, pregnancy and genotype, and their results are written down too.',
    ])
    // Outreach takes any version of this shape (outreach-api RegistrationConsentDto): no backend change.
    expect(REGISTRATION_NOTICE_VERSION).toMatch(/^[a-z0-9][a-z0-9.-]{2,63}$/)
    expect(registrationNotice20261114b('Ajegunle Health Volunteers')).toEqual([
      'Ajegunle Health Volunteers will write down your details and today\'s health check results, to care for you and follow up and assign a Health ID for you. Only this team and Health ID can see them.',
    ])
    const notice = registrationNotice20261114('Ajegunle Health Volunteers')
    expect(notice).toEqual([
      'Ajegunle Health Volunteers is registering people at this event on Health ID Outreach.',
      'We will write down your name, age and sex, the area where you live, your phone number or email if you want to give them, and the results of today\'s health checks, so the team can care for you and follow up.',
      'Only this outreach team and Health ID can see your details. Ajegunle Health Volunteers and Health ID are both responsible for looking after them.',
      'If you agree, we will also make a Health ID for you from these details. You can start using it later with your email, or with the code on your slip, and add the rest of your details then.',
      'If you don\'t get a Health ID, your details are deleted 1 year after the campaign closes (or 1 year after it starts, if it is never closed).',
      'You can say no to being registered. You can also say yes to being registered but no to a Health ID.',
      'To have your details deleted sooner, or to complain, contact Health ID support.',
    ])
    expect(registrationNotice20261101('x').join(' ')).toContain('This does not give you a Health ID.')
  })
})

describe('Health checks saved anyway (owner, 14 Nov 2026: "without input info like this they should be able continue")', () => {
  it('saves a blood sugar reading without fasting or random, in the unit chosen for it, with no red note', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { glucoseValue: 5.6, glucoseUnit: 'mmol/L' }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    // The blood sugar unit starts at "Not recorded": none is preselected (the clinical lead, hid-system#258, 17 Dec 2026).
    const unit = within(region()).getByRole('combobox', { name: /^Unit/ })
    expect(within(unit).getAllByRole('option').map(option => option.textContent)).toEqual(['Not recorded', 'mmol/L', 'mg/dL'])
    expect((unit as HTMLSelectElement).value).toBe('')
    choose(/^Unit/, 'mmol/L')
    type(/^Reading/, '5.6')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ glucoseValue: 5.6, glucoseUnit: 'mmol/L', glucoseTiming: null })
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
    expect(within(region()).queryByText('Choose fasting or random.')).toBeNull()
  })

  it('saves “referred” yes without where to', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { referred: true }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    choose(/^Referred$/, 'yes')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ referred: true, referredTo: null })
    expect(await within(region()).findByText('Health checks saved.')).toBeTruthy()
  })

  it('saves the rest when only one blood pressure number is typed, says what was not saved, and keeps it to finish', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 72 }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '72')
    type(/Blood pressure, top number/, '120')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ pulseBpm: 72, bpSystolic: null, bpDiastolic: null })
    await waitFor(() => expect(within(region()).getByText(/Health checks saved, except blood pressure/)).toBeTruthy())
    expect(box(/Blood pressure, top number/).value).toBe('120')
    expect(within(region()).getByText('Enter both blood pressure numbers, or neither.')).toBeTruthy()
  })

  it('saves the rest when a blood sugar is typed without its unit, says what was not saved, and keeps it to finish', async () => {
    // A mg/dL meter's severe low typed with no unit chosen: never saved or judged as mmol/L (the clinical lead,
    // hid-system#258, 17 Dec 2026). The rest is saved, as with one blood pressure number.
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 72 }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '72')
    type(/^Reading/, '30')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ pulseBpm: 72, glucoseValue: null, glucoseUnit: null })
    await waitFor(() => expect(within(region()).getByText(/Health checks saved, except blood sugar/)).toBeTruthy())
    expect(box(/^Reading/).value).toBe('30')
    expect(within(region()).getByText('Choose the unit of the blood sugar reading.')).toBeTruthy()
    expect(within(region()).queryByText(FINDING_TEXT.glucoseHigh)).toBeNull()
  })

  it('takes a red note away as soon as its field, or one saved with it, is changed', async () => {
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/Blood pressure, top number/, '120')
    await press(saveButton())
    expect(within(region()).getByText('Enter both blood pressure numbers, or neither.')).toBeTruthy()
    type(/Blood pressure, bottom number/, '80')
    await waitFor(() => expect(within(region()).queryByText('Enter both blood pressure numbers, or neither.')).toBeNull())
  })

  it('keeps what was saved before for a part left unfinished, so nothing saved is lost', async () => {
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { bpSystolic: 120, bpDiastolic: 80 }) })
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(2, { bpSystolic: 120, bpDiastolic: 80, pulseBpm: 72 }) })
    renderChecks()
    await waitFor(() => expect(box(/Blood pressure, top number/).value).toBe('120'))
    type(/^Pulse/, '72')
    type(/Blood pressure, bottom number/, '')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toMatchObject({ pulseBpm: 72, bpSystolic: 120, bpDiastolic: 80 })
  })
})

describe('Blood group (owner, 14 Nov 2026), kept at the start of Outcome or advice; genotype is a sensitive test since 0171', () => {
  it('saves "Blood group: O+." before the advice, reads it back into its box, and has no genotype choice', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { outcome: 'Blood group: O+. Drink water.' }) })
    renderChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    expect(within(region()).queryByRole('combobox', { name: /^Genotype/ })).toBeNull()
    choose(/^Blood group/, 'O+')
    fireEvent.change(within(region()).getByRole('textbox', { name: /Outcome or advice/ }), { target: { value: 'Drink water.' } })
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2].outcome).toBe('Blood group: O+. Drink water.')
    await waitFor(() => expect((within(region()).getByRole('combobox', { name: /^Blood group/ }) as HTMLSelectElement).value).toBe('O+'))
    expect((within(region()).getByRole('textbox', { name: /Outcome or advice/ }) as HTMLTextAreaElement).value).toBe('Drink water.')
  })

  it('keeps a genotype written before this release in Outcome or advice as text, and writes it back as it was', async () => {
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { outcome: 'Genotype: AS. Blood group: O+. Drink water.' }) })
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(2, { outcome: 'Genotype: AS. Blood group: O+. Drink water.', pulseBpm: 70 }) })
    renderChecks()
    await waitFor(() => expect((within(region()).getByRole('combobox', { name: /^Blood group/ }) as HTMLSelectElement).value).toBe('O+'))
    expect((within(region()).getByRole('textbox', { name: /Outcome or advice/ }) as HTMLTextAreaElement).value).toBe('Genotype: AS. Drink water.')
    type(/^Pulse/, '70')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2].outcome).toBe('Genotype: AS. Blood group: O+. Drink water.')
  })
})

/*
 * Health checks with no signal at an outreach group (owner, 14 Dec 2026: "outreach. suppose to work 100% offline"): a save
 * with no signal is kept on this device and sent when there is signal, with the same key; opened with no signal, the
 * checks last loaded on this device, or an empty form checked against Health ID before it is sent; checks for a
 * registration still on this device; and checks someone else's beat, shown to check. With signal, nothing changes.
 * Fictional data only.
 */
describe('Health checks with no signal, at an outreach group', () => {
  const ACCOUNT = 'staff-demo-1'
  let checksStore: HealthChecksStore
  /** A store that outlives a reload, as IndexedDB does; `durable: false` for a browser that keeps them in memory only. */
  function useChecksStore(durable = true) {
    const memory = memoryChecksStore()
    checksStore = { ...memory, durable }
    setOutreachChecksStore(checksStore)
  }
  beforeEach(() => {
    forgetLastReadChecks()
    useChecksStore()
  })
  function renderGroupChecks(extra: Partial<Parameters<typeof HealthChecks>[0]> = {}) {
    return renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite keepOffline personName="Kemi Balogun" {...extra} />)
  }
  const keptDraft = () => Object.keys(sessionStorage).filter(key => key.includes('health-checks:'))
  const entryOf = (overrides: Partial<PendingHealthChecks>): PendingHealthChecks => ({
    entryId: 'e0000000-0000-4000-8000-000000000001', accountId: ACCOUNT, facilityId: GROUP_ID, target: { caseId: CASE_ID }, personName: 'Kemi Balogun',
    input: { ...NULLS, pulseBpm: 75 }, idempotencyKey: 'k-kept', baseVersion: 1, base: { ...NULLS, pulseBpm: 70 },
    form: keptForm(formOfInput({ ...NULLS, pulseBpm: 75 })), attempted: false, savedAt: new Date().toISOString(), state: 'waiting', ...overrides,
  })

  it('says it all in the house style', () => {
    expect(SCREENING_QUEUED).toBe('No signal. These health checks are saved on this device and are sent when you have signal. Nothing is saved twice.')
    expect(SCREENING_QUEUED_PAGE).toBe('No signal. These health checks are saved on this page only: this browser can’t keep them after a reload. Stay on this page until they are sent.')
    expect(queuedAfterText('Kemi Balogun')).toBe('Saved on this device. They are sent after Kemi Balogun’s registration, when you have signal.')
    expect(lastLoadedText('14 Dec 2026, 10:12')).toBe('No signal. These are the health checks last loaded on this device, at 14 Dec 2026, 10:12. Anything you save is kept on this device and sent when you have signal.')
    expect(SCREENING_EARLIER_UNKNOWN).toBe('No signal, so earlier health checks for this person can’t be shown. Record today’s checks: they are kept on this device and sent when you have signal. Earlier checks show here once you have signal.')
    expect(checksClashText('Kemi Balogun')).toBe('Someone else saved health checks for Kemi Balogun before yours were sent. Open them to check, then save. Nothing was saved over theirs.')
  })

  it('keeps a save with no signal on this device, exactly as sent, and stops asking before leaving', async () => {
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { pulseBpm: 70 }) })
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderGroupChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
    type(/^Pulse/, '75')
    await waitFor(() => expect(keptDraft()).toHaveLength(1))
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_QUEUED)).toBeTruthy()
    const [entry] = await checksStore.list()
    const [, caseId, body, write] = api.saveOutreachScreening.mock.calls[0]!
    expect(caseId).toBe(CASE_ID)
    expect(entry).toMatchObject({ accountId: ACCOUNT, facilityId: GROUP_ID, target: { caseId: CASE_ID }, personName: 'Kemi Balogun', input: body,
      idempotencyKey: write.idempotencyKey, baseVersion: 1, base: { ...NULLS, pulseBpm: 70 }, attempted: true, state: 'waiting' })
    expect(entry!.input).toEqual({ ...NULLS, pulseBpm: 75 })
    expect(within(region()).getByText('Waiting to send')).toBeTruthy()
    expect(box(/^Pulse/).value).toBe('75')
    // Kept on this device: no tab copy, and no question before leaving or reloading.
    await waitFor(() => expect(keptDraft()).toEqual([]))
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(false)
    expect(leaveHealthChecks()).toBe(true)
  })

  it('says a browser that can’t keep them after a reload keeps them on this page only, and still asks before leaving', async () => {
    useChecksStore(false)
    api.saveOutreachScreening.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    renderGroupChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_QUEUED_PAGE)).toBeTruthy()
    expect(await checksStore.list()).toHaveLength(1)
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)
  })

  it.each([[503, 'SERVICE_UNAVAILABLE'], [408, 'UNKNOWN'], [429, 'RATE_LIMITED']])(
    'with signal and Health ID unavailable (%s %s), keeps the save on this device as registrations are, with the same key, and says so', async (status, code) => {
      api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(status, 'x', { code }))
      renderGroupChecks()
      await waitFor(() => expect(saveButton()).toBeTruthy())
      type(/^Pulse/, '80')
      await press(saveButton())
      expect(await within(region()).findByText(SCREENING_QUEUED_UNAVAILABLE)).toBeTruthy()
      const [entry] = await checksStore.list()
      // It may have landed: sent again with the same key (saved once).
      expect(entry).toMatchObject({ input: { ...NULLS, pulseBpm: 80 }, idempotencyKey: api.saveOutreachScreening.mock.calls[0]![3].idempotencyKey,
        attempted: true, state: 'waiting' })
      expect(SCREENING_QUEUED_UNAVAILABLE).toBe('Health ID isn’t available right now. These health checks are saved on this device and are sent automatically. Nothing is saved twice.')
    })

  it.each([[new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' }), false], [new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }), true]])(
    'the sign-in had run out at Save: the health checks stay on this device, as results do, and it says to sign in again (%s)', async (answer, attempted) => {
      api.saveOutreachScreening.mockRejectedValueOnce(answer)
      renderGroupChecks()
      await waitFor(() => expect(saveButton()).toBeTruthy())
      type(/^Pulse/, '80')
      await press(saveButton())
      expect(await within(region()).findByText(SCREENING_QUEUED_SESSION)).toBeTruthy()
      // Refused for the sign-in, it was never stored; stopped on its way, it may have been.
      expect(await checksStore.list()).toMatchObject([{ input: { ...NULLS, pulseBpm: 80 }, idempotencyKey: api.saveOutreachScreening.mock.calls[0]![3].idempotencyKey, attempted, state: 'waiting' }])
    })

  it.each([['kept all the same', false, 1], ['not once signed out', true, 0]])('the page goes with the sign-in before the save is answered: %s', async (_what, signedOut, kept) => {
    let answer = () => {}
    api.saveOutreachScreening.mockImplementationOnce(async () => { await new Promise<void>(done => { answer = done }); throw new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' }) })
    const page = renderGroupChecks()
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await press(saveButton())
    page.unmount()
    if (signedOut) forgetOutreachTab()
    await act(async () => { answer(); await new Promise(done => { setTimeout(done, 20) }) })
    expect(await checksStore.list()).toHaveLength(kept)
  })

  describe('a save that arrived with its answer lost, then a reading of it left unfinished', () => {
    /** Saved as `first`, the answer lost; then `typed`, a part of it unfinished, and a pulse: what Health ID holds then. */
    async function unfinishedSince(render: () => unknown, first: readonly (readonly [RegExp, string])[], typed: readonly [RegExp, string]) {
      let held: { version: number; input: Record<string, unknown> } | null = null
      let lost = true
      api.outreachScreening.mockImplementation(async () => ({ screening: held ? saved(held.version, held.input) : null }))
      api.saveOutreachScreening.mockImplementation(async (_facility: string, _case: string, input: Record<string, unknown>, how: { version?: number }) => {
        if (held?.version !== how.version) throw new HidApiError(held && how.version === undefined ? 409 : 412, 'x', { code: how.version === undefined ? 'OUTREACH_SCREENING_EXISTS' : 'VERSION_CONFLICT' })
        held = { version: (held?.version ?? 0) + 1, input }
        if (lost) { lost = false; throw new TypeError('Failed to fetch') }
        return { screening: saved(held.version, held.input) }
      })
      render()
      await waitFor(() => expect(saveButton()).toBeTruthy())
      for (const [name, value] of first) (String(name).includes('Unit') ? choose : type)(name, value)
      await press(saveButton())
      await waitFor(() => expect(lost).toBe(false))
      await waitFor(() => expect((saveButton() as HTMLButtonElement).disabled).toBe(false))
      type(...typed)
      type(/^Pulse/, '80')
      await press(saveButton())
      await waitFor(() => expect(held!.version).toBe(2))
      await waitFor(() => expect(region().textContent).toContain('1 part was left out'))
      return held!.input
    }
    const PRESSURE = [[/^Blood pressure, top/, '150'], [/^Blood pressure, bottom/, '95']] as const
    const SUGAR = [[/^Reading/, '5.6'], [/^Unit/, 'mmol/L']] as const

    it.each([['at an outreach group', () => renderGroupChecks()], ['at a hospital', () => renderChecks()]])('%s: one blood pressure number emptied, the whole reading stays on Health ID, and the rest is saved', async (_where, render) => {
      expect(await unfinishedSince(render, PRESSURE, [/^Blood pressure, bottom/, ''])).toMatchObject({ bpSystolic: 150, bpDiastolic: 95, pulseBpm: 80 })
      expect(box(/^Blood pressure, top/).value).toBe('150')
      expect(box(/^Blood pressure, bottom/).value).toBe('')
      expect(await checksStore.list()).toEqual([])
    })

    it('a blood sugar typed again out of range: the one that was saved stays on Health ID', async () => {
      expect(await unfinishedSince(() => renderGroupChecks(), SUGAR, [/^Reading/, '56'])).toMatchObject({ glucoseValue: 5.6, glucoseUnit: 'mmol/L', pulseBpm: 80 })
      expect(box(/^Reading/).value).toBe('56')
    })
  })

  it('without keepOffline (a page that runs no device queue), with Health ID unavailable, is told as before and nothing is kept on this device', async () => {
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite />)
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '80')
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(within(region()).queryByText(SCREENING_QUEUED_UNAVAILABLE)).toBeNull()
    expect(await checksStore.list()).toEqual([])
  })

  it('opened while Health ID is unavailable, at an outreach group, records today’s checks on this device as with no signal', async () => {
    api.outreachScreening.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    renderGroupChecks()
    expect(await within(region()).findByText(SCREENING_EARLIER_UNAVAILABLE)).toBeTruthy()
    type(/^Pulse/, '88')
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_QUEUED_UNAVAILABLE)).toBeTruthy()
    expect((await checksStore.list())[0]).toMatchObject({ baseVersion: 'unknown', base: null, input: { ...NULLS, pulseBpm: 88 } })
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it('opened again with no signal, shows the checks last loaded on this device, and keeps a save on their version', async () => {
    api.outreachScreening.mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 70, malariaRdt: 'negative' }) })
    renderGroupChecks()
    await waitFor(() => expect(box(/^Pulse/).value).toBe('70'))
    cleanup()
    api.outreachScreening.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderGroupChecks()
    expect(await within(region()).findByText(/^No signal. These are the health checks last loaded on this device, at /)).toBeTruthy()
    expect(box(/^Pulse/).value).toBe('70')
    expect((within(region()).getByRole('combobox', { name: /Malaria rapid test/ }) as HTMLSelectElement).value).toBe('negative')
    type(/^Temperature/, '37.1')
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_QUEUED)).toBeTruthy()
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    expect((await checksStore.list())[0]).toMatchObject({ baseVersion: 2, attempted: false,
      input: { ...NULLS, pulseBpm: 70, malariaRdt: 'negative', temperatureC: 37.1 }, base: { ...NULLS, pulseBpm: 70, malariaRdt: 'negative' } })
  })

  it('opened with no signal and nothing loaded before, shows an empty form, kept to check against Health ID before it is sent', async () => {
    api.outreachScreening.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    renderGroupChecks()
    expect(await within(region()).findByText(SCREENING_EARLIER_UNKNOWN)).toBeTruthy()
    expect(box(/^Pulse/).value).toBe('')
    type(/^Pulse/, '88')
    await press(saveButton())
    expect(await within(region()).findByText(SCREENING_QUEUED)).toBeTruthy()
    expect((await checksStore.list())[0]).toMatchObject({ baseVersion: 'unknown', base: null, input: { ...NULLS, pulseBpm: 88 } })
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it('without keepOffline, keeps the online-only health checks (hospital outreach teams keep them on the phone: OutreachHospitalOffline.test.tsx)', async () => {
    api.outreachScreening.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderDept(<HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite />)
    expect(await screen.findByText(SCREENING_NO_SIGNAL)).toBeTruthy()
    expect(await checksStore.list()).toEqual([])
  })

  it('opened with signal, sends what waits on this device at once, and shows it saved', async () => {
    await checksStore.change(() => ({ put: [entryOf({})], result: undefined }))
    api.outreachScreening.mockResolvedValue({ screening: saved(1, { pulseBpm: 70 }) })
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 75 }) })
    const onSaved = vi.fn()
    renderGroupChecks({ onSaved })
    expect(await within(region()).findByText(SCREENING_SAVED)).toBeTruthy()
    expect(api.saveOutreachScreening.mock.calls[0]!.slice(1)).toEqual([CASE_ID, { ...NULLS, pulseBpm: 75 }, { idempotencyKey: 'k-kept', version: 1 }])
    expect(box(/^Pulse/).value).toBe('75')
    expect(await checksStore.list()).toEqual([])
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('opened with no signal, shows what waits on this device on top of what it was typed on', async () => {
    await checksStore.change(() => ({ put: [entryOf({})], result: undefined }))
    api.outreachScreening.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderGroupChecks()
    expect(await within(region()).findByText(SCREENING_QUEUED)).toBeTruthy()
    expect(box(/^Pulse/).value).toBe('75')
    expect(within(region()).getByText('Waiting to send')).toBeTruthy()
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })

  it('checks someone else’s beat to Health ID: shown with no signal as needing a check; with signal, merged to check and save, then taken off', async () => {
    const mine = { ...NULLS, pulseBpm: 75, medicinesGiven: [{ name: 'ORS', dose: null }] }
    await checksStore.change(() => ({ put: [entryOf({ state: 'clash', input: mine, form: keptForm(formOfInput(mine)) })], result: undefined }))
    api.outreachScreening.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderGroupChecks()
    expect(await within(region()).findByText(`${checksClashText('Kemi Balogun')} ${CLASH_NEEDS_SIGNAL}`)).toBeTruthy()
    expect(within(region()).getByText('Needs checking')).toBeTruthy()
    cleanup()

    api.outreachScreening.mockResolvedValue({ screening: saved(2, { pulseBpm: 70, malariaRdt: 'positive', medicinesGiven: [{ name: 'ACT', dose: null }] }) })
    renderGroupChecks()
    expect(await within(region()).findByText(SCREENING_MERGED)).toBeTruthy()
    expect(box(/^Pulse/).value).toBe('75')
    expect((within(region()).getByRole('combobox', { name: /Malaria rapid test/ }) as HTMLSelectElement).value).toBe('positive')
    expect(box(/^Medicine 1/).value).toBe('ACT')
    expect(box(/^Medicine 2/).value).toBe('ORS')
    // Nothing was sent by itself.
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(3, {}) })
    await press(saveButton())
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1))
    expect(api.saveOutreachScreening.mock.calls[0]![2]).toEqual({ ...NULLS, pulseBpm: 75, malariaRdt: 'positive',
      medicinesGiven: [{ name: 'ACT', dose: null }, { name: 'ORS', dose: null }] })
    expect(api.saveOutreachScreening.mock.calls[0]![3].version).toBe(2)
    await waitFor(async () => expect(await checksStore.list()).toEqual([]))
  })

  it('records checks for a registration still on this device: nothing is read or sent, and they go after the registration', async () => {
    renderDept(<HealthChecks facilityId={GROUP_ID} canWrite keepOffline personName="Ada Bello"
      pending={{ localCommandId: 'c0000000-0000-4000-8000-000000000007', temporaryPatientId: 'tmp_7' }} />)
    await waitFor(() => expect(saveButton()).toBeTruthy())
    type(/^Pulse/, '66')
    await waitFor(() => expect(keptDraft()).toEqual([`hid-outreach:health-checks:${ACCOUNT}:${GROUP_ID}:pending-c0000000-0000-4000-8000-000000000007`]))
    await press(saveButton())
    expect(await within(region()).findByText(queuedAfterText('Ada Bello'))).toBeTruthy()
    expect(api.outreachScreening).not.toHaveBeenCalled()
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    expect((await checksStore.list())[0]).toMatchObject({ target: { localCommandId: 'c0000000-0000-4000-8000-000000000007', temporaryPatientId: 'tmp_7' },
      baseVersion: null, base: null, attempted: false, input: { ...NULLS, pulseBpm: 66 }, personName: 'Ada Bello' })
    await waitFor(() => expect(keptDraft()).toEqual([]))
  })

  describe('for a registration still on this device', () => {
    const REGISTRATION = { localCommandId: 'c0000000-0000-4000-8000-000000000008', temporaryPatientId: 'tmp_8' }
    async function registered() {
      const queue = await outreachQueueStore()
      await queue.put({ ...REGISTRATION, accountId: ACCOUNT, facilityId: GROUP_ID, savedAt: new Date().toISOString(), state: 'waiting',
        input: { campaignId: 'campaign-1', fullName: 'Ada Bello', sex: 'female', ageYears: 30 } })
    }
    function renderPending() {
      return renderDept(<HealthChecks facilityId={GROUP_ID} canWrite keepOffline personName="Ada Bello" pending={REGISTRATION} />)
    }
    const submit = () => within(region()).getByRole('button', { name: /Save health checks|Sending…|Saving…/ })
    beforeEach(() => {
      forgetOutreachSendOrder()
      // What this page saw sent is forgotten with the rest of the tab's outreach work.
      forgetOutreachTab()
    })

    it('after the page’s queue sent them, a correction goes on the version Health ID answered, never as someone else’s (reviewer probe 2)', async () => {
      await registered()
      renderPending()
      await waitFor(() => expect(saveButton()).toBeTruthy())
      type(/^Pulse/, '66')
      await press(saveButton())
      expect(await within(region()).findByText(queuedAfterText('Ada Bello'))).toBeTruthy()
      // Signal: the registration, then its health checks, sent by the page's queue.
      api.createOutreachCase.mockResolvedValue({ id: 'case-new-8', status: 'identity_resolution_pending', rowVersion: 1 })
      api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(1, { pulseBpm: 66 }) })
      await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
      expect(await within(region()).findByText(SCREENING_SAVED)).toBeTruthy()
      expect(await checksStore.list()).toEqual([])
      // A correction, still with no read: kept for the case made, read against Health ID first.
      type(/^Pulse/, '68')
      await press(saveButton())
      await waitFor(async () => expect(await checksStore.list()).toHaveLength(1))
      expect((await checksStore.list())[0]).toMatchObject({ target: { caseId: 'case-new-8' }, baseVersion: 'unknown', base: { ...NULLS, pulseBpm: 66 } })
      api.outreachScreening.mockResolvedValueOnce({ screening: { ...saved(1, { pulseBpm: 66 }), caseId: 'case-new-8' } })
      api.saveOutreachScreening.mockResolvedValueOnce({ screening: saved(2, { pulseBpm: 68 }) })
      await act(async () => { await sendWaitingOutreachEntriesFor(ACCOUNT) })
      expect(api.saveOutreachScreening.mock.calls[1]!.slice(1, 3)).toEqual(['case-new-8', { ...NULLS, pulseBpm: 68 }])
      expect(api.saveOutreachScreening.mock.calls[1]![3].version).toBe(1)
      expect(await checksStore.list()).toEqual([])
    })

    it('says saved only when this page sent them: unreadable and gone otherwise are said as such, and nothing is cleared while unreadable', async () => {
      await registered()
      const kept = entryOf({ target: REGISTRATION, baseVersion: null, base: null, personName: 'Ada Bello' })
      await checksStore.change(() => ({ put: [kept], result: undefined }))
      renderPending()
      expect(await within(region()).findByText(queuedAfterText('Ada Bello'))).toBeTruthy()
      // A sender of this tab has them, and lets go while they can't be read.
      const release = await claimChecks(kept.entryId)
      await waitFor(() => expect(submit().textContent).toBe('Sending…'))
      const readable = checksStore
      setOutreachChecksStore({ ...readable, list: () => Promise.reject(new Error('IndexedDB request failed')) })
      await act(async () => { release!() })
      expect(await within(region()).findByText(CHECKS_UNREADABLE)).toBeTruthy()
      expect(within(region()).getByText('Waiting to send')).toBeTruthy()
      // Removed meanwhile (not sent): said so, never as saved.
      setOutreachChecksStore(readable)
      await readable.change(all => ({ remove: all.map(entry => entry.entryId), result: undefined }))
      const again = await claimChecks(kept.entryId)
      await act(async () => { again!() })
      expect(await within(region()).findByText(CHECKS_GONE)).toBeTruthy()
      expect(within(region()).queryByText(SCREENING_SAVED)).toBeNull()
      expect(box(/^Pulse/).value).toBe('75')
    })

    it('waits for a sender only so long, and never keeps anything once the section has gone or the account signed out', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        await registered()
        const kept = entryOf({ target: REGISTRATION, baseVersion: null, base: null, personName: 'Ada Bello' })
        await checksStore.change(() => ({ put: [kept], result: undefined }))
        const { unmount } = renderPending()
        expect(await within(region()).findByText(queuedAfterText('Ada Bello'))).toBeTruthy()
        // Another tab is sending them, for longer than the save waits.
        const lock = `hid-outreach:lock:hid-outreach-send:hc:${kept.entryId}`
        const anotherTab = () => localStorage.setItem(lock, JSON.stringify({ tab: 'another-tab', until: Date.now() + 10 * 60_000 }))
        anotherTab()
        type(/^Pulse/, '91')
        await press(submit())
        await waitFor(() => expect(submit().textContent).toBe('Sending…'))
        await act(async () => { await vi.advanceTimersByTimeAsync((KEEP_WAIT_TRIES + 1) * 1000) })
        expect(await within(region()).findByText(SCREENING_BUSY)).toBeTruthy()
        expect(submit().textContent).toBe('Save health checks')
        expect((await checksStore.list())[0]!.input).toEqual(kept.input)
        // Saved again, and the account signs out while it waits: nothing is written back once the other tab lets go.
        await press(submit())
        await waitFor(() => expect(submit().textContent).toBe('Sending…'))
        forgetOutreachTab()
        localStorage.removeItem(lock)
        await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
        expect((await checksStore.list())[0]!.input).toEqual(kept.input)
        // Saved again, and the section goes while it waits.
        anotherTab()
        type(/^Pulse/, '92')
        await press(submit())
        await waitFor(() => expect(submit().textContent).toBe('Sending…'))
        unmount()
        localStorage.removeItem(lock)
        await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
        expect((await checksStore.list())[0]!.input).toEqual(kept.input)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('reads the checks once, however often the page around them renders again', async () => {
    function Page() {
      const [count, setCount] = useState(0)
      return <><button type="button" onClick={() => setCount(count + 1)}>Render again</button>
        <HealthChecks facilityId={GROUP_ID} caseId={CASE_ID} canWrite keepOffline personName={`Kemi Balogun ${count}`} onSaved={() => undefined} /></>
    }
    renderDept(<Page />)
    await waitFor(() => expect(saveButton()).toBeTruthy())
    for (let index = 0; index < 3; index += 1) await press(screen.getByRole('button', { name: 'Render again' }))
    expect(api.outreachScreening).toHaveBeenCalledTimes(1)
  })

  it('puts no reading in localStorage, the address, a report or the console while keeping and failing', async () => {
    const reports = listenForReports()
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map(method => vi.spyOn(console, method))
    try {
      api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
      renderGroupChecks()
      await waitFor(() => expect(saveButton()).toBeTruthy())
      type(/^Pulse/, '173')
      fireEvent.change(within(region()).getByRole('textbox', { name: /Main complaint/ }), { target: { value: 'Dizzy-4417' } })
      await press(saveButton())
      expect(await within(region()).findByText(SCREENING_QUEUED)).toBeTruthy()
      const logged = consoles.flatMap(spy => spy.mock.calls.map(call => JSON.stringify(call))).join('\n')
      for (const reading of ['173', 'Dizzy-4417']) {
        expect(withoutRandom(JSON.stringify({ ...localStorage }))).not.toContain(reading)
        expect(window.location.href).not.toContain(reading)
        expect(reports.sentPlain()).not.toContain(reading)
        expect(logged).not.toContain(reading)
      }
    } finally {
      for (const spy of consoles) spy.mockRestore()
      reports.stop()
    }
  })
})

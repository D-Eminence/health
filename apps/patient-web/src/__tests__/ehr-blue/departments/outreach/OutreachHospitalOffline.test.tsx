import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, DEMO_HOSPITAL_ID, renderDept } from '../harness'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import {
  forgetOutreachSendOrder, memoryChecksStore, memoryQueueStore, removeOutreachQueueEntriesFor, setOutreachChecksStore, setOutreachQueueStore,
  type HealthChecksStore, type OutreachQueueStore,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { SCREENING_QUEUED, SCREENING_QUEUED_UNAVAILABLE, SCREENING_SAVED } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { HOSPITAL_KEEP_OPEN } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { forgetLastReadChecks } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

/*
 * A hospital's outreach team works with no signal as an outreach group does (owner, 14 Dec 2026: "outreach ... suppose to
 * work 100% offline"; coordinator decisions A and B): a registration or health checks saved with no signal, or answered
 * "Health ID unavailable" (5xx, 408, 429), are kept on this device (IndexedDB, for this account and facility only) and
 * sent with the same command or key when they can be. The hospital's own form stays as it is: no agreement step, an
 * optional campaign, "Save without the campaign", and Health ID linking. Fictional data only.
 */

// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
const session = vi.hoisted(() => ({ permissions: ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write'] as string[] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext, DEMO_HOSPITAL_ID: hospital } = await import('../harness')
  return { useStaff: () => staffContext(fakeFacility(session.permissions, { id: hospital, name: 'Demo Hospital', roles: ['outreach_officer'] })) }
})

const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), outreachScreening: vi.fn(),
  createOutreachCase: vi.fn(), saveOutreachScreening: vi.fn(), linkExistingOutreachCase: vi.fn(), lookupPatient: vi.fn(), outreachCampaignGovernance: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const ACCOUNT = 'staff-demo-1'
const CAMPAIGN = { id: 'campaign-1', name: 'Demo screening week', status: 'active', services: ['registration'], startsAt: '2026-01-01T00:00:00.000Z', rowVersion: 1 }
const pending = (id: string, fullName: string, extra: Record<string, unknown> = {}) => ({ id, status: 'identity_resolution_pending', fullName, ageYears: 34,
  sex: 'female', temporaryPatientId: `tmp_${id}`, createdAt: '2026-12-14T09:00:00.000Z', rowVersion: 1, ...extra })
const NULLS = {
  bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
  glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
  seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
}

let queue: OutreachQueueStore
let checks: HealthChecksStore

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  forgetOutreachServed()
  forgetOutreachSendOrder()
  forgetLastReadChecks()
  forgetOutreachTab()
  api.outreachCasesPage.mockImplementation(async (facilityId: string) => ({ items: await api.outreachCases(facilityId), nextCursor: null }))
  vi.clearAllMocks()
  session.permissions = ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write']
  // Kept as IndexedDB keeps them: they outlive a reload.
  queue = { ...memoryQueueStore(), durable: true }
  checks = { ...memoryChecksStore(), durable: true }
  setOutreachQueueStore(queue)
  setOutreachChecksStore(checks)
  api.outreachCampaigns.mockResolvedValue([CAMPAIGN])
  api.outreachCampaignMembers.mockResolvedValue([{ id: 'm-1', campaignId: 'campaign-1', membershipId: 'membership-demo-1', role: 'health_worker',
    createdAt: '2026-01-02T00:00:00.000Z' }])
  api.outreachCampaignGovernance.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'NOT_FOUND' }))
  api.outreachCases.mockResolvedValue([])
  // Today's Outreach serves no health checks unless a test says so.
  api.outreachScreening.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'API_ROUTE_NOT_FOUND' }))
})
afterEach(() => {
  clockBack()
  setOutreachQueueStore(null)
  setOutreachChecksStore(null)
  Reflect.deleteProperty(navigator, 'onLine')
})

async function press(button: HTMLElement) {
  await act(async () => { fireEvent.click(button) })
}

async function openNew() {
  renderDept(<Outreach />)
  await press(await screen.findByRole('button', { name: 'New registration' }))
  return screen.getByRole('button', { name: 'Save registration' }).closest('form') as HTMLFormElement
}

function fill(form: HTMLElement, values: { fullName?: string; age?: string; campaign?: string }) {
  const set = (label: RegExp, value: string | undefined) => { if (value !== undefined) fireEvent.change(within(form).getByLabelText(label), { target: { value } }) }
  set(/^Campaign/, values.campaign); set(/^Full name/, values.fullName); set(/^Age/, values.age)
  return within(form).getByRole('button', { name: /^(Save registration|Saving…)$/ })
}

const commands = () => api.createOutreachCase.mock.calls.map(call => call[2] as { localCommandId: string; temporaryPatientId: string })

describe('a hospital outreach team’s registration with no signal', () => {
  it('is kept on this device with its command, said so, and sent with the same command on Send now', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    const form = await openNew()
    // The hospital's own form: no agreement step.
    expect(within(form).queryByRole('radio')).toBeNull()
    await press(fill(form, { fullName: 'Patient One', age: '34' }))
    const panel = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(within(panel).getByText('Patient One')).toBeTruthy()
    expect(within(panel).getByText('Waiting to send')).toBeTruthy()
    expect(document.body.textContent).toContain('No connection: Patient One’s registration is saved on this device.')
    const [kept] = await queue.list()
    expect(kept).toMatchObject({ accountId: ACCOUNT, facilityId: DEMO_HOSPITAL_ID, state: 'waiting', localCommandId: commands()[0]!.localCommandId,
      temporaryPatientId: commands()[0]!.temporaryPatientId, input: { fullName: 'Patient One', ageYears: 34, sex: 'unknown' } })
    // No consent at a hospital: its command is today's.
    expect(kept!.input).not.toHaveProperty('consent')

    api.createOutreachCase.mockResolvedValueOnce(pending('case-1', 'Patient One'))
    await press(within(panel).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull())
    expect(api.createOutreachCase.mock.calls[1]![0]).toBe(DEMO_HOSPITAL_ID)
    expect(commands()[1]).toEqual(commands()[0])
    expect(api.createOutreachCase.mock.calls[1]![1]).toEqual(api.createOutreachCase.mock.calls[0]![1])
    expect(await queue.list()).toEqual([])
  })

  it.each([[500, 'INTERNAL_ERROR'], [503, 'SERVICE_UNAVAILABLE'], [408, 'UNKNOWN'], [429, 'RATE_LIMITED']])(
    'answered %s (Health ID unavailable), is kept on this device as with no signal, and says so', async (status, code) => {
      api.createOutreachCase.mockRejectedValueOnce(new HidApiError(status, 'x', { code }))
      const form = await openNew()
      await press(fill(form, { fullName: 'Patient One', age: '34' }))
      expect(await screen.findByRole('region', { name: 'Saved on this device' })).toBeTruthy()
      expect(document.body.textContent).toContain('Health ID isn’t available right now. Patient One’s registration is saved on this device and will be sent automatically.')
      expect(await queue.list()).toHaveLength(1)
    })

  it('is on this device while it is saving, and goes once Health ID takes it', async () => {
    let answer: (value: unknown) => void = () => {}
    api.createOutreachCase.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', age: '34' }))
    await waitFor(async () => expect(await queue.list()).toHaveLength(1))
    expect((await queue.list())[0]!.localCommandId).toBe(commands()[0]!.localCommandId)
    await act(async () => { answer(pending('case-1', 'Patient One')) })
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Patient One'))
    expect(await queue.list()).toEqual([])
  })

  it('refused by Health ID, is said on the form as today and not kept', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(400, 'Some details were refused.', { code: 'VALIDATION_FAILED',
      details: [{ field: 'fullName', messages: ['too long'] }] }))
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', age: '34' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect((within(form).getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('Patient One')
    expect(await queue.list()).toEqual([])
    expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull()
  })

  it('refused by its campaign, still offers to save without it, and keeps nothing', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_NOT_ACCEPTING_REGISTRATIONS' }))
    const form = await openNew()
    await waitFor(() => expect(within(form).getAllByRole('option', { name: 'Demo screening week' })).toHaveLength(1))
    await press(fill(form, { campaign: 'campaign-1', fullName: 'Patient One', age: '34' }))
    expect(await screen.findByRole('button', { name: 'Save without the campaign' })).toBeTruthy()
    expect(await queue.list()).toEqual([])
  })

  it('shows nothing of an outreach group’s: no Health ID sign-up QR beside the note, and linking stays offered', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', age: '34' }))
    await screen.findByRole('region', { name: 'Saved on this device' })
    expect(screen.queryByRole('img', { name: /QR code/ })).toBeNull()
    expect(screen.queryByText('This outreach group is paused')).toBeNull()
  })

  it('never shows another account’s or another facility’s saved registrations', async () => {
    const input = { fullName: 'Someone Else', sex: 'female', ageYears: 30 }
    await queue.put({ localCommandId: 'c-1', temporaryPatientId: 'tmp_1', accountId: 'staff-other', facilityId: DEMO_HOSPITAL_ID, input,
      savedAt: new Date().toISOString(), state: 'waiting' })
    await queue.put({ localCommandId: 'c-2', temporaryPatientId: 'tmp_2', accountId: ACCOUNT, facilityId: 'facility-other', input,
      savedAt: new Date().toISOString(), state: 'waiting' })
    renderDept(<Outreach />)
    await screen.findByRole('button', { name: 'New registration' })
    await waitFor(() => expect(api.outreachCases).toHaveBeenCalled())
    expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull()
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it('tells hospital staff to keep the page open, and counts what waits here only while any does', async () => {
    api.outreachCases.mockResolvedValue([pending('case-7', 'Patient Seven')])
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    renderDept(<Outreach />)
    // Nothing waits: no "Waiting on this device 0" on a hospital desktop.
    const before = await screen.findByRole('region', { name: 'Registration numbers' })
    expect(before.textContent).toContain('Registered1')
    expect(before.textContent).not.toContain('Waiting on this device')

    await press(screen.getByRole('button', { name: 'New registration' }))
    const form = screen.getByRole('button', { name: 'Save registration' }).closest('form') as HTMLFormElement
    await press(fill(form, { fullName: 'Patient One', age: '34' }))
    const panel = await screen.findByRole('region', { name: 'Saved on this device' })
    // Here no offline facts are kept (not the EHR's site): what waits is sent by the open page, and the EHR can't be opened
    // again with no signal: said so (HOSPITAL_KEEP_OPEN), not the outreach site's "even after a reload". Where the facts are
    // kept and the shell runs it says the EHR opens Outreach alone (OutreachOfflineFacts.test.tsx).
    expect(panel.textContent).toContain(HOSPITAL_KEEP_OPEN)
    expect(panel.textContent).not.toContain('even after a reload')
    expect(panel.textContent).toContain('Send them within 14 days: after that they are deleted from this device.')
    expect(screen.getByRole('region', { name: 'Registration numbers' }).textContent).toContain('Waiting on this device1')
    // Nothing here says "phone": hospital staff are on desktops.
    expect(document.body.textContent).not.toMatch(/this phone/)
  })

  it('removing the account’s entries (what sign-out does: staff/OutreachNoSignal.test.tsx drives the question) deletes it', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', age: '34' }))
    await screen.findByRole('region', { name: 'Saved on this device' })
    expect(await removeOutreachQueueEntriesFor(ACCOUNT)).toBe(1)
    expect(await queue.list()).toEqual([])
  })

  it('without registration write, opens nothing on this device', async () => {
    session.permissions = ['outreach.campaign.read', 'outreach.registration.read']
    const list = vi.spyOn(queue, 'list')
    renderDept(<Outreach />)
    await waitFor(() => expect(api.outreachCases).toHaveBeenCalled())
    await screen.findByRole('list', { name: 'Campaigns' })
    expect(list).not.toHaveBeenCalled()
  })
})

describe('a hospital outreach team’s health checks with no signal', () => {
  beforeEach(() => {
    // Outreach serves health checks (its registrations carry hasScreening).
    api.outreachCases.mockResolvedValue([pending('case-7', 'Patient Seven', { hasScreening: false })])
    api.outreachScreening.mockResolvedValue({ screening: null })
  })
  const region = () => screen.getByRole('region', { name: 'Health checks' })

  async function openCase() {
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: /^Patient Seven/ }))
    await screen.findByRole('button', { name: 'Save health checks' })
  }

  it('a save with no signal is kept on this device for this account and hospital, and sent with the same key', async () => {
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    await openCase()
    fireEvent.change(within(region()).getByRole('textbox', { name: /^Pulse/ }), { target: { value: '80' } })
    aSecondLater()
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    expect(await screen.findByText(SCREENING_QUEUED)).toBeTruthy()
    expect(SCREENING_QUEUED).toBe('No signal. These health checks are saved on this device and are sent when you have signal. Nothing is saved twice.')
    const [entry] = await checks.list()
    expect(entry).toMatchObject({ accountId: ACCOUNT, facilityId: DEMO_HOSPITAL_ID, target: { caseId: 'case-7' }, input: { ...NULLS, pulseBpm: 80 },
      idempotencyKey: api.saveOutreachScreening.mock.calls[0]![3].idempotencyKey, state: 'waiting' })

    api.outreachScreening.mockResolvedValue({ screening: null })
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: { ...NULLS, pulseBpm: 80, caseId: 'case-7', version: 1, recordedAt: '2026-12-14T10:00:00.000Z',
      recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-14T10:00:00.000Z' } })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(async () => expect(await checks.list()).toEqual([]))
    expect(api.saveOutreachScreening.mock.calls.at(-1)![0]).toBe(DEMO_HOSPITAL_ID)
    expect(api.saveOutreachScreening.mock.calls.at(-1)![3].idempotencyKey).toBe(entry!.idempotencyKey)
  })

  it.each([[503, 'SERVICE_UNAVAILABLE'], [500, 'INTERNAL_ERROR'], [408, 'UNKNOWN'], [429, 'RATE_LIMITED']])(
    'a save answered %s (Health ID unavailable) is kept on this device, as with no signal', async (status, code) => {
      api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(status, 'x', { code }))
      await openCase()
      fireEvent.change(within(region()).getByRole('textbox', { name: /^Pulse/ }), { target: { value: '80' } })
      aSecondLater()
      await press(screen.getByRole('button', { name: 'Save health checks' }))
      expect(await screen.findByText(SCREENING_QUEUED_UNAVAILABLE)).toBeTruthy()
      expect(await checks.list()).toHaveLength(1)
    })

  it('saved with signal, nothing is kept on this device', async () => {
    api.saveOutreachScreening.mockResolvedValueOnce({ screening: { ...NULLS, pulseBpm: 80, caseId: 'case-7', version: 1, recordedAt: '2026-12-14T10:00:00.000Z',
      recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-14T10:00:00.000Z' } })
    await openCase()
    fireEvent.change(within(region()).getByRole('textbox', { name: /^Pulse/ }), { target: { value: '80' } })
    aSecondLater()
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    expect(await screen.findByText(SCREENING_SAVED)).toBeTruthy()
    expect(await checks.list()).toEqual([])
  })

  it('can be added to a registration still on this device, and go straight after it', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', age: '34' }))
    await screen.findByRole('region', { name: 'Saved on this device' })
    await press(screen.getAllByRole('button', { name: 'Add health checks' })[0]!)
    await screen.findByRole('button', { name: 'Save health checks' })
    fireEvent.change(within(region()).getByRole('textbox', { name: /^Pulse/ }), { target: { value: '72' } })
    aSecondLater()
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    await waitFor(async () => expect(await checks.list()).toHaveLength(1))
    expect((await checks.list())[0]).toMatchObject({ facilityId: DEMO_HOSPITAL_ID, target: { localCommandId: commands()[0]!.localCommandId } })
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
  })
})

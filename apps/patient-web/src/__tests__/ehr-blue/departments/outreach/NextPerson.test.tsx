import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, renderDept } from '../harness'
import { ALSO_SAVED, CARRIED_LEFT_OUT, CARRIED_PAST_TIME, CHECK_CARRIED, DOSE_LEFT_EMPTY, forgetLastReadChecks, NEXT_TAP_AFTER_MS, NOT_ALL_SENT, SCREENING_KEPT, UNSAVED_CHANGES } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { NEXT_PERSON_KEEP_MS } from '../../../../ehr-blue/departments/outreach/nextPerson'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { forgetOutreachServed, noteOutreachRegistrations } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

/*
 * "Next person" at an outreach (owner, 29 Dec 2026): from one person's page to an empty registration, once everything typed
 * is saved, with what the last person had put in where it is safe to. Played through the whole Outreach page against a
 * stand-in for Health ID. Fictional data only.
 */

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(session.permissions,
      { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Ajegunle Health Volunteers', roles: ['outreach_volunteer'] })),
  }
})
const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), createOutreachCase: vi.fn(),
  outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(), outreachInvitations: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(),
  createUnverifiedOutreachHealthId: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const CAMPAIGN = { id: 'campaign-1', name: 'Ajegunle health week', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', rowVersion: 2 }
const SECOND = { ...CAMPAIGN, id: 'campaign-2', name: 'Surulere health day' }
const NULLS = {
  bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
  glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
  seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
}
const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })

/** Health ID as outreach-api keeps registrations and their health checks. */
const health = { cases: [] as Record<string, unknown>[], checks: new Map<string, Record<string, unknown>>() }
const checksOf = (caseId: string, input: Record<string, unknown>, by = 'membership-demo-1') => {
  const row: Record<string, unknown> = { ...NULLS, ...input, caseId, version: Number(health.checks.get(caseId)?.version ?? 0) + 1, recordedAt: '2026-12-29T09:30:00.000Z',
    recordedByMembershipId: by, updatedAt: '2026-12-29T09:30:00.000Z' }
  health.checks.set(caseId, row)
  return row
}
let confirm: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  forgetOutreachServed()
  // An Outreach that serves health checks: learned from its list, as on any phone that opened it before.
  noteOutreachRegistrations([{ hasScreening: false } as never])
  forgetLastReadChecks()
  forgetOutreachTab()
  sessionStorage.clear()
  localStorage.clear()
  setOutreachQueueStore({ ...memoryQueueStore(), durable: true })
  setOutreachChecksStore({ ...memoryChecksStore(), durable: true })
  Object.assign(health, { cases: [], checks: new Map() })
  session.permissions = ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write']
  api.outreachCampaigns.mockResolvedValue([CAMPAIGN, SECOND])
  api.outreachCases.mockImplementation(async () => [...health.cases])
  api.outreachCasesPage.mockImplementation(async () => ({ items: [...health.cases], nextCursor: null }))
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockImplementation(async (_facility: string, campaignId: string) => [{ id: `m-${campaignId}`, campaignId, membershipId: 'membership-demo-1', role: 'member', createdAt: '2026-11-01T00:00:00.000Z' }])
  api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'member', people: [] })
  api.outreachInvitations.mockResolvedValue({ members: [], invitations: [] })
  api.createOutreachCase.mockImplementation(async (_facility: string, input: Record<string, unknown>) => {
    const id = `case-${health.cases.length + 1}`
    const { consent: _consent, ...rest } = input
    const created = { ...rest, id, status: 'identity_resolution_pending', temporaryPatientId: `tmp_${id}`, createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1 }
    health.cases = [created, ...health.cases]
    return created
  })
  api.outreachScreening.mockImplementation(async (_facility: string, caseId: string) => ({ screening: health.checks.get(caseId) ?? null }))
  api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string, input: Record<string, unknown>, { version }: { version?: number }) => {
    if (health.checks.has(caseId) && version !== health.checks.get(caseId)?.version) throw new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' })
    return { screening: checksOf(caseId, input) }
  })
  confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
})
afterEach(() => { confirm.mockRestore(); vi.useRealTimers(); clockBack() })

/** A tap a second after the last thing done: a person's page takes none in its first. */
const press = async (button: HTMLElement) => { aSecondLater(); await quickPress(button) }
const quickPress = async (button: HTMLElement) => { await act(async () => { fireEvent.click(button) }) }
const fill = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } })
const region = () => screen.getByRole('region', { name: 'Health checks' })
const rowButton = (name: string) => within(within(region()).getByRole('group', { name })).getAllByRole('button').find(button => button.hasAttribute('aria-expanded'))!
const field = (name: RegExp | string) => within(region()).getByLabelText(name) as HTMLInputElement
const newForm = () => screen.findByRole('heading', { level: 1, name: 'New registration' })
const onPerson = (name: string) => screen.findByRole('heading', { level: 1, name })
const both = () => screen.getByRole('button', { name: 'Save and next person' })
/** The one at the top; the one beside Save has its name too while something is said before the next person. */
const top = () => screen.getAllByRole('button', { name: 'Next person' })[0]!
const carriedLine = () => document.querySelector('[data-from-last-person]')

async function register(name: string, { age = '30', area }: { age?: string; area?: string } = {}) {
  await screen.findByRole('option', { name: 'Ajegunle health week' })
  fill(screen.getByRole('textbox', { name: /Full name/ }), name)
  fill(screen.getByRole('spinbutton', { name: /Age in years/ }), age)
  if (Number(age) < 18) fill(screen.getByRole('textbox', { name: /Parent or guardian/ }), 'Kunle Adewale')
  if (area) fill(screen.getByRole('textbox', { name: /Area, town or LGA/ }), area)
  const campaign = screen.getByRole('combobox', { name: /Campaign/ }) as HTMLSelectElement
  if (!campaign.value) fill(campaign, 'campaign-2')
  await press(screen.getByRole('button', { name: 'Save registration' }))
}
/** The first person registered, on their page. */
async function firstPerson(options: { age?: string; area?: string } = {}) {
  renderDept(<Outreach />)
  await press(await screen.findByRole('button', { name: 'New registration' }))
  await register('Kemi Balogun', { area: 'Surulere', ...options })
  await onPerson('Kemi Balogun')
  await screen.findByRole('button', { name: 'Save health checks' })
}
async function giveMedicines() {
  await press(rowButton('Consultation'))
  fill(field(/Main complaint/), 'Headache')
  await press(rowButton('Medicines given'))
  await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
  await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
  const names = within(region()).getAllByRole('textbox', { name: /^Medicine \d+/ })
  fill(names[0]!, 'Paracetamol')
  fill(names[1]!, 'Vitamin C')
  fill(within(region()).getAllByRole('textbox', { name: /^Dose of medicine/ })[0]!, '500 mg')
}
/** The first person with medicines and a complaint, saved, and the second registered after them. */
async function secondPerson() {
  await firstPerson()
  await giveMedicines()
  await press(both())
  await newForm()
  await register('Bola Adewale')
  await onPerson('Bola Adewale')
  await screen.findByRole('button', { name: 'Save health checks' })
}
const MEDICINES = [{ name: 'Paracetamol', dose: '500 mg' }, { name: 'Vitamin C', dose: null }]

describe('“Next person” and “Save and next person”', () => {
  it('save what is typed, then open an empty registration that says who was saved, with the way back', async () => {
    await firstPerson()
    // Whose page it is, and the way on, at the top.
    expect(screen.getByText('30 years · Sex not known')).toBeTruthy()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    await press(both())
    await newForm()
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 72 })
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByText('Kemi Balogun is saved.')).toBeTruthy()
    for (const box of [/Full name/, /Phone/]) expect((screen.getByRole('textbox', { name: box }) as HTMLInputElement).value).toBe('')
    expect((screen.getByRole('spinbutton', { name: /Age in years/ }) as HTMLInputElement).value).toBe('')
    await press(screen.getByRole('button', { name: 'Go back to Kemi Balogun' }))
    await onPerson('Kemi Balogun')
    await waitFor(() => expect(rowButton('Vital signs').textContent).toContain('Pulse 72'))
    // Nothing typed since: the top button just goes.
    await press(top())
    await newForm()
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
  })

  it('with nothing typed there is nothing to save: both just go', async () => {
    await firstPerson()
    await press(both())
    await newForm()
    await press(screen.getByRole('button', { name: 'Go back to Kemi Balogun' }))
    await screen.findByRole('button', { name: 'Save health checks' })
    await press(top())
    await newForm()
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('stays on the person when the save fails, and says why; a second press tries again', async () => {
    await firstPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    await press(top())
    expect(screen.queryByRole('heading', { level: 1, name: 'New registration' })).toBeNull()
    expect(await within(region()).findByRole('alert')).toBeTruthy()
    expect(field(/^Pulse/).value).toBe('72')
    await press(top())
    await newForm()
  })

  it('opens the closed group a refused field is in, and stays', async () => {
    await firstPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '7200')
    // It stays open for another row, and closes by its own button only.
    await press(rowButton('Hearing'))
    expect(rowButton('Vital signs').getAttribute('aria-expanded')).toBe('true')
    await press(rowButton('Vital signs'))
    expect(rowButton('Vital signs').getAttribute('aria-expanded')).toBe('false')
    await press(both())
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    expect(rowButton('Vital signs').getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(field(/^Pulse/)))
    await press(rowButton('Vital signs'))
    expect(rowButton('Vital signs').textContent).toContain('Check this')
  })

  it('stays where someone else saved for them first, and says so', async () => {
    await firstPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    checksOf('case-1', { malariaRdt: 'positive' }, 'membership-other')
    await press(both())
    await waitFor(() => expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 72, malariaRdt: 'positive' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
    expect(screen.getByText(/someone else/i)).toBeTruthy()
    await press(both())
    await newForm()
  })

  it('a double press saves once and opens one registration', async () => {
    await firstPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    const button = both()
    aSecondLater()
    await act(async () => { fireEvent.click(button); fireEvent.click(button) })
    await newForm()
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
  })

  it('holds while a claim code is not noted down, bringing it into view, with what is typed saved or still there', async () => {
    api.createOutreachCase.mockImplementationOnce(async (_facility: string, input: Record<string, unknown>) => {
      const { consent: _consent, ...rest } = input
      const created = { ...rest, id: 'case-1', status: 'identity_resolution_pending', temporaryPatientId: 'tmp_case-1', createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1, healthId: null }
      health.cases = [created]
      return created
    })
    api.createUnverifiedOutreachHealthId.mockResolvedValue({ healthId: 'HID-UNVER1', claimCode: 'K7Q-4MZ', registration: null })
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await register('Kemi Balogun')
    await screen.findByText('K7Q-4MZ')
    for (const button of [top(), both()]) {
      expect(button.getAttribute('aria-disabled')).toBe('true')
      ;(document.activeElement as HTMLElement | null)?.blur()
      await press(button)
      expect(screen.queryByRole('heading', { level: 1, name: 'New registration' })).toBeNull()
      expect(document.activeElement?.id).toBe('outreach-health-id-case-1-made')
    }
  })

  it('is not offered to a membership that registers nobody', async () => {
    session.permissions = ['outreach.campaign.read', 'outreach.registration.read']
    health.cases = [{ id: 'case-1', campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName: 'Kemi Balogun', ageYears: 30, sex: 'female', temporaryPatientId: 'tmp_1', createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1 }]
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: /Kemi Balogun/ }))
    await onPerson('Kemi Balogun')
    expect(screen.queryByRole('button', { name: 'Next person' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save and next person' })).toBeNull()
  })
})

/** A save that lands only when told to. */
function slowSave() {
  let land = () => {}
  const answer = api.saveOutreachScreening.getMockImplementation()!
  api.saveOutreachScreening.mockImplementationOnce(async (...args: unknown[]) => { await new Promise<void>(resolve => { land = resolve }); return answer(...args) })
  return () => act(async () => { land() })
}
const held = () => screen.queryByRole('group', { name: 'Before the next person' })
const later = () => new Promise(done => { setTimeout(done, NEXT_TAP_AFTER_MS + 50) })

describe('a person left while the save is under way', () => {
  const leave = {
    'the page’s Back': async () => { await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!) },
    'the phone’s Back': async () => { await act(async () => { window.history.back(); await new Promise(resolve => setTimeout(resolve, 50)) }) },
  }
  it.each(Object.entries(leave))('by %s: as it lands, the next person’s page and typing stay', async (_name, back) => {
    health.cases = [{ id: 'case-0', campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName: 'Musa Danladi', ageYears: 51, sex: 'male', temporaryPatientId: 'tmp_0', createdAt: '2026-12-29T08:00:00.000Z', rowVersion: 1 }]
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await register('Kemi Balogun')
    await onPerson('Kemi Balogun')
    await screen.findByRole('button', { name: 'Save health checks' })
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    const land = slowSave()
    await press(both())
    confirm.mockReturnValue(true)
    await back()
    expect(confirm).toHaveBeenCalledTimes(1)
    await press(await screen.findByRole('button', { name: /Musa Danladi/ }))
    await onPerson('Musa Danladi')
    await screen.findByRole('button', { name: 'Save health checks' })
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '66')
    await land()
    await waitFor(() => expect(health.checks.get('case-1') ?? health.checks.get('case-2')).toMatchObject({ pulseBpm: 72 }))
    expect(screen.getByRole('heading', { level: 1, name: 'Musa Danladi' })).toBeTruthy()
    expect(field(/^Pulse/).value).toBe('66')
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('is asked about also where only what came from the last person is being saved, and the list stays', async () => {
    await secondPerson()
    const land = slowSave()
    await press(both())
    const back = screen.getAllByRole('button', { name: 'Back to list' })[0]!
    await press(back)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    confirm.mockReturnValue(true)
    await press(back)
    await land()
    await waitFor(() => expect(health.checks.has('case-2')).toBe(true))
    expect(await screen.findByRole('heading', { level: 1, name: /Outreach/ })).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 1, name: 'New registration' })).toBeNull()
  })

  it('and signed out of: nothing of theirs is put in for anyone after', async () => {
    await firstPerson()
    await giveMedicines()
    const land = slowSave()
    await press(both())
    confirm.mockReturnValue(true)
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    act(() => forgetOutreachTab())
    await land()
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await register('Bola Adewale')
    await onPerson('Bola Adewale')
    await screen.findByRole('button', { name: 'Save health checks' })
    expect(carriedLine()).toBeNull()
  })
})

describe('what the next registration starts with', () => {
  it('the campaign, area and language, said as the last person’s, with nothing else', async () => {
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    fill(screen.getByRole('combobox', { name: /language/i }), 'yo')
    await register('Kemi Balogun', { area: 'Surulere' })
    await onPerson('Kemi Balogun')
    await screen.findByRole('button', { name: 'Save health checks' })
    await press(top())
    await newForm()
    const same = await screen.findByRole('group', { name: 'Same as last person' })
    expect(same.textContent).toContain('Surulere health day · Surulere · Yor')
    expect((screen.getByRole('combobox', { name: /Campaign/ }) as HTMLSelectElement).value).toBe('campaign-2')
    expect((screen.getByRole('textbox', { name: /Area, town or LGA/ }) as HTMLInputElement).value).toBe('Surulere')
    expect((screen.getByRole('combobox', { name: /language/i }) as HTMLSelectElement).value).toBe('yo')
    // How they agreed is "They said yes" already, with no "Choose".
    expect((screen.getByRole('radio', { name: /they said yes/i }) as HTMLInputElement).checked).toBe(true)
    expect(document.body.textContent).not.toMatch(/Choose how/)
    // It is nobody's typing: nothing kept for the tab, no question on the way out.
    expect(Object.keys(sessionStorage).filter(key => /registration|typed|new/i.test(key))).toEqual([])
    await press(within(same).getByRole('button', { name: 'Change' }))
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: /Campaign/ }))
    // One changed is no longer the last person's.
    fill(screen.getByRole('textbox', { name: /Area, town or LGA/ }), 'Yaba')
    expect(screen.getByRole('group', { name: 'Same as last person' }).textContent).not.toContain(' · Surulere')
    await press(within(screen.getByRole('group', { name: 'Same as last person' })).getByRole('button', { name: 'Remove' }))
    expect(screen.queryByRole('group', { name: 'Same as last person' })).toBeNull()
    expect((screen.getByRole('combobox', { name: /Campaign/ }) as HTMLSelectElement).value).toBe('')
    expect((screen.getByRole('textbox', { name: /Area, town or LGA/ }) as HTMLInputElement).value).toBe('Yaba')
    expect((screen.getByRole('combobox', { name: /language/i }) as HTMLSelectElement).value).toBe('en')
  })

  it('nothing of the last person’s own: no name, age, sex, phone, notes, guardian, nor how they agreed', async () => {
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    fill(screen.getByRole('textbox', { name: /Phone/ }), '08030000001')
    fill(screen.getByRole('textbox', { name: /Notes/ }), 'Comes with her aunt')
    fill(screen.getByRole('combobox', { name: /^Sex/ }), 'female')
    await register('Tobi Adewale', { age: '6', area: 'Surulere' })
    await onPerson('Tobi Adewale')
    expect(api.createOutreachCase.mock.calls[0]![1]).toMatchObject({ sex: 'female', operationalNotes: 'Comes with her aunt', consent: { method: 'guardian', guardianName: 'Kunle Adewale' } })
    await screen.findByRole('button', { name: 'Save health checks' })
    await press(top())
    await newForm()
    const boxes = [...document.querySelectorAll<HTMLInputElement>('form input:not([type=radio]), form textarea')]
    expect(boxes.length).toBeGreaterThan(4)
    expect(boxes.filter(box => box.value).map(box => box.value)).toEqual(['Surulere'])
    expect((screen.getByRole('combobox', { name: /^Sex/ }) as HTMLSelectElement).value).toBe('unknown')
    expect((screen.getByRole('radio', { name: /they said yes/i }) as HTMLInputElement).checked).toBe(true)
  })

  it('a campaign that is no longer offered is not kept', async () => {
    await firstPerson()
    api.outreachCampaigns.mockResolvedValue([CAMPAIGN, { ...SECOND, status: 'completed' }])
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    await press(await screen.findByRole('button', { name: /Refresh/ }))
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await screen.findByRole('option', { name: 'Ajegunle health week' })
    expect(screen.queryByRole('option', { name: 'Surulere health day' })).toBeNull()
    // Another event, so another place and language too: nothing of the last person's is put in.
    expect(screen.queryByRole('group', { name: 'Same as last person' })).toBeNull()
    expect((screen.getByRole('textbox', { name: /Area, town or LGA/ }) as HTMLInputElement).value).toBe('')
  })
})

describe('a registration form left open past the time of what came from the last person', () => {
  const value = (role: 'textbox' | 'combobox', name: RegExp) => (screen.getByRole(role, { name }) as HTMLInputElement).value
  const TAKEN_OFF = 'What came from the last person was too long ago, so it was taken off. Check this form, then save.'
  async function openForm() {
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    fill(screen.getByRole('combobox', { name: /language/i }), 'yo')
    await register('Kemi Balogun', { area: 'Surulere' })
    await onPerson('Kemi Balogun')
    await screen.findByRole('button', { name: 'Save health checks' })
    await press(top())
    await newForm()
    await screen.findByRole('group', { name: 'Same as last person' })
  }

  it.each([['the hour', NEXT_PERSON_KEEP_MS + 5000], ['the night', 26 * NEXT_PERSON_KEEP_MS]])('past %s, what is untouched goes and the page says so; what was typed stays', async (_name, wait) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await openForm()
    fill(screen.getByRole('textbox', { name: /Full name/ }), 'Bola Adewale')
    fill(screen.getByRole('combobox', { name: /Campaign/ }), 'campaign-1')
    await act(async () => { await vi.advanceTimersByTimeAsync(wait) })
    expect(screen.queryByRole('group', { name: 'Same as last person' })).toBeNull()
    expect(screen.getByText(TAKEN_OFF)).toBeTruthy()
    expect(value('textbox', /Area, town or LGA/)).toBe('')
    expect(value('combobox', /language/i)).toBe('en')
    expect(value('textbox', /Full name/)).toBe('Bola Adewale')
    expect(value('combobox', /Campaign/)).toBe('campaign-1')
    // Nor does this tab's copy of the form keep it.
    expect(JSON.stringify(Object.values(sessionStorage))).not.toContain('Surulere')
    // Gone while nobody looked at the top of the form, the language of the notice with it: the first Save shows that once.
    await register('Bola Adewale')
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    expect((document.activeElement as HTMLElement).textContent).toContain(TAKEN_OFF)
    // The second of two quick taps is the first one's still: the button is under the thumb, the warning isn't.
    await quickPress(screen.getByRole('button', { name: 'Save registration' }))
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await onPerson('Bola Adewale')
    expect(api.createOutreachCase.mock.calls.at(-1)![1]).toMatchObject({ campaignId: 'campaign-1', fullName: 'Bola Adewale' })
    expect(api.createOutreachCase.mock.calls.at(-1)![1].area).toBeUndefined()
    expect(api.createOutreachCase.mock.calls.at(-1)![1].consent.language).toBe('en')
  })

  it('on a phone that slept through it, the save is held once, with the form as it is now', async () => {
    await openForm()
    const now = Date.now
    Date.now = () => now() + 26 * NEXT_PERSON_KEEP_MS
    await register('Bola Adewale')
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    expect(screen.getByText(TAKEN_OFF)).toBeTruthy()
    expect(value('textbox', /Full name/)).toBe('Bola Adewale')
    fill(screen.getByRole('combobox', { name: /Campaign/ }), 'campaign-1')
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await onPerson('Bola Adewale')
    expect(api.createOutreachCase.mock.calls.at(-1)![1].area).toBeUndefined()
  })

  it('once sent for this person it stays theirs: the same registration is sent again', async () => {
    await openForm()
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    await register('Bola Adewale')
    const now = Date.now
    Date.now = () => now() + 26 * NEXT_PERSON_KEEP_MS
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await onPerson('Bola Adewale')
    const [, first, second] = api.createOutreachCase.mock.calls
    expect(second!.slice(1)).toEqual(first!.slice(1))
    expect(second![1].area).toBe('Surulere')
  })
})

describe('medicines and complaint from the last person', () => {
  it('go into the next person’s empty health checks, named above Save, and are saved with it', async () => {
    await secondPerson()
    expect(health.checks.get('case-1')).toMatchObject({ mainComplaint: 'Headache', medicinesGiven: MEDICINES.map(row => expect.objectContaining({ name: row.name })) })
    expect(carriedLine()?.textContent).toContain(`${ALSO_SAVED} Paracetamol, 500 mg; Vitamin C ${DOSE_LEFT_EMPTY}. Main complaint: Headache`)
    expect(rowButton('Medicines given').textContent).toContain('Paracetamol, 500 mg · Vitamin C')
    expect(rowButton('Medicines given').textContent).toContain('Same as last person')
    expect(rowButton('Consultation').textContent).toContain('Headache')
    // Whose it was is said nowhere on this page, and none of it is in the browser's storage.
    expect(document.body.textContent).not.toContain('Kemi Balogun')
    expect(JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage })).not.toContain('Paracetamol')
    // Never sent on its own.
    expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    await press(both())
    await newForm()
    expect(health.checks.get('case-2')).toMatchObject({ mainComplaint: 'Headache', pulseBpm: null })
    expect((health.checks.get('case-2')?.medicinesGiven as unknown[])).toHaveLength(2)
    // Said again after the save, with the medicines by name.
    expect(screen.getByText('Bola Adewale is saved. Medicines saved: Paracetamol, 500 mg; Vitamin C.')).toBeTruthy()
  })

  it('Save, which stays, names the medicines too; Change goes to them', async () => {
    await secondPerson()
    // Right above the two buttons, in the bar that is always in reach.
    const bar = document.querySelector('[data-foot-bar]')!
    expect(bar.contains(carriedLine())).toBe(true)
    expect(carriedLine()!.compareDocumentPosition(both()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await press(within(carriedLine() as HTMLElement).getByRole('button', { name: 'Change' }))
    expect(rowButton('Medicines given').getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect((document.activeElement as HTMLInputElement).value).toBe('Paracetamol'))
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    expect(await within(bar as HTMLElement).findByText(/Medicines saved: Paracetamol, 500 mg; Vitamin C\./)).toBeTruthy()
    expect(carriedLine()).toBeNull()
  })

  it('all ten, the most there can be, are named with their doses, never “and 6 more”', async () => {
    await firstPerson()
    await press(rowButton('Medicines given'))
    for (let index = 0; index < 10; index += 1) {
      await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
      fill(within(region()).getAllByRole('textbox', { name: /^Medicine \d+/ })[index]!, `Demo ${index}`)
      fill(within(region()).getAllByRole('textbox', { name: /^Dose of medicine/ })[index]!, `${index} mg`)
    }
    await press(both())
    await newForm()
    await register('Bola Adewale')
    await onPerson('Bola Adewale')
    await waitFor(() => expect(carriedLine()).not.toBeNull())
    for (let index = 0; index < 10; index += 1) expect(carriedLine()!.textContent).toContain(`Demo ${index}, ${index} mg`)
  })

  it('from one child to another come the names alone', async () => {
    await firstPerson({ age: '6' })
    await giveMedicines()
    await press(both())
    await newForm()
    await register('Tobi Adewale', { age: '7' })
    await onPerson('Tobi Adewale')
    await waitFor(() => expect(carriedLine()?.textContent).toContain(`Paracetamol ${DOSE_LEFT_EMPTY}`))
    expect(carriedLine()!.textContent).not.toContain('500 mg')
  })

  it('a child after an adult gets the names, and every dose empty', async () => {
    await firstPerson()
    await giveMedicines()
    await press(both())
    await newForm()
    await register('Tobi Adewale', { age: '6' })
    await onPerson('Tobi Adewale')
    await screen.findByRole('button', { name: 'Save health checks' })
    expect(carriedLine()?.textContent).toContain(`Paracetamol ${DOSE_LEFT_EMPTY}; Vitamin C ${DOSE_LEFT_EMPTY}`)
    expect(carriedLine()?.textContent).not.toContain('500 mg')
    await press(rowButton('Medicines given'))
    expect(within(region()).getAllByRole('textbox', { name: /^Dose of medicine/ }).map(box => (box as HTMLInputElement).value)).toEqual(['', ''])
    await press(both())
    await newForm()
    expect(health.checks.get('case-2')?.medicinesGiven).toEqual([{ name: 'Paracetamol', dose: null }, { name: 'Vitamin C', dose: null }].map(row => expect.objectContaining({ name: row.name })))
    expect(JSON.stringify(health.checks.get('case-2'))).not.toContain('500 mg')
  })

  it('are all that comes: no reading, unit, result, clinician, outcome or referral of the last person', async () => {
    await firstPerson()
    await giveMedicines()
    fill(field(/^Pulse/), '72')
    fill(field(/^Unit/), 'mmol/L')
    fill(field(/^Reading/), '5.6')
    fill(field(/^Fasting or random/), 'fasting')
    fill(field(/^Malaria rapid test/), 'negative')
    fill(field(/^Left ear/), 'pass')
    await press(both())
    await newForm()
    await register('Bola Adewale')
    await onPerson('Bola Adewale')
    await screen.findByRole('button', { name: 'Save health checks' })
    for (const name of ['Vital signs', 'Blood sugar', 'Malaria test', 'Hearing', 'Referral']) expect([name, rowButton(name).textContent?.includes('Not done')]).toEqual([name, true])
    for (const name of [/^Pulse/, /^Unit/, /^Reading/, /^Fasting or random/, /^Malaria rapid test/, /^Left ear/]) expect(field(name).value).toBe('')
    await press(both())
    await newForm()
    const { caseId: _case, version: _version, recordedAt: _at, recordedByMembershipId: _by, updatedAt: _updated, ...saved } = health.checks.get('case-2')!
    expect(Object.entries(saved).filter(([, value]) => value !== null && value !== false).map(([key]) => key).sort()).toEqual(['mainComplaint', 'medicinesGiven'])
  })

  it('left by the button at the top, they are not saved, and the next page says so', async () => {
    await secondPerson()
    await press(top())
    await newForm()
    expect(health.checks.has('case-2')).toBe(false)
    expect(screen.getByText('Bola Adewale is saved. No health checks or medicines were saved for them.')).toBeTruthy()
  })

  it('are in a record once: closed and opened again, it starts empty', async () => {
    await secondPerson()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    await press(await screen.findByRole('button', { name: /Bola Adewale/ }))
    await onPerson('Bola Adewale')
    await screen.findByRole('button', { name: 'Save health checks' })
    expect(carriedLine()).toBeNull()
    expect(rowButton('Medicines given').textContent).toContain('Not done')
  })

  it('never where the earlier checks couldn’t be loaded', async () => {
    await firstPerson()
    await giveMedicines()
    await press(both())
    await newForm()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    await register('Bola Adewale')
    await onPerson('Bola Adewale')
    await waitFor(() => expect(api.outreachScreening).toHaveBeenCalledTimes(2))
    expect(carriedLine()).toBeNull()
  })

  it('Enter in a box, or “Next person” at the top with something typed, never saves them: they are to be checked first', async () => {
    await secondPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '66')
    const enter = async (more = {}) => { await act(async () => { expect(fireEvent.keyDown(field(/^Pulse/), { key: 'Enter', ...more })).toBe(false) }) }
    for (const how of [() => enter(), () => enter({ isComposing: true }), () => press(top())]) {
      act(() => field(/^Pulse/).focus())
      await how()
      expect(screen.getByText(CHECK_CARRIED)).toBeTruthy()
      expect(document.activeElement).toBe(carriedLine())
      expect(health.checks.has('case-2')).toBe(false)
      fill(field(/^Pulse/), '67')
    }
    // Taken off, the top button saves what was typed and goes.
    await press(within(carriedLine() as HTMLElement).getByRole('button', { name: 'Remove' }))
    expect(fireEvent.keyDown(field(/^Pulse/), { key: 'Enter' })).toBe(true)
    await press(top())
    await newForm()
    expect(health.checks.get('case-2')).toMatchObject({ pulseBpm: 67, medicinesGiven: null })
  })

  it('never make the page ask before leaving, and nothing is saved by leaving', async () => {
    await secondPerson()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(confirm).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { level: 1, name: /Outreach/ })).toBeTruthy()
    expect(health.checks.has('case-2')).toBe(false)
  })

  it('Remove takes them off this person and the ones after', async () => {
    await secondPerson()
    await press(within(carriedLine() as HTMLElement).getByRole('button', { name: 'Remove' }))
    expect(carriedLine()).toBeNull()
    expect(rowButton('Medicines given').textContent).toContain('Not done')
    expect(rowButton('Consultation').textContent).toContain('Not done')
    await press(both())
    await newForm()
    expect(health.checks.has('case-2')).toBe(false)
    await register('Sade Ojo')
    await onPerson('Sade Ojo')
    await screen.findByRole('button', { name: 'Save health checks' })
    expect(carriedLine()).toBeNull()
  })

  it('what is changed becomes this person’s own, and Remove leaves it', async () => {
    await secondPerson()
    await press(rowButton('Consultation'))
    fill(field(/Main complaint/), 'Cough')
    expect(carriedLine()?.textContent).toContain('Paracetamol, 500 mg; Vitamin C')
    expect(carriedLine()?.textContent).not.toContain('Cough')
    await press(within(carriedLine() as HTMLElement).getByRole('button', { name: 'Remove' }))
    await press(both())
    await newForm()
    expect(health.checks.get('case-2')).toMatchObject({ mainComplaint: 'Cough' })
    expect(health.checks.get('case-2')?.medicinesGiven ?? []).toEqual([])
  })

  it('never go into a person who has health checks already, nor into one registered before', async () => {
    await secondPerson()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    // Someone else recorded theirs meanwhile.
    checksOf('case-2', { pulseBpm: 80 }, 'membership-other')
    await press(await screen.findByRole('button', { name: /Bola Adewale/ }))
    await waitFor(() => expect(rowButton('Vital signs').textContent).toContain('Pulse 80'))
    expect(carriedLine()).toBeNull()
    expect(rowButton('Medicines given').textContent).toContain('Not done')
  })

  it('are left out where someone else saved first while the page was open, and the page says so', async () => {
    await secondPerson()
    checksOf('case-2', { pulseBpm: 80 }, 'membership-other')
    await press(both())
    expect(await screen.findByText(new RegExp(CARRIED_LEFT_OUT.slice(0, 40)))).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    expect(health.checks.get('case-2')).toMatchObject({ pulseBpm: 80, mainComplaint: null, medicinesGiven: null })
    expect(rowButton('Medicines given').textContent).toContain('Not done')
  })

  it('never go on top of typing that comes back', async () => {
    await secondPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '66')
    confirm.mockReturnValue(true)
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    await press(await screen.findByRole('button', { name: /Bola Adewale/ }))
    await waitFor(() => expect(rowButton('Vital signs').textContent).toContain('Pulse 66'))
    expect(carriedLine()).toBeNull()
    expect(rowButton('Medicines given').textContent).toContain('Not done')
  })

  it('are gone after sign-out, and after an hour also from the page they are on', async () => {
    await secondPerson()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    act(() => forgetOutreachTab())
    await press(await screen.findByRole('button', { name: /Bola Adewale/ }))
    await screen.findByRole('button', { name: 'Save health checks' })
    expect(carriedLine()).toBeNull()
  })

  it('after their hour, what is untouched goes from the open page too', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await secondPerson()
    expect(carriedLine()).not.toBeNull()
    await act(async () => { vi.advanceTimersByTime(NEXT_PERSON_KEEP_MS + 1000) })
    expect(carriedLine()).toBeNull()
    expect(rowButton('Medicines given').textContent).toContain('Not done')
    // Said beside Save, and still there as they go on typing.
    expect(within(document.querySelector('[data-foot-bar]') as HTMLElement).getByText(CARRIED_PAST_TIME)).toBeTruthy()
    fill(field(/^Pulse/), '72')
    expect(screen.getByText(CARRIED_PAST_TIME)).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    expect(screen.queryByText(CARRIED_PAST_TIME)).toBeNull()
    expect(health.checks.get('case-2')).toMatchObject({ pulseBpm: 72, medicinesGiven: null })
  })

  it('after their hour, "Next person" stays once with what was taken off, then goes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await secondPerson()
    await act(async () => { vi.advanceTimersByTime(NEXT_PERSON_KEEP_MS + 1000) })
    expect(carriedLine()).toBeNull()
    await press(both())
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    expect(screen.getAllByText(CARRIED_PAST_TIME)).toHaveLength(1)
    // The second of two quick taps is still the first one's.
    await quickPress(both())
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    await press(both())
    await newForm()
    expect(health.checks.has('case-2')).toBe(false)
  })

  it('another name in place of one empties its dose, and the medicines are named after the save also when all were changed', async () => {
    await secondPerson()
    await press(rowButton('Consultation'))
    fill(field(/Main complaint/), 'Cough')
    await press(rowButton('Medicines given'))
    await press(within(region()).getByRole('button', { name: 'Remove medicine 2' }))
    const name = () => within(region()).getByRole('textbox', { name: /^Medicine 1/ }) as HTMLInputElement
    const dose = () => within(region()).getByRole('textbox', { name: /^Dose of medicine 1/ }) as HTMLInputElement
    fill(name(), 'Ibuprofen')
    expect(dose().value).toBe('')
    // A dose typed for this person stays with the name put right after it, also the same dose as before.
    fill(dose(), '500 mg')
    fill(name(), 'Ibuprofen tablets')
    expect(dose().value).toBe('500 mg')
    expect(carriedLine()).toBeNull()
    await press(both())
    await newForm()
    expect(health.checks.get('case-2')?.medicinesGiven).toEqual([{ name: 'Ibuprofen tablets', dose: '500 mg' }])
    expect(screen.getByText('Bola Adewale is saved. Medicines saved: Ibuprofen tablets, 500 mg.')).toBeTruthy()
  })

  it('a space after its name, or a letter off and on again, is the same medicine: its dose stays', async () => {
    await secondPerson()
    await press(rowButton('Medicines given'))
    const name = () => within(region()).getByRole('textbox', { name: /^Medicine 1/ }) as HTMLInputElement
    const dose = () => within(region()).getByRole('textbox', { name: /^Dose of medicine 1/ }) as HTMLInputElement
    fill(name(), 'Paracetamol ')
    expect(dose().value).toBe('500 mg')
    fill(name(), 'Paracetamo')
    expect(dose().value).toBe('')
    fill(name(), 'Paracetamol')
    expect(dose().value).toBe('500 mg')
  })
  it('its dose emptied by hand: the last person’s never comes back, however the name is typed again', async () => {
    await secondPerson()
    await press(rowButton('Medicines given'))
    const name = () => within(region()).getByRole('textbox', { name: /^Medicine 1/ }) as HTMLInputElement
    const dose = () => within(region()).getByRole('textbox', { name: /^Dose of medicine 1/ }) as HTMLInputElement
    fill(dose(), '')
    for (const typed of ['Paracetamo', 'Paracetamol', 'P', 'paracetamol ', 'Ibuprofen', ' PARACETAMOL', 'Paracetamol']) {
      fill(name(), typed)
      expect(dose().value).toBe('')
    }
    await press(both()); await newForm()
    expect(JSON.stringify(health.checks.get('case-2')?.medicinesGiven)).not.toContain('500 mg')
  })
  it('its dose typed again by hand as it came: a letter of the name off and on does not lose it', async () => {
    await secondPerson()
    await press(rowButton('Medicines given'))
    const name = () => within(region()).getByRole('textbox', { name: /^Medicine 1/ }) as HTMLInputElement
    const dose = () => within(region()).getByRole('textbox', { name: /^Dose of medicine 1/ }) as HTMLInputElement
    fill(dose(), '500 mgx'); fill(dose(), '500 mg')
    fill(name(), 'Paracetamo'); fill(name(), 'Paracetamol')
    expect(dose().value).toBe('500 mg')
    // One of their own, other than what came, stays through any name.
    fill(dose(), '250 mg')
    fill(name(), 'Paracetamo'); fill(name(), 'Paracetamol')
    expect(dose().value).toBe('250 mg')
    await press(both()); await newForm()
    expect(health.checks.get('case-2')?.medicinesGiven).toEqual(expect.arrayContaining([{ name: 'Paracetamol', dose: '250 mg' }]))
  })
  it('a space after its name, and then "Remove" on the line above Save: it is off the form and not saved', async () => {
    await secondPerson()
    await press(rowButton('Medicines given'))
    fill(within(region()).getByRole('textbox', { name: /^Medicine 1/ }), 'paracetamol ')
    expect(carriedLine()?.textContent).toContain('500 mg')
    await press(within(carriedLine() as HTMLElement).getByRole('button', { name: 'Remove' }))
    expect(carriedLine()).toBeNull()
    await press(both()); await newForm()
    expect(health.checks.has('case-2')).toBe(false)
  })

  it('refused by Health ID and then left: nothing is said to be saved but that nothing was', async () => {
    await secondPerson()
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    await press(both())
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    expect(screen.queryByText(/Medicines saved/)).toBeNull()
    await press(top())
    await newForm()
    expect(health.checks.has('case-2')).toBe(false)
    expect(screen.getByText('Bola Adewale is saved. No health checks or medicines were saved for them.')).toBeTruthy()
  })

  it.each([['with signal', true], ['kept on the phone', false]])('from a record opened again, only what was recorded today goes on (%s)', async (_name, signal) => {
    const weeksAgo = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString()
    health.cases = [{ id: 'case-1', campaignId: 'campaign-2', status: 'identity_resolution_pending', fullName: 'Musa Danladi', ageYears: 51, sex: 'male', temporaryPatientId: 'tmp_1', createdAt: weeksAgo, rowVersion: 1 }]
    Object.assign(checksOf('case-1', { mainComplaint: 'Back pain', medicinesGiven: [{ name: 'Amoxicillin', dose: '500 mg' }] }), { recordedAt: weeksAgo, updatedAt: weeksAgo })
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: /Musa Danladi/ }))
    await waitFor(() => expect(rowButton('Medicines given').textContent).toContain('Amoxicillin'))
    await press(rowButton('Medicines given'))
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    fill(within(region()).getByRole('textbox', { name: /^Medicine 2/ }), 'Zinc')
    fill(within(region()).getByRole('textbox', { name: /^Dose of medicine 2/ }), '20 mg')
    if (!signal) api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    // Saved again the same day: what was given today still goes on.
    fill(field(/^Pulse/), '72')
    await press(both())
    await newForm()
    await register('Bola Adewale')
    await onPerson('Bola Adewale')
    await waitFor(() => expect(carriedLine()?.textContent).toContain('Zinc, 20 mg'))
    expect(document.body.textContent).not.toMatch(/Amoxicillin|Back pain/)
  })
})

describe('typing kept in this tab while the health checks are not on screen', () => {
  const HIGH = async () => {
    await press(rowButton('Vital signs'))
    fill(field(/^Blood pressure, top/), '200')
    fill(field(/^Blood pressure, bottom/), '125')
  }
  const ASK = 'You have health checks that aren’t saved. Leave anyway?'
  /** 200/125 typed and not saved, then the page reloaded and the person opened again. */
  async function openedAgain() {
    await firstPerson()
    await HIGH()
    cleanup()
    act(() => { forgetLastReadChecks() })
    confirm.mockClear()
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: /^Kemi Balogun/ }))
    await onPerson('Kemi Balogun')
  }

  it('still loading: “Next person” stays and says it isn’t saved, Back asks, and once loaded the warning is said first', async () => {
    let land = () => {}
    api.outreachScreening.mockImplementationOnce(async () => ({ screening: null }))
    await firstPerson()
    await HIGH()
    cleanup()
    act(() => { forgetLastReadChecks() })
    api.outreachScreening.mockImplementationOnce(async () => { await new Promise<void>(resolve => { land = resolve }); return { screening: null } })
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: /^Kemi Balogun/ }))
    await onPerson('Kemi Balogun')
    await press(top())
    expect(screen.queryByText(/Kemi Balogun is saved/)).toBeNull()
    expect(screen.getByText('What you typed for this person isn’t saved yet. Wait until their health checks have loaded.')).toBeTruthy()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(confirm).toHaveBeenCalledWith(ASK)
    await act(async () => { land() })
    await waitFor(() => expect(rowButton('Vital signs').textContent).toContain('BP 200/125'))
    expect(screen.queryByText(/Wait until their health checks have loaded/)).toBeNull()
    await press(top())
    await waitFor(() => expect(held()).not.toBeNull())
    expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200, bpDiastolic: 125 })
    expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
  })

  it('not loaded (403): “Next person” asks first, and the next page never says that they are saved', async () => {
    api.outreachScreening.mockImplementationOnce(async () => ({ screening: null })).mockRejectedValueOnce(new HidApiError(403, 'x', { code: 'FORBIDDEN' }))
    await openedAgain()
    await screen.findByRole('button', { name: 'Try again' })
    await press(top())
    expect(confirm).toHaveBeenCalledWith(ASK)
    expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
    confirm.mockReturnValue(true)
    await press(top())
    await newForm()
    expect(screen.getByText('Not everything recorded for Kemi Balogun is in Health ID. Go back to see why.')).toBeTruthy()
    expect(screen.queryByText(/Kemi Balogun is saved/)).toBeNull()
    expect(health.checks.size).toBe(0)
  })
})

describe('one tap too many on “Save registration”', () => {
  /** Stops the clock; `pass` moves it on. */
  const stopClock = () => { let at = Date.now(); Date.now = () => at; return (ms: number) => { at += ms } }

  it.each([['an adult', '30'], ['a child', '9']])('%s after an adult: nothing is saved in the first second, and a tap in it starts it again', async (_name, age) => {
    await firstPerson()
    await giveMedicines()
    await press(both())
    await newForm()
    const pass = stopClock()
    await screen.findByRole('option', { name: 'Ajegunle health week' })
    fill(screen.getByRole('textbox', { name: /Full name/ }), 'Bola Adewale')
    fill(screen.getByRole('spinbutton', { name: /Age in years/ }), age)
    if (Number(age) < 18) fill(screen.getByRole('textbox', { name: /Parent or guardian/ }), 'Kunle Adewale')
    await quickPress(screen.getByRole('button', { name: 'Save registration' }))
    await onPerson('Bola Adewale')
    await screen.findByRole('button', { name: 'Save health checks' })
    const nothing = () => {
      expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
      expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
      expect(carriedLine()?.textContent).toContain('Paracetamol')
    }
    await quickPress(both())
    nothing()
    pass(900)
    await quickPress(screen.getByRole('button', { name: 'Save health checks' }))
    nothing()
    pass(900)
    await quickPress(top())
    nothing()
    pass(900)
    await quickPress(within(carriedLine() as HTMLElement).getByRole('button', { name: 'Remove' }))
    nothing()
    pass(1000)
    await quickPress(both())
    await newForm()
    expect(health.checks.get('case-2')).toMatchObject({ mainComplaint: 'Headache' })
  })

  it('what the last person had, put in as the signal comes back: no tap in the first second after it saves it', async () => {
    await firstPerson()
    await giveMedicines()
    await press(both())
    await newForm()
    const reads = api.outreachScreening.getMockImplementation()!
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    await register('Bola Adewale')
    await onPerson('Bola Adewale')
    await screen.findByRole('button', { name: 'Save health checks' })
    expect(carriedLine()).toBeNull()
    const pass = stopClock()
    pass(5000)
    api.outreachScreening.mockImplementation(reads)
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(carriedLine()).not.toBeNull())
    pass(200)
    await quickPress(both())
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    expect(health.checks.has('case-2')).toBe(false)
    pass(1000)
    await quickPress(both())
    await newForm()
    expect(health.checks.get('case-2')).toMatchObject({ mainComplaint: 'Headache' })
  })

  it('a clock put back meanwhile never keeps the buttons from working', async () => {
    await firstPerson()
    const now = Date.now
    Date.now = () => now() - 3 * NEXT_PERSON_KEEP_MS
    await quickPress(top())
    await newForm()
  })
})

describe('with no signal', () => {
  it('where earlier checks can’t be shown, no row says that nothing was done', async () => {
    await firstPerson()
    await press(top())
    await newForm()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    await register('Bola Adewale')
    await onPerson('Bola Adewale')
    await screen.findByRole('button', { name: 'Save health checks' })
    for (const name of ['Vital signs', 'Blood sugar', 'Medicines given', 'Referral']) expect([name, rowButton(name).textContent]).toEqual([name, `${name}Can’t be shown right now`])
    expect(region().textContent).not.toContain('None recorded')
    fill(field(/^Pulse/), '72')
    expect(rowButton('Vital signs').textContent).toContain('Pulse 72')
    // Kept on the phone: still not known what was recorded before.
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    expect(rowButton('Medicines given').textContent).toContain('Can’t be shown right now')
  })

  it('kept on the phone counts as saved: the new form says so, and goes back to them', async () => {
    await firstPerson()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    await press(both())
    await newForm()
    expect(screen.getByText('Kemi Balogun is saved on this device.')).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Go back to Kemi Balogun' }))
    await onPerson('Kemi Balogun')
    await waitFor(() => expect(rowButton('Vital signs').textContent).toContain('Pulse 72'))
  })

  it('what is kept has the shape it always had, and one kept before these pages opens right', async () => {
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    await secondPerson()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(both())
    await newForm()
    const [entry] = await store.list()
    // The form and the request, with the campaign and whether they may correct results in it (contract 48.9), and nothing about
    // where the medicines came from.
    expect(Object.keys(entry!).filter(key => (entry as unknown as Record<string, unknown>)[key] !== undefined).sort())
      .toEqual(['accountId', 'attempted', 'base', 'baseVersion', 'campaignId', 'corrects', 'entryId', 'facilityId', 'form', 'idempotencyKey', 'input', 'keptAt', 'personName', 'savedAt', 'state', 'target'])
    expect(entry!.form.medicines).toEqual([{ name: 'Paracetamol', dose: '500 mg' }, { name: 'Vitamin C', dose: '' }])
    expect(Object.keys(entry!.input).sort()).toEqual(Object.keys(api.saveOutreachScreening.mock.calls[0]![2]).sort())
    expect(JSON.stringify(entry)).not.toMatch(/carried|last|Kemi/i)
    cleanup()
    // The same entry with another reading, as a phone kept it before.
    await store.change(all => ({ put: all.map(kept => ({ ...kept, form: { ...kept.form, pulseBpm: '66' }, input: { ...kept.input, pulseBpm: 66 } })), result: undefined }))
    act(() => forgetOutreachTab())
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: /^Bola Adewale/ }))
    await onPerson('Bola Adewale')
    await waitFor(() => expect(rowButton('Vital signs').textContent).toContain('Pulse 66 a minute'))
    expect(rowButton('Medicines given').textContent).toContain('Paracetamol, 500 mg · Vitamin C')
    expect(carriedLine()).toBeNull()
  })

  it('a double press keeps one, and opens one registration', async () => {
    await firstPerson()
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    const button = both()
    aSecondLater()
    await act(async () => { fireEvent.click(button); fireEvent.click(button) })
    await newForm()
    expect(await store.list()).toHaveLength(1)
    expect(health.cases).toHaveLength(1)
  })

  it('saved with Save first, the top button still says that they are on the device', async () => {
    await firstPerson()
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    await press(top())
    await newForm()
    expect(screen.getByText('Kemi Balogun is saved on this device.')).toBeTruthy()
  })

  it('health checks refused since are never said to be saved: it stays once with why, then the new form says so', async () => {
    await firstPerson()
    api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(422, 'x', { code: 'VALIDATION_FAILED' }))
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await within(region()).findByText('Not accepted')
    await press(top())
    await waitFor(() => expect(held()?.textContent).toContain(NOT_ALL_SENT))
    expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
    await later()
    await press(top())
    await newForm()
    expect(screen.queryByText(/Kemi Balogun is saved/)).toBeNull()
    expect(screen.getByText('Not everything recorded for Kemi Balogun is in Health ID. Go back to see why.')).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Go back to Kemi Balogun' }))
    await onPerson('Kemi Balogun')
    await within(region()).findByText('Not accepted')
  })

  it('kept on this page only, it stays and says so', async () => {
    setOutreachChecksStore(memoryChecksStore())
    await firstPerson()
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    await press(both())
    expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
    // Pressed again: asked, as on any way out.
    await press(both())
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
  })

  it('a registration waiting on the phone has the same page: kept, next person, and the medicines go on to them', async () => {
    renderDept(<Outreach />)
    await screen.findByRole('button', { name: 'New registration' })
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    // Health checks are known to be served, as on any phone that saved some before.
    await press(screen.getByRole('button', { name: 'New registration' }))
    api.outreachScreening.mockResolvedValue({ screening: null })
    await register('Kemi Balogun')
    await onPerson('Kemi Balogun')
    await screen.findByRole('button', { name: 'Save health checks' })
    await giveMedicines()
    await press(both())
    await newForm()
    api.createOutreachCase.mockRejectedValue(NO_SIGNAL)
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    await register('Bola Adewale')
    await press((await screen.findAllByRole('button', { name: /Add health checks/ }))[0]!)
    await onPerson('Bola Adewale')
    await waitFor(() => expect(carriedLine()?.textContent).toContain('Paracetamol, 500 mg; Vitamin C'))
    await press(both())
    await newForm()
    expect(screen.getByText('Bola Adewale is saved on this device. Medicines saved: Paracetamol, 500 mg; Vitamin C.')).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Go back to Bola Adewale' }))
    await onPerson('Bola Adewale')
    await waitFor(() => expect(rowButton('Medicines given').textContent).toContain('Paracetamol, 500 mg'))
    // Theirs now, kept on the phone: no longer the last person's.
    expect(carriedLine()).toBeNull()
  })

  /** The first person with their medicines saved, and the next one registered with no signal, waiting on the phone, their page open. */
  async function waitingPerson() {
    await firstPerson()
    await giveMedicines()
    await press(both())
    await newForm()
    api.createOutreachCase.mockRejectedValue(NO_SIGNAL)
    api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    await register('Bola Adewale')
    await press((await screen.findAllByRole('button', { name: /Add health checks/ }))[0]!)
    await onPerson('Bola Adewale')
    await waitFor(() => expect(carriedLine()?.textContent).toContain('Paracetamol, 500 mg; Vitamin C'))
  }
  /** A minute on the clock, then the phone unlocked: the page is drawn again each time. */
  const minuteAndUnlock = async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(50) })
  }

  it('a waiting person’s carried medicines stay as the clock ticks and the phone is unlocked while something is typed, and are saved', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    await waitingPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    for (let turn = 0; turn < 3; turn += 1) await minuteAndUnlock()
    expect(field(/^Pulse/).value).toBe('72')
    expect(carriedLine()?.textContent).toContain('Paracetamol, 500 mg; Vitamin C')
    expect(rowButton('Medicines given').textContent).toContain('Paracetamol, 500 mg')
    expect(screen.queryByText(SCREENING_KEPT)).toBeNull()
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    await minuteAndUnlock()
    // Said after the save too, and still there a minute later.
    expect(screen.getByText(/Saved on this device\..*Medicines saved: Paracetamol, 500 mg; Vitamin C\./)).toBeTruthy()
    const [entry] = await store.list()
    expect(entry!.input).toMatchObject({ pulseBpm: 72, mainComplaint: 'Headache', medicinesGiven: MEDICINES })
  })

  it('what the volunteer took off a waiting person stays off, and what they changed stays changed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await waitingPerson()
    await press(rowButton('Medicines given'))
    await press(within(region()).getByRole('button', { name: 'Remove medicine 2' }))
    fill(within(region()).getAllByRole('textbox', { name: /^Dose of medicine/ })[0]!, '250 mg')
    await minuteAndUnlock()
    expect(rowButton('Medicines given').textContent).toContain('Paracetamol, 250 mg')
    expect(region().textContent).not.toContain('Vitamin C')
    await press(within(carriedLine() as HTMLElement).getByRole('button', { name: 'Remove' }))
    await minuteAndUnlock()
    expect(carriedLine()).toBeNull()
    expect(rowButton('Consultation').textContent).toContain('Not done')
    expect(rowButton('Medicines given').textContent).toContain('Paracetamol, 250 mg')
  })

  it('a waiting person’s registration sent by itself while something is typed takes nothing away', async () => {
    await waitingPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), '72')
    api.createOutreachCase.mockImplementation(async (_facility: string, input: Record<string, unknown>) => {
      const created = { ...input, id: 'case-2', status: 'identity_resolution_pending', temporaryPatientId: 'tmp_case-2', createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1 }
      health.cases = [created, ...health.cases]
      return created
    })
    api.outreachScreening.mockImplementation(async (_facility: string, caseId: string) => ({ screening: health.checks.get(caseId) ?? null }))
    api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string, input: Record<string, unknown>) => ({ screening: checksOf(caseId, input) }))
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(health.cases).toHaveLength(2))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(field(/^Pulse/).value).toBe('72')
    expect(carriedLine()?.textContent).toContain('Paracetamol, 500 mg; Vitamin C')
    await press(both())
    await newForm()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(health.checks.get('case-2')).toMatchObject({ pulseBpm: 72, mainComplaint: 'Headache', medicinesGiven: MEDICINES }))
  })

  it.each([['after a while', 40], ['at once', 0]])('200/125 saved for a waiting person and sent as the signal comes back (answered %s): the row keeps it, and the warning stays beside Save', async (_name, wait) => {
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    await waitingPerson()
    await press(rowButton('Vital signs'))
    fill(field(/^Blood pressure, top/), '200')
    fill(field(/^Blood pressure, bottom/), '125')
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    await waitFor(async () => expect(await store.list()).toHaveLength(1))
    const answered = async () => { if (wait) await new Promise(resolve => { setTimeout(resolve, wait) }) }
    api.createOutreachCase.mockImplementation(async (_facility: string, input: Record<string, unknown>) => {
      await answered()
      const created = { ...input, id: 'case-2', status: 'identity_resolution_pending', temporaryPatientId: 'tmp_case-2', createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1 }
      health.cases = [created, ...health.cases]
      return created
    })
    api.outreachScreening.mockImplementation(async (_facility: string, caseId: string) => { await answered(); return { screening: health.checks.get(caseId) ?? null } })
    api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string, input: Record<string, unknown>) => { await answered(); return { screening: checksOf(caseId, input) } })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(health.checks.get('case-2')).toMatchObject({ bpSystolic: 200, bpDiastolic: 125 }))
    await waitFor(async () => expect(await store.list()).toHaveLength(0))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
    expect(rowButton('Vital signs').textContent).toContain('BP 200/125')
    expect(rowButton('Vital signs').textContent).not.toContain('Not done')
    // Said beside Save since it was kept, and still there once it is sent.
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    await later()
    await press(top())
    await newForm()
  })

  it('a medicine changed after a save is not taken for saved as the phone sends the save by itself', async () => {
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    await waitingPerson()
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    await waitFor(async () => expect(await store.list()).toHaveLength(1))
    await press(rowButton('Medicines given'))
    fill(within(region()).getAllByRole('textbox', { name: /^Dose of medicine/ })[0]!, '250 mg')
    api.createOutreachCase.mockImplementation(async (_facility: string, input: Record<string, unknown>) => {
      const created = { ...input, id: 'case-2', status: 'identity_resolution_pending', temporaryPatientId: 'tmp_case-2', createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1 }
      health.cases = [created, ...health.cases]
      return created
    })
    api.outreachScreening.mockImplementation(async (_facility: string, caseId: string) => ({ screening: health.checks.get(caseId) ?? null }))
    api.saveOutreachScreening.mockImplementation(async (_facility: string, caseId: string, input: Record<string, unknown>) => ({ screening: checksOf(caseId, input) }))
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(health.checks.get('case-2')?.medicinesGiven).toEqual(MEDICINES))
    await waitFor(async () => expect(await store.list()).toHaveLength(0))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(screen.getByText(UNSAVED_CHANGES)).toBeTruthy()
    await press(both())
    await newForm()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(health.checks.get('case-2')?.medicinesGiven).toEqual([{ name: 'Paracetamol', dose: '250 mg' }, MEDICINES[1]]))
  })
})

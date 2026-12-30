import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, renderDept } from '../harness'
import { forgetLastReadChecks, NEXT_TAP_AFTER_MS, savedExceptText, SCREENING_CLEAR_HOW, SCREENING_INVALID, SCREENING_SAVED, SCREENING_TAKEN_OFF } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { NOT_ACCEPTED } from '../../../../ehr-blue/departments/outreach/OutreachNew'
import { forgetOutreachServed, noteOutreachRegistrations } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { claimChecks, keepHealthChecks, memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { TYPE_AGAIN } from '../../../../ehr-blue/departments/outreach/typedWhileSaving'

/*
 * "Next person" at an outreach (owner, 29 Dec 2026): from one person's page to an empty registration, once everything typed
 * is saved, with what the last person had put in where it is safe to. Played through the whole Outreach page against a
 * stand-in for Health ID: a reload, no signal, someone else's save. Fictional data only.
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
const both = () => document.querySelector('[data-next-person]') as HTMLElement
/** The one at the top; the one beside Save has its name too while something is said before the next person. */
const top = () => screen.getAllByRole('button', { name: 'Next person' })[0]!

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

const held = () => screen.queryByRole('group', { name: 'Before the next person' })
const later = () => new Promise(done => { setTimeout(done, NEXT_TAP_AFTER_MS + 50) })
const settle = () => act(async () => { await new Promise(done => { setTimeout(done, 60) }) })
const HIGH = () => { fill(field(/^Blood pressure, top/), '200'); fill(field(/^Blood pressure, bottom/), '125') }
const onKemi = () => expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()

describe('Next person, by the ways round a warning or something unsaved', () => {
  it('no signal: half a blood pressure, kept except it; pressed again it must not go without asking', async () => {
    await firstPerson()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL); api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(rowButton('Vital signs'))
    fill(field(/^Blood pressure, top/), '200'); fill(field(/^Pulse/), '72')
    await press(both()); await settle()
    onKemi()

    await press(both()); await settle(); await later(); await press(both()); await settle()
    if (!screen.queryByRole('heading', { level: 1, name: 'Kemi Balogun' })) { expect(confirm).toHaveBeenCalled() }
  })
  it('the same, left by Back: must ask', async () => {
    await firstPerson()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL); api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(rowButton('Vital signs'))
    fill(field(/^Blood pressure, top/), '200'); fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(confirm).toHaveBeenCalled()
  })
  it('200/125 back after a reload, Save: the warning is beside it, and the next tap goes on', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); HIGH()
    cleanup(); act(() => { forgetLastReadChecks() })
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: /^Kemi Balogun/ }))
    await onPerson('Kemi Balogun')
    await waitFor(() => expect(rowButton('Vital signs').textContent).toContain('BP 200/125'))
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200 })
    expect(held()?.textContent ?? '').toContain(FINDING_TEXT.bloodPressure)
    onKemi()
    await later()
    await press(both()); await settle()
    await newForm()
  })
  it('200/125 with half a glucose: stays, emptied, then held', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); HIGH(); fill(field(/^Pulse/), '7')
    await press(both()); await settle(); onKemi()
    fill(field(/^Pulse/), '')
    await press(both()); await settle()
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure); onKemi()
    await later(); await press(both()); await newForm()
  })
  it('200/125 saved with no signal: the warning is beside Save, and stays as the signal comes back', async () => {
    await firstPerson()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL); api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
    await press(rowButton('Vital signs')); HIGH()
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    api.outreachScreening.mockImplementation(async (_f: string, id: string) => ({ screening: health.checks.get(id) ?? null }))
    await act(async () => { window.dispatchEvent(new Event('online')) }); await settle()
    await waitFor(() => expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200 }))
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure); onKemi()
  })
  it('no signal: "Refer today" comes before what the save came to', async () => {
    await firstPerson()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL); api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(rowButton('Vital signs')); HIGH()
    await press(both()); await settle()
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
    const said = document.querySelector('[data-save-result]')!
    expect(said.textContent).toContain('saved on this device')
    expect(held()!.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('a plain Save says the warning beside it, with the focus on it; typing takes it away, and the next save says it again', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); HIGH()
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
    expect(document.activeElement).toBe(held())
    fill(field(/^Pulse/), '72')
    expect(held()).toBeNull()
    await press(both()); await settle()
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure); onKemi()
  })
  it('the words take the focus without moving the page: the next tap lands in the box it was meant for', async () => {
    await firstPerson()
    const focused = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      await press(rowButton('Vital signs')); HIGH()
      focused.mockClear()
      await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
      expect(document.activeElement).toBe(held())
      const onHeld = focused.mock.calls.filter((_call, index) => focused.mock.contexts[index] === held())
      expect(onHeld).toEqual([[{ preventScroll: true }]])
    } finally { focused.mockRestore() }
  })
  it('someone else saved a warning first: a plain Save on top of theirs says it', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    checksOf('case-1', { bpSystolic: 200, bpDiastolic: 125 }, 'membership-other')
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200, pulseBpm: 72 })
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
  })
  it('a box typed in while a save is under way takes none of the number, not the end of it, and asks for it again', async () => {
    await firstPerson()
    let answer = () => {}
    const saveNow = api.saveOutreachScreening.getMockImplementation()!
    api.saveOutreachScreening.mockImplementationOnce(async (...sent: unknown[]) => { await new Promise<void>(done => { answer = done }); return saveNow(...sent) })
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    const weight = field(/^Weight/), height = field(/^Height/)
    expect(weight.readOnly).toBe(true)
    // Copying from a box is not typing in it.
    act(() => height.focus()); fireEvent.keyDown(height, { key: 'c', ctrlKey: true })
    act(() => weight.focus()); fireEvent.keyDown(weight, { key: '7' })
    await act(async () => { answer() }); await settle()
    expect(weight.readOnly).toBe(false)
    expect(document.activeElement).not.toBe(weight)
    expect(weight.value).toBe('')
    expect(within(region()).getAllByText(TYPE_AGAIN)).toHaveLength(1)
    expect(document.getElementById(weight.getAttribute('aria-describedby')!.split(' ').find(part => part.endsWith('-error'))!)?.textContent).toBe(TYPE_AGAIN)
    fill(weight, '72')
    expect(within(region()).queryByText(TYPE_AGAIN)).toBeNull()
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 72, weightKg: 72 })
  })
  it('Enter in a number box is the same save: the warning is beside it', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); HIGH()
    fireEvent.submit(field(/^Blood pressure, top/).closest('form')!); await settle()
    expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200 })
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
  })
  it('a plain Save with nothing to act on says nothing more', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 72 })
    expect(held()).toBeNull()
  })
  it('a refused save says why, with the focus there, and what they need today below it', async () => {
    await firstPerson()
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    await press(rowButton('Vital signs')); HIGH()
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(health.checks.get('case-1')).toBeUndefined()
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
    expect((document.activeElement as HTMLElement).textContent).toContain(SCREENING_INVALID)
    expect(document.activeElement!.matches('[data-refused]')).toBe(true)
    // Never past what isn't saved: the next press saves it. The words can have been further down the page than the reason,
    // which had the focus: it stays for them once.
    await later()
    await press(both()); await settle()
    expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200 })
    expect(document.activeElement).toBe(held())
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
    await later()
    await press(both())
    await newForm()
  })
  it('"Save and next person" refused: the same words, and it stays', async () => {
    await firstPerson()
    api.saveOutreachScreening.mockRejectedValueOnce(new HidApiError(400, 'x', { code: 'VALIDATION_FAILED' }))
    await press(rowButton('Vital signs')); HIGH()
    await press(both()); await settle()
    expect(health.checks.get('case-1')).toBeUndefined()
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
    expect(document.activeElement).not.toBe(held())
  })
  it('a field to put right comes first: nothing over it, and the next save says the warning', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); HIGH(); fill(field(/^Pulse/), '7')
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200 })
    expect(document.activeElement).toBe(field(/^Pulse/))
    expect(held()).toBeNull()
    fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(held()?.textContent).toContain(FINDING_TEXT.bloodPressure)
  })
  it('answer lost (500), then Next again: saved once', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    api.saveOutreachScreening.mockImplementationOnce(async (_f: string, id: string, input: Record<string, unknown>) => { checksOf(id, input); throw new HidApiError(504, 'x', { code: 'X' }) })
    await press(both()); await settle();
    if (screen.queryByRole('heading', { level: 1, name: 'Kemi Balogun' })) { await press(both()); await settle() }
    await newForm()
    expect(health.checks.get('case-1')?.version).toBe(1)
  })
  it('200/125 back after a reload, someone else first: said, then the next tap holds the warning', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); HIGH()
    cleanup(); act(() => { forgetLastReadChecks() })
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: /^Kemi Balogun/ }))
    await onPerson('Kemi Balogun')
    await waitFor(() => expect(rowButton('Vital signs').textContent).toContain('BP 200/125'))
    checksOf('case-1', { malariaRdt: 'negative' }, 'membership-other')
    await press(both()); await settle(); onKemi()
    await press(both()); await settle()
    expect(screen.queryByText('Kemi Balogun is saved.')).toBeNull()
  })
  it('no signal, half a pressure kept for a person waiting; signal back; next must not go unasked', async () => {
    await firstPerson(); await press(both()); await newForm()
    api.createOutreachCase.mockRejectedValueOnce(NO_SIGNAL)
    await register('Bola Adewale')
    await press((await screen.findAllByRole('button', { name: /Add health checks/ }))[0]!)
    await onPerson('Bola Adewale'); await screen.findByRole('button', { name: 'Save health checks' })
    await press(rowButton('Vital signs')); fill(field(/^Blood pressure, top/), '130'); fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    await act(async () => { window.dispatchEvent(new Event('online')) }); await settle(); await settle()
    await press(both()); await settle()
    expect(screen.queryByText(/Bola Adewale is saved/)).toBeNull()
  })

  const colleagueCorrects = async () => {
    api.outreachScreening.mockImplementation(async (_f: string, id: string) => ({ screening: health.checks.get(id) ?? null }))
    api.saveOutreachScreening.mockImplementation(async (_f: string, id: string, input: Record<string, unknown>, { version }: { version?: number }) => {
      if (health.checks.has(id) && version !== health.checks.get(id)?.version) throw new HidApiError(409, 'x', { code: 'OUTREACH_SCREENING_EXISTS' })
      return { screening: checksOf(id, input) }
    })
    await act(async () => { window.dispatchEvent(new Event('online')) }); await settle(); await settle()
    await waitFor(() => expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200 }))
    checksOf('case-1', { bpSystolic: 120, bpDiastolic: 80 }, 'membership-other')
    await press((await screen.findAllByRole('button', { name: /^Kemi Balogun/ }))[0]!)
    await onPerson('Kemi Balogun'); await screen.findByRole('button', { name: 'Save health checks' }); await settle()
  }
  it.each([
    ['half a pulse', '7', '72', async () => { confirm.mockReturnValue(true); await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!); await settle() }],
    ['a pulse typed after the save', '', '72', async () => { cleanup(); act(() => { forgetLastReadChecks() }) }],
  ])('sent since, and corrected by someone else: %s comes back, the reading that was sent does not', async (_what, first, whole, leave) => {
    await firstPerson()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL); api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await press(rowButton('Vital signs')); HIGH(); if (first) fill(field(/^Pulse/), first)
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    if (!first) fill(field(/^Pulse/), whole)
    await leave()
    if (!first) renderDept(<Outreach />)
    await colleagueCorrects()
    expect(rowButton('Vital signs').textContent).toContain('BP 120/80')
    expect(rowButton('Vital signs').textContent).toContain(`Pulse ${first || whole}`)
    if (rowButton('Vital signs').getAttribute('aria-expanded') !== 'true') await press(rowButton('Vital signs'))
    fill(field(/^Pulse/), whole)
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 120, bpDiastolic: 80, pulseBpm: 72 })
  })

  const signalBack = async () => { await act(async () => { window.dispatchEvent(new Event('online')) }); await settle(); await settle() }
  /** Bola Adewale, registered with no signal: the registration waits on this phone, on their page. */
  async function waitingPerson() {
    await firstPerson(); await press(both()); await newForm()
    api.createOutreachCase.mockRejectedValueOnce(NO_SIGNAL)
    await register('Bola Adewale')
    await press((await screen.findAllByRole('button', { name: /Add health checks/ }))[0]!)
    await onPerson('Bola Adewale'); await screen.findByRole('button', { name: 'Save health checks' })
  }
  const medicine = () => within(region()).getByRole('textbox', { name: /^Medicine 1/ }) as HTMLInputElement
  const giveMedicine = async () => {
    await press(rowButton('Medicines given'))
    await press(within(region()).getByRole('button', { name: 'Add a medicine' }))
    fill(medicine(), 'Amoxicillin')
  }

  it.each([['Save', () => screen.getByRole('button', { name: 'Save health checks' })], ['Next person', both]])('kept for a person waiting and then taken off, %s: it is not sent, and the page says so', async (_name, tap) => {
    await waitingPerson()
    await giveMedicine()
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    await press(within(region()).getByRole('button', { name: 'Remove medicine 1' }))
    await press(tap()); await settle()
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    expect(screen.getAllByText(SCREENING_TAKEN_OFF).length).toBeGreaterThan(0)
    await signalBack()
    await waitFor(() => expect(health.cases).toHaveLength(2))
    expect(health.checks.has('case-2')).toBe(false)
  })
  it('kept for a person waiting and then taken off, left by Back: asks', async () => {
    await waitingPerson()
    await giveMedicine()
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    await press(within(region()).getByRole('button', { name: 'Remove medicine 1' }))
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(confirm).toHaveBeenCalled()
  })
  it('kept and then taken off, their registration sent meanwhile and the checks not yet: they come off all the same', async () => {
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    await waitingPerson()
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    const release = await claimChecks((await store.list())[0]!.entryId)
    await signalBack()
    await waitFor(() => expect(health.cases).toHaveLength(2))
    await act(async () => { release!() }); await settle()
    fill(field(/^Pulse/), '')
    await press(both()); await settle()
    expect(screen.getAllByText(SCREENING_TAKEN_OFF).length).toBeGreaterThan(0)
    expect(await store.list()).toEqual([])
    await signalBack()
    expect(health.checks.has('case-2')).toBe(false)
  })
  it('a medicine kept by mistake and taken off is not offered to the next person', async () => {
    await waitingPerson()
    await giveMedicine()
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    await press(within(region()).getByRole('button', { name: 'Remove medicine 1' }))
    await press(both()); await settle(); await later(); await press(both()); await newForm()
    await register('Chidi Obi'); await onPerson('Chidi Obi'); await screen.findByRole('button', { name: 'Save health checks' }); await settle()
    expect(region().textContent).not.toContain('Amoxicillin')
  })
  it('sent once with no answer and then taken off: it may be on Health ID, so it stays, with how to mark it', async () => {
    await firstPerson()
    api.outreachScreening.mockRejectedValue(NO_SIGNAL); api.saveOutreachScreening.mockRejectedValue(NO_SIGNAL)
    await giveMedicine()
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    await press(within(region()).getByRole('button', { name: 'Remove medicine 1' }))
    await press(both()); await settle()
    onKemi()
    expect(screen.getAllByText(SCREENING_CLEAR_HOW).length).toBeGreaterThan(0)
  })

  it('their registration sent and their checks not accepted while the page is open: "Next person" says so, and never "saved"', async () => {
    await waitingPerson()
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    await press(screen.getByRole('button', { name: 'Save health checks' })); await settle()
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))
    await signalBack()
    await waitFor(() => expect(health.cases).toHaveLength(2))
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalled()); await settle()
    await press(both()); await settle()
    expect(screen.getByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    await later(); await press(both()); await newForm()
    expect(screen.getByText('Not everything recorded for Bola Adewale is in Health ID. Go back to see why.')).toBeTruthy()
    expect(screen.getByText(NOT_ACCEPTED)).toBeTruthy()
  })
  it('a registration not accepted after "Next person": said on the new form, which never passes the list', async () => {
    await firstPerson(); await press(both()); await newForm()
    api.createOutreachCase.mockRejectedValueOnce(NO_SIGNAL)
    await register('Bola Adewale')
    await press((await screen.findAllByRole('button', { name: /Add health checks/ }))[0]!)
    await onPerson('Bola Adewale'); await screen.findByRole('button', { name: 'Save health checks' })
    await press(both()); await newForm()
    expect(screen.queryByText(NOT_ACCEPTED)).toBeNull()
    api.createOutreachCase.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_NOT_ACTIVE' }))
    await signalBack()
    expect(await screen.findByText(NOT_ACCEPTED)).toBeTruthy()
  })
  it('"Open the list" opens the list itself, also for someone who came by a campaign', async () => {
    const store = { ...memoryQueueStore(), durable: true }
    await store.put({ localCommandId: 'c0000000-0000-4000-8000-000000000001', temporaryPatientId: 'tmp_old', accountId: 'staff-demo-1', facilityId: '0e7c0000-0000-4000-8000-000000000001',
      savedAt: new Date().toISOString(), state: 'refused', refusal: 'The campaign has ended.', input: { campaignId: 'campaign-9', fullName: 'Ada Eze', sex: 'female', ageYears: 61 } } as never)
    setOutreachQueueStore(store)
    health.cases = [{ id: 'case-1', campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName: 'Kemi Balogun', ageYears: 51, sex: 'female', temporaryPatientId: 'tmp_1', createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1 }]
    renderDept(<Outreach />); await settle()
    const named = (button: HTMLElement) => button.getAttribute('aria-label') ?? button.textContent ?? ''
    await press((await screen.findAllByRole('button', { name: /Ajegunle health week/ })).find(button => !/Kemi/.test(named(button)))!); await settle()
    await press(screen.getAllByRole('button', { name: /Kemi Balogun/ })[0]!)
    await onPerson('Kemi Balogun'); await screen.findByRole('button', { name: 'Save health checks' })
    await press(top()); await newForm()
    await press(await screen.findByRole('button', { name: 'Open the list' })); await settle()
    expect(screen.getByRole('region', { name: 'Saved on this device' }).textContent).toContain('Ada Eze')
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Saved on this device' }))
  })

  const saveChecks = async () => { await press(screen.getByRole('button', { name: 'Save health checks' })); await settle() }
  /** A read of the health checks that answers `screening` only when told to. */
  function slowRead(screening: Record<string, unknown> | null) {
    let land = () => {}
    api.outreachScreening.mockImplementationOnce(async () => { await new Promise<void>(resolve => { land = resolve }); return { screening } })
    return async () => { await act(async () => { land() }); await settle() }
  }

  it('put back as it was after a save whose answer was lost: saved as put back, and never said to be someone else’s', async () => {
    await firstPerson()
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    await saveChecks()
    // It lands, and the phone never hears.
    api.saveOutreachScreening.mockImplementationOnce(async (_f: string, id: string, input: Record<string, unknown>) => { checksOf(id, input); throw NO_SIGNAL })
    fill(field(/^Pulse/), '90')
    await saveChecks()
    expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 90 })
    fill(field(/^Pulse/), '72')
    await saveChecks()
    expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 72 })
    expect(field(/^Pulse/).value).toBe('72')
    expect(region().textContent).not.toMatch(/someone else/i)
  })
  it('the same, back to the reading whose answer was lost: the later one kept on the phone never goes over it', async () => {
    const store = { ...memoryChecksStore(), durable: true }
    setOutreachChecksStore(store)
    await firstPerson()
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    await saveChecks()
    api.saveOutreachScreening.mockImplementationOnce(async (_f: string, id: string, input: Record<string, unknown>) => { checksOf(id, input); throw NO_SIGNAL })
    fill(field(/^Pulse/), '90')
    await saveChecks()
    const reads = api.outreachScreening.getMockImplementation()!
    api.outreachScreening.mockRejectedValue(NO_SIGNAL); fill(field(/^Pulse/), '95')
    await saveChecks()
    expect((await store.list())[0]).toMatchObject({ input: { pulseBpm: 95 }, previous: { input: { pulseBpm: 90 } } })
    api.outreachScreening.mockImplementation(reads); fill(field(/^Pulse/), '90')
    await saveChecks()
    await signalBack()
    expect(await store.list()).toEqual([])
    expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 90 })
    expect(field(/^Pulse/).value).toBe('90')
    expect(region().textContent).not.toMatch(/someone else/i)
  })

  it('a slow read from before a save lands after it: the reading and its warning stay', async () => {
    await firstPerson()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    act(() => { forgetLastReadChecks() })
    const reads = api.outreachScreening.getMockImplementation()!
    api.outreachScreening.mockRejectedValue(NO_SIGNAL)
    await press((await screen.findAllByRole('button', { name: /^Kemi Balogun/ }))[0]!)
    await onPerson('Kemi Balogun'); await screen.findByRole('button', { name: 'Save health checks' }); await settle()
    api.outreachScreening.mockImplementation(reads)
    const land = slowRead(null)
    await signalBack()
    await press(rowButton('Vital signs')); HIGH()
    await saveChecks()
    await signalBack()
    await waitFor(() => expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200 })); await settle()
    await land()
    expect(rowButton('Vital signs').textContent).toContain('BP 200/125')
    expect(region().textContent).toContain(FINDING_TEXT.bloodPressure)
    fill(field(/^Pulse/), '72')
    await saveChecks()
    expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200, pulseBpm: 72, version: 2 })
  })
  it('a read slow to answer after the phone sent a save, and another save meanwhile: the later one stays', async () => {
    await firstPerson()
    api.saveOutreachScreening.mockRejectedValueOnce(NO_SIGNAL)
    await press(rowButton('Vital signs')); HIGH()
    await saveChecks()
    const land = slowRead({ ...NULLS, bpSystolic: 200, bpDiastolic: 125, caseId: 'case-1', version: 1, recordedAt: '2026-12-29T09:30:00.000Z', recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-29T09:30:00.000Z' })
    await signalBack()
    await waitFor(() => expect(health.checks.get('case-1')).toMatchObject({ bpSystolic: 200 }))
    fill(field(/^Pulse/), '72')
    await saveChecks()
    await waitFor(() => expect(health.checks.get('case-1')).toMatchObject({ pulseBpm: 72 }))
    await land()
    expect(field(/^Pulse/).value).toBe('72')
  })

  /** Bola's registration goes, and what is kept for them is then refused: on their page, "Next person" says so, then goes. */
  const sentAndRefused = async () => {
    await waitingPerson()
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    await saveChecks()
  }
  it('"Go back" to a person whose registration was sent while the phone is still sending the rest: never said to be waiting', async () => {
    // As Outreach answers: the registration keeps the number the phone gave it.
    api.createOutreachCase.mockImplementation(async (_facility: string, input: Record<string, unknown>) => {
      const { consent: _consent, ...rest } = input
      const created = { ...rest, id: `case-${health.cases.length + 1}`, status: 'identity_resolution_pending', createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1 }
      health.cases = [created, ...health.cases]
      return created
    })
    await sentAndRefused()
    let land = () => {}
    api.saveOutreachScreening.mockImplementationOnce(async (_f: string, id: string, input: Record<string, unknown>) => { await new Promise<void>(resolve => { land = resolve }); return { screening: checksOf(id, input) } })
    await press(both()); await newForm()
    await signalBack()
    await waitFor(() => expect(health.cases).toHaveLength(2)); await settle()
    await press(screen.getByRole('button', { name: 'Go back to Bola Adewale' })); await settle()
    expect(screen.queryByText(/waiting to be sent/)).toBeNull()
    await act(async () => { land() }); await settle()
  })
  it('"Go back" to a person whose registration was not accepted: the list says why, never that it waits to be sent', async () => {
    await waitingPerson()
    api.createOutreachCase.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_NOT_ACTIVE' }))
    await signalBack()
    await press(both()); await settle(); await newForm()
    await press(screen.getByRole('button', { name: 'Go back to Bola Adewale' })); await settle()
    expect(screen.queryByText(/waiting to be sent/)).toBeNull()
    expect(screen.getByRole('region', { name: 'Saved on this device' }).textContent).toContain('Not accepted')
  })

  it('what another tab kept for them while this one saved is found: never "is saved."', async () => {
    await firstPerson()
    api.saveOutreachScreening.mockImplementationOnce(async (_f: string, id: string, input: Record<string, unknown>) => {
      await keepHealthChecks({ accountId: 'staff-demo-1', facilityId: '0e7c0000-0000-4000-8000-000000000001', target: { caseId: id }, personName: 'Kemi Balogun', input: { ...NULLS, weightKg: 70 } as never,
        idempotencyKey: 'other-tab', baseVersion: null, base: null, form: { weightKg: '70' } as never, attempted: false })
      return { screening: checksOf(id, input) }
    })
    await press(rowButton('Vital signs')); fill(field(/^Pulse/), '72')
    await press(both()); await newForm()
    expect(screen.queryByText('Kemi Balogun is saved.')).toBeNull()
    expect(screen.getByText('Kemi Balogun is saved on this device.')).toBeTruthy()
  })

  it('half a pressure kept for a person waiting, and the rest sent: said to be saved except that', async () => {
    await waitingPerson()
    await press(rowButton('Vital signs')); fill(field(/^Blood pressure, top/), '130'); fill(field(/^Pulse/), '72')
    await saveChecks()
    await signalBack()
    await waitFor(() => expect(health.checks.get('case-2')).toMatchObject({ pulseBpm: 72 })); await settle()
    expect(region().textContent).toContain(savedExceptText(['blood pressure']))
    expect(region().textContent).not.toContain(SCREENING_SAVED)
  })
})

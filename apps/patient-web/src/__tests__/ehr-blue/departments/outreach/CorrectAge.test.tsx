import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, renderDept } from '../harness'
import {
  AGE_CAMPAIGN_ENDED, AGE_CAMPAIGN_OVER, AGE_FAILED, AGE_GUARDIAN, AGE_HEALTH_ID_EXISTS, AGE_NEEDS_SIGNAL, AGE_NOT_ALLOWED, AGE_NOT_FOUND, AGE_NOT_SAVED, AGE_NOT_SERVED,
  AGE_REDACTED, AGE_SAME, AGE_UNAVAILABLE, LEAVE_AGE,
} from '../../../../ehr-blue/departments/outreach/correctAge'
import { FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'
import { forgetLastReadChecks } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { AGE_RANGE } from '../../../../ehr-blue/departments/outreach/outreachParts'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

/*
 * "Correct the age" on a person's page at an outreach, played through the whole Outreach page against a stand-in for
 * Health ID that keeps the ages as outreach-api does. Fictional data only.
 */

const session = vi.hoisted(() => ({ permissions: [] as string[], roles: [] as string[], noSignal: false }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => ({ ...staffContext(fakeFacility(session.permissions, { id: 'group-1', name: 'Ajegunle Health Volunteers', roles: session.roles })), noSignal: session.noSignal }),
  }
})
const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), outreachCampaignGovernance: vi.fn(),
  outreachCampaignStaff: vi.fn(), outreachInvitations: vi.fn(), outreachScreening: vi.fn(), saveOutreachScreening: vi.fn(), correctOutreachAge: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const VOLUNTEER = ['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write']
const CAMPAIGN = { id: 'campaign-1', name: 'Ajegunle health week', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', endsAt: null, rowVersion: 2 }
const PERSON = { id: 'case-1', campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName: 'Kemi Balogun', sex: 'female', ageYears: 20,
  temporaryPatientId: 'tmp_1', createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1, hasScreening: false }
const OTHER = { ...PERSON, id: 'case-2', fullName: 'Bola Adewale', ageYears: 41, temporaryPatientId: 'tmp_2' }
const problem = (status: number, code: string, details?: Record<string, unknown>) => new HidApiError(status, 'x', { code, ...(details ? { details } : {}) })
const NO_SIGNAL = problem(0, 'NETWORK_ERROR')

type Case = typeof PERSON
const health = { cases: [] as Case[] }
let confirm: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  forgetOutreachServed()
  forgetLastReadChecks()
  forgetOutreachTab()
  sessionStorage.clear()
  localStorage.clear()
  setOutreachQueueStore({ ...memoryQueueStore(), durable: true })
  setOutreachChecksStore({ ...memoryChecksStore(), durable: true })
  Object.assign(session, { permissions: VOLUNTEER, roles: ['outreach_volunteer'], noSignal: false })
  health.cases = [PERSON, OTHER]
  api.outreachCampaigns.mockResolvedValue([CAMPAIGN])
  api.outreachCasesPage.mockImplementation(async () => ({ items: [...health.cases], nextCursor: null }))
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockResolvedValue([{ id: 'm-1', campaignId: 'campaign-1', membershipId: 'membership-demo-1', role: 'enumerator', createdAt: '2026-11-01T00:00:00.000Z' }])
  api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'enumerator', people: [] })
  api.outreachInvitations.mockResolvedValue({ members: [], invitations: [] })
  api.outreachScreening.mockResolvedValue({ screening: null })
  api.correctOutreachAge.mockImplementation(async (_facility: string, caseId: string, input: { ageYears: number; expectedAgeYears: number }) => {
    const now = health.cases.find(item => item.id === caseId)!
    if (now.ageYears !== input.ageYears && now.ageYears !== input.expectedAgeYears) throw problem(409, 'OUTREACH_AGE_CHANGED', { ageYears: now.ageYears })
    const next = now.ageYears === input.ageYears ? now : { ...now, ageYears: input.ageYears, rowVersion: now.rowVersion + 1 }
    health.cases = health.cases.map(item => (item.id === caseId ? next : item))
    return next
  })
  confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
})
afterEach(() => { confirm.mockRestore(); clockBack() })

const press = async (button: HTMLElement) => { aSecondLater(); await act(async () => { fireEvent.click(button) }) }
const fill = (box: HTMLElement, value: string) => { act(() => box.focus()); fireEvent.change(box, { target: { value } }) }
const opener = () => screen.queryByRole('button', { name: 'Correct the age' })
const form = () => screen.getByRole('form', { name: 'Correct the age' })
const box = () => within(form()).getByRole('textbox', { name: /Right age in years/ }) as HTMLInputElement
const guardian = () => within(form()).queryByRole('textbox', { name: /Parent or guardian who agreed/ }) as HTMLInputElement | null
const save = () => within(form()).getByRole('button', { name: /Save age|Saving/ })
const checks = () => screen.getByRole('region', { name: 'Health checks' })

async function openPerson(name = 'Kemi Balogun') {
  renderDept(<Outreach />)
  await press(await screen.findByRole('button', { name: new RegExp(name) }))
  await screen.findByRole('heading', { level: 1, name })
  await waitFor(() => expect(api.outreachScreening).toHaveBeenCalled())
}
async function correctTo(age: string) {
  await press(opener()!)
  fill(box(), age)
  await press(save())
}

describe('Correct the age', () => {
  it('opens in place with the saved age, and nothing in the box but digits typed', async () => {
    await openPerson()
    await press(opener()!)
    expect(form().textContent).toContain('Age saved: 20 years')
    expect(document.activeElement).toBe(box())
    // Not a number box: the wheel and the arrow keys change nothing in it.
    expect([box().type, box().inputMode, box().value]).toEqual(['text', 'numeric', ''])
  })

  it('saves the right age and shows it at once in the heading, the facts and the list, without reading the list again', async () => {
    await openPerson()
    const reads = api.outreachCasesPage.mock.calls.length
    await correctTo('63')
    expect(api.correctOutreachAge).toHaveBeenCalledTimes(1)
    expect(api.correctOutreachAge).toHaveBeenCalledWith('group-1', 'case-1', { ageYears: 63, expectedAgeYears: 20 }, expect.stringMatching(/^[0-9a-f-]{36}$/))
    expect(screen.getByText('Age changed from 20 to 63.').getAttribute('role')).toBe('status')
    expect(screen.getByText('63 years · Female')).toBeTruthy()
    expect(screen.getByText('63 years')).toBeTruthy()
    expect(screen.queryByText(/20 years/)).toBeNull()
    expect(document.activeElement).toBe(opener())
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect((await screen.findByRole('button', { name: /Kemi Balogun/ })).textContent).toContain('63 years')
    expect(screen.getByRole('button', { name: /Bola Adewale/ }).textContent).toContain('41 years')
    expect(api.outreachCasesPage.mock.calls.length).toBe(reads)
  })

  it('shows the right age of someone from an older page of the list, before and after the list is read again', async () => {
    const old = { ...PERSON, id: 'case-old', fullName: 'Sade Ojo' }
    health.cases = [OTHER, old]
    api.outreachCasesPage.mockImplementation(async (_facility: string, { before }: { before?: string }) => (before
      ? { items: health.cases.filter(item => item.id === 'case-old'), nextCursor: null } : { items: [OTHER], nextCursor: 'older' }))
    api.saveOutreachScreening.mockImplementation(async (_f: string, caseId: string, input: object) => ({ screening: { ...input, caseId, version: 1, recordedAt: '2026-12-29T09:30:00.000Z', updatedAt: '2026-12-29T09:30:00.000Z' } }))
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'Show more' }))
    await press(await screen.findByRole('button', { name: /Sade Ojo/ }))
    await correctTo('63')
    expect(screen.getByText('63 years · Female')).toBeTruthy()
    // Health checks saved read the first page again, which does not hold them.
    fireEvent.change(await pulse(), { target: { value: '80' } })
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalled())
    expect(screen.getByText('63 years · Female')).toBeTruthy()
  })

  it('is not undone by a read of the list that left before it', async () => {
    let answer: (page: object) => void = () => {}
    await openPerson()
    api.outreachCasesPage.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    api.saveOutreachScreening.mockImplementation(async (_f: string, caseId: string, input: object) => ({ screening: { ...input, caseId, version: 1, recordedAt: '2026-12-29T09:30:00.000Z', updatedAt: '2026-12-29T09:30:00.000Z' } }))
    fireEvent.change(await pulse(), { target: { value: '80' } })
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    await correctTo('63')
    await act(async () => { answer({ items: [PERSON, OTHER], nextCursor: null }) })
    expect(screen.getByText('63 years · Female')).toBeTruthy()
  })

  it('keeps what is typed in the health checks, and judges it by the new age', async () => {
    // 22 breaths a minute is usual at 1 year, and not at 63.
    health.cases = [{ ...PERSON, ageYears: 1 }, OTHER]
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: ['respiratoryRate'], sensitiveTests: [] } })
    await openPerson()
    await pulse()
    const breaths = () => within(checks()).getByLabelText(/Breathing rate/) as HTMLInputElement
    fireEvent.change(breaths(), { target: { value: '22' } })
    expect(document.body.textContent).not.toContain(FINDING_TEXT.breathing)
    await correctTo('63')
    expect(breaths().value).toBe('22')
    expect(document.body.textContent).toContain(FINDING_TEXT.breathing)
    expect(api.outreachScreening).toHaveBeenCalledTimes(1)
  })

  it('refuses an empty box, an age that is none, and the age already saved, before anything is sent', async () => {
    await openPerson()
    await correctTo('')
    expect(form().textContent).toContain('Complete this field.')
    for (const [typed, words] of [['131', AGE_RANGE], ['6.3', AGE_RANGE], ['-1', AGE_RANGE], ['20', AGE_SAME]] as const) {
      fill(box(), typed)
      await press(save())
      expect(form().textContent).toContain(words)
    }
    expect(api.correctOutreachAge).not.toHaveBeenCalled()
    await press(within(form()).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('form', { name: 'Correct the age' })).toBeNull()
    expect(document.activeElement).toBe(opener())
  })

  it('sends one save for a double tap', async () => {
    await openPerson()
    let answer: (item: object) => void = () => {}
    api.correctOutreachAge.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    await press(opener()!)
    fill(box(), '63')
    const button = save()
    act(() => { fireEvent.click(button); fireEvent.click(button) })
    await press(save())
    expect(api.correctOutreachAge).toHaveBeenCalledTimes(1)
    // Its answer is waited for on this page.
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
    await act(async () => { answer({ ...PERSON, ageYears: 63, rowVersion: 2 }) })
    expect(screen.getByText('63 years · Female')).toBeTruthy()
  })

  it('asks who agreed when an adult becomes under 18, as it is saved', async () => {
    await openPerson()
    await press(opener()!)
    fill(box(), '12')
    act(() => box().blur())
    // Save stays where the finger is going.
    expect(guardian()).toBeNull()
    await press(save())
    expect(form().textContent).toContain(AGE_GUARDIAN)
    expect(document.activeElement).toBe(guardian())
    expect(api.correctOutreachAge).not.toHaveBeenCalled()
    fill(box(), '63')
    expect(guardian()).toBeNull()
    fill(box(), '12')
    fill(guardian()!, '  Kunle   Balogun ')
    await press(save())
    expect(api.correctOutreachAge.mock.calls[0]![2]).toEqual({ ageYears: 12, expectedAgeYears: 20, guardianName: 'Kunle Balogun' })
    expect(screen.getByText('12 years · Female')).toBeTruthy()
  })

  it('asks nobody at a hospital, unless Health ID does', async () => {
    session.roles = ['receptionist']
    api.correctOutreachAge.mockRejectedValueOnce(problem(422, 'OUTREACH_GUARDIAN_REQUIRED'))
    await openPerson()
    await correctTo('12')
    expect(api.correctOutreachAge.mock.calls[0]![2]).toEqual({ ageYears: 12, expectedAgeYears: 20 })
    expect(form().textContent).toContain(AGE_GUARDIAN)
    fill(guardian()!, 'Kunle Balogun')
    await press(save())
    expect(api.correctOutreachAge.mock.calls[1]![2]).toEqual({ ageYears: 12, expectedAgeYears: 20, guardianName: 'Kunle Balogun' })
    expect(screen.getByText('Age changed from 20 to 12.')).toBeTruthy()
  })

  it('says the age someone else saved meanwhile, shows it, and saves over it only when pressed again', async () => {
    await openPerson()
    health.cases = health.cases.map(item => (item.id === 'case-1' ? { ...item, ageYears: 36, rowVersion: 2 } : item))
    await correctTo('63')
    expect(within(form()).getByRole('alert').textContent).toContain('Someone else changed this age. It is now 36 years.')
    expect(form().textContent).toContain('Age saved: 36 years')
    expect(screen.getByText('36 years · Female')).toBeTruthy()
    expect(box().value).toBe('63')
    await press(save())
    const [first, second] = api.correctOutreachAge.mock.calls
    expect(second![2]).toEqual({ ageYears: 63, expectedAgeYears: 36 })
    expect(second![3]).not.toBe(first![3])
    expect(screen.getByText('Age changed from 36 to 63.')).toBeTruthy()
  })

  it.each([
    [409, 'OUTREACH_CAMPAIGN_ENDED', AGE_CAMPAIGN_ENDED],
    [409, 'OUTREACH_AGE_HEALTH_ID_EXISTS', AGE_HEALTH_ID_EXISTS],
    [409, 'OUTREACH_REGISTRATION_REDACTED', AGE_REDACTED],
    [404, 'OUTREACH_REGISTRATION_NOT_FOUND', AGE_NOT_FOUND],
    [403, 'PERMISSION_DENIED', AGE_NOT_ALLOWED],
    // Somebody else signed in on this phone in that moment: nothing about what this person may do.
    [403, 'CSRF_VALIDATION_FAILED', AGE_FAILED],
    [503, 'SERVICE_UNAVAILABLE', AGE_UNAVAILABLE],
  ])('says a refusal in plain words and keeps what was typed (%i %s)', async (status, code, words) => {
    api.correctOutreachAge.mockRejectedValue(problem(status, code))
    await openPerson()
    await correctTo('63')
    expect(within(form()).getByRole('alert').textContent).toBe(words)
    expect(box().value).toBe('63')
    expect(screen.getByText('20 years · Female')).toBeTruthy()
    expect(opener()).toBeNull()
  })

  it('says it needs signal, keeps what was typed, and sends the same request again', async () => {
    api.correctOutreachAge.mockRejectedValueOnce(NO_SIGNAL)
    await openPerson()
    await correctTo('63')
    expect(within(form()).getByRole('alert').textContent).toBe(AGE_NEEDS_SIGNAL)
    expect(box().value).toBe('63')
    await press(save())
    const [first, second] = api.correctOutreachAge.mock.calls
    expect(second!.slice(2)).toEqual(first!.slice(2))
    expect(screen.getByText('Age changed from 20 to 63.')).toBeTruthy()
  })

  it('sends nothing while the page already knows there is no signal', async () => {
    await openPerson()
    session.noSignal = true
    await correctTo('63')
    expect(within(form()).getByRole('alert').textContent).toBe(AGE_NEEDS_SIGNAL)
    expect(api.correctOutreachAge).not.toHaveBeenCalled()
  })

  it.each(['NOT_FOUND', 'API_ROUTE_NOT_FOUND'])('goes for everyone once Outreach answers that it does not serve it (%s)', async code => {
    api.correctOutreachAge.mockRejectedValue(problem(404, code))
    await openPerson()
    await correctTo('63')
    expect(screen.getByText(AGE_NOT_SERVED)).toBeTruthy()
    expect(screen.queryByRole('form', { name: 'Correct the age' })).toBeNull()
    expect(opener()).toBeNull()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    await press(await screen.findByRole('button', { name: /Bola Adewale/ }))
    await screen.findByRole('heading', { level: 1, name: 'Bola Adewale' })
    expect(opener()).toBeNull()
  })

  it('is not offered to a volunteer who may only read', async () => {
    session.permissions = ['outreach.campaign.read', 'outreach.registration.read']
    await openPerson()
    expect(opener()).toBeNull()
  })

  it('is the organiser’s once the campaign is closed', async () => {
    api.outreachCampaigns.mockResolvedValue([{ ...CAMPAIGN, status: 'closed' }])
    await openPerson()
    expect(opener()).toBeNull()
    expect(screen.getByText(AGE_CAMPAIGN_OVER)).toBeTruthy()
  })

  it('stays with the organiser after the campaign is closed', async () => {
    Object.assign(session, { permissions: [...VOLUNTEER, 'outreach.campaign.write'], roles: ['outreach_organiser'] })
    api.outreachCampaigns.mockResolvedValue([{ ...CAMPAIGN, status: 'closed' }])
    await openPerson()
    await correctTo('63')
    expect(screen.getByText('Age changed from 20 to 63.')).toBeTruthy()
  })

  it('asks before a right age typed and not saved is left', async () => {
    await openPerson()
    await press(opener()!)
    fill(box(), '63')
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(confirm).toHaveBeenCalledWith(LEAVE_AGE)
    expect(box().value).toBe('63')
    await press(screen.getAllByRole('button', { name: 'Next person' })[0]!)
    expect(screen.getByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
    expect(await screen.findByText(AGE_NOT_SAVED.title)).toBeTruthy()
    // Pressed again: asked, as on the way back, and it stays on a no.
    confirm.mockClear()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)) })
    await press(screen.getAllByRole('button', { name: 'Next person' })[0]!)
    expect(confirm).toHaveBeenCalledWith(LEAVE_AGE)
    expect(box().value).toBe('63')
    confirm.mockReturnValue(true)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)) })
    await press(screen.getAllByRole('button', { name: 'Next person' })[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: /New registration/ })).toBeTruthy()
  })

  it('reads the age again when Cancel is pressed after an answer that never came', async () => {
    await openPerson()
    api.correctOutreachAge.mockImplementationOnce(async () => {
      health.cases = health.cases.map(item => (item.id === 'case-1' ? { ...item, ageYears: 63, rowVersion: 2 } : item))
      throw NO_SIGNAL
    })
    await correctTo('63')
    expect(screen.getByText('20 years · Female')).toBeTruthy()
    await press(within(form()).getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('63 years · Female')).toBeTruthy()
  })
})

/** The pulse box, its group opened. */
async function pulse() {
  const region = await screen.findByRole('region', { name: 'Health checks' })
  if (!within(region).queryByLabelText(/Pulse/)) {
    const row = (await within(region).findAllByRole('button')).find(button => button.hasAttribute('aria-expanded') && /pulse|blood pressure/i.test(button.textContent ?? ''))!
    await press(row)
  }
  return within(region).getByLabelText(/Pulse/) as HTMLInputElement
}

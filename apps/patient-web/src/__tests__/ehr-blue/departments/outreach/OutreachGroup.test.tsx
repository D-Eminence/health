import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, renderDept } from '../harness'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore, type HealthChecksStore, type PendingHealthChecks } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { CHECKS_ORPHANED, formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import { CHECKS_MOVE_LATER, CHECKS_REGISTRATION_REFUSED, checksMovedText } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { CHECKS_NOT_SENT_REFUSED, openFromListText } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { clearedFor, noteCleared } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { queueSyncText } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { clearedText } from '../../../../ehr-blue/departments/outreach/clearedText'
import { changeSensitive, memorySensitiveStore, sensitiveChanged, setOutreachSensitiveStore } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import type { OutreachSensitiveTestInput } from '../../../../staff/api'

/*
 * An outreach group's own Outreach (open sign-up on outreach., owner decisions of 11 November 2026): no Health ID check
 * before its campaigns go live (decision Q38), "This outreach group is paused" once paused, "Create your first
 * campaign", "Your team", the person's agreement before they are registered (told the group is an unverified
 * organiser), notes kept short, a campaign required, the duplicate hint, no Health ID linking, and the offline queue.
 * Fictional data only.
 */

// Each group (and each sensitive test) is a closed row (CheckRow.tsx): its fields are on the page, but not shown until it is opened.
configure({ defaultHidden: true })
const GROUP_ID = '0e7c0000-0000-4000-8000-000000000001'
const session = vi.hoisted(() => ({ roles: ['outreach_organiser'] as string[], group: '0e7c0000-0000-4000-8000-000000000001' }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(['outreach.campaign.read', 'outreach.campaign.write', 'outreach.registration.read',
      'outreach.registration.write'], { id: session.group, name: 'Ajegunle Health Volunteers', roles: session.roles })),
  }
})

const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), outreachScreening: vi.fn(), createOutreachCase: vi.fn(),
  linkExistingOutreachCase: vi.fn(), outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(),
  outreachInvitations: vi.fn(), createOutreachInvitation: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const MEMBERSHIP = 'membership-demo-1'
const CAMPAIGN = { id: 'campaign-1', name: 'Ajegunle health week', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', rowVersion: 2 }
const pending = (id: string, fullName: string) => ({ id, campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName, ageYears: 30, sex: 'female',
  temporaryPatientId: `tmp_${id}`, createdAt: '2026-11-11T09:00:00.000Z', rowVersion: 1 })

beforeEach(() => {
  // What one person registered leaves the next (nextPerson.ts) never reaches another test.
  forgetOutreachTab()
  // Each test is a fresh tab: nothing typed in an earlier test's New registration is kept for it (tabMemory.ts).
  sessionStorage.clear()
  // What Outreach serves is remembered for the session (outreachServed.ts): each test starts knowing nothing.
  forgetOutreachServed()
  // The list's first read (hid-system#247) is today's request; an Outreach before paging answers it with no cursor.
  api.outreachCasesPage.mockImplementation(async (facilityId: string) => ({ items: await api.outreachCases(facilityId), nextCursor: null }))
  vi.clearAllMocks()
  // Today's Outreach serves no health checks (0118): the section is not shown.
  api.outreachScreening.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'API_ROUTE_NOT_FOUND' }))
  session.roles = ['outreach_organiser']
  session.group = GROUP_ID
  setOutreachQueueStore(memoryQueueStore())
  api.outreachCampaigns.mockResolvedValue([CAMPAIGN])
  api.outreachCases.mockResolvedValue([])
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockResolvedValue([{ id: 'm-1', campaignId: 'campaign-1', membershipId: MEMBERSHIP, role: 'admin', createdAt: '2026-11-01T00:00:00.000Z' }])
  api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'admin', people: [] })
  // As identity-api answers: who has joined, then the invitations still waiting.
  api.outreachInvitations.mockResolvedValue({
    members: [{ membershipId: 'b2000000-0000-4000-8000-000000000001', name: 'Bisi Adeyemi', email: 'bisi@example.test', roleCode: 'outreach_volunteer',
      status: 'active', joinedAt: '2026-11-10T09:00:00.000Z' }],
    invitations: [{ invitationId: 'b1000000-0000-4000-8000-000000000002', name: 'Tayo Ojo', email: 'tayo@example.test', status: 'pending',
      expiresAt: '2026-11-18T09:00:00.000Z', createdAt: '2026-11-11T09:00:00.000Z', acceptedAt: null }],
  })
})
afterEach(() => {
  setOutreachQueueStore(null)
  vi.useRealTimers()
  clockBack()
  Reflect.deleteProperty(navigator, 'onLine')
})

async function press(button: HTMLElement) {
  await act(async () => { fireEvent.click(button) })
}
const textbox = (name: RegExp | string) => screen.getByRole('textbox', { name }) as HTMLInputElement

async function openNewRegistration() {
  renderDept(<Outreach />)
  await press(await screen.findByRole('button', { name: 'New registration' }))
  await screen.findByRole('heading', { level: 1, name: 'New registration' })
  // The campaign is listed once the membership read says this member is in it.
  await waitFor(() => expect(screen.getByRole('option', { name: 'Ajegunle health week' })).toBeTruthy())
}

function fillPerson(age = '30') {
  fireEvent.change(textbox(/Full name/), { target: { value: 'Kemi Balogun' } })
  const ageBox = screen.getByRole('spinbutton', { name: /Age in years/ })
  fireEvent.change(ageBox, { target: { value: age } })
  fireEvent.blur(ageBox)
}

describe('an outreach group’s Outreach', () => {
  it('says nothing of a Health ID check for a new (unverified) group, and asks Health ID nothing it does not need', async () => {
    renderDept(<Outreach />)
    await screen.findByRole('list', { name: 'Campaigns' })
    expect(api.outreachCampaignGovernance).toHaveBeenCalledWith(GROUP_ID)
    expect(document.body.textContent).not.toMatch(/Health ID check|checks every new outreach group|no campaign can be opened/)
    expect(screen.queryByText('This outreach group is paused')).toBeNull()
  })

  it('says a paused group is paused', async () => {
    api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'suspended' })
    const view = renderDept(<Outreach />)
    expect(await screen.findByText('This outreach group is paused')).toBeTruthy()
    view.unmount()
  })

  it('offers “Create your first campaign” when the group has none', async () => {
    api.outreachCampaigns.mockResolvedValue([])
    renderDept(<Outreach />)
    expect((await screen.findAllByText('Create your first campaign')).length).toBeGreaterThan(0)
    expect(document.body.textContent).toContain('A campaign is one outreach event or drive')
    await press(screen.getByRole('button', { name: 'Create your first campaign' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'New campaign' })).toBeTruthy()
  })

  it('shows no limits and no prices anywhere', async () => {
    renderDept(<Outreach />)
    await screen.findByRole('list', { name: 'Campaigns' })
    expect(document.body.textContent).not.toMatch(/\d+ of \d+|limit|₦|price|subscription/i)
  })
})

describe('Your team', () => {
  it('lists the organiser’s invitations and invites a helper, the same key for the same helper sent again', async () => {
    api.createOutreachInvitation.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
      .mockResolvedValueOnce({ invitationId: 'b1000000-0000-4000-8000-000000000009', expiresAt: null, deliveryOutcome: 'accepted', replayed: false })
    renderDept(<Outreach />)
    const team = await screen.findByRole('region', { name: 'Your team' })
    expect(await within(team).findByText('Bisi Adeyemi')).toBeTruthy()
    expect(within(within(team).getByRole('list', { name: 'Team members' })).getByText('Joined')).toBeTruthy()
    expect(within(within(team).getByRole('list', { name: 'Team invitations' })).getByText('Tayo Ojo')).toBeTruthy()
    expect(within(team).getByText('Waiting to accept')).toBeTruthy()
    // Health ID puts who joins in the group's campaigns: the organiser is not told to add them.
    expect(within(team).getByText('Helpers who have joined can register people in all open campaigns of the group.')).toBeTruthy()
    expect(team.textContent).not.toMatch(/must be added|Add everyone/)
    // Said before anyone is invited: what joining lets them read.
    expect(team.textContent).toContain('They will see everyone registered in your group’s open campaigns, including test results.')
    fireEvent.change(within(team).getByRole('textbox', { name: /Their name/ }), { target: { value: 'Chinedu Eze' } })
    fireEvent.change(within(team).getByRole('textbox', { name: /Their email/ }), { target: { value: 'chinedu@example.test' } })
    await press(within(team).getByRole('button', { name: 'Send invitation' }))
    expect(await within(team).findByRole('alert')).toBeTruthy()
    await press(within(team).getByRole('button', { name: 'Send invitation' }))
    expect(await within(team).findByText('Invitation sent to Chinedu Eze. They join when they open the link in the email.')).toBeTruthy()
    const [first, second] = api.createOutreachInvitation.mock.calls
    expect(first![1]).toEqual({ name: 'Chinedu Eze', email: 'chinedu@example.test' })
    expect(second![2]).toBe(first![2])
  })

  it('says plainly when the person already has an invitation waiting (409, not replayed)', async () => {
    api.createOutreachInvitation.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_INVITATION_ALREADY_SENT' }))
    renderDept(<Outreach />)
    const team = await screen.findByRole('region', { name: 'Your team' })
    await within(team).findByText('Bisi Adeyemi')
    fireEvent.change(within(team).getByRole('textbox', { name: /Their name/ }), { target: { value: 'Tayo Ojo' } })
    fireEvent.change(within(team).getByRole('textbox', { name: /Their email/ }), { target: { value: 'tayo@example.test' } })
    await press(within(team).getByRole('button', { name: 'Send invitation' }))
    expect((await within(team).findByRole('alert')).textContent).toBe('This person already has an invitation waiting.')
    await waitFor(() => expect(api.outreachInvitations).toHaveBeenCalledTimes(2))
  })

  it('says an invitation refused on sending (400 OUTREACH_INVITATION_INVALID) in the send step’s words, not the link’s', async () => {
    // QA inventory, class A: the same code means a link that is not right when a helper accepts; here nothing was sent.
    api.createOutreachInvitation.mockRejectedValue(new HidApiError(400, 'x', { code: 'OUTREACH_INVITATION_INVALID' }))
    renderDept(<Outreach />)
    const team = await screen.findByRole('region', { name: 'Your team' })
    await within(team).findByText('Bisi Adeyemi')
    fireEvent.change(within(team).getByRole('textbox', { name: /Their name/ }), { target: { value: 'Tayo Ojo' } })
    fireEvent.change(within(team).getByRole('textbox', { name: /Their email/ }), { target: { value: 'tayo@example.test' } })
    await press(within(team).getByRole('button', { name: 'Send invitation' }))
    expect((await within(team).findByRole('alert')).textContent)
      .toBe('This invitation can’t be sent to that address. Check their name and email, or invite a different email.')
    expect(within(team).queryByText(/invitation link is not right/)).toBeNull()
  })

  it('says nothing about campaigns until a helper has joined', async () => {
    api.outreachInvitations.mockResolvedValue({ members: [], invitations: [] })
    renderDept(<Outreach />)
    const team = await screen.findByRole('region', { name: 'Your team' })
    await within(team).findByText('No one invited yet.')
    expect(within(team).queryByText(/Helpers who have joined can register people/)).toBeNull()
  })

  it('checks the helper’s name and email before sending anything', async () => {
    renderDept(<Outreach />)
    const team = await screen.findByRole('region', { name: 'Your team' })
    await press(within(team).getByRole('button', { name: 'Send invitation' }))
    expect(within(team).getByText(/Enter their name/)).toBeTruthy()
    expect(within(team).getByText(/Enter their email address/)).toBeTruthy()
    expect(api.createOutreachInvitation).not.toHaveBeenCalled()
  })

  it('is one of three sections chosen at the top on a phone (phone round 2, M14): Team comes back to Registrations on Back', async () => {
    window.history.replaceState(null, '')
    renderDept(<Outreach />)
    const sections = await screen.findByRole('navigation', { name: 'Outreach sections' })
    const [registrations, campaigns, team] = within(sections).getAllByRole('button')
    expect([registrations, campaigns, team].map(button => button!.textContent)).toEqual(['Registrations', 'Campaigns', 'Team'])
    const teamSection = (await screen.findByRole('region', { name: 'Your team' })).parentElement!
    expect(teamSection.className).toContain('@max-xl:hidden')
    await press(campaigns!)
    await press(team!)
    expect(team!.getAttribute('aria-pressed')).toBe('true')
    expect(teamSection.className).not.toContain('@max-xl:hidden')
    expect(screen.getByRole('heading', { name: 'Campaigns' }).closest('section')!.className).toContain('@max-xl:hidden')
    // Campaigns then Team is one step from Registrations: one Back comes back to it.
    await act(async () => {
      const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }) })
      window.history.back()
      await popped
    })
    await waitFor(() => expect(registrations!.getAttribute('aria-pressed')).toBe('true'))
    expect(teamSection.className).toContain('@max-xl:hidden')
  })

  it('is the organiser’s only: a helper sees no team and asks for none', async () => {
    session.roles = ['outreach_volunteer']
    renderDept(<Outreach />)
    await screen.findByRole('list', { name: 'Campaigns' })
    expect(screen.queryByRole('region', { name: 'Your team' })).toBeNull()
    expect(api.outreachInvitations).not.toHaveBeenCalled()
  })
})

describe('Export at an outreach group', () => {
  it('is the organiser\'s: the organiser sees Export', async () => {
    renderDept(<Outreach />)
    await screen.findByRole('list', { name: 'Campaigns' })
    expect(screen.queryByRole('button', { name: 'Export' })).toBeTruthy()
  })

  it('a helper never sees Export: the file holds personal details', async () => {
    session.roles = ['outreach_volunteer']
    renderDept(<Outreach />)
    await screen.findByRole('list', { name: 'Campaigns' })
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
  })
})

describe('registering someone at an outreach group', () => {
  it('asks for their agreement first, with the notice in plain English, and sends it with the registration', async () => {
    api.createOutreachCase.mockResolvedValue({ ...pending('case-1', 'Kemi Balogun'), possibleDuplicate: false })
    await openNewRegistration()
    const notice = screen.getByRole('note', { name: 'Registration notice' })
    expect(notice.textContent).toBe('Ajegunle Health Volunteers will write down your details and today\'s health check results, to care for you and follow up and assign a Health ID for you. Hospitals can see them through your Health ID. Today\'s checks can include tests such as HIV, hepatitis, syphilis, pregnancy and genotype, and their results are written down too.')
    expect(document.body.textContent).not.toContain('Unverified organiser')
    // Read aloud and English are chosen already (Q76): the volunteer only taps Save.
    expect((screen.getByRole('radio', { name: /I read it to them and they said yes/ }) as HTMLInputElement).checked).toBe(true)
    fillPerson()

    fireEvent.change(screen.getByRole('combobox', { name: /Language the notice was given in/ }), { target: { value: 'yo' } })
    expect(screen.getByText('You read the notice aloud in this language.')).toBeTruthy()
    await press(screen.getByRole('radio', { name: /I read it to them and they said yes/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    const [facility, input, command] = api.createOutreachCase.mock.calls[0]!
    expect(facility).toBe(GROUP_ID)
    expect(input).toMatchObject({ campaignId: 'campaign-1', fullName: 'Kemi Balogun', ageYears: 30,
      consent: { textVersion: 'outreach-notice-2026-12-30', language: 'yo', method: 'verbal_read_aloud' } })
    expect(input.consent.guardianName).toBeUndefined()
    expect(command.localCommandId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('typing an adult\'s age keeps how they agreed: "35" passes through "3" without switching to a guardian (item 0)', async () => {
    api.createOutreachCase.mockResolvedValue({ ...pending('case-35', 'Kemi Balogun'), possibleDuplicate: false })
    await openNewRegistration()
    fireEvent.change(textbox(/Full name/), { target: { value: 'Kemi Balogun' } })
    const ageBox = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(ageBox, { target: { value: '3' } })
    fireEvent.change(ageBox, { target: { value: '35' } })
    fireEvent.blur(ageBox)
    expect((screen.getByRole('radio', { name: /I read it to them and they said yes/ }) as HTMLInputElement).checked).toBe(true)
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    expect(api.createOutreachCase.mock.calls[0]![1].consent).toEqual({ textVersion: 'outreach-notice-2026-12-30', language: 'en', method: 'verbal_read_aloud' })
  })

  it('an age corrected from 17 to 18 brings back the way they agreed that the volunteer chose', async () => {
    await openNewRegistration()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    const ageBox = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(ageBox, { target: { value: '17' } })
    fireEvent.blur(ageBox)
    expect((screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }) as HTMLInputElement).checked).toBe(true)
    fireEvent.change(ageBox, { target: { value: '18' } })
    fireEvent.blur(ageBox)
    expect((screen.getByRole('radio', { name: /They read it themselves and agreed/ }) as HTMLInputElement).checked).toBe(true)
  })

  it('a guardian the volunteer chose for an adult stays chosen when the age is typed', async () => {
    api.createOutreachCase.mockResolvedValue({ ...pending('case-80', 'Ada Elder'), possibleDuplicate: false })
    await openNewRegistration()
    await press(screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }))
    fireEvent.change(textbox(/Parent or guardian’s name/), { target: { value: 'Ngozi Elder' } })
    fireEvent.change(textbox(/Full name/), { target: { value: 'Ada Elder' } })
    const ageBox = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(ageBox, { target: { value: '80' } })
    fireEvent.blur(ageBox)
    expect((screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }) as HTMLInputElement).checked).toBe(true)
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    expect(api.createOutreachCase.mock.calls[0]![1].consent).toEqual({ textVersion: 'outreach-notice-2026-12-30', language: 'en',
      method: 'guardian', guardianName: 'Ngozi Elder' })
  })

  it('never saves a guardian’s name beside “they agreed” for the person themselves', async () => {
    await openNewRegistration()
    const ageBox = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(textbox(/Full name/), { target: { value: 'Ada Obi' } })
    fireEvent.change(ageBox, { target: { value: '15' } })
    fireEvent.blur(ageBox)
    fireEvent.change(textbox(/Parent or guardian’s name/), { target: { value: 'Ngozi Obi' } })
    // The age was wrong: 35. How they agreed goes back to read aloud, and the guardian's name no longer fits.
    fireEvent.change(ageBox, { target: { value: '35' } })
    fireEvent.blur(ageBox)
    expect((screen.getByRole('radio', { name: /I read it to them and they said yes/ }) as HTMLInputElement).checked).toBe(true)
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(screen.getByText('You entered a parent or guardian’s name. “How they agreed” must then be “Their parent or guardian agreed for them”. If not, clear the name.')).toBeTruthy()
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it('saved without leaving the age box (Enter), an age under 18 asks only for the guardian’s name', async () => {
    await openNewRegistration()
    fireEvent.change(textbox(/Full name/), { target: { value: 'Ada Child' } })
    const ageBox = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(ageBox, { target: { value: '15' } })
    fireEvent.submit(ageBox.closest('form')!)
    expect(await screen.findByText('This person is under 18. Enter the name of the parent or guardian who agreed.')).toBeTruthy()
    expect(screen.queryByText(/must be “Their parent or guardian agreed for them”/)).toBeNull()
    expect(document.querySelector('form')!.textContent).not.toMatch(/choose “/i)
    expect((screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }) as HTMLInputElement).checked).toBe(true)
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it('saved without leaving the age box, an age corrected from 15 to 35 saves as read aloud', async () => {
    api.createOutreachCase.mockResolvedValue({ ...pending('case-35b', 'Kemi Balogun'), possibleDuplicate: false })
    await openNewRegistration()
    fireEvent.change(textbox(/Full name/), { target: { value: 'Kemi Balogun' } })
    const ageBox = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(ageBox, { target: { value: '15' } })
    fireEvent.blur(ageBox)
    fireEvent.change(ageBox, { target: { value: '35' } })
    fireEvent.submit(ageBox.closest('form')!)
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    expect(api.createOutreachCase.mock.calls[0]![1].consent).toEqual({ textVersion: 'outreach-notice-2026-12-30', language: 'en', method: 'verbal_read_aloud' })
  })

  it('needs a parent or guardian’s name for anyone under 18', async () => {
    api.createOutreachCase.mockResolvedValue(pending('case-2', 'Ada Child'))
    await openNewRegistration()
    fillPerson('9')
    await press(screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(screen.getByText('This person is under 18. Enter the name of the parent or guardian who agreed.')).toBeTruthy()
    expect(api.createOutreachCase).not.toHaveBeenCalled()
    fireEvent.change(textbox(/Parent or guardian’s name/), { target: { value: 'Ngozi Obi' } })
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    expect(api.createOutreachCase.mock.calls[0]![1].consent).toEqual({ textVersion: 'outreach-notice-2026-12-30', language: 'en',
      method: 'guardian', guardianName: 'Ngozi Obi' })
  })

  it('under 18, offers only “Their parent or guardian agreed for them”, so the record says who agreed', async () => {
    api.createOutreachCase.mockResolvedValue(pending('case-4', 'Ada Child'))
    await openNewRegistration()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    fillPerson('12')
    const self = screen.getByRole('radio', { name: /They read it themselves and agreed/ }) as HTMLInputElement
    const readAloud = screen.getByRole('radio', { name: /I read it to them and they said yes/ }) as HTMLInputElement
    const guardian = screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }) as HTMLInputElement
    expect(self.disabled).toBe(true)
    expect(readAloud.disabled).toBe(true)
    expect(guardian.checked).toBe(true)
    expect(screen.getAllByText('Not for anyone under 18.')).toHaveLength(2)
    fireEvent.change(textbox(/Parent or guardian’s name/), { target: { value: 'Ngozi Obi' } })
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    expect(api.createOutreachCase.mock.calls[0]![1].consent).toMatchObject({ method: 'guardian', guardianName: 'Ngozi Obi' })
  })

  it('typing an adult’s age key by key keeps the way they agreed (“3” on the way to “35” is not an under-18)', async () => {
    api.createOutreachCase.mockResolvedValue(pending('case-5', 'Kemi Balogun'))
    await openNewRegistration()
    await press(screen.getByRole('radio', { name: /I read it to them and they said yes/ }))
    fireEvent.change(textbox(/Full name/), { target: { value: 'Kemi Balogun' } })
    const age = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(age, { target: { value: '3' } })
    fireEvent.change(age, { target: { value: '35' } })
    fireEvent.blur(age)
    const readAloud = screen.getByRole('radio', { name: /I read it to them and they said yes/ }) as HTMLInputElement
    const guardian = screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }) as HTMLInputElement
    expect(readAloud.checked).toBe(true)
    expect(readAloud.disabled).toBe(false)
    expect(guardian.checked).toBe(false)
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
    expect(api.createOutreachCase.mock.calls[0]![1].consent).toEqual({ textVersion: 'outreach-notice-2026-12-30', language: 'en',
      method: 'verbal_read_aloud' })
  })

  it('an age changed from 17 to 18 gives back the way they agreed that the volunteer chose (decided as the age box is left)', async () => {
    await openNewRegistration()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    const age = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(age, { target: { value: '1' } })
    fireEvent.change(age, { target: { value: '17' } })
    fireEvent.blur(age)
    const self = () => screen.getByRole('radio', { name: /They read it themselves and agreed/ }) as HTMLInputElement
    const guardian = () => screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }) as HTMLInputElement
    expect(guardian().checked).toBe(true)
    expect(self().disabled).toBe(true)
    fireEvent.change(age, { target: { value: '1' } })
    fireEvent.change(age, { target: { value: '18' } })
    fireEvent.blur(age)
    expect(self().checked).toBe(true)
    expect(guardian().checked).toBe(false)
    expect(self().disabled).toBe(false)
  })

  it('an adult’s age typed before any choice keeps the default, read aloud (Q76)', async () => {
    await openNewRegistration()
    const age = screen.getByRole('spinbutton', { name: /Age in years/ })
    fireEvent.change(age, { target: { value: '4' } })
    fireEvent.change(age, { target: { value: '42' } })
    fireEvent.blur(age)
    expect((screen.getByRole('radio', { name: /I read it to them and they said yes/ }) as HTMLInputElement).checked).toBe(true)
    for (const name of [/They read it themselves and agreed/, /Their parent or guardian agreed for them/]) {
      expect((screen.getByRole('radio', { name }) as HTMLInputElement).checked).toBe(false)
    }
  })

  it('keeps a parent or guardian’s name to 120 characters, as Outreach does', async () => {
    await openNewRegistration()
    const guardian = textbox(/Parent or guardian’s name/)
    expect(guardian.maxLength).toBe(120)
    fillPerson()
    await press(screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }))
    fireEvent.change(guardian, { target: { value: 'N'.repeat(121) } })
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(screen.getByText('Keep the name to 120 characters.')).toBeTruthy()
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it('keeps notes to 280 characters while Outreach does not serve health checks yet', async () => {
    await openNewRegistration()
    const notes = screen.getByRole('textbox', { name: /Notes for the team/ }) as HTMLTextAreaElement
    expect(notes.maxLength).toBe(280)
    expect(screen.queryByRole('textbox', { name: /Area, town or LGA/ })).toBeNull()
    expect(document.body.textContent).not.toContain('Health check results go')
  })

  it('keeps notes to 1000 characters, with health check results kept out of them', async () => {
    api.outreachCases.mockResolvedValue([{ ...pending('case-0', 'Ada Obi'), hasScreening: false }])
    await openNewRegistration()
    expect(document.body.textContent).toContain('Health check results go in Health checks once the registration is sent, not here. Don’t write test results like HIV, hepatitis or genotype here.')
    const notes = screen.getByRole('textbox', { name: /Notes for the team/ }) as HTMLTextAreaElement
    expect(notes.maxLength).toBe(1000)
    fireEvent.change(notes, { target: { value: 'x'.repeat(1001) } })
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(screen.getByText('Keep notes to 1000 characters. Record health check results in Health checks, not in the notes. Don’t write test results like HIV, hepatitis or genotype here.')).toBeTruthy()
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it('says when the person may already be registered in this campaign, and never offers a Health ID link', async () => {
    api.createOutreachCase.mockResolvedValue({ ...pending('case-3', 'Kemi Balogun'), possibleDuplicate: true })
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(await screen.findByText('This may be someone already registered')).toBeTruthy()
    expect(screen.getByText('Their Health ID comes later')).toBeTruthy()
    expect(document.body.textContent).toContain('The person links their own Health ID to this registration later')
    expect(screen.queryByRole('button', { name: 'Link existing patient' })).toBeNull()
    expect(api.linkExistingOutreachCase).not.toHaveBeenCalled()
  })

  it('says Outreach’s refusal in plain words', async () => {
    api.createOutreachCase.mockRejectedValue(new HidApiError(422, 'x', { code: 'OUTREACH_CONSENT_GUARDIAN_REQUIRED' }))
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(await screen.findByText('This person is under 18. Enter the name of the parent or guardian who agreed.')).toBeTruthy()
  })

  it('refuses a phone number Outreach would refuse before anything is sent or kept on this device, and sends one it takes as typed', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    await openNewRegistration()
    expect(screen.getByText('A mobile number: 11 digits starting with 0, or starting with +234.')).toBeTruthy()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    const phone = screen.getByRole('textbox', { name: /Phone number/ })
    for (const refused of ['8031234567', '0803123456', '08031234567 / 08039876543']) {
      fireEvent.change(phone, { target: { value: refused } })
      await press(screen.getByRole('button', { name: 'Save registration' }))
      expect(document.getElementById(phone.getAttribute('aria-describedby') ?? '')?.textContent)
        .toBe('Enter a mobile number with 11 digits starting with 0, or starting with +234.')
    }
    expect(api.createOutreachCase).not.toHaveBeenCalled()
    expect(await store.list()).toEqual([])

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockResolvedValue(pending('case-6', 'Kemi Balogun'))
    fireEvent.change(phone, { target: { value: ' +234 0803 123 4567 ' } })
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    expect(api.createOutreachCase.mock.calls[0]![1].phone).toBe('+234 0803 123 4567')
  })

  it('never offers to save without the campaign when the campaign refuses: a group\'s registration needs its campaign', async () => {
    api.createOutreachCase.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_CLOSED' }))
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0))
    expect(screen.queryByRole('button', { name: 'Save without the campaign' })).toBeNull()
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
  })
})

describe('the offline queue', () => {
  it('shows the list of what waits to be sent before the card to get a Health ID now (phone round 2, m1)', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    const card = document.getElementById('outreach-queued-health-id-heading')!
    expect(card).not.toBeNull()
    expect(queue.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps a registration that could not be sent, with its command, and sends the same command when asked', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(within(queue).getByText('Kemi Balogun')).toBeTruthy()
    expect(within(queue).getByText('Waiting to send')).toBeTruthy()
    expect(document.body.textContent).toContain('No connection: Kemi Balogun’s registration is saved on this device.')
    const sent = api.createOutreachCase.mock.calls[0]!

    api.createOutreachCase.mockResolvedValueOnce(pending('case-4', 'Kemi Balogun'))
    await press(within(queue).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull())
    const resent = api.createOutreachCase.mock.calls[1]!
    expect(resent[2]).toEqual(sent[2])
    expect(resent[1]).toEqual(sent[1])
  })

  it('shows a registration Health ID refused once sent, with what it said, until it is removed', async () => {
    const store = memoryQueueStore()
    await store.put({ localCommandId: 'c0000000-0000-4000-8000-000000000001', temporaryPatientId: 'tmp_c0000000-0000-4000-8000-000000000001',
      accountId: 'staff-demo-1', facilityId: GROUP_ID, savedAt: new Date().toISOString(), state: 'waiting',
      input: { campaignId: 'campaign-1', fullName: 'Ibrahim Musa', sex: 'male', ageYears: 61 } })
    setOutreachQueueStore(store)
    api.createOutreachCase.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_NOT_ACCEPTING_REGISTRATIONS' }))
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(await within(queue).findByText('Not accepted')).toBeTruthy()
    expect(within(queue).getByRole('alert').textContent).toBeTruthy()
    await press(within(queue).getByRole('button', { name: 'Remove from this device' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull())
    expect(await store.list()).toEqual([])
  })

  it('keeps a registration waiting while the outreach group is paused (423), and says so', async () => {
    const store = memoryQueueStore()
    await store.put({ localCommandId: 'c0000000-0000-4000-8000-000000000001', temporaryPatientId: 'tmp_c0000000-0000-4000-8000-000000000001',
      accountId: 'staff-demo-1', facilityId: GROUP_ID, savedAt: new Date().toISOString(), state: 'waiting',
      input: { campaignId: 'campaign-1', fullName: 'Ibrahim Musa', sex: 'male', ageYears: 61 } })
    setOutreachQueueStore(store)
    api.createOutreachCase.mockRejectedValue(new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }))
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(await within(queue).findByText('Waiting to send')).toBeTruthy()
    await press(within(queue).getByRole('button', { name: 'Send now' }))
    expect(await screen.findByText(/1 registration couldn’t be sent yet because Outreach is paused right now\. It stays on this device and will be tried again\./)).toBeTruthy()
    expect((await store.list()).map(entry => entry.state)).toEqual(['waiting'])
  })

  it('says what was cleared from this device past its 14 days, until it is read', async () => {
    noteCleared('staff-demo-1', 'sensitive')
    renderDept(<Outreach />)
    expect(await screen.findByText(clearedText({ registrations: 0, checks: 0, sensitive: 1 }))).toBeTruthy()
    await press(screen.getByRole('button', { name: 'OK, I’ve read this' }))
    expect(screen.queryByText('Removed from this device')).toBeNull()
    expect(clearedFor('staff-demo-1')).toBeNull()
  })

  it('keeps a registration waiting when the session has ended (401), and sends it once signed in again', async () => {
    const store = memoryQueueStore()
    const entry = { localCommandId: 'c0000000-0000-4000-8000-000000000003', temporaryPatientId: 'tmp_c3', accountId: 'staff-demo-1',
      facilityId: GROUP_ID, savedAt: new Date().toISOString(), state: 'waiting' as const,
      input: { campaignId: 'campaign-1', fullName: 'Amaka Nwosu', sex: 'female', ageYears: 27 } }
    await store.put(entry)
    setOutreachQueueStore(store)
    api.createOutreachCase.mockRejectedValue(new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' }))
    const view = renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(async () => expect(await store.list()).toEqual([entry]))
    expect(within(queue).getByText('Waiting to send')).toBeTruthy()
    expect(within(queue).queryByText('Not accepted')).toBeNull()
    view.unmount()

    api.createOutreachCase.mockReset()
    api.createOutreachCase.mockResolvedValue(pending('case-5', 'Amaka Nwosu'))
    renderDept(<Outreach />)
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    expect(api.createOutreachCase.mock.calls[0]![2]).toEqual({ localCommandId: entry.localCommandId, temporaryPatientId: entry.temporaryPatientId })
    await waitFor(async () => expect(await store.list()).toEqual([]))
  })

  const waitingEntry = (n: number, fullName: string, savedAt: string) => ({ localCommandId: `c0000000-0000-4000-8000-00000000001${n}`,
    temporaryPatientId: `tmp_c1${n}`, accountId: 'staff-demo-1', facilityId: GROUP_ID, savedAt, state: 'waiting' as const,
    input: { campaignId: 'campaign-1', fullName, sex: 'female', ageYears: 34 } })
  /** Saved this many minutes ago. Dated from now: the queue sweeps entries over 14 days old against the real clock. */
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

  it('says that access to the group has ended, never to sign in again, and keeps the new registration waiting', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    api.createOutreachCase.mockRejectedValue(new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' }))
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(document.body.textContent).toContain('Your access to this group has ended. What is saved on this phone is not sent yet. Ask the organiser for a new invitation: after you accept it, it is sent by itself. After 14 days it can be deleted from this phone. Then it is gone.'))
    expect(document.body.textContent).not.toMatch(/sign in again/i)
    expect(await store.list()).toMatchObject([{ state: 'waiting', input: { fullName: 'Kemi Balogun' } }])
  })

  it('says when Health ID isn’t available, rather than “No connection”', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(within(queue).getByText('Waiting to send')).toBeTruthy()
    expect(document.body.textContent).toContain('Health ID isn’t available right now. Kemi Balogun’s registration is saved on this device and will be sent automatically. You can add their health checks now. They are sent after the registration.')
    expect(document.body.textContent).not.toContain('No connection')
  })

  it('takes down “No connection” once that registration has been sent', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(document.body.textContent).toContain('No connection: Kemi Balogun’s registration is saved on this device.')

    api.createOutreachCase.mockResolvedValueOnce(pending('case-4', 'Kemi Balogun'))
    await press(within(queue).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull())
    expect(document.body.textContent).not.toContain('No connection')
    expect(document.body.textContent).not.toContain('Kemi Balogun’s registration is saved on this device')
    expect(screen.getByText('Sent 1 registration to Health ID.')).toBeTruthy()
  })

  it('“Send now” sends the others when one can’t be sent yet, oldest first, and says what happened', async () => {
    const store = memoryQueueStore()
    await store.put(waitingEntry(2, 'Bola Ade', minutesAgo(50)))
    await store.put(waitingEntry(1, 'Amaka Nwosu', minutesAgo(55)))
    setOutreachQueueStore(store)
    // Opened with no signal: nothing is tried until "Send now".
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    await within(queue).findByText('Amaka Nwosu')
    expect(api.createOutreachCase).not.toHaveBeenCalled()

    Reflect.deleteProperty(navigator, 'onLine')
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
      .mockResolvedValueOnce(pending('case-7', 'Bola Ade'))
    await press(within(queue).getByRole('button', { name: 'Send now' }))
    expect((await screen.findByText(/^Sent 1 registration to Health ID\./)).textContent).toBe('Sent 1 registration to Health ID. 1 registration couldn’t be sent '
      + 'yet because Health ID isn’t available right now. It stays on this device and will be tried again.')
    expect(api.createOutreachCase.mock.calls.map(call => call[1].fullName)).toEqual(['Amaka Nwosu', 'Bola Ade'])
    expect(within(queue).getByText('Amaka Nwosu')).toBeTruthy()
    expect(within(queue).queryByText('Bola Ade')).toBeNull()
    expect(within(queue).getByText('Waiting to send')).toBeTruthy()
    expect((await store.list()).map(entry => entry.state)).toEqual(['waiting'])
  })

  it('takes down what “Send now” said once a later round has changed what waits', async () => {
    const store = memoryQueueStore()
    await store.put(waitingEntry(1, 'Amaka Nwosu', minutesAgo(55)))
    setOutreachQueueStore(store)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    await within(queue).findByText('Amaka Nwosu')
    Reflect.deleteProperty(navigator, 'onLine')

    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
    await press(within(queue).getByRole('button', { name: 'Send now' }))
    const said = '1 registration couldn’t be sent yet because Health ID isn’t available right now. It stays on this device and will be tried again.'
    expect(await screen.findByText(said)).toBeTruthy()
    // Tried again and still not taken: the list is as it was, and so is the note.
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(within(queue).getByRole('button', { name: 'Send now' })).toBeTruthy())
    expect(screen.getByText(said)).toBeTruthy()

    // Sent by a later round (the page shown again): the note no longer holds, and goes.
    api.createOutreachCase.mockResolvedValueOnce(pending('case-10', 'Amaka Nwosu'))
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull())
    expect(screen.queryByText(said)).toBeNull()
    expect(screen.queryByText(/Not sent yet|Not all sent/)).toBeNull()
  })

  /** Person 1's result was changed by someone else since a name was added to it here with no signal; person 2 has none yet. */
  const nameOvertaken = async () => {
    const store = memorySensitiveStore()
    setOutreachSensitiveStore(store)
    const row = (values: Partial<OutreachSensitiveTestInput>): OutreachSensitiveTestInput => ({ test: 'hiv', result: 'non_reactive', consented: false, consentMethod: null, guardianName: null,
      hivPretestCounselled: false, repeatedAfterInvalid: false, resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: null, counsellorName: null, consentNoticeVersion: null, ...values })
    const keep = (caseId: string, values: Partial<OutreachSensitiveTestInput>, nameOnly?: ReadonlySet<string>) => changeSensitive(store, { accountId: 'staff-demo-1', facilityId: GROUP_ID, target: { caseId },
      tests: [row(values)], ...(nameOnly ? { nameOnly } : {}), baseVersion: 'unknown', base: nameOnly ? { hiv: row({}) } : { hiv: null } })
    const shownAgain = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise(resolve => { setTimeout(resolve, 20) }) })
    api.outreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string) => ({ sensitiveTests: caseId === 'case-1' ? { caseId, version: 3, tests: [row({ result: 'reactive', testerName: 'Other Tester' })] } : null }))
    api.saveOutreachSensitiveTests.mockImplementation(async (_facility: string, caseId: string, tests: unknown) => ({ sensitiveTests: { caseId, version: 1, tests } }))
    return { store, keep, shownAgain, addName: () => keep('case-1', { testerName: 'Ada' }, new Set(['hiv'])) }
  }
  const NAME_NOT_SAVED = 'What you added to 1 person’s sensitive results wasn’t saved: someone else has recorded another result since.'
  const settling = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 20) }) })

  it('says once that what was only added to someone’s results wasn’t saved, and never again after another person’s are sent', async () => {
    const { store, keep, shownAgain, addName } = await nameOvertaken()
    try {
      renderDept(<Outreach />)
      await screen.findByRole('list', { name: 'Campaigns' })
      await addName()
      await shownAgain()
      const said = NAME_NOT_SAVED
      expect(await screen.findByText(said)).toBeTruthy()
      expect(screen.getByText('Not saved')).toBeTruthy()
      expect(screen.queryByText('Not sent yet')).toBeNull()
      // Another person's result, kept with no signal and then sent.
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
      await keep('case-2', { result: 'reactive' })
      await act(async () => { sensitiveChanged(); await new Promise(resolve => { setTimeout(resolve, 20) }) })
      expect(screen.queryByText(said)).toBeNull()
      Reflect.deleteProperty(navigator, 'onLine')
      await shownAgain()
      await waitFor(() => expect(api.saveOutreachSensitiveTests).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull())
      expect(await store.list()).toEqual([])
      expect(screen.queryByText(said)).toBeNull()
    } finally {
      setOutreachSensitiveStore(null)
    }
  })

  it.each(['the list', 'another view'])('still says so where another person’s results waited beside it and went in the next round (%s open)', async (where) => {
    const { store, keep, shownAgain, addName } = await nameOvertaken()
    api.saveOutreachSensitiveTests.mockRejectedValueOnce(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    try {
      renderDept(<Outreach />)
      await screen.findByRole('list', { name: 'Campaigns' })
      if (where === 'another view') await press((await screen.findAllByRole('button', { name: 'New registration' }))[0]!)
      await addName()
      await keep('case-2', { result: 'reactive' })
      await shownAgain()
      expect((await store.list()).map(entry => 'caseId' in entry.target && entry.target.caseId)).toEqual(['case-2'])
      if (where === 'the list') expect(screen.getByText('Not sent yet')).toBeTruthy()
      await shownAgain()
      await waitFor(async () => expect(await store.list()).toEqual([]))
      await settling()
      if (where === 'another view') {
        expect(screen.queryByText(NAME_NOT_SAVED)).toBeNull()
        await press(screen.getByRole('button', { name: 'Cancel' }))
        await screen.findByRole('list', { name: 'Campaigns' })
      }
      expect(screen.getByText(NAME_NOT_SAVED)).toBeTruthy()
      expect(screen.getByText('Not saved')).toBeTruthy()
      expect(screen.queryByText('Not sent yet')).toBeNull()
      // Read: gone once the person looking after it has moved on.
      await press((await screen.findAllByRole('button', { name: 'New registration' }))[0]!)
      await press(screen.getByRole('button', { name: 'Cancel' }))
      await screen.findByRole('list', { name: 'Campaigns' })
      expect(screen.queryByText(NAME_NOT_SAVED)).toBeNull()
    } finally {
      setOutreachSensitiveStore(null)
    }
  })

  it('says so at the group it was sent from, not at the one opened while it was on its way', async () => {
    const { addName, shownAgain } = await nameOvertaken()
    let answer: () => void = () => undefined
    const read = api.outreachSensitiveTests.getMockImplementation()!
    api.outreachSensitiveTests.mockImplementation(async (...asked: unknown[]) => { await new Promise<void>(resolve => { answer = resolve }); return read(...asked) })
    const at = (group: string) => {
      session.group = group
      return <MemoryRouter initialEntries={['/ehr']}><div className="hid-ehr"><Outreach /></div></MemoryRouter>
    }
    try {
      const page = render(at(GROUP_ID))
      await screen.findByRole('list', { name: 'Campaigns' })
      await addName()
      await shownAgain()
      expect(api.outreachSensitiveTests).toHaveBeenCalledTimes(1)
      page.rerender(at('0e7c0000-0000-4000-8000-000000000002'))
      await settling()
      await act(async () => { answer() })
      await settling()
      expect(screen.queryByText(NAME_NOT_SAVED)).toBeNull()
      page.rerender(at(GROUP_ID))
      expect(await screen.findByText(NAME_NOT_SAVED)).toBeTruthy()
    } finally {
      setOutreachSensitiveStore(null)
    }
  })

  it('says what “Send now” did in plain words, and to sign in again when that is what sending needs', () => {
    expect(queueSyncText({ sent: 0, waiting: 1, refused: 0, reason: 'session' }))
      .toBe('1 registration couldn’t be sent yet. Sign in again to send it: it stays on this device until then.')
    expect(queueSyncText({ sent: 1, waiting: 2, refused: 0, reason: 'session' }))
      .toBe('Sent 1 registration to Health ID. 2 registrations couldn’t be sent yet. Sign in again to send them: they stay on this device until then.')
    // Left waiting for different reasons: none is named.
    expect(queueSyncText({ sent: 0, waiting: 2, refused: 1, reason: undefined })).toBe('2 registrations couldn’t be sent yet. They stay on this device '
      + 'and will be tried again. 1 registration wasn’t accepted by Health ID: see below.')
    expect(queueSyncText({ sent: 0, waiting: 0, refused: 0 })).toBe('Nothing was waiting to be sent.')
  })

  it('sends what waits on this device as soon as Health ID takes a new registration', async () => {
    const store = memoryQueueStore()
    const waiting = waitingEntry(1, 'Amaka Nwosu', new Date().toISOString())
    await store.put(waiting)
    setOutreachQueueStore(store)
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }))
      .mockResolvedValueOnce(pending('case-8', 'Kemi Balogun'))
      .mockResolvedValueOnce(pending('case-9', 'Amaka Nwosu'))
    await openNewRegistration()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(3))
    expect(api.createOutreachCase.mock.calls[2]![2]).toEqual({ localCommandId: waiting.localCommandId, temporaryPatientId: waiting.temporaryPatientId })
    await waitFor(async () => expect(await store.list()).toEqual([]))
  })

  it('never shows another account’s or another facility’s saved registrations', async () => {
    const store = memoryQueueStore()
    await store.put({ localCommandId: 'c0000000-0000-4000-8000-000000000002', temporaryPatientId: 'tmp_x', accountId: 'someone-else',
      facilityId: GROUP_ID, savedAt: new Date().toISOString(), state: 'waiting', input: { fullName: 'Not Mine', sex: 'male', ageYears: 40 } })
    setOutreachQueueStore(store)
    renderDept(<Outreach />)
    await screen.findByRole('list', { name: 'Campaigns' })
    expect(screen.queryByText('Not Mine')).toBeNull()
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })
})

/*
 * Saved on the phone first (the owner's "no hassle" rule, 14 November 2026): a new registration is kept on this device
 * before it is first sent, so a reload or a closed tab while it says "Saving…" loses nothing; it is sent again with the
 * same command (registered once), and the same person is never shown twice. Fictional data only.
 */
describe('a registration is kept on this device before it is sent', () => {
  async function fillAndSave() {
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
  }

  it('is on this device while it is saving, with its command, and goes once Health ID takes it', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    let answer: (value: unknown) => void = () => undefined
    api.createOutreachCase.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    await fillAndSave()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    const [, input, command] = api.createOutreachCase.mock.calls[0]!
    const kept = await store.list()
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({ localCommandId: command.localCommandId, temporaryPatientId: command.temporaryPatientId, input,
      accountId: 'staff-demo-1', facilityId: GROUP_ID, state: 'waiting' })
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy()

    await act(async () => { answer(pending('case-1', 'Kemi Balogun')) })
    expect(await screen.findByText('Registration saved')).toBeTruthy()
    expect(await store.list()).toEqual([])
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
  })

  it('after a reload while saving, is under “Saved on this device” and sent again with the same command', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    let stop: (reason: unknown) => void = () => undefined
    api.createOutreachCase.mockImplementationOnce(() => new Promise((_, reject) => { stop = reject }))
    // No signal as the page opens again, so the saved registration is seen before it is sent.
    await fillAndSave()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    const first = api.createOutreachCase.mock.calls[0]!
    // The page goes (a reload): the send it made is stopped, never judged by Health ID.
    cleanup()
    await act(async () => { stop(new HidApiError(0, 'Stopped', { code: 'REQUEST_CANCELLED' })) })
    expect((await store.list()).map(entry => entry.localCommandId)).toEqual([first[2].localCommandId])

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(within(queue).getByText('Kemi Balogun')).toBeTruthy()
    expect(within(queue).getByText('Waiting to send')).toBeTruthy()

    Reflect.deleteProperty(navigator, 'onLine')
    api.createOutreachCase.mockResolvedValueOnce(pending('case-1', 'Kemi Balogun'))
    await press(within(queue).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(2))
    // The same command, so Health ID answers with the registration it made, never a second one.
    expect(api.createOutreachCase.mock.calls[1]![2]).toEqual(first[2])
    expect(api.createOutreachCase.mock.calls[1]![1]).toEqual(first[1])
    await waitFor(async () => expect(await store.list()).toEqual([]))
  })

  it('is taken off this device when Health ID refuses it, with everything typed still on the form', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(422, 'x', { code: 'OUTREACH_CONSENT_GUARDIAN_REQUIRED' }))
    await fillAndSave()
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save registration' })).toBeTruthy())
    expect(await store.list()).toEqual([])
    expect(textbox(/Full name/).value).toBe('Kemi Balogun')
    expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull()
  })

  it('is never sent twice at once in a tab: the online and page-shown senders leave it to the form', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    let answer: (value: unknown) => void = () => undefined
    api.createOutreachCase.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    await fillAndSave()
    await waitFor(async () => expect(await store.list()).toHaveLength(1))
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
    await act(async () => { answer(pending('case-1', 'Kemi Balogun')) })
    expect(await screen.findByText('Registration saved')).toBeTruthy()
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
  })

  it('shows a registration the list already holds once, as its row, not under “Saved on this device” too', async () => {
    const store = memoryQueueStore()
    await store.put({ localCommandId: 'c0000000-0000-4000-8000-000000000021', temporaryPatientId: 'tmp_case-1', accountId: 'staff-demo-1',
      facilityId: GROUP_ID, savedAt: new Date().toISOString(), state: 'waiting',
      input: { campaignId: 'campaign-1', fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } })
    setOutreachQueueStore(store)
    // Health ID took it, but its answer never came: the list holds it, and the device still has it to send again.
    api.outreachCases.mockResolvedValue([pending('case-1', 'Kemi Balogun')])
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    renderDept(<Outreach />)
    expect(await screen.findByRole('button', { name: /Kemi Balogun/ })).toBeTruthy()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull()
    expect(screen.getAllByText('Kemi Balogun')).toHaveLength(1)
  })
})

/*
 * Which campaigns the form offers (the cross-check of 13 November, findings 11 and 13): a campaign that starts while the
 * page is open is offered, and a campaign list that couldn't be read is never said as "not in a campaign".
 */
describe('the campaigns a volunteer can register into', () => {
  const STARTS = Date.parse('2026-11-14T08:00:00.000Z')

  async function openForm() {
    renderDept(<Outreach />)
    await press((await screen.findAllByRole('button', { name: 'New registration' }))[0]!)
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
  }
  const campaignHint = () => document.getElementById('outreach-case-campaign-hint')?.textContent

  it('offers a campaign that starts while the page is open, within a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(STARTS - 20_000)
    api.outreachCampaigns.mockResolvedValue([{ ...CAMPAIGN, startsAt: new Date(STARTS).toISOString() }])
    await openForm()
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalled())
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.queryByRole('option', { name: 'Ajegunle health week' })).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(await screen.findByRole('option', { name: 'Ajegunle health week' })).toBeTruthy()
  })

  it('judges the campaigns again as the page is shown again', async () => {
    let now = STARTS - 60_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    api.outreachCampaigns.mockResolvedValue([{ ...CAMPAIGN, startsAt: new Date(STARTS).toISOString() }])
    await openForm()
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalled())
    await waitFor(() => expect(campaignHint()).toBe('Your group has no open campaign now. Ask your organiser to open one, then press Refresh on the list.'))

    now = STARTS + 60_000
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(await screen.findByRole('option', { name: 'Ajegunle health week' })).toBeTruthy()
  })

  it('tells a helper with no running campaign to ask the organiser to open one, and saves nothing', async () => {
    api.outreachCampaignMembers.mockResolvedValue([])
    await openForm()
    await waitFor(() => expect(campaignHint()).toBe('Your group has no open campaign now. Ask your organiser to open one, then press Refresh on the list.'))
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(document.getElementById('outreach-case-campaign-error')?.textContent)
      .toBe('Your group has no open campaign now. Ask your organiser to open one, then press Refresh on the list.')
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it('says the campaigns couldn’t be loaded without signal, never that the person is in none', async () => {
    api.outreachCampaigns.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    await openForm()
    const offline = 'Your campaigns couldn’t be loaded without signal. Open Outreach again once you have signal, and keep it open to register people offline.'
    await waitFor(() => expect(campaignHint()).toBe(offline))
    expect(document.body.textContent).not.toMatch(/haven’t been added to a running campaign|only once your organiser adds you/)
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(document.getElementById('outreach-case-campaign-error')?.textContent).toBe(offline)
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it('says the same when the campaign’s members couldn’t be read without signal', async () => {
    api.outreachCampaignMembers.mockRejectedValue(new HidApiError(408, 'Timeout', { code: 'REQUEST_TIMEOUT' }))
    await openForm()
    await waitFor(() => expect(campaignHint()).toBe('Your campaigns couldn’t be loaded without signal. Open Outreach again once you have signal, '
      + 'and keep it open to register people offline.'))
  })

  it('reads a campaign’s members again on Refresh once they couldn’t be read, as the form says to, and then offers it', async () => {
    api.outreachCampaignMembers.mockRejectedValueOnce(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
    await openForm()
    await waitFor(() => expect(campaignHint()).toBe('Your campaigns couldn’t be loaded. Go back to the list and press Refresh.'))
    expect(screen.queryByRole('option', { name: 'Ajegunle health week' })).toBeNull()

    await press(screen.getByRole('button', { name: 'Back to list' }))
    // The page's Refresh, above the empty lists' own (parity 3.3-72).
    await press((await screen.findAllByRole('button', { name: 'Refresh' }))[0]!)
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(2))
    await press((await screen.findAllByRole('button', { name: 'New registration' }))[0]!)
    expect(await screen.findByRole('option', { name: 'Ajegunle health week' })).toBeTruthy()
    expect(campaignHint()).toBe('Only running registration campaigns you belong to are listed.')
  })

  it('says plainly when the campaigns couldn’t be loaded for another reason', async () => {
    api.outreachCampaigns.mockRejectedValue(new HidApiError(500, 'x', { code: 'SERVER_ERROR' }))
    await openForm()
    await waitFor(() => expect(campaignHint()).toBe('Your campaigns couldn’t be loaded. Go back to the list and press Refresh.'))
  })

  it('takes down “Your campaigns are still loading.” once the campaigns are listed (rehearsal, 14 Nov)', async () => {
    let listMembers: (members: unknown) => void = () => undefined
    api.outreachCampaignMembers.mockReturnValue(new Promise(resolve => { listMembers = resolve }))
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    fillPerson('35')
    await press(screen.getByRole('button', { name: 'Save registration' }))
    // Saved too early: the campaign field says why it is empty, and nothing is sent.
    await waitFor(() => expect(screen.getAllByText('Your campaigns are still loading.').length).toBeGreaterThan(0))
    expect(api.createOutreachCase).not.toHaveBeenCalled()
    await act(async () => { listMembers([{ id: 'm-1', campaignId: 'campaign-1', membershipId: MEMBERSHIP, role: 'admin', createdAt: '2026-11-01T00:00:00.000Z' }]) })
    await waitFor(() => expect(screen.getByRole('option', { name: 'Ajegunle health week' })).toBeTruthy())
    // The note under Campaign now says what it does for a listed campaign, and no stale error is left.
    await waitFor(() => expect(screen.queryByText('Your campaigns are still loading.')).toBeNull())
  })

  it('keeps “No health checks yet” chosen after a person is opened and closed (rehearsal review, 14 Nov)', async () => {
    api.outreachCases.mockResolvedValue([{ ...pending('c-1', 'Ada Obi'), hasScreening: false, healthId: null },
      { ...pending('c-2', 'Bayo Ade'), hasScreening: true, healthId: 'HID-AB12CD' }])
    renderDept(<Outreach />)
    const tab = await screen.findByRole('button', { name: /No health checks yet/ })
    expect(tab.textContent).toContain('1')
    await press(tab)
    const list = screen.getByRole('list', { name: 'Registrations' })
    expect(within(list).queryByText('Bayo Ade')).toBeNull()
    await press(within(list).getByText('Ada Obi'))
    await press((await screen.findAllByRole('button', { name: 'Back to list' }))[0]!)
    await waitFor(() => expect(screen.getByRole('button', { name: /No health checks yet/ }).getAttribute('aria-pressed')).toBe('true'))
    // The numbers count what the list read; a Health ID finds its person.
    expect(screen.getByRole('region', { name: 'Registration numbers' }).textContent).toContain('Health IDs made1')
  })

  it('reads the registrations again when a search finds nothing, so people registered on other phones show (owner, 14 Nov)', async () => {
    renderDept(<Outreach />)
    await screen.findByRole('button', { name: 'New registration' })
    const reads = api.outreachCasesPage.mock.calls.length
    api.outreachCases.mockResolvedValue([pending('c-9', 'Zainab Musa')])
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Outreach' }), { target: { value: 'zainab' } })
    await waitFor(() => expect(api.outreachCasesPage.mock.calls.length).toBeGreaterThan(reads), { timeout: 3000 })
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Registrations' })).getByText('Zainab Musa')).toBeTruthy())
  })
})


/*
 * Health checks kept on this device at an outreach group (owner, 14 Dec 2026: "outreach. suppose to work 100% offline"):
 * recorded for a registration still waiting here, listed with it and counted apart, and those someone else's beat shown
 * to check. Fictional data only.
 */
describe('health checks kept on this device', () => {
  const NULLS = {
    bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
    glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
    seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
  }
  const WAITING = { localCommandId: 'c0000000-0000-4000-8000-000000000031', temporaryPatientId: 'tmp_31', accountId: 'staff-demo-1', facilityId: GROUP_ID,
    savedAt: new Date().toISOString(), state: 'waiting' as const, input: { campaignId: 'campaign-1', fullName: 'Amaka Nwosu', sex: 'female', ageYears: 30 } }
  let checks: HealthChecksStore
  async function keptHere(entries: PendingHealthChecks[] = []) {
    // Kept as IndexedDB keeps them: registrations and health checks alike outlive a reload.
    const store = { ...memoryQueueStore(), durable: true }
    await store.put(WAITING)
    setOutreachQueueStore(store)
    checks = { ...memoryChecksStore(), durable: true }
    await checks.change(() => ({ put: entries, result: undefined }))
    setOutreachChecksStore(checks)
    // Health ID can't be reached: what is kept stays.
    api.createOutreachCase.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    api.saveOutreachScreening.mockRejectedValue(new HidApiError(0, 'Network', { code: 'NETWORK_ERROR' }))
    // Outreach serves health checks (its registrations carry hasScreening).
    api.outreachCases.mockResolvedValue([{ ...pending('case-7', 'Kemi Balogun'), hasScreening: false }])
    return store
  }

  it('adds health checks to a registration still on this device, lists them under it, and counts them apart', async () => {
    await keptHere()
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    await within(queue).findByText('Amaka Nwosu')
    await press(await within(queue).findByRole('button', { name: 'Add health checks' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Amaka Nwosu' })).toBeTruthy()
    const section = screen.getByRole('region', { name: 'Health checks' })
    fireEvent.change(within(section).getByRole('textbox', { name: /^Pulse/ }), { target: { value: '72' } })
    aSecondLater()
    await press(screen.getByRole('button', { name: 'Save health checks' }))
    expect(await screen.findByText('Saved on this device. They are sent after Amaka Nwosu’s registration, when you have signal.')).toBeTruthy()
    expect((await checks.list())[0]).toMatchObject({ target: { localCommandId: WAITING.localCommandId, temporaryPatientId: 'tmp_31' },
      input: { ...NULLS, pulseBpm: 72 }, personName: 'Amaka Nwosu', state: 'waiting' })
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()

    await press(screen.getByRole('button', { name: 'Back to list' }))
    const after = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(await within(after).findByText('Health checks: waiting to send')).toBeTruthy()
    expect(within(after).getByRole('button', { name: 'Open health checks' })).toBeTruthy()
    expect(within(after).getByText(/These registrations and health checks haven’t reached Health ID yet/)).toBeTruthy()
    // An outreach group's phone has the offline app shell: what is kept is sent even after a reload.
    expect(after.textContent).toContain('They are sent when you are back online, even after a reload.')
    expect(after.textContent).not.toContain('Keep this page open')
    const numbers = screen.getByRole('region', { name: 'Registration numbers' })
    expect(numbers.textContent).toContain('Waiting on this device1')
    expect(numbers.textContent).toContain('Health checks waiting on this device1')
  })

  it('offers health checks from “Saved on this device” as a registration is kept, and says they go after it', async () => {
    await keptHere()
    api.outreachCases.mockResolvedValue([{ ...pending('case-7', 'Kemi Balogun'), hasScreening: false }])
    await openNewRegistration()
    fillPerson()
    await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
    await press(screen.getByRole('button', { name: 'Save registration' }))
    expect(await screen.findByText(/You can add their health checks now. They are sent after the registration./)).toBeTruthy()
    const alertButton = screen.getAllByRole('button', { name: 'Add health checks' })
    expect(alertButton.length).toBeGreaterThanOrEqual(2)
    await press(alertButton[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
  })

  it('removing a refused registration removes its health checks, and says so', async () => {
    const store = await keptHere([{ entryId: 'e0000000-0000-4000-8000-000000000031', accountId: 'staff-demo-1', facilityId: GROUP_ID,
      target: { localCommandId: WAITING.localCommandId, temporaryPatientId: 'tmp_31' }, personName: 'Amaka Nwosu', input: { ...NULLS, pulseBpm: 72 },
      idempotencyKey: 'k-1', baseVersion: null, base: null, form: keptForm(formOfInput({ ...NULLS, pulseBpm: 72 })), attempted: false,
      savedAt: new Date().toISOString(), state: 'waiting' }])
    await store.put({ ...WAITING, state: 'refused', refusal: 'This campaign is finished.' })
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    await press(await within(queue).findByRole('button', { name: 'Remove from this device, with their health checks' }))
    // Asked first, as they can't be brought back.
    expect(within(queue).getByText('Amaka Nwosu’s health checks on this device will be deleted too. This can’t be undone. Write them down first if you need them.')).toBeTruthy()
    expect(await checks.list()).toHaveLength(1)
    await press(within(queue).getByRole('button', { name: 'Yes, remove them' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull())
    expect(await checks.list()).toEqual([])
  })

  it('shows health checks someone else’s beat as needing a check, on their own row and on the registration’s card, and opens it', async () => {
    await keptHere([{ entryId: 'e0000000-0000-4000-8000-000000000032', accountId: 'staff-demo-1', facilityId: GROUP_ID, target: { caseId: 'case-7' },
      personName: 'Kemi Balogun', input: { ...NULLS, pulseBpm: 72 }, idempotencyKey: 'k-2', baseVersion: 1, base: null,
      form: keptForm(formOfInput({ ...NULLS, pulseBpm: 72 })), attempted: true, savedAt: new Date().toISOString(), state: 'clash' }])
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    const row = (await within(queue).findByText('Kemi Balogun: health checks')).closest('li')!
    expect(within(row).getByText('Needs checking')).toBeTruthy()
    expect(within(row).getByText('Someone else saved health checks for Kemi Balogun before yours were sent. Open them to check, then save. Nothing was saved over theirs.')).toBeTruthy()
    const card = await screen.findByRole('button', { name: /Kemi Balogun.*Registered/ })
    expect(card.textContent).toContain('Health checks: needs checking')
    // Never sent by itself.
    expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    await press(within(row).getByRole('button', { name: 'Open them' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Kemi Balogun' })).toBeTruthy()
  })

  const keptFor = (target: PendingHealthChecks['target'], extra: Partial<PendingHealthChecks> = {}): PendingHealthChecks => ({
    entryId: 'e0000000-0000-4000-8000-000000000041', accountId: 'staff-demo-1', facilityId: GROUP_ID, target, personName: 'Amaka Nwosu',
    input: { ...NULLS, pulseBpm: 72, malariaRdt: 'positive' }, idempotencyKey: 'k-41', baseVersion: null, base: null,
    form: { ...keptForm(formOfInput({ ...NULLS, pulseBpm: 72, malariaRdt: 'positive' })), bpSystolic: '140' }, attempted: false,
    savedAt: new Date().toISOString(), state: 'waiting', ...extra,
  })

  it('shows the health checks of a registration Health ID did not accept, read only, and moves them to the person’s new registration', async () => {
    const store = await keptHere([keptFor({ localCommandId: 'c-refused', temporaryPatientId: 'tmp_refused' })])
    await store.put({ ...WAITING, localCommandId: 'c-refused', temporaryPatientId: 'tmp_refused', state: 'refused', refusal: 'This campaign is finished.',
      savedAt: new Date(Date.now() - 60_000).toISOString() })
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    const row = (await within(queue).findByText('This campaign is finished.')).closest('li')!
    expect(within(row).getByText(CHECKS_NOT_SENT_REFUSED)).toBeTruthy()
    expect(CHECKS_NOT_SENT_REFUSED).toBe('Health checks: not sent (registration not accepted)')
    await press(within(row).getByRole('button', { name: 'Show health checks' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Amaka Nwosu: health checks' })).toBeTruthy()
    expect(screen.getByText(CHECKS_REGISTRATION_REFUSED)).toBeTruthy()
    // Every reading, in the form's words, unfinished parts too: to write down.
    const readings = screen.getByRole('region', { name: 'Readings' })
    expect(readings.textContent).toContain('Blood pressure140/? mmHg')
    expect(readings.textContent).toContain('Pulse72 beats a minute')
    expect(readings.textContent).toContain('Malaria rapid testPositive')
    expect(screen.queryByRole('textbox')).toBeNull()
    // The person was registered again on this device (Amaka Nwosu, waiting): moved there, and sent after it.
    const move = screen.getByRole('region', { name: 'Send them with a new registration' })
    fireEvent.change(within(move).getByRole('combobox', { name: 'Registration saved on this device' }), { target: { value: WAITING.localCommandId } })
    await press(within(move).getByRole('button', { name: 'Move health checks' }))
    expect(await screen.findByText(checksMovedText('Amaka Nwosu'))).toBeTruthy()
    expect(checksMovedText('Amaka Nwosu')).toBe('Health checks moved to Amaka Nwosu’s registration. They are sent after it.')
    expect((await checks.list())[0]).toMatchObject({ target: { localCommandId: WAITING.localCommandId, temporaryPatientId: 'tmp_31' }, state: 'waiting' })
    const after = screen.getByRole('region', { name: 'Saved on this device' })
    expect(await within(after).findByText('Health checks: waiting to send')).toBeTruthy()
    expect(within(after).queryByText(CHECKS_NOT_SENT_REFUSED)).toBeNull()
  })

  it('shows health checks whose registration is no longer on this device, and how to send them when there is nowhere to move them', async () => {
    const store = await keptHere([keptFor({ localCommandId: 'c-gone', temporaryPatientId: 'tmp_gone' })])
    await store.remove(WAITING.localCommandId)
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    const row = (await within(queue).findByText('Amaka Nwosu: health checks')).closest('li')!
    expect(await within(row).findByText(CHECKS_ORPHANED)).toBeTruthy()
    expect(within(row).getByRole('button', { name: 'Remove from this device' })).toBeTruthy()
    await press(within(row).getByRole('button', { name: 'Show health checks' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Amaka Nwosu: health checks' })).toBeTruthy()
    expect(screen.getByText(CHECKS_ORPHANED)).toBeTruthy()
    expect(screen.getByText(CHECKS_MOVE_LATER)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Move health checks' })).toBeNull()
    await press(screen.getByRole('button', { name: 'Back to list' }))
    expect(await screen.findByRole('region', { name: 'Saved on this device' })).toBeTruthy()
  })

  it('says how to find a registration whose health checks need checking when it isn’t in the list loaded', async () => {
    await keptHere([keptFor({ caseId: 'case-not-loaded' }, { state: 'clash', attempted: true, baseVersion: 1, personName: 'Bola Ade' })])
    renderDept(<Outreach />)
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    const row = (await within(queue).findByText('Bola Ade: health checks')).closest('li')!
    await waitFor(() => expect(within(row).getByText(openFromListText('Bola Ade'))).toBeTruthy())
    expect(openFromListText('Bola Ade')).toBe('To check them, open Bola Ade’s registration from the list below. Search for their name if it isn’t shown.')
    expect(within(row).queryByRole('button', { name: 'Open them' })).toBeNull()
    expect(within(row).getByRole('button', { name: 'Show health checks' })).toBeTruthy()
  })

  it('the form’s send: health checks kept for its registration (in another tab) go to the case Health ID made, never deleted', async () => {
    await keptHere()
    const ids = ['c0000000-0000-4000-8000-000000000042', '00000000-0000-4000-8000-000000000043']
    const real = crypto.randomUUID.bind(crypto)
    let fixed = false
    // The form's command, made as Save registration is pressed: known here, as a second tab holding its health checks knows it.
    const uuid = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => (fixed && ids.length ? ids.shift()! : real()) as `${string}-${string}-${string}-${string}-${string}`)
    try {
      await checks.change(() => ({ put: [keptFor({ localCommandId: 'c0000000-0000-4000-8000-000000000042', temporaryPatientId: 'tmp_00000000-0000-4000-8000-000000000043' },
        { personName: 'Kemi Balogun' })], result: undefined }))
      await openNewRegistration()
      fillPerson()
      await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
      api.createOutreachCase.mockReset()
      api.createOutreachCase.mockResolvedValue({ ...pending('case-42', 'Kemi Balogun'), hasScreening: false })
      api.saveOutreachScreening.mockReset()
      api.saveOutreachScreening.mockResolvedValue({ screening: { ...NULLS, pulseBpm: 72, caseId: 'case-42', version: 1, recordedAt: new Date().toISOString(),
        recordedByMembershipId: 'membership-1', updatedAt: new Date().toISOString() } })
      fixed = true
      await press(screen.getByRole('button', { name: 'Save registration' }))
      await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalled())
      expect(api.createOutreachCase.mock.calls[0]![2]).toEqual({ localCommandId: 'c0000000-0000-4000-8000-000000000042',
        temporaryPatientId: 'tmp_00000000-0000-4000-8000-000000000043' })
      await waitFor(() => expect(api.saveOutreachScreening).toHaveBeenCalled())
      expect(api.saveOutreachScreening.mock.calls[0]![1]).toBe('case-42')
      await waitFor(async () => expect(await checks.list()).toEqual([]))
    } finally {
      uuid.mockRestore()
    }
  })

  it('the form’s send refused: its registration goes, its health checks (kept in another tab) stay on this device to show', async () => {
    await keptHere()
    const ids = ['c0000000-0000-4000-8000-000000000044', '00000000-0000-4000-8000-000000000045']
    const real = crypto.randomUUID.bind(crypto)
    let fixed = false
    // The form's command, made as Save registration is pressed: known here, as a second tab holding its health checks knows it.
    const uuid = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => (fixed && ids.length ? ids.shift()! : real()) as `${string}-${string}-${string}-${string}-${string}`)
    try {
      await checks.change(() => ({ put: [keptFor({ localCommandId: 'c0000000-0000-4000-8000-000000000044', temporaryPatientId: 'tmp_00000000-0000-4000-8000-000000000045' },
        { personName: 'Kemi Balogun' })], result: undefined }))
      await openNewRegistration()
      fillPerson()
      await press(screen.getByRole('radio', { name: /They read it themselves and agreed/ }))
      api.createOutreachCase.mockReset()
      api.createOutreachCase.mockRejectedValue(new HidApiError(409, 'x', { code: 'OUTREACH_CAMPAIGN_CLOSED' }))
      fixed = true
      await press(screen.getByRole('button', { name: 'Save registration' }))
      await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
      await waitFor(async () => expect((await checks.list())[0]).toMatchObject({ state: 'refused', refusal: CHECKS_ORPHANED }))
      expect(api.saveOutreachScreening).not.toHaveBeenCalled()
    } finally {
      uuid.mockRestore()
    }
  })

  it('says what “Send now” did with health checks in plain words', () => {
    expect(queueSyncText({ sent: 1, waiting: 0, refused: 0, checksSent: 2, checksWaiting: 0, checksNotSent: 0 }))
      .toBe('Sent 1 registration to Health ID. Sent health checks for 2 people.')
    expect(queueSyncText({ sent: 0, waiting: 0, refused: 0, reason: 'connection', checksSent: 0, checksWaiting: 1, checksNotSent: 1 }))
      .toBe('Health checks for 1 person couldn’t be sent yet because there is no connection. They stay on this device and will be tried again. '
        + 'Health checks for 1 person couldn’t be sent: see below.')
    expect(queueSyncText({ sent: 0, waiting: 0, refused: 0, reason: 'session', checksSent: 0, checksWaiting: 3, checksNotSent: 0 }))
      .toBe('Health checks for 3 people couldn’t be sent yet. Sign in again to send them: they stay on this device until then.')
  })
})

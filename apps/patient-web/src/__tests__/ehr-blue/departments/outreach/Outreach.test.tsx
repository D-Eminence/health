import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Link, MemoryRouter } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, DEMO_HOSPITAL_ID, renderDept } from '../harness'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { CaseCard } from '../../../../ehr-blue/departments/outreach/OutreachCaseList'
import type { PendingSensitiveTests } from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { forgetOutreachSendOrder, memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { outreachPage } from '../../../../ehr-blue/departments/outreach/page'
import { KEPT_REPLACES, NEW_REGISTRATION_KEPT } from '../../../../ehr-blue/departments/outreach/OutreachNew'
import { forgetOutreachTab, halfTypedRegistrationFor, keepNewRegistration } from '../../../../ehr-blue/departments/outreach/tabMemory'
import { valueAt } from '../../../cssRules'
import { SAID_CHANGED, SAID_FIELDS_REFUSED, SAID_NETWORK, SAID_NOT_TURNED_ON, SAID_REFUSED, SAID_TRY_SHORTLY, SAID_UNAVAILABLE } from '../../../said'

/*
 * The blue Outreach page as the owner redesigned it: registrations as cards (filtered by what still needs doing), a
 * three-step New registration, and a case view with one next step (link, confirmed against the person) and a done
 * state; campaigns read only. On today's Outreach requests and rules (staff/routes/Operations.tsx Outreach,
 * CampaignCard, OutreachCaseCard; staff/routes/__tests__/Outreach.test.tsx). Fictional data.
 */

const session = vi.hoisted(() => ({ permissions: [] as string[], facility: 'hospital' as 'hospital' | 'other' | 'none',
  selfService: undefined as { review: string; organizationType: string } | undefined }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext, DEMO_HOSPITAL_ID: hospital } = await import('../harness')
  return {
    useStaff: () => staffContext(session.facility === 'none' ? undefined : fakeFacility(session.permissions, {
      id: session.facility === 'other' ? 'facility-other' : hospital, name: 'Demo Hospital', roles: ['outreach_officer'],
      ...(session.selfService ? { selfService: session.selfService } : {}),
    })),
  }
})

const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), outreachScreening: vi.fn(), createOutreachCase: vi.fn(),
  linkExistingOutreachCase: vi.fn(), lookupPatient: vi.fn(),
  // Campaign management (hid-system#222): asked of a membership that may write campaigns. Today's Outreach answers 404,
  // so these tests keep campaigns read only (OutreachCampaignAdmins.test.tsx has it served).
  outreachCampaignGovernance: vi.fn(),
}))
// Every staff API member the page reaches for that this test does not provide, such as a campaign write.
const unprovided = vi.hoisted(() => new Set<string>())
vi.mock('../../../../staff/api', () => ({
  staffApi: new Proxy(api, {
    get(target, property) {
      if (typeof property === 'string' && !(property in target)) unprovided.add(property)
      return Reflect.get(target, property)
    },
  }),
}))

/** What a role without Outreach reads, whoever it is: as Document OCR says it, asking nobody (the owner's answer of 2 November). */
const NO_OUTREACH = 'Outreach isn’t available at your facility yet.'
const MEMBERSHIP = 'membership-demo-1'
const READ = ['outreach.campaign.read', 'outreach.registration.read']
const ALL = [...READ, 'outreach.campaign.write', 'outreach.registration.write']

const campaign = (id: string, name: string, status: string, services = ['registration']) =>
  ({ id, name, status, services, startsAt: '2026-01-01T00:00:00.000Z', rowVersion: 1 })
const CAMPAIGNS = [
  campaign('campaign-1', 'Demo screening week', 'active'),
  campaign('campaign-2', 'Demo follow-up', 'planned'),
  campaign('campaign-3', 'Demo immunisation day', 'active'),
  campaign('campaign-4', 'Demo eye clinic', 'active', ['screening']),
]
// This membership belongs to campaigns 1, 2 and 4, not 3.
const MEMBER_OF = new Set(['campaign-1', 'campaign-2', 'campaign-4'])

const CASE_ID = 'c0a5e000-0000-4000-8000-000000000001'
const pendingCase = {
  id: CASE_ID, campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName: 'Patient One', ageYears: 34, sex: 'female',
  temporaryPatientId: 'tmp_c0000000-0000-4000-8000-000000000001', createdAt: '2026-10-12T09:00:00.000Z', rowVersion: 3,
}
const resolvedCase = {
  id: 'c0a5e000-0000-4000-8000-000000000002', status: 'identity_resolved', fullName: 'Patient Two', sex: 'male', ageYears: 51,
  createdAt: '2026-10-11T09:00:00.000Z', rowVersion: 5,
}
const PATIENT = 'a0000000-0000-4000-8000-000000000001'
/** The Health ID typed to link: Identity's lookup answers with the record's own ID (PATIENT), which is sent, never shown. */
const HID = 'HID-ZDEMAAA2'
const LOOKED_UP = { authorization: { decision: 'allow', scope: 'read_records' },
  patient: { patientId: PATIENT, hid: HID, fullName: 'Patient One Demo', dateOfBirth: '1992-03-04', gender: 'female', version: 1 } }

let setItem: ReturnType<typeof vi.spyOn>

afterEach(() => { clockBack() })
beforeEach(() => {
  // What Outreach serves is remembered for the session (outreachServed.ts): each test starts knowing nothing.
  forgetOutreachServed()
  // A New registration kept for later stays in the page's memory at a hospital (tabMemory.ts): each test starts with none.
  forgetOutreachTab()
  // The list's first read (hid-system#247) is today's request; an Outreach before paging answers it with no cursor.
  api.outreachCasesPage.mockImplementation(async (facilityId: string) => ({ items: await api.outreachCases(facilityId), nextCursor: null }))
  vi.clearAllMocks()
  // Today's Outreach serves no health checks (0118): the section is not shown.
  api.outreachScreening.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'API_ROUTE_NOT_FOUND' }))
  unprovided.clear()
  session.permissions = ALL
  session.facility = 'hospital'
  session.selfService = undefined
  api.outreachCampaigns.mockResolvedValue(CAMPAIGNS)
  api.lookupPatient.mockResolvedValue(LOOKED_UP)
  api.outreachCases.mockResolvedValue([pendingCase, resolvedCase])
  api.outreachCampaignGovernance.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'NOT_FOUND' }))
  api.outreachCampaignMembers.mockImplementation(async (_facilityId: string, campaignId: string) => MEMBER_OF.has(campaignId)
    ? [{ id: `${campaignId}-member`, campaignId, membershipId: MEMBERSHIP, role: 'health_worker', createdAt: '2026-01-02T00:00:00.000Z' }]
    : [{ id: `${campaignId}-other`, campaignId, membershipId: 'membership-demo-9', role: 'enumerator', createdAt: '2026-01-02T00:00:00.000Z' }])
  // A registration that can't be sent waits on this device (offlineQueue.ts): each test starts with none.
  setOutreachQueueStore(memoryQueueStore())
  setOutreachChecksStore(memoryChecksStore())
  forgetOutreachSendOrder()
  setItem = vi.spyOn(Storage.prototype, 'setItem')
})

afterEach(() => {
  vi.unstubAllEnvs()
  setOutreachQueueStore(null)
  setOutreachChecksStore(null)
  // Nothing outside today's Outreach requests is reached for, and nothing about a person is kept in browser storage: the
  // only values written are the send lock of a browser without Web Locks (tabMemory.ts claimStorageLock), named by the
  // registration's random command id and holding a random tab id and an expiry, and that random tab id.
  expect([...unprovided]).toEqual([])
  const UUID_TEXT = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
  for (const [key, value] of setItem.mock.calls as Array<[string, string]>) {
    if (key === 'hid-outreach:tab') { expect(value).toMatch(new RegExp(`^"${UUID_TEXT}"$`)); continue }
    expect(key).toMatch(new RegExp(`^hid-outreach:lock:hid-outreach-send:${UUID_TEXT}$`))
    expect(Object.keys(JSON.parse(value) as object).sort()).toEqual(['tab', 'until'])
  }
  expect(document.cookie).toBe('')
})

function renderPage() {
  return renderDept(<Outreach />)
}

async function press(button: HTMLElement) {
  button.focus()
  await act(async () => { fireEvent.click(button) })
}

const casesList = () => screen.findByRole('list', { name: 'Registrations' })
const campaignsList = () => screen.findByRole('list', { name: 'Campaigns' })
const heading = () => screen.getByRole('heading', { level: 1 })
/** A card's one button, named by everything on it: the person first. */
const card = (scope: HTMLElement, name: string) => within(scope).getByRole('button', { name: new RegExp(`^${name}(?![0-9])`) })
const queryCard = (scope: HTMLElement, name: string) => within(scope).queryByRole('button', { name: new RegExp(`^${name}(?![0-9])`) })
/** Shows the registrations in one tab of the list. */
async function showTab(name: 'Waiting to link' | 'Linked' | 'All') {
  const tabs = await screen.findByRole('navigation', { name: 'Show registrations' })
  await press(within(tabs).getByRole('button', { name: new RegExp(`^${name}`) }))
}
/** The card a card header's heading titles. */
const cardOf = (title: HTMLElement) => title.parentElement!.parentElement!.parentElement!.parentElement as HTMLElement
const alertTexts = () => screen.queryAllByRole('alert').map(alert => alert.textContent ?? '')

describe('who can open Outreach', () => {
  it('refuses a membership with no outreach read permission, and reads nothing', async () => {
    session.permissions = ['outreach.registration.write', 'outreach.campaign.write']
    renderPage()
    // Today's heading, and in plain words that Outreach isn't available yet: no permission is named (owner's rule).
    expect(heading().textContent).toBe('Outreach unavailable')
    expect(screen.getByText(NO_OUTREACH)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/permission|membership|outreach\.(campaign|registration)\.read|Ask your facility administrator/i)
    expect(screen.queryByRole('button', { name: 'New registration' })).toBeNull()
    expect(api.outreachCases).not.toHaveBeenCalled()
    expect(api.outreachCampaigns).not.toHaveBeenCalled()
  })

  /*
   * Who reads the refusal makes no difference (the owner's answer of 2 November): as for Document OCR, everyone is told
   * Outreach isn't available at the facility yet, and nobody is told to ask anyone, to wait for the check, or to add
   * someone. On hid-system main no role has held any Outreach permission since migration 0091, so the facility
   * administrator could not give it. On Novu a self-signed-up facility's administrator does hold Outreach, and their
   * staff without it still read the same sentence: the owner chose one sentence for everyone.
   */
  describe('by who reads it', () => {
    /** A self-signed-up facility's administrator whose role here holds no Outreach (fictional: on Novu theirs holds it, P4b SPEC 3.3). */
    const ADMINISTRATOR = ['organization.manage', 'workforce.manage', 'audit.read']
    beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1') })

    /** The refusal as `permissions` reads it, at a facility that signed itself up when `selfService` says so. */
    function refusalAs(permissions: string[], selfService?: { review: string; organizationType: string }) {
      session.permissions = permissions
      session.selfService = selfService
      renderPage()
      expect(heading().textContent).toBe('Outreach unavailable')
      // No permission, code or address, and nobody to ask, whoever reads it.
      expect(document.body.textContent).not.toMatch(/permission|membership|workforce|outreach\.|_|\/provider/i)
      expect(document.body.textContent).not.toMatch(/Ask your facility administrator|Staff page|opens once|doesn’t include/)
      expect(api.outreachCases).not.toHaveBeenCalled()
      expect(api.outreachCampaigns).not.toHaveBeenCalled()
      return document.querySelector('.hid-ehr-state-message')?.textContent
    }

    it.each(['hospital', 'clinic', 'laboratory', 'pharmacy', 'other'])('the administrator of a checked facility (%s): Outreach isn’t available yet', organizationType => {
      expect(refusalAs(ADMINISTRATOR, { review: 'reviewed', organizationType })).toBe(NO_OUTREACH)
    })

    it.each(['hospital', 'pharmacy'])('the administrator of a facility (%s) Health ID support is still checking: the same', organizationType => {
      expect(refusalAs(['workforce.manage', 'audit.read'], { review: 'pending', organizationType })).toBe(NO_OUTREACH)
    })

    it('anyone else at a checked facility, whose administrator holds Outreach on Novu: the same', () => {
      expect(refusalAs(['ehr.encounter.read'], { review: 'reviewed', organizationType: 'hospital' })).toBe(NO_OUTREACH)
    })

    it('an administrator at a facility Health ID support manages: the same', () => {
      expect(refusalAs(ADMINISTRATOR)).toBe(NO_OUTREACH)
    })

    it.each(['', 'main-v1'])('the administrator of a checked facility on today’s backend (%j): the same', contract => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', contract)
      expect(refusalAs(ADMINISTRATOR, { review: 'reviewed', organizationType: 'hospital' })).toBe(NO_OUTREACH)
    })

    it('says the same at the page’s address as on the page', () => {
      session.permissions = ADMINISTRATOR
      session.selfService = { review: 'reviewed', organizationType: 'clinic' }
      renderDept(<>{outreachPage.refusal}</>)
      expect(document.querySelector('.hid-ehr-state-message')?.textContent).toBe(NO_OUTREACH)
    })
  })

  it('refuses when no facility is being worked at', () => {
    session.facility = 'none'
    renderPage()
    expect(screen.getByRole('alert').textContent).toBe('No facility is selected. Choose the facility you are working at to open Outreach.')
    expect(api.outreachCases).not.toHaveBeenCalled()
  })

  it('with registration read only, lists cases and offers neither campaigns nor a new case', async () => {
    session.permissions = ['outreach.registration.read']
    renderPage()
    expect(card(await casesList(), 'Patient One')).toBeTruthy()
    expect(api.outreachCases).toHaveBeenCalledWith(DEMO_HOSPITAL_ID)
    expect(api.outreachCampaigns).not.toHaveBeenCalled()
    expect(api.outreachCampaignMembers).not.toHaveBeenCalled()
    expect(screen.queryByRole('list', { name: 'Campaigns' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Campaigns' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New registration' })).toBeNull()
  })

  it('with campaign read only, lists campaigns and reads no cases', async () => {
    session.permissions = ['outreach.campaign.read']
    renderPage()
    expect(await campaignsList()).toBeTruthy()
    expect(api.outreachCases).not.toHaveBeenCalled()
    expect(screen.queryByRole('searchbox', { name: 'Search Outreach' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New registration' })).toBeNull()
  })
})

describe('the list', () => {
  it('shows one h1, New registration, the search and the registrations as cards with their next step', async () => {
    renderPage()
    const list = await casesList()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(heading().textContent).toBe('Outreach')
    expect(screen.getByRole('button', { name: 'New registration' })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: 'Search Outreach' }).getAttribute('placeholder')).toBe('Search by name or Health ID')
    // The list opens on who still needs linking.
    const tabs = screen.getByRole('navigation', { name: 'Show registrations' })
    expect(within(tabs).getAllByRole('button').map(tab => [tab.textContent, tab.getAttribute('aria-pressed')]))
      .toEqual([['Waiting to link1', 'true'], ['Linked1', 'false'], ['All2', 'false']])
    const one = card(list, 'Patient One')
    // Who, age and sex, the status in words, and the next step.
    expect(within(one).getByText('34 years · Female · Demo screening week')).toBeTruthy()
    expect(within(one).getByText('Waiting to link')).toBeTruthy()
    expect(within(one).getByText('Next: link their Health ID')).toBeTruthy()
    expect(queryCard(list, 'Patient Two')).toBeNull()
    await showTab('Linked')
    const two = card(await casesList(), 'Patient Two')
    expect(within(two).getByText('Linked')).toBeTruthy()
    expect(within(two).getByText('Done: linked to their Health ID')).toBeTruthy()
    // Export (owner, 13 Nov 2026): made on this device from the list as read, after a privacy note (OutreachExport.test.tsx).
    expect(screen.getByRole('button', { name: 'Export' }).getAttribute('aria-disabled')).toBeNull()
  })

  it('says the list is loading', async () => {
    api.outreachCases.mockReturnValue(new Promise(() => {}))
    renderPage()
    const loading = await screen.findByRole('status', { name: 'Loading registrations' })
    expect(loading.textContent).toBe('Loading registrations…')
  })

  it('says when there are no cases yet, in the classic Outreach section’s words, with its Refresh', async () => {
    api.outreachCases.mockResolvedValue([])
    renderPage()
    // The classic Outreach section's words (staff/routes/Operations.tsx ListState; parity report 3.3-72).
    expect(await screen.findByText('No registration cases')).toBeTruthy()
    expect(screen.getByText('Refresh to check for new work at this facility.')).toBeTruthy()
    expect(screen.queryByText('People you register in the field show here, with what each needs next.')).toBeNull()
    // New registration stays at the top of the page; the empty list offers Refresh, which reads the cases again.
    expect(screen.getAllByRole('button', { name: 'New registration' })).toHaveLength(1)
    const calls = api.outreachCases.mock.calls.length
    const refresh = screen.getAllByRole('button', { name: 'Refresh' })
    expect(refresh).toHaveLength(2)
    fireEvent.click(refresh[1]!)
    await waitFor(() => expect(api.outreachCases.mock.calls.length).toBe(calls + 1))
  })

  it.each([
    ['a refusal, in plain words', new HidApiError(403, 'This membership cannot read registration cases.', { code: 'FORBIDDEN' }), SAID_REFUSED],
    ['a module that is off', new HidApiError(404, 'Not found.', { code: 'API_ROUTE_NOT_FOUND' }), SAID_NOT_TURNED_ON],
    ['a fault between services', new HidApiError(503, 'Upstream.', { code: 'EHR_SERVICE_AUTH_UNAVAILABLE' }), SAID_TRY_SHORTLY],
    // Classic's words (staff/routes/Operations.tsx useFacilityRead; parity report 3.3-72).
    ['an unknown failure', 'offline', 'Work could not be loaded.'],
  ])('says %s when cases cannot be read', async (_name, error, message) => {
    api.outreachCases.mockRejectedValue(error)
    renderPage()
    await waitFor(() => expect(alertTexts().some(text => text.includes(message))).toBe(true))
    expect(alertTexts().find(text => text.includes(message))).toContain('Couldn’t load registrations')
    if (error instanceof HidApiError) expect(document.body.textContent).not.toContain(error.message)
    expect(screen.queryByText('No registration cases')).toBeNull()
  })

  it('says when there are no campaigns, in the classic Outreach section\'s words, with its Refresh', async () => {
    api.outreachCampaigns.mockResolvedValue([])
    renderPage()
    expect(await screen.findByText('No campaigns')).toBeTruthy()
    expect(screen.queryByText('No campaigns yet')).toBeNull()
    expect(screen.getByText('Refresh to check for new work at this facility.')).toBeTruthy()
    expect(screen.queryByText(/Campaigns this facility runs show here|Create a campaign to plan outreach work/)).toBeNull()
  })

  it('says when campaigns cannot be read, in classic’s words', async () => {
    api.outreachCampaigns.mockRejectedValue('offline')
    renderPage()
    // Classic's words (staff/routes/Operations.tsx useFacilityRead; parity report 3.3-72).
    await waitFor(() => expect(alertTexts().some(text => text.includes('Couldn’t load campaigns') && text.includes('Work could not be loaded.'))).toBe(true))
    expect(document.body.textContent).not.toContain('Campaigns could not be loaded')
  })

  it('searches what is loaded without sending anything, and clears the search', async () => {
    renderPage()
    await casesList()
    await showTab('All')
    const reads = api.outreachCases.mock.calls.length
    const search = screen.getByRole('searchbox', { name: 'Search Outreach' })
    fireEvent.change(search, { target: { value: 'two male' } })
    expect(queryCard(await casesList(), 'Patient One')).toBeNull()
    expect(card(await casesList(), 'Patient Two')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'nobody' } })
    expect(screen.getByText('No matching registrations')).toBeTruthy()
    expect(screen.getByText('Check the spelling, or search by another name.')).toBeTruthy()
    // Nor does it find a case by its temporary patient ID, which no screen shows.
    fireEvent.change(search, { target: { value: 'tmp_c0000000' } })
    expect(screen.getByText('No matching registrations')).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Clear search' }))
    expect((search as HTMLInputElement).value).toBe('')
    // The button removed itself: focus is back on the search.
    expect(document.activeElement).toBe(search)
    expect(card(await casesList(), 'Patient One')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
    expect(api.outreachCases).toHaveBeenCalledTimes(reads)
  })

  it('pages a long list 50 at a time', async () => {
    api.outreachCases.mockResolvedValue(Array.from({ length: 51 }, (_, index) => ({
      ...pendingCase, id: `c0a5e000-0000-4000-8000-${String(index).padStart(12, '0')}`, fullName: `Patient ${index + 1}`,
    })))
    renderPage()
    const pages = await screen.findByRole('navigation', { name: 'Registration case pages' })
    expect(within(await casesList()).getAllByRole('listitem')).toHaveLength(50)
    expect(within(pages).getByText('Page 1 of 2')).toBeTruthy()
    const previous = within(pages).getByRole('button', { name: 'Previous page' })
    const next = within(pages).getByRole('button', { name: 'Next page' })
    // Unavailable at the ends, but never disabled, so a button keeps the focus it has.
    expect(previous.getAttribute('aria-disabled')).toBe('true')
    expect(next.getAttribute('aria-disabled')).toBeNull()
    await press(previous)
    expect(within(pages).getByText('Page 1 of 2')).toBeTruthy()
    await press(next)
    expect(within(pages).getByText('Page 2 of 2')).toBeTruthy()
    expect(within(await casesList()).getAllByRole('listitem')).toHaveLength(1)
    expect(next.getAttribute('aria-disabled')).toBe('true')
    expect((next as HTMLButtonElement).disabled).toBe(false)
    expect(document.activeElement).toBe(next)
    await press(next)
    expect(within(pages).getByText('Page 2 of 2')).toBeTruthy()
    expect(previous.getAttribute('aria-disabled')).toBeNull()
  })

  it('reads both lists again on Refresh', async () => {
    renderPage()
    await casesList()
    await campaignsList()
    await press(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(api.outreachCases).toHaveBeenCalledTimes(2))
    expect(api.outreachCampaigns).toHaveBeenCalledTimes(2)
  })

  // The design's Quick view drawer is gone: a card opens the case itself, which shows what the drawer showed.
  it('opens a record from its card, with its saved details and campaign by name', async () => {
    renderPage()
    await press(card(await casesList(), 'Patient One'))
    expect(heading().textContent).toBe('Patient One')
    expect(document.activeElement).toBe(heading())
    const saved = cardOf(screen.getByRole('heading', { name: 'Registration' }))
    // Its temporary patient ID (tmp_ and a UUID) is no number anyone uses, so no screen shows it (owner's answer on IDs).
    expect(within(saved).queryByText('Temporary patient ID')).toBeNull()
    expect(document.body.textContent).not.toMatch(/tmp_|c0000000-0000-4000-8000-000000000001/)
    // The campaign the case was registered under, by name.
    expect(within(saved).getByText('Demo screening week')).toBeTruthy()
  })

  it('offers every control as a native button or field that the keyboard reaches', async () => {
    renderPage()
    await casesList()
    await campaignsList()
    const page = document.querySelector('.hid-ehr-dept') as HTMLElement
    for (const control of page.querySelectorAll<HTMLElement>('button, input, select, textarea, a')) {
      expect(['BUTTON', 'INPUT']).toContain(control.tagName)
      expect(control.getAttribute('tabindex')).not.toBe('-1')
      if (control instanceof HTMLButtonElement) expect(control.type).toBe('button')
    }
  })
})

/**
 * GAP-L93, OUTREACH-01: Identity does not authorize outreach.campaign.write until campaign
 * governance is decided, so creating a campaign, changing its status and adding a member always
 * answer 400. The page offers none of them; campaigns and members can be read.
 */
describe('campaigns, read only', () => {
  it('offers no campaign create, status or member control on an Outreach without campaign management, even with outreach.campaign.write', async () => {
    renderPage()
    const list = await campaignsList()
    expect(card(list, 'Demo screening week')).toBeTruthy()
    // Each status in plain words, never its code.
    expect(within(card(list, 'Demo follow-up')).getByText('Not started')).toBeTruthy()
    expect(within(card(list, 'Demo screening week')).getByText('Running')).toBeTruthy()
    expect(within(list).queryByText('planned')).toBeNull()
    expect(within(list).queryByText('active')).toBeNull()
    for (const name of [/create campaign/i, /activate/i, /close campaign/i, /add member/i, /new campaign/i]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    // Outreach was asked whether it serves campaign management (404: not yet), once.
    expect(api.outreachCampaignGovernance.mock.calls).toEqual([[DEMO_HOSPITAL_ID]])
    // Every campaign's members are read as it is listed, and nothing else is reached for.
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(4))
    for (const id of ['campaign-1', 'campaign-2', 'campaign-3', 'campaign-4']) expect(api.outreachCampaignMembers).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, id)
  })

  it('opens a campaign as a read-only record with its members', async () => {
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    expect(heading().textContent).toBe('Demo screening week')
    expect(document.activeElement).toBe(heading())
    expect(screen.getByRole('heading', { name: 'Saved record' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Available actions' })).toBeTruthy()
    expect(screen.getByText('Nothing else to do here.')).toBeTruthy()
    expect(within(screen.getByRole('heading', { name: 'Saved record' }).closest('section') as HTMLElement)
      .getByText('Status').nextElementSibling?.textContent).toBe('Running')
    const members = screen.getByRole('heading', { name: 'Members' }).closest('section') as HTMLElement
    expect(await within(members).findByText('Team member')).toBeTruthy()
    expect(within(members).getByText(/^Added \d{1,2} Jan 2026, \d{2}:\d{2}$/)).toBeTruthy()
    expect(within(members).queryByText(/Reference|membersh/)).toBeNull()
    expect(within(members).queryByText(/^Membership /)).toBeNull()
    expect(within(members).getByText('Health worker')).toBeTruthy()
    // Nothing to change; only Export, of this campaign's registrations (OutreachExport.test.tsx), and its registrations to open.
    const registrations = await screen.findByRole('list', { name: 'Registrations in Demo screening week' })
    expect(within(registrations).getAllByRole('button').map(button => button.textContent)).toEqual([expect.stringMatching(/^Patient One/)])
    expect(screen.getAllByRole('button').filter(button => !registrations.contains(button))
      .map(button => button.getAttribute('aria-label') ?? button.textContent).sort()).toEqual(['Back to list', 'Export'])
    // Back to the list, focus returns to the campaign opened.
    await press(screen.getByRole('button', { name: 'Back to list' }))
    expect(document.activeElement).toBe(card(await campaignsList(), 'Demo screening week'))
  })

  // Phone round 2 (m4): on a phone the registrations are what a campaign is opened for, so they come before its details.
  it('shows a campaign’s registrations before its saved record and members', async () => {
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    const registrations = await screen.findByRole('heading', { name: 'Registrations' })
    for (const later of ['Saved record', 'Members']) {
      expect(registrations.compareDocumentPosition(screen.getByRole('heading', { name: later })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  // Phone round 2 (m5): the campaign's name is its heading, said once; not again in its record or on its registrations.
  it('says the campaign’s name once inside it, as its heading', async () => {
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    const registrations = await screen.findByRole('list', { name: 'Registrations in Demo screening week' })
    expect(within(registrations).getByText('34 years · Female')).toBeTruthy()
    expect(screen.getAllByText('Demo screening week')).toEqual([heading()])
    const saved = screen.getByRole('heading', { name: 'Saved record' }).closest('section') as HTMLElement
    expect(within(saved).queryByText('Name')).toBeNull()
  })

  // Phone round 2 (m3): a long campaign name wraps inside its text, so the status and chevron stay on its row.
  it('keeps a campaign row on one line, its name wrapping beside the status and chevron', async () => {
    renderPage()
    const row = card(await campaignsList(), 'Demo screening week')
    expect(row.className.split(' ')).not.toContain('flex-wrap')
    expect((row.firstElementChild as HTMLElement).className.split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'flex-1']))
    expect(within(row).getByText('Running').className.split(' ')).toContain('shrink-0')
  })

  // Phone round 2 (m2): a registration opened from a campaign goes back to the campaign, and both its ways back say so.
  it('names both ways back from a registration opened in a campaign “Back to campaign”, and they go there', async () => {
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    const registrations = await screen.findByRole('list', { name: 'Registrations in Demo screening week' })
    await press(within(registrations).getAllByRole('button')[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: 'Patient One' })).toBeTruthy()
    const backs = screen.getAllByRole('button', { name: 'Back to campaign' })
    expect(backs).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Back to list' })).toBeNull()
    await press(backs[1]!)
    expect(heading().textContent).toBe('Demo screening week')
  })

  // A campaign role the page has no word for is never shown by its code (parity report 3.1 #16).
  it.each(['field_supervisor', 'constructor'])('reads “Member” for a campaign role it has no word for (%s)', async role => {
    api.outreachCampaignMembers.mockImplementation(async (_facilityId: string, campaignId: string) =>
      [{ id: `${campaignId}-other`, campaignId, membershipId: 'membership-demo-9', role, createdAt: '2026-01-02T00:00:00.000Z' }])
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    const members = screen.getByRole('heading', { name: 'Members' }).closest('section') as HTMLElement
    expect(await within(members).findByText('Member')).toBeTruthy()
    expect(members.textContent).not.toMatch(/field.supervisor|constructor|function/i)
  })

  it('says when a campaign has no members, and when its members cannot be read, with a retry', async () => {
    api.outreachCampaignMembers.mockImplementation(async (_facilityId: string, campaignId: string) => {
      if (campaignId === 'campaign-2') throw new HidApiError(403, 'Members of this campaign cannot be read here.', { code: 'FORBIDDEN' })
      return []
    })
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    expect(await screen.findByText('No members')).toBeTruthy()
    // The classic Outreach section's empty list (staff/routes/Operations.tsx ListState; parity report 3.3-72): its line and Refresh.
    const members = screen.getByRole('heading', { name: 'Members' }).closest('section') as HTMLElement
    expect(within(members).getByText('Refresh to check for new work at this facility.')).toBeTruthy()
    expect(members.textContent).not.toContain('No facility memberships are listed for this campaign.')
    const first = api.outreachCampaignMembers.mock.calls.filter(call => call[1] === 'campaign-1').length
    await press(within(members).getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(api.outreachCampaignMembers.mock.calls.filter(call => call[1] === 'campaign-1')).toHaveLength(first + 1))
    await press(screen.getByRole('button', { name: 'Back to list' }))
    await press(card(await campaignsList(), 'Demo follow-up'))
    expect((await screen.findByRole('alert')).textContent).toContain(SAID_REFUSED)
    expect(document.body.textContent).not.toContain('Members of this campaign cannot be read here.')
    const reads = api.outreachCampaignMembers.mock.calls.filter(call => call[1] === 'campaign-2').length
    await press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(api.outreachCampaignMembers.mock.calls.filter(call => call[1] === 'campaign-2')).toHaveLength(reads + 1))
  })
})

describe('the classic Outreach section’s words for a campaign’s lists (parity report 3.3-72)', () => {
  it('says “Work could not be loaded.” when a campaign’s members cannot be read for an unknown reason', async () => {
    api.outreachCampaignMembers.mockRejectedValue('offline')
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    await waitFor(() => expect(alertTexts().some(text => text.includes('Work could not be loaded.'))).toBe(true))
    expect(document.body.textContent).not.toContain('Campaign members could not be loaded')
  })

  it('says a campaign with no registrations in classic’s words, with its Refresh', async () => {
    api.outreachCasesPage.mockImplementation(async (_facilityId: string, query: { campaignId?: string } = {}) =>
      ({ items: query.campaignId ? [] : await api.outreachCases(DEMO_HOSPITAL_ID), nextCursor: null }))
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    const registrations = (await screen.findByRole('heading', { name: 'Registrations' })).closest('section') as HTMLElement
    expect(await within(registrations).findByText('No registration cases')).toBeTruthy()
    expect(within(registrations).getByText('Refresh to check for new work at this facility.')).toBeTruthy()
    expect(registrations.textContent).not.toContain('People registered into this campaign show here.')
    const reads = api.outreachCasesPage.mock.calls.length
    await press(within(registrations).getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(api.outreachCasesPage.mock.calls.length).toBeGreaterThan(reads))
  })
})

/** The New registration form. */
async function openNew() {
  await press(await screen.findByRole('button', { name: 'New registration' }))
  return screen.getByRole('button', { name: 'Save registration' }).closest('form') as HTMLFormElement
}

function fill(form: HTMLElement, values: { fullName?: string; sex?: string; age?: string; phone?: string; notes?: string; campaign?: string }) {
  const set = (label: RegExp, value: string | undefined) => { if (value !== undefined) fireEvent.change(within(form).getByLabelText(label), { target: { value } }) }
  set(/^Campaign/, values.campaign); set(/^Full name/, values.fullName); set(/^Sex/, values.sex); set(/^Age/, values.age); set(/^Phone/, values.phone)
  set(/^Notes for the team/, values.notes)
  return within(form).getByRole('button', { name: /^(Save registration|Saving…)$/ })
}

/** The form's header Back to list (Cancel at its foot does the same). */
const formBack = () => screen.getByRole('button', { name: 'Back to list' })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const commands = () => api.createOutreachCase.mock.calls.map(call => call[2] as { localCommandId: string; temporaryPatientId: string })
const createdCase = { ...pendingCase, id: 'c0a5e000-0000-4000-8000-0000000000aa', fullName: 'Patient One', campaignId: undefined, rowVersion: 1 }

describe('creating a registration case', () => {
  it('opens the form in three steps, its heading focused, with the required fields marked and required', async () => {
    renderPage()
    const form = await openNew()
    expect(heading().textContent).toBe('New registration')
    expect(document.activeElement).toBe(heading())
    expect(form.noValidate).toBe(true)
    expect(within(form).getAllByRole('heading', { level: 3 }).map(step => step.textContent))
      .toEqual(['Who they are', 'How to reach them', 'Campaign and notes'])
    const marked = Array.from(form.querySelectorAll('label')).filter(label => label.querySelector('[aria-hidden="true"]')?.textContent === ' *')
    expect(marked.map(label => label.textContent)).toEqual(['Full name *', 'Sex *', 'Age in years *'])
    for (const label of marked) expect((document.getElementById(label.htmlFor) as HTMLInputElement).required).toBe(true)
    expect((within(form).getByLabelText(/^Sex/) as HTMLSelectElement).value).toBe('unknown')
    expect(within(form).getByRole('button', { name: 'Save registration' }).getAttribute('type')).toBe('submit')
  })

  it('offers only active registration campaigns this membership belongs to', async () => {
    renderPage()
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(4))
    const form = await openNew()
    const select = within(form).getByLabelText(/^Campaign/) as HTMLSelectElement
    await waitFor(() => expect(Array.from(select.options).map(option => option.textContent)).toEqual(['No campaign', 'Demo screening week']))
    expect(document.getElementById(select.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe('Only active registration campaigns you belong to are listed.')
  })

  it('has no campaign field without campaign read permission', async () => {
    session.permissions = ['outreach.registration.read', 'outreach.registration.write']
    renderPage()
    const form = await openNew()
    expect(within(form).queryByLabelText(/^Campaign/)).toBeNull()
  })

  it('sends the case with a new command, then opens the case made and reads the cases again', async () => {
    api.createOutreachCase.mockResolvedValue(createdCase)
    renderPage()
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(4))
    const form = await openNew()
    await waitFor(() => expect(within(form).getAllByRole('option', { name: 'Demo screening week' })).toHaveLength(1))
    await press(fill(form, { campaign: 'campaign-1', fullName: '  Patient One ', sex: 'female', age: '34', phone: ' 0800 000 0000 ', notes: '  Met at the market clinic ' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    expect(api.createOutreachCase.mock.calls[0]!.slice(0, 2)).toEqual([DEMO_HOSPITAL_ID, { campaignId: 'campaign-1', fullName: 'Patient One', sex: 'female',
      ageYears: 34, phone: '0800 000 0000', operationalNotes: 'Met at the market clinic' }])
    expect(commands()[0]!.localCommandId).toMatch(UUID)
    expect(commands()[0]!.temporaryPatientId).toMatch(/^tmp_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    await waitFor(() => expect(heading().textContent).toBe('Patient One'))
    expect(document.activeElement).toBe(heading())
    // Said in the page's status region, mounted throughout, and shown as a banner.
    const status = document.getElementById('outreach-status')!
    expect(status.getAttribute('role')).toBe('status')
    expect(status.textContent).toBe('Registration case created. It stays pending until it is linked to a verified Health ID patient.')
    expect(screen.getByText('Registration saved')).toBeTruthy()
    expect(screen.getByText('They have a temporary record. Link it to their Health ID when you find it.')).toBeTruthy()
    await waitFor(() => expect(api.outreachCases).toHaveBeenCalledTimes(2))
  })

  it('keeps one status region mounted through the views, and says a created case whatever its status', async () => {
    api.createOutreachCase.mockResolvedValue({ ...createdCase, status: 'identity_resolved' })
    renderPage()
    await casesList()
    const status = document.getElementById('outreach-status')!
    expect(status.getAttribute('role')).toBe('status')
    expect(status.textContent).toBe('')
    await press(fill(await openNew(), { fullName: 'Patient One', age: '34' }))
    await waitFor(() => expect(heading().textContent).toBe('Patient One'))
    expect(document.getElementById('outreach-status')).toBe(status)
    expect(within(status).getByText('Registration case created. Its status is linked.')).toBeTruthy()
    expect(screen.getByText('Registration saved')).toBeTruthy()
    expect(screen.getByText('Its status is linked.')).toBeTruthy()
    // Sending the next case clears what the last one said.
    api.createOutreachCase.mockReturnValue(new Promise(() => {}))
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(document.getElementById('outreach-status')).toBe(status)
    await press(fill(await openNew(), { fullName: 'Patient Two', age: '51' }))
    await waitFor(() => expect(status.textContent).toBe(''))
  })

  it('keeps the user on the form while the case is sent, so its answer is not lost', async () => {
    let answer: (value: unknown) => void = () => {}
    api.createOutreachCase.mockReturnValue(new Promise(resolve => { answer = resolve }))
    renderPage()
    await press(fill(await openNew(), { fullName: 'Patient One', age: '34' }))
    const back = formBack()
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    expect(back.getAttribute('aria-disabled')).toBe('true')
    expect(cancel.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('button', { name: 'Saving…' }).getAttribute('aria-busy')).toBe('true')
    await press(back)
    await press(cancel)
    expect(heading().textContent).toBe('New registration')
    expect(document.activeElement).toBe(cancel)
    await act(async () => { answer(createdCase) })
    await waitFor(() => expect(heading().textContent).toBe('Patient One'))
    expect(document.getElementById('outreach-status')!.textContent).toContain('Registration case created.')
  })

  it('keeps the user on the form while a refused case is sent, and says the refusal there', async () => {
    let refuse: (reason: unknown) => void = () => {}
    api.createOutreachCase.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject }))
    renderPage()
    await press(fill(await openNew(), { fullName: 'Patient One', age: '34' }))
    await press(formBack())
    await act(async () => { refuse(new HidApiError(400, 'Some details were refused.', {
      code: 'VALIDATION_FAILED', details: [{ field: 'fullName', messages: ['fullName must be shorter than or equal to 200 characters'] }] })) })
    expect((await screen.findByRole('alert')).textContent).toBe(SAID_FIELDS_REFUSED)
    expect(document.body.textContent).not.toContain('Some details were refused.')
    expect(heading().textContent).toBe('New registration')
    expect(formBack().getAttribute('aria-disabled')).toBeNull()
  })

  it('sends nothing but a campaign it is offered: no campaign by default', async () => {
    api.createOutreachCase.mockResolvedValue(createdCase)
    renderPage()
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', age: '0' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    expect(api.createOutreachCase.mock.calls[0]![1]).toEqual({ campaignId: undefined, fullName: 'Patient One', sex: 'unknown', ageYears: 0,
      phone: undefined, operationalNotes: undefined })
  })

  it('keeps a case that could not be sent (no signal) on this device, and sends the same command again on Send now', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'The network request failed.', { code: 'NETWORK_ERROR' }))
    renderPage()
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', sex: 'female', age: '34' }))
    // Coordinator decision A (owner, 14 Dec 2026): a hospital's outreach team keeps it on this device, as an outreach group does.
    const panel = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(document.body.textContent).toContain('No connection: Patient One’s registration is saved on this device.')
    expect(document.body.textContent).not.toContain('The network request failed.')
    api.createOutreachCase.mockResolvedValueOnce(createdCase)
    await press(within(panel).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(2))
    expect(commands()[1]).toEqual(commands()[0])
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Saved on this device' })).toBeNull())
  })

  it('sends a new command for a different case, and for the next case once one is created', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(400, 'Some details were refused.', { code: 'VALIDATION_FAILED' }))
    renderPage()
    let form = await openNew()
    await press(fill(form, { fullName: 'Patient One', sex: 'female', age: '34' }))
    await screen.findByRole('alert')
    // A different case: the age was mistyped.
    api.createOutreachCase.mockResolvedValueOnce(createdCase)
    await press(fill(form, { age: '43' }))
    await waitFor(() => expect(heading().textContent).toBe('Patient One'))
    // The next case, though its details match the last: from the case made, "Next person".
    aSecondLater()
    await press(screen.getByRole('button', { name: 'Next person' }))
    form = screen.getByRole('button', { name: 'Save registration' }).closest('form') as HTMLFormElement
    api.createOutreachCase.mockResolvedValueOnce(createdCase)
    await press(fill(form, { fullName: 'Patient One', sex: 'female', age: '43' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(3))
    const [first, second, third] = commands()
    expect(second!.localCommandId).not.toBe(first!.localCommandId)
    expect(second!.temporaryPatientId).not.toBe(first!.temporaryPatientId)
    expect(third!.localCommandId).not.toBe(second!.localCommandId)
  })

  it('says each field Outreach refused, by name', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(400, 'Some details were refused.', {
      code: 'VALIDATION_FAILED', details: [{ field: 'fullName', messages: ['fullName must be shorter than or equal to 200 characters'] }],
    }))
    renderPage()
    await press(fill(await openNew(), { fullName: 'Patient One', age: '34' }))
    expect((await screen.findByRole('alert')).textContent).toBe(SAID_FIELDS_REFUSED)
    expect(document.body.textContent).not.toContain('Full name must be')
  })

  it('says a failure with no words of its own plainly', async () => {
    api.createOutreachCase.mockRejectedValueOnce('offline')
    renderPage()
    await press(fill(await openNew(), { fullName: 'Patient One', age: '34' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Registration case could not be created.')
  })

  it.each([
    ['Notes for the team', { notes: '  ab ' }, 'outreach-case-notes', 'Enter at least 3 characters, or leave this blank.'],
    // Outreach reads a phone number as E.164 (CreateRegistrationCaseDto normalizeOutreachPhone) and refuses anything else.
    ['Phone', { phone: ' 12 ' }, 'outreach-case-phone', 'Enter a mobile number with 11 digits starting with 0, or starting with +234.'],
    ['a phone number with no leading 0', { phone: '8031234567' }, 'outreach-case-phone', 'Enter a mobile number with 11 digits starting with 0, or starting with +234.'],
    ['an empty full name', { fullName: '   ' }, 'outreach-case-name', 'Complete this field.'],
    ['an empty age', { age: '' }, 'outreach-case-age', 'Complete this field.'],
    ['an age over 130', { age: '131' }, 'outreach-case-age', 'Enter an age in whole years, from 0 to 130.'],
    ['an age below 0', { age: '-1' }, 'outreach-case-age', 'Enter an age in whole years, from 0 to 130.'],
    ['an age in part years', { age: '4.5' }, 'outreach-case-age', 'Enter an age in whole years, from 0 to 130.'],
  ])('refuses %s as Outreach would, at the field', async (_name, values, id, message) => {
    renderPage()
    await press(fill(await openNew(), { fullName: 'Patient One', sex: 'female', age: '34', ...values }))
    const field = document.getElementById(id)!
    await waitFor(() => expect(document.activeElement).toBe(field))
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent).toBe(message)
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it('marks every refused field at once, focus on the first, and clears them once corrected', async () => {
    api.createOutreachCase.mockResolvedValue(createdCase)
    renderPage()
    const form = await openNew()
    await press(fill(form, { fullName: '', age: '', phone: '1' }))
    const name = document.getElementById('outreach-case-name')!
    await waitFor(() => expect(document.activeElement).toBe(name))
    for (const id of ['outreach-case-name', 'outreach-case-age', 'outreach-case-phone']) {
      expect(document.getElementById(id)!.getAttribute('aria-invalid')).toBe('true')
    }
    expect(document.getElementById('outreach-case-notes')!.getAttribute('aria-invalid')).toBeNull()
    await press(fill(form, { fullName: 'Patient One', age: '34', phone: '' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
  })

  // Refused from Save registration, focus moves to the field, whose description says why. Refused from Enter in that
  // field, focus cannot move, so the refusal is an alert there, new each time.
  it('says a refusal made from Enter in the refused field itself as an alert', async () => {
    renderPage()
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', sex: 'female', age: '34', phone: ' 12 ' }))
    const phone = document.getElementById('outreach-case-phone')!
    await waitFor(() => expect(document.activeElement).toBe(phone))
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { fireEvent.submit(form) })
    const message = 'Enter a mobile number with 11 digits starting with 0, or starting with +234.'
    const first = await screen.findByRole('alert')
    expect(first.textContent).toBe(message)
    await act(async () => { fireEvent.submit(form) })
    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first))
    expect(screen.getByRole('alert').textContent).toBe(message)
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })

  it.each(['Back to list', 'Cancel'])('goes back to the list from %s without sending anything', async name => {
    renderPage()
    await openNew()
    await press(screen.getByRole('button', { name }))
    expect(heading().textContent).toBe('Outreach')
    expect(document.activeElement).toBe(heading())
    expect(api.createOutreachCase).not.toHaveBeenCalled()
  })
})

async function openCase(name = 'Patient One') {
  await press(card(await casesList(), name))
}

const linkOpener = () => screen.getByRole('button', { name: 'Link existing patient', expanded: false })
/** The case's details card. */
const registration = () => cardOf(screen.getByRole('heading', { name: 'Registration' }))

/** Fills the link form and sends it, then answers the confirm sheet (Link patient, or Cancel). */
async function link(healthId: string, reason: string, answer: 'Link patient' | 'Cancel' = 'Link patient') {
  const form = screen.getByRole('form', { name: 'Link existing patient' })
  fireEvent.change(within(form).getByLabelText(/^Health ID/), { target: { value: healthId } })
  fireEvent.change(within(form).getByLabelText(/^How you know/), { target: { value: reason } })
  await press(within(form).getByRole('button', { name: 'Link existing patient' }))
  const sheet = await screen.findByRole('dialog', { name: 'Confirm the link' })
  await press(within(sheet).getByRole('button', { name: answer }))
  return form
}

describe('a registration case', () => {
  it('opens as the case view, its heading focused, with its next step', async () => {
    renderPage()
    await openCase()
    expect(heading().textContent).toBe('Patient One')
    expect(document.activeElement).toBe(heading())
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    // When it was registered, never its ID.
    expect(screen.getByText(/^Registered \d{1,2} \w{3} \d{4}, \d{2}:\d{2}$/)).toBeTruthy()
    expect(screen.queryByText(/c0a5e000/)).toBeNull()
    expect(within(registration()).getAllByRole('term').map(term => term.textContent)).toEqual(['Full name', 'Age', 'Sex', 'Status', 'Campaign', 'Created'])
    expect(within(registration()).getByText('34 years')).toBeTruthy()
    expect(within(registration()).getByText('Demo screening week')).toBeTruthy()
    expect(screen.getAllByText('Waiting to link').length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: 'Next step: link their Health ID' })).toBeTruthy()
    expect(linkOpener()).toBeTruthy()
  })

  it('opens the link form in place, and closes it again on Cancel', async () => {
    renderPage()
    await openCase()
    const opener = linkOpener()
    const controls = opener.getAttribute('aria-controls')
    await press(opener)
    const form = screen.getByRole('form', { name: 'Link existing patient' }) as HTMLFormElement
    expect(controls).toBe(form.id)
    expect(within(form).getByLabelText(/^Health ID/)).toBeTruthy()
    expect(within(form).getByLabelText(/^How you know it’s the same person/)).toBeTruthy()
    expect(form.noValidate).toBe(true)
    await press(within(form).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('form', { name: 'Link existing patient' })).toBeNull()
    expect(linkOpener()).toBeTruthy()
  })

  it('asks to confirm the person before linking, and sends nothing when cancelled', async () => {
    renderPage()
    await openCase()
    await press(linkOpener())
    fireEvent.change(screen.getByLabelText(/^Health ID/), { target: { value: HID } })
    fireEvent.change(screen.getByLabelText(/^How you know/), { target: { value: 'Same name and phone as the record' } })
    await press(screen.getByRole('button', { name: 'Link existing patient' }))
    const sheet = await screen.findByRole('dialog', { name: 'Confirm the link' })
    expect(within(sheet).getByText('Patient One')).toBeTruthy()
    expect(within(sheet).getByText(/^34 years · Female · registered \d{1,2} \w{3} \d{4}, \d{2}:\d{2}$/)).toBeTruthy()
    // The person Identity holds under that Health ID, by name and date of birth only: never their record's ID.
    expect(within(sheet).getByText('Patient One Demo')).toBeTruthy()
    expect(within(sheet).getByText('4 Mar 1992')).toBeTruthy()
    expect(document.body.textContent).not.toContain(PATIENT)
    await press(within(sheet).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.linkExistingOutreachCase).not.toHaveBeenCalled()
    expect(screen.getByRole('form', { name: 'Link existing patient' })).toBeTruthy()
  })

  it('sends the patient, the case and its version, and the reason, then reads the cases again and says so', async () => {
    api.outreachCases.mockResolvedValueOnce([pendingCase, resolvedCase]).mockResolvedValue([{ ...pendingCase, status: 'identity_resolved', rowVersion: 4 }, resolvedCase])
    api.linkExistingOutreachCase.mockResolvedValue({ ...pendingCase, status: 'identity_resolved', rowVersion: 4 })
    renderPage()
    await openCase()
    await press(linkOpener())
    await link(` ${HID.toLowerCase()} `, ' Same name, age and phone as the Health ID record ')
    await waitFor(() => expect(api.linkExistingOutreachCase).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, pendingCase, PATIENT,
      'Same name, age and phone as the Health ID record'))
    const status = document.getElementById(`outreach-case-status-${CASE_ID}`)!
    expect(status.getAttribute('role')).toBe('status')
    await waitFor(() => expect(status.textContent).toBe('Existing patient linked.'))
    expect(api.outreachCases).toHaveBeenCalledTimes(2)
    // Linked: the link is no longer offered, and focus, lost with the form, is on what was done.
    const done = await screen.findByRole('heading', { name: 'Patient linked' })
    expect(screen.queryByRole('button', { name: 'Link existing patient' })).toBeNull()
    expect(within(registration()).getByText('Linked')).toBeTruthy()
    expect(screen.queryByText('Waiting to link')).toBeNull()
    expect(document.activeElement).toBe(done)
  })

  it('sends nothing without a patient ID, or with a reason under 8 characters', async () => {
    renderPage()
    await openCase()
    await press(linkOpener())
    const form = screen.getByRole('form', { name: 'Link existing patient' })
    const submit = within(form).getByRole('button', { name: 'Link existing patient' })
    await press(submit)
    const patient = within(form).getByLabelText(/^Health ID/)
    await waitFor(() => expect(document.activeElement).toBe(patient))
    expect(document.getElementById(patient.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Complete this field.')
    const reason = within(form).getByLabelText(/^How you know/)
    expect(reason.getAttribute('aria-invalid')).toBe('true')

    fireEvent.change(patient, { target: { value: HID } })
    fireEvent.change(reason, { target: { value: ' short  ' } })
    await press(submit)
    await waitFor(() => expect(document.activeElement).toBe(reason))
    expect(reason.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(reason.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Enter at least 8 characters.')
    expect(patient.getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.linkExistingOutreachCase).not.toHaveBeenCalled()
  })

  it.each([
    ['a version conflict', new HidApiError(409, 'This registration case has changed. Refresh it and try again.', { code: 'VERSION_CONFLICT' }), SAID_CHANGED],
    ['a patient this membership may not open', new HidApiError(403, 'You do not have access to this patient.', { code: 'FORBIDDEN' }), SAID_REFUSED],
    ['an unknown failure', 'offline', 'Patient could not be linked. Verify access and refresh the case.'],
  ])('says %s, keeps the form, and reads the case again for the next attempt', async (_name, error, message) => {
    api.linkExistingOutreachCase.mockRejectedValue(error)
    renderPage()
    await openCase()
    await press(linkOpener())
    const form = await link(HID, 'Same name and phone as the record')
    expect((await within(form).findByRole('alert')).textContent).toBe(message)
    if (error instanceof HidApiError) expect(document.body.textContent).not.toContain(error.message)
    expect(within(form).getByText('The case has been read again, so a retry uses its latest version. Check the details, then retry using the same button. No success is reported until saved.')).toBeTruthy()
    expect(screen.queryByText('Patient linked')).toBeNull()
    await waitFor(() => expect(api.outreachCases).toHaveBeenCalledTimes(2))
    // The form keeps what was entered.
    expect((within(form).getByLabelText(/^Health ID/) as HTMLInputElement).value).toBe(HID)
  })

  it('retries a link refused for a stale version with the version read since', async () => {
    api.outreachCases.mockResolvedValueOnce([pendingCase, resolvedCase]).mockResolvedValue([{ ...pendingCase, rowVersion: 4 }, resolvedCase])
    api.linkExistingOutreachCase.mockRejectedValueOnce(new HidApiError(409, 'This registration case has changed. Refresh it and try again.', { code: 'VERSION_CONFLICT' }))
    api.linkExistingOutreachCase.mockResolvedValueOnce({ ...pendingCase, status: 'identity_resolved', rowVersion: 5 })
    renderPage()
    await openCase()
    await press(linkOpener())
    const form = await link(HID, 'Same name and phone as the record')
    await within(form).findByRole('alert')
    await waitFor(() => expect(api.outreachCases).toHaveBeenCalledTimes(2))
    const submit = within(form).getByRole('button', { name: 'Link existing patient' })
    await waitFor(() => expect(submit.getAttribute('aria-busy')).toBeNull())
    await press(submit)
    await press(within(await screen.findByRole('dialog', { name: 'Confirm the link' })).getByRole('button', { name: 'Link patient' }))
    await waitFor(() => expect(api.linkExistingOutreachCase).toHaveBeenCalledTimes(2))
    expect((api.linkExistingOutreachCase.mock.calls[0]![1] as { rowVersion: number }).rowVersion).toBe(3)
    expect((api.linkExistingOutreachCase.mock.calls[1]![1] as { rowVersion: number }).rowVersion).toBe(4)
  })

  it('still says a refusal once the case, read again, no longer offers the link', async () => {
    api.outreachCases.mockResolvedValueOnce([pendingCase, resolvedCase]).mockResolvedValue([{ ...pendingCase, status: 'identity_resolved', rowVersion: 4 }, resolvedCase])
    api.linkExistingOutreachCase.mockRejectedValue(new HidApiError(409, 'This registration case has already been resolved.', { code: 'VERSION_CONFLICT' }))
    renderPage()
    await openCase()
    await press(linkOpener())
    await link(HID, 'Same name and phone as the record')
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Link existing patient' })).toBeNull())
    expect(screen.getByRole('alert').textContent).toBe(SAID_CHANGED)
    expect(document.body.textContent).not.toContain('This registration case has already been resolved.')
    expect(screen.getByRole('heading', { name: 'Already linked' })).toBeTruthy()
    expect(screen.queryByText('Patient linked')).toBeNull()
  })

  it('keeps the user on the case while a link is sent', async () => {
    let answer: (value: unknown) => void = () => {}
    api.linkExistingOutreachCase.mockReturnValue(new Promise(resolve => { answer = resolve }))
    renderPage()
    await openCase()
    await press(linkOpener())
    await link(HID, 'Same name and phone as the record')
    // The arrow at the top-left and "Back to list" at the end of the case both hold.
    const backs = screen.getAllByRole('button', { name: 'Back to list' })
    expect(backs).toHaveLength(2)
    for (const back of backs) {
      expect(back.getAttribute('aria-disabled')).toBe('true')
      await press(back)
      expect(heading().textContent).toBe('Patient One')
    }
    await act(async () => { answer({ ...pendingCase, status: 'identity_resolved', rowVersion: 4 }) })
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Patient linked' })).toBeTruthy())
    for (const back of backs) expect(back.getAttribute('aria-disabled')).toBeNull()
  })

  it('offers no link without registration write permission, and says who may', async () => {
    session.permissions = READ
    renderPage()
    await openCase()
    expect(screen.queryByRole('button', { name: 'Link existing patient' })).toBeNull()
    expect(screen.getByText('Waiting to be linked')).toBeTruthy()
    expect(screen.getByText('This is a temporary registration. Someone who may write registrations needs to link it to the person’s Health ID.')).toBeTruthy()
  })

  it('offers no link for a case already resolved', async () => {
    api.outreachScreening.mockResolvedValue({ screening: null, offers: { fields: [] } })
    renderPage()
    await casesList()
    await showTab('Linked')
    await openCase('Patient Two')
    expect(screen.queryByRole('button', { name: 'Link existing patient' })).toBeNull()
    expect(screen.queryByText('Waiting to link')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Already linked' })).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'Health checks' })).toBeTruthy()
    expect(screen.getByText('This registration is linked. Check their health checks below.')).toBeTruthy()
  })

  it('a case already resolved, where health checks aren’t served: only that it is linked, as there are none below', async () => {
    renderPage()
    await casesList()
    await showTab('Linked')
    await openCase('Patient Two')
    expect(await screen.findByText('This registration is linked.')).toBeTruthy()
    expect(screen.queryByText(/health checks below/)).toBeNull()
    expect(screen.queryByRole('region', { name: 'Health checks' })).toBeNull()
  })

  it('says a record the list no longer holds is not found', async () => {
    api.outreachCases.mockResolvedValueOnce([pendingCase, resolvedCase]).mockResolvedValue([resolvedCase])
    api.linkExistingOutreachCase.mockResolvedValue({ ...pendingCase, status: 'identity_resolved', rowVersion: 4 })
    renderPage()
    await openCase()
    await press(linkOpener())
    await link(HID, 'Same name and phone as the record')
    // Read again, the list no longer holds the case: it is not shown from memory.
    await waitFor(() => expect(heading().textContent).toBe('Record not found'))
    expect(screen.getByText('The record is missing or outside your authorized hospital / branch.')).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Back to list' }))
    await showTab('All')
    expect(queryCard(await casesList(), 'Patient One')).toBeNull()
  })

  it('goes back to the list with focus on the case it came from', async () => {
    renderPage()
    await openCase()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(document.activeElement).toBe(card(await casesList(), 'Patient One'))
  })

  it('opens on its lists at another facility, read for that facility', async () => {
    const { rerender } = renderPage()
    await openCase()
    session.facility = 'other'
    rerender(<MemoryRouter initialEntries={['/ehr']}><div className="hid-ehr"><Outreach /></div></MemoryRouter>)
    await waitFor(() => expect(api.outreachCases).toHaveBeenCalledWith('facility-other'))
    expect(heading().textContent).toBe('Outreach')
    expect(api.outreachCampaigns).toHaveBeenCalledWith('facility-other')
  })

  it('puts nothing about the record in the address', async () => {
    const before = window.location.href
    renderPage()
    await openCase()
    expect(window.location.href).toBe(before)
    expect(window.location.href).not.toContain(CASE_ID)
  })
})

/*
 * Outreach sends the phone number and the notes for the team on every case (hid-system outreach.types.ts
 * registrationCase(), live in production): the case's own view shows them, the phone in full so the team can call back
 * (owner, 2026-11-02); the list card and the search never carry it. A backend without them sends neither key, and the
 * case shows what it does today (the term list above).
 */
describe('a case\'s phone number and notes', () => {
  const PHONE = '+2348031234567'
  const withContact = { ...pendingCase, phone: PHONE, operationalNotes: 'Met at the market stall.\nNeeds a follow-up visit.' }

  it('shows the phone and the notes in full on the case', async () => {
    api.outreachCases.mockResolvedValue([withContact, resolvedCase])
    renderPage()
    await openCase()
    expect(within(registration()).getAllByRole('term').map(term => term.textContent)).toEqual(
      ['Full name', 'Age', 'Sex', 'Phone number', 'Status', 'Campaign', 'Created', 'Notes for the team'])
    expect(within(registration()).getByText('0803 123 4567')).toBeTruthy()
    expect(within(registration()).queryByText(/••••/)).toBeNull()
    const notes = within(registration()).getByText(/^Met at the market stall\./)
    expect(notes.textContent).toBe('Met at the market stall.\nNeeds a follow-up visit.')
  })

  it('says when no phone number or notes were given', async () => {
    api.outreachCases.mockResolvedValue([{ ...pendingCase, phone: null, operationalNotes: null }, resolvedCase])
    renderPage()
    await openCase()
    const terms = within(registration()).getAllByRole('term')
    const valueOf = (label: string) => terms.find(term => term.textContent === label)!.nextElementSibling!.textContent
    expect(valueOf('Phone number')).toBe('Not recorded')
    expect(valueOf('Notes for the team')).toBe('None')
  })

  it('shows a phone number Outreach already masked as it was sent', async () => {
    api.outreachCases.mockResolvedValue([{ ...pendingCase, phone: '+234 ••• ••• 4567' }, resolvedCase])
    renderPage()
    await openCase()
    expect(within(registration()).getByText('+234 ••• ••• 4567')).toBeTruthy()
  })

  it('never finds a case by its phone number, and the list card never carries it', async () => {
    api.outreachCases.mockResolvedValue([withContact, resolvedCase])
    renderPage()
    await casesList()
    await showTab('All')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Outreach' }), { target: { value: '8031234567' } })
    expect(screen.getByText('No matching registrations')).toBeTruthy()
    // Nor does the card in the list carry it.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Outreach' }), { target: { value: '' } })
    expect(card(await casesList(), 'Patient One').textContent).not.toContain('4567')
    expect(document.body.textContent).not.toContain('8031234567')
  })
})

/*
 * Linking by Health ID (launch blocker F1): the officer types the Health ID on the person's card or app. Identity's
 * patient lookup names the record, shown by name and date of birth only to confirm; its own ID is what is sent, and is
 * never on screen. Each refusal is said at the Health ID field in plain words, the field marked and focused.
 */
describe('linking a registration by Health ID', () => {
  async function openLinkForm() {
    renderPage()
    await openCase()
    await press(linkOpener())
    return screen.getByRole('form', { name: 'Link existing patient' })
  }
  /** Fills the form and sends it, without answering a confirm sheet. */
  async function lookUp(form: HTMLElement, healthId: string) {
    fireEvent.change(within(form).getByLabelText(/^Health ID/), { target: { value: healthId } })
    fireEvent.change(within(form).getByLabelText(/^How you know/), { target: { value: 'Same name, age and phone' } })
    await press(within(form).getByRole('button', { name: 'Link existing patient' }))
  }
  const healthIdField = (form: HTMLElement) => within(form).getByLabelText(/^Health ID/) as HTMLInputElement
  const describedBy = (control: HTMLElement) => document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent

  it('asks for the Health ID, says where to find it, and says what linking needs', async () => {
    const form = await openLinkForm()
    expect(screen.getByText('Ask for their Health ID. We look them up, you check it’s the same person, and their temporary record joins their Health ID record.')).toBeTruthy()
    const field = healthIdField(form)
    expect(field.name).toBe('healthId')
    expect(describedBy(field)).toBe('The Health ID on their card or in their Health ID app. It starts with HID-.')
    expect(within(form).getByText('You can link someone only if they have shared their record with your facility for care. You’ll see their name and date of birth to check before anything is linked.')).toBeTruthy()
    expect(within(form).queryByLabelText(/^Patient ID/)).toBeNull()
  })

  it('looks the person up, shows only their name and date of birth to confirm, then links the record found', async () => {
    api.linkExistingOutreachCase.mockResolvedValue({ ...pendingCase, status: 'identity_resolved', rowVersion: 4 })
    const form = await openLinkForm()
    await lookUp(form, ' hid-zdemaaa2 ')
    await waitFor(() => expect(api.lookupPatient).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, HID))
    const sheet = await screen.findByRole('dialog', { name: 'Confirm the link' })
    expect(sheet.textContent).toContain('Link this registration to the Health ID record of Patient One Demo, born 4 Mar 1992? Check it is the same person.')
    expect(sheet.textContent).not.toContain('female')
    expect(document.body.textContent).not.toContain(PATIENT)
    expect(api.linkExistingOutreachCase).not.toHaveBeenCalled()
    await press(within(sheet).getByRole('button', { name: 'Link patient' }))
    await waitFor(() => expect(api.linkExistingOutreachCase).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, pendingCase, PATIENT, 'Same name, age and phone'))
    expect(await screen.findByRole('heading', { name: 'Patient linked' })).toBeTruthy()
    expect(document.body.textContent).not.toContain(PATIENT)
  })

  it('takes a Health ID typed without HID- at the front', async () => {
    const form = await openLinkForm()
    await lookUp(form, 'zdemaaa2')
    await waitFor(() => expect(api.lookupPatient).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, HID))
    await screen.findByRole('dialog', { name: 'Confirm the link' })
  })

  it('says when Identity holds no date of birth', async () => {
    api.lookupPatient.mockResolvedValue({ ...LOOKED_UP, patient: { ...LOOKED_UP.patient, fullName: undefined, firstName: 'Patient', lastName: 'One', dateOfBirth: undefined } })
    const form = await openLinkForm()
    await lookUp(form, HID)
    const sheet = await screen.findByRole('dialog', { name: 'Confirm the link' })
    expect(sheet.textContent).toContain('Link this registration to the Health ID record of Patient One, whose date of birth is not recorded? Check it is the same person.')
  })

  it('looks nothing up for something that is not a Health ID, and says how it is written', async () => {
    const form = await openLinkForm()
    await lookUp(form, PATIENT)
    const field = healthIdField(form)
    await waitFor(() => expect(document.activeElement).toBe(field))
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(describedBy(field)).toBe('Enter the Health ID as it’s written on their card or app. It starts with HID-.')
    expect(api.lookupPatient).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    ['no one has it', new HidApiError(404, 'Patient was not found or is not available', { code: 'NOT_FOUND' }),
      'No one has this Health ID. Check it with them and try again.'],
    ['this facility has no access', new HidApiError(403, 'Patient access is not authorized', { code: 'ACCESS_DENIED' }),
      'You can’t open this person’s record yet. Ask them to share their record with you, or approve your access request.'],
    ['the role may not look people up', new HidApiError(403, 'Missing permission identity.patient.read', { code: 'PERMISSION_DENIED' }),
      'Your role can’t look people up by Health ID. Ask your facility administrator to link this registration, or to change your role.'],
    ['Identity refuses its format', new HidApiError(400, 'hid must match /^HID-/', { code: 'VALIDATION_FAILED' }),
      'Enter the Health ID as it’s written on their card or app. It starts with HID-.'],
  ])('says at the Health ID field when %s, focus on it, and links nothing', async (_name, error, words) => {
    api.lookupPatient.mockRejectedValue(error)
    const form = await openLinkForm()
    await lookUp(form, HID)
    const field = healthIdField(form)
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'))
    expect(describedBy(field)).toBe(words)
    expect(document.activeElement).toBe(field)
    expect(document.body.textContent).not.toContain(error.message)
    expect(document.body.textContent).not.toMatch(new RegExp(`\\b${error.status}\\b`))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.linkExistingOutreachCase).not.toHaveBeenCalled()
    expect(field.value).toBe(HID)
  })

  it('takes a lookup that does not allow the record as no access', async () => {
    api.lookupPatient.mockResolvedValue({ authorization: { decision: 'deny' } })
    const form = await openLinkForm()
    await lookUp(form, HID)
    const field = healthIdField(form)
    await waitFor(() => expect(describedBy(field)).toBe('You can’t open this person’s record yet. Ask them to share their record with you, or approve your access request.'))
    expect(document.activeElement).toBe(field)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does not offer an Access PIN to a member whose role cannot use one (a receptionist): a share for care or an approved request only', async () => {
    // Only doctors, clinicians and nurses may use a patient's Access PIN, and the access it gives is theirs alone.
    session.permissions = ALL.filter(permission => permission !== 'identity.patient-access-pin.verify')
    api.linkExistingOutreachCase.mockRejectedValue(new HidApiError(403, 'Existing patient access is not authorized', { code: 'IDENTITY_AUTHORIZATION_DENIED' }))
    const form = await openLinkForm()
    await link(HID, 'Same name, age and phone')
    const field = healthIdField(form)
    await waitFor(() => expect(describedBy(field)).toBe('To link this registration, you need access to add to their record. Ask them to share their record with your facility for care, or approve your request to see and add to it.'))
    expect(document.body.textContent).not.toContain('Access PIN')
  })

  it('says a refusal alert in the field when focus is in it already', async () => {
    api.lookupPatient.mockRejectedValue(new HidApiError(404, 'Patient was not found', { code: 'NOT_FOUND' }))
    const form = await openLinkForm()
    const field = healthIdField(form)
    fireEvent.change(field, { target: { value: HID } })
    fireEvent.change(within(form).getByLabelText(/^How you know/), { target: { value: 'Same name, age and phone' } })
    field.focus()
    await act(async () => { fireEvent.submit(form) })
    await waitFor(() => expect(alertTexts()).toContain('No one has this Health ID. Check it with them and try again.'))
  })

  it('says a lookup that failed for another reason plainly in the form, without the note about reading the case again', async () => {
    api.lookupPatient.mockRejectedValue(new HidApiError(0, 'The network request failed.', { code: 'NETWORK_ERROR' }))
    const form = await openLinkForm()
    await lookUp(form, HID)
    expect((await within(form).findByRole('alert')).textContent).toBe(SAID_NETWORK)
    expect(within(form).queryByText(/The case has been read again/)).toBeNull()
    expect(healthIdField(form).getAttribute('aria-invalid')).toBeNull()
    expect(api.outreachCases).toHaveBeenCalledTimes(1)
  })

  it.each(['IDENTITY_AUTHORIZATION_DENIED', 'OUTREACH_PATIENT_ACCESS_REQUIRED'])('says a link refused for want of write access (%s) at the field: a PIN, a share for care or an approved request', async code => {
    // A doctor, clinician or nurse: their role may use an Access PIN (identity.patient-access-pin.verify).
    session.permissions = [...ALL, 'identity.patient-access-pin.verify']
    api.linkExistingOutreachCase.mockRejectedValue(new HidApiError(403, 'Existing patient access is not authorized', { code }))
    const form = await openLinkForm()
    await link(HID, 'Same name, age and phone')
    const field = healthIdField(form)
    await waitFor(() => expect(describedBy(field)).toBe('To link this registration, you need access to add to their record. Ask them to enter their Access PIN, share their record with your facility for care, or approve your request to see and add to it.'))
    expect(field.getAttribute('aria-invalid')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(field))
    await waitFor(() => expect(api.outreachCases).toHaveBeenCalledTimes(2))
    expect(document.body.textContent).not.toContain('Existing patient access is not authorized')
    expect(document.body.textContent).not.toContain(PATIENT)
    expect(screen.queryByText('Patient linked')).toBeNull()
  })

  it('says any other 403 on the link as the general failure, not as a want of sharing', async () => {
    api.linkExistingOutreachCase.mockRejectedValue(new HidApiError(403, 'Access denied', { code: 'ACCESS_DENIED' }))
    const form = await openLinkForm()
    await link(HID, 'Same name, age and phone')
    expect((await within(form).findByRole('alert')).textContent).toBe(SAID_REFUSED)
    expect(healthIdField(form).getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByText(/To link this registration, you need access to add/)).toBeNull()
    expect(document.body.textContent).not.toContain('ACCESS_DENIED')
    expect(document.body.textContent).not.toContain('Access denied')
  })

  it('holds the Health ID and reason still while they are checked, and shows the Health ID checked in the sheet', async () => {
    let answer: (value: unknown) => void = () => {}
    api.lookupPatient.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    const form = await openLinkForm()
    await lookUp(form, 'zdemaaa2')
    const field = healthIdField(form)
    const reason = within(form).getByLabelText(/^How you know/) as HTMLTextAreaElement
    await within(form).findByRole('button', { name: 'Checking…' })
    expect(field.readOnly).toBe(true)
    expect(reason.readOnly).toBe(true)
    answer(LOOKED_UP)
    const sheet = await screen.findByRole('dialog', { name: 'Confirm the link' })
    expect(sheet.textContent).toContain('Health ID checked: HID-ZDEMAAA2.')
    expect(sheet.textContent).not.toContain(PATIENT)
    await press(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(field.readOnly).toBe(false))
    expect(reason.readOnly).toBe(false)
  })

  it('clears the field error once a later lookup is allowed', async () => {
    api.lookupPatient.mockRejectedValueOnce(new HidApiError(404, 'Patient was not found', { code: 'NOT_FOUND' }))
    const form = await openLinkForm()
    await lookUp(form, HID)
    const field = healthIdField(form)
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'))
    await press(within(form).getByRole('button', { name: 'Link existing patient' }))
    await screen.findByRole('dialog', { name: 'Confirm the link' })
    expect(field.getAttribute('aria-invalid')).toBeNull()
  })
})

/*
 * A campaign that refuses the registration (launch blocker F2): 403 OUTREACH_CAMPAIGN_ACCESS_DENIED, 409
 * OUTREACH_CAMPAIGN_NOT_ACCEPTING_REGISTRATIONS. The officer is told plainly and offered one way on: the same person saved
 * without the campaign. Since backend 0110 a 500 is a real fault, never taken as the campaign's refusal.
 */
describe('a campaign that refuses the registration', () => {
  async function openWithCampaign() {
    renderPage()
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(4))
    const form = await openNew()
    await waitFor(() => expect(within(form).getAllByRole('option', { name: 'Demo screening week' })).toHaveLength(1))
    return form
  }
  const REFUSED = '“Demo screening week” isn’t taking this registration right now. You can save this person without the campaign. Everything you typed is kept.'
  const typed = { campaign: 'campaign-1', fullName: 'Patient One', sex: 'female', age: '34', phone: '+2348000000001', notes: 'Met at the market clinic' }

  it.each([
    ['refused to this membership', new HidApiError(403, 'Campaign access is denied', { code: 'OUTREACH_CAMPAIGN_ACCESS_DENIED' })],
    ['not taking registrations', new HidApiError(409, 'Campaign is not accepting registrations', { code: 'OUTREACH_CAMPAIGN_NOT_ACCEPTING_REGISTRATIONS' })],
  ])('says a campaign %s plainly, focus on it, with one way on and no retry note', async (_name, error) => {
    api.createOutreachCase.mockRejectedValueOnce(error)
    const form = await openWithCampaign()
    await press(fill(form, typed))
    const message = await screen.findByText(REFUSED)
    const box = message.parentElement as HTMLElement
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(within(box).getByRole('button', { name: 'Save without the campaign' })).toBeTruthy()
    expect(screen.getByRole('group', { name: REFUSED })).toBe(box)
    expect(screen.queryByText('Correct the issue or retry using the same button. No success is reported until saved.')).toBeNull()
    expect(screen.queryByText(SAID_UNAVAILABLE)).toBeNull()
    expect(screen.queryByText(SAID_REFUSED)).toBeNull()
    expect(document.body.textContent).not.toContain(error.message)
    expect(document.body.textContent).not.toContain(error.code)
  })

  it('saves the same person without the campaign, as a new command, keeping everything typed', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(409, 'Campaign is not accepting registrations', { code: 'OUTREACH_CAMPAIGN_NOT_ACCEPTING_REGISTRATIONS' }))
    let answer: (value: unknown) => void = () => {}
    api.createOutreachCase.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    const form = await openWithCampaign()
    await press(fill(form, typed))
    const again = await screen.findByRole('button', { name: 'Save without the campaign' })
    await press(again)
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(2))
    const [first, second] = api.createOutreachCase.mock.calls.map(call => call[1])
    expect(first).toEqual({ campaignId: 'campaign-1', fullName: 'Patient One', sex: 'female', ageYears: 34, phone: '+2348000000001', operationalNotes: 'Met at the market clinic' })
    expect(second).toEqual({ ...first, campaignId: undefined })
    expect(commands()[1]!.localCommandId).not.toBe(commands()[0]!.localCommandId)
    expect(commands()[1]!.temporaryPatientId).not.toBe(commands()[0]!.temporaryPatientId)
    expect(commands()[1]!.localCommandId).toMatch(UUID)
    // While it is sent, the form still holds what was typed, its campaign now none.
    expect((within(form).getByLabelText(/^Campaign/) as HTMLSelectElement).value).toBe('')
    expect((within(form).getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('Patient One')
    expect((within(form).getByLabelText(/^Age/) as HTMLInputElement).value).toBe('34')
    expect((within(form).getByLabelText(/^Phone/) as HTMLInputElement).value).toBe('+2348000000001')
    expect((within(form).getByLabelText(/^Notes for the team/) as HTMLTextAreaElement).value).toBe('Met at the market clinic')
    expect(screen.queryByText(REFUSED)).toBeNull()
    // Focus waits on Save, which says it is saving, not lost with the button pressed.
    expect(document.activeElement).toBe(within(form).getByRole('button', { name: 'Saving…' }))
    await act(async () => { answer(createdCase) })
    await waitFor(() => expect(heading().textContent).toBe('Patient One'))
  })

  it('keeps the case without the campaign on this device when it can\'t be sent, and sends that same command again', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(403, 'Campaign access is denied', { code: 'OUTREACH_CAMPAIGN_ACCESS_DENIED' }))
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(0, 'The network request failed.', { code: 'NETWORK_ERROR' }))
    api.createOutreachCase.mockResolvedValueOnce(createdCase)
    const form = await openWithCampaign()
    await press(fill(form, typed))
    await press(await screen.findByRole('button', { name: 'Save without the campaign' }))
    // Not a campaign's refusal: the case had none. Kept on this device, as any registration with no signal.
    const panel = await screen.findByRole('region', { name: 'Saved on this device' })
    await press(within(panel).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(3))
    expect(commands()[2]).toEqual(commands()[1])
    expect(api.createOutreachCase.mock.calls[2]![1]).toEqual({ ...api.createOutreachCase.mock.calls[0]![1], campaignId: undefined })
  })

  it('keeps a case with a campaign answered 500 on this device (Health ID unavailable), sent again as the same command, with no way to save without the campaign', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(500, 'Internal error', { code: 'INTERNAL_ERROR' }))
    api.createOutreachCase.mockResolvedValueOnce(createdCase)
    const form = await openWithCampaign()
    await press(fill(form, typed))
    // Coordinator decision B: a 5xx is kept on this device like no signal, at a hospital as at an outreach group.
    const panel = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(document.body.textContent).toContain('Health ID isn’t available right now. Patient One’s registration is saved on this device and will be sent automatically.')
    expect(screen.queryByRole('button', { name: 'Save without the campaign' })).toBeNull()
    expect(screen.queryByText(REFUSED)).toBeNull()
    await press(within(panel).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(2))
    expect(api.createOutreachCase.mock.calls[1]![1]).toEqual(api.createOutreachCase.mock.calls[0]![1])
    expect(commands()[1]).toEqual(commands()[0])
  })

  it('keeps a case with no campaign answered 500 on this device too, with no way to save without a campaign', async () => {
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(500, 'Internal error', { code: 'INTERNAL_ERROR' }))
    renderPage()
    const form = await openNew()
    await press(fill(form, { fullName: 'Patient One', sex: 'female', age: '34' }))
    expect(await screen.findByRole('region', { name: 'Saved on this device' })).toBeTruthy()
    expect(screen.queryByText(SAID_UNAVAILABLE)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save without the campaign' })).toBeNull()
  })

  it('offers only campaigns inside their start and end times, when the list carries them', async () => {
    const day = 24 * 60 * 60 * 1000
    api.outreachCampaigns.mockResolvedValue([
      { ...CAMPAIGNS[0]!, endsAt: new Date(Date.now() + day).toISOString() },
      { ...CAMPAIGNS[0]!, id: 'campaign-5', name: 'Demo Outreach ended', endsAt: new Date(Date.now() - day).toISOString() },
      { ...CAMPAIGNS[0]!, id: 'campaign-6', name: 'Demo Outreach next month', startsAt: new Date(Date.now() + 30 * day).toISOString() },
    ])
    api.outreachCampaignMembers.mockImplementation(async (_facilityId: string, campaignId: string) =>
      [{ id: `${campaignId}-member`, campaignId, membershipId: MEMBERSHIP, role: 'health_worker', createdAt: '2026-01-02T00:00:00.000Z' }])
    renderPage()
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(3))
    const form = await openNew()
    const select = within(form).getByLabelText(/^Campaign/) as HTMLSelectElement
    await waitFor(() => expect(Array.from(select.options).map(option => option.textContent)).toEqual(['No campaign', 'Demo screening week']))
  })
})

/*
 * Phone round 2 (coordinator's brief, 17 Dec): the phone's Back and the iPhone's edge swipe close the view open over the
 * list (M2), the bottom menu's Outreach tab comes back to the list (M12), one way back at the top-left of every view and
 * "Back to list" at the end of a case (m2), and Registrations | Campaigns | Team at the top on a phone (M14).
 */
describe('Outreach on a phone: the way back and the sections', () => {
  /** The mark Outreach put on the history entry shown (outreachHistory.ts), or null. */
  const mark = () => ((window.history.state ?? {}) as { hidOutreachView?: string }).hidOutreachView ?? null
  /** The phone's Back, once the page has had the history's answer. */
  const phoneBack = () => act(async () => {
    const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }) })
    window.history.back()
    await popped
  })

  beforeEach(() => {
    window.history.replaceState(null, '')
  })

  it('opens a registration as a history entry with no change to the address, and the phone’s Back comes back to the list', async () => {
    const address = window.location.href
    renderPage()
    await casesList()
    const list = mark()
    expect(list).not.toBeNull()
    const entries = window.history.length
    await openCase()
    expect(heading().textContent).toBe('Patient One')
    expect(window.history.length).toBe(entries + 1)
    expect(mark()).not.toBe(list)
    expect(window.location.href).toBe(address)
    // Nothing about the person or the record goes in the history.
    expect(JSON.stringify(window.history.state)).not.toMatch(new RegExp(`${CASE_ID}|Patient`))
    await phoneBack()
    await waitFor(() => expect(heading().textContent).toBe('Outreach'))
    expect(document.activeElement).toBe(card(await casesList(), 'Patient One'))
    expect(mark()).toBe(list)
  })

  it('comes back from a registration opened in a campaign to the campaign, then to the list', async () => {
    renderPage()
    await press(card(await campaignsList(), 'Demo screening week'))
    await press(card(await screen.findByRole('list', { name: 'Registrations in Demo screening week' }), 'Patient One'))
    expect(heading().textContent).toBe('Patient One')
    await phoneBack()
    await waitFor(() => expect(heading().textContent).toBe('Demo screening week'))
    await phoneBack()
    await waitFor(() => expect(heading().textContent).toBe('Outreach'))
  })

  it('takes the history back with the page’s own Back, so the next phone Back leaves Outreach', async () => {
    renderPage()
    await casesList()
    const list = mark()
    await openCase()
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    expect(heading().textContent).toBe('Outreach')
    await waitFor(() => expect(mark()).toBe(list))
  })

  it('keeps a registration whose link is being sent open on the phone’s Back, and its entry with it', async () => {
    let answer: (value: unknown) => void = () => {}
    api.linkExistingOutreachCase.mockReturnValue(new Promise(resolve => { answer = resolve }))
    renderPage()
    await casesList()
    const list = mark()
    await openCase()
    const opened = mark()
    await press(linkOpener())
    await link(HID, 'Same name and phone as the record')
    await phoneBack()
    await waitFor(() => expect(mark()).toBe(opened))
    expect(heading().textContent).toBe('Patient One')
    await act(async () => { answer({ ...pendingCase, status: 'identity_resolved', rowVersion: 4 }) })
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Patient linked' })).toBeTruthy())
    await phoneBack()
    await waitFor(() => expect(heading().textContent).toBe('Outreach'))
    expect(mark()).toBe(list)
  })

  it('comes back to the list as the Outreach tab of the bottom menu is chosen in a registration, unless it must stay', async () => {
    let answer: (value: unknown) => void = () => {}
    api.linkExistingOutreachCase.mockReturnValue(new Promise(resolve => { answer = resolve }))
    renderDept(<><Outreach /><Link to="/ehr" state={{ menu: true }}>Outreach tab</Link></>)
    await openCase()
    await press(screen.getByRole('link', { name: 'Outreach tab' }))
    expect(heading().textContent).toBe('Outreach')
    await openCase()
    await press(linkOpener())
    await link(HID, 'Same name and phone as the record')
    // A link being sent keeps the registration open.
    await press(screen.getByRole('link', { name: 'Outreach tab' }))
    expect(heading().textContent).toBe('Patient One')
    await act(async () => { answer({ ...pendingCase, status: 'identity_resolved', rowVersion: 4 }) })
  })

  it('has one way back at the top-left of a registration, and Back to list at its end', async () => {
    renderPage()
    await openCase()
    const [top, end] = screen.getAllByRole('button', { name: 'Back to list' })
    expect(top!.closest('.hid-ehr-page-title-row')?.contains(heading())).toBe(true)
    expect(end!.textContent).toBe('Back to list')
    expect(screen.getByRole('heading', { name: 'Registration' }).compareDocumentPosition(end!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await press(end!)
    expect(heading().textContent).toBe('Outreach')
  })

  it('has the way back of New registration at its top-left, before the title', async () => {
    renderPage()
    await press(await screen.findByRole('button', { name: 'New registration' }))
    const back = screen.getByRole('button', { name: 'Back to list' })
    expect(back.closest('[data-page-title]')?.contains(heading())).toBe(true)
    expect(back.textContent).toBe('')
    await press(back)
    expect(heading().textContent).toBe('Outreach')
  })

  it('shows Registrations or Campaigns on a phone, chosen at the top, and the phone’s Back comes back to Registrations', async () => {
    renderPage()
    const sections = await screen.findByRole('navigation', { name: 'Outreach sections' })
    const buttons = within(sections).getAllByRole('button')
    expect(buttons.map(button => button.textContent)).toEqual(['Registrations', 'Campaigns'])
    const registrations = screen.getByRole('heading', { name: 'Registrations' }).closest('section')!
    const campaigns = screen.getByRole('heading', { name: 'Campaigns' }).closest('section')!
    // First in the list's column, above what waits on this device and the lists.
    expect(sections.compareDocumentPosition(registrations) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true')
    expect(campaigns.className).toContain('@max-xl:hidden')
    const list = mark()
    await press(buttons[1]!)
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(buttons[1])
    expect(registrations.className).toContain('@max-xl:hidden')
    expect(campaigns.className).not.toContain('@max-xl:hidden')
    expect(mark()).not.toBe(list)
    await phoneBack()
    await waitFor(() => expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true'))
    expect(campaigns.className).toContain('@max-xl:hidden')
  })

  it('has no section switcher with one section to show', async () => {
    session.permissions = ['outreach.registration.read', 'outreach.registration.write']
    renderPage()
    await casesList()
    expect(screen.queryByRole('navigation', { name: 'Outreach sections' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Registrations' }).closest('section')!.className).not.toContain('hidden')
  })
})

/*
 * Phone round 2 (coordinator's brief, 17 Dec): the home on a phone (M9) has New registration first and the full width,
 * Export and Refresh under it, the numbers as a strip of three and the search above the tabs; a read that fails for want
 * of a network says No signal at the top, and a refresh error is said at the top too (M10).
 */
describe('Outreach home on a phone', () => {
  /** Whether `a` comes before `b` in the page. */
  const before = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  const NO_SIGNAL = 'No signal. You can keep registering. Your work stays on this device.'

  it('puts New registration first and the full width, then Export and Refresh, then the numbers as a strip of three', async () => {
    api.outreachCases.mockResolvedValue([{ ...pendingCase, hasScreening: true, hid: HID }, resolvedCase])
    renderPage()
    await casesList()
    const newButton = screen.getByRole('button', { name: 'New registration' })
    const exportButton = screen.getByRole('button', { name: 'Export' })
    const refresh = screen.getAllByRole('button', { name: 'Refresh' })[0]!
    expect(before(newButton, exportButton)).toBe(true)
    expect(before(exportButton, refresh)).toBe(true)
    expect(newButton.className).toContain('col-span-2')
    // A wider screen keeps them on one line, New registration last, as before.
    expect(newButton.className).toContain('@xl:order-last')
    expect(document.querySelector('.hid-ehr-dept-outreach-home')).not.toBeNull()
    const numbers = screen.getByRole('region', { name: 'Registration numbers' })
    expect(numbers.querySelector('dl')!.className).toContain('grid-cols-3')
  })

  // jsdom applies no stylesheet: departments.css is read for the phone rules, at the width where @xl classes change.
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../ehr-blue/departments/departments.css'), 'utf8')

  it('lays the home out the phone way exactly below the width where its classes go wide (@xl, 576px)', () => {
    const actions = '.hid-ehr .hid-ehr-dept-outreach-home .hid-ehr-page-actions'
    expect(valueAt(css, actions, 'align-self', 575)).toBe('stretch')
    expect(valueAt(css, actions, 'align-self', 600)).toBeUndefined()
  })

  it('makes every arrow back at the top-left 48px on a phone, and 44px as before on a wider screen', async () => {
    renderPage()
    await casesList()
    // On the forms (New registration, New campaign): its own classes.
    await openNew()
    const formArrow = screen.getAllByRole('button', { name: 'Back to list' }).find(button => button.getAttribute('aria-label'))!
    expect(formArrow.className.split(' ')).toEqual(expect.arrayContaining(['size-12', '@xl:size-11']))
    // On any touch screen, a wide one too, at least 48px, as every button there (round 1).
    expect(formArrow.className.split(' ')).toEqual(expect.arrayContaining(['pointer-coarse:min-h-12', 'pointer-coarse:min-w-12']))
    // On a registration or a campaign (the EHR's own arrow): departments.css, under Outreach only.
    await press(screen.getByRole('button', { name: 'Cancel' }))
    await press(within(await casesList()).getAllByRole('button')[0]!)
    const arrow = document.querySelector('.hid-ehr-back-button')!
    expect(arrow.closest('.hid-ehr-dept-outreach')).not.toBeNull()
    const rule = '.hid-ehr .hid-ehr-dept-outreach .hid-ehr-back-button'
    expect([valueAt(css, rule, 'width', 375), valueAt(css, rule, 'height', 375)]).toEqual(['48px', '48px'])
    expect(valueAt(css, rule, 'width', 1280)).toBeUndefined()
  })

  it('has the search above the tabs', async () => {
    renderPage()
    await casesList()
    const search = screen.getByRole('searchbox', { name: 'Search Outreach' })
    const tabs = screen.getByRole('navigation', { name: 'Show registrations' })
    expect(before(search, tabs)).toBe(true)
  })

  it('says No signal at the top when the list can’t be read again for want of a network, not the refresh error', async () => {
    renderPage()
    await casesList()
    expect(screen.queryByText(NO_SIGNAL)).toBeNull()
    api.outreachCases.mockRejectedValueOnce(new HidApiError(0, 'The network request failed.', { code: 'NETWORK_ERROR' }))
    await press(screen.getAllByRole('button', { name: 'Refresh' })[0]!)
    const banner = await screen.findByText(NO_SIGNAL)
    expect(banner.getAttribute('role')).toBe('status')
    expect(before(banner, screen.getByRole('heading', { name: 'Registrations' }))).toBe(true)
    expect(screen.queryByText('Couldn’t refresh registrations')).toBeNull()

    // Signal back: the list is read again and the line goes.
    await press(screen.getAllByRole('button', { name: 'Refresh' })[0]!)
    await waitFor(() => expect(screen.queryByText(NO_SIGNAL)).toBeNull())
  })

  it('says No signal for a failure with no answer whatever its code, and not for a timeout', async () => {
    renderPage()
    await casesList()
    api.outreachCases.mockRejectedValueOnce(new HidApiError(408, 'Timeout', { code: 'REQUEST_TIMEOUT' }))
    await press(screen.getAllByRole('button', { name: 'Refresh' })[0]!)
    await screen.findByText('Couldn’t refresh registrations')
    expect(screen.queryByText(NO_SIGNAL)).toBeNull()

    api.outreachCases.mockRejectedValueOnce(new HidApiError(0, 'Failed', { code: 'SOMETHING_NEW' }))
    await press(screen.getAllByRole('button', { name: 'Refresh' })[0]!)
    expect(await screen.findByText(NO_SIGNAL)).toBeTruthy()

    // A fetch that never left (the browser's own TypeError) is the same.
    await press(screen.getAllByRole('button', { name: 'Refresh' })[0]!)
    await waitFor(() => expect(screen.queryByText(NO_SIGNAL)).toBeNull())
    api.outreachCases.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await press(screen.getAllByRole('button', { name: 'Refresh' })[0]!)
    expect(await screen.findByText(NO_SIGNAL)).toBeTruthy()
  })

  it('says a refresh that Health ID refused at the top of the page, with no No-signal line', async () => {
    renderPage()
    await casesList()
    api.outreachCases.mockRejectedValueOnce(new HidApiError(503, 'Unavailable', { code: 'SERVICE_UNAVAILABLE' }))
    await press(screen.getAllByRole('button', { name: 'Refresh' })[0]!)
    const alert = (await screen.findByText('Couldn’t refresh registrations')).closest('[role="alert"]') ?? screen.getByText('Couldn’t refresh registrations')
    expect(before(alert, screen.getByRole('heading', { name: 'Registrations' }))).toBe(true)
    expect(screen.queryByText(NO_SIGNAL)).toBeNull()
  })

  it('says no No-signal line to a membership that only reads, which keeps nothing on this device', async () => {
    session.permissions = READ
    renderPage()
    await casesList()
    api.outreachCases.mockRejectedValueOnce(new HidApiError(0, 'The network request failed.', { code: 'NETWORK_ERROR' }))
    await press(screen.getAllByRole('button', { name: 'Refresh' })[0]!)
    await screen.findByText('Couldn’t refresh registrations')
    expect(screen.queryByText(NO_SIGNAL)).toBeNull()
  })
})

/*
 * Phone round 2, M3: leaving a New registration with something typed asks "Discard this registration?" first. Kept for
 * later, the list offers "Continue the registration you started"; at a hospital it is kept in the page's memory only,
 * never in the browser's storage (the afterEach above checks every value written there).
 */
describe('Discard this registration?, at a hospital', () => {
  const mark = () => ((window.history.state ?? {}) as { hidOutreachView?: string }).hidOutreachView ?? null
  const phoneBack = () => act(async () => {
    const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }) })
    window.history.back()
    await popped
  })
  const asked = () => screen.getByRole('dialog', { name: 'Discard this registration?' })
  const continueButton = () => screen.queryByRole('button', { name: 'Continue the registration you started' })

  beforeEach(() => {
    window.history.replaceState(null, '')
  })

  it('keeps it for later in memory only, offers it on the list, and puts it back as typed', async () => {
    renderPage()
    await casesList()
    expect(continueButton()).toBeNull()
    fill(await openNew(), { fullName: 'Patient Three', age: '40', phone: '08031234567' })
    await press(formBack())
    expect(heading().textContent).toBe('New registration')
    await press(within(asked()).getByRole('button', { name: 'Keep it for later' }))
    expect(heading().textContent).toBe('Outreach')
    expect(document.activeElement).toBe(heading())
    // Kept in this page's memory, named by the sign-out question, and nothing of it in the browser's storage.
    expect(halfTypedRegistrationFor('staff-demo-1')).toBe(true)
    expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toMatch(/Patient Three|0803/)

    await press(continueButton()!)
    expect(heading().textContent).toBe('New registration')
    expect(screen.getByText(NEW_REGISTRATION_KEPT)).toBeTruthy()
    expect((screen.getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('Patient Three')
    expect((screen.getByLabelText(/^Phone/) as HTMLInputElement).value).toBe('08031234567')

    // Discarded: nothing is kept, and the list offers nothing.
    await press(screen.getByRole('button', { name: 'Cancel' }))
    await press(within(asked()).getByRole('button', { name: 'Discard' }))
    expect(heading().textContent).toBe('Outreach')
    expect(continueButton()).toBeNull()
    expect(halfTypedRegistrationFor('staff-demo-1')).toBe(false)
  })

  // The next person is not given the last one's details: only Continue puts the kept registration back at a hospital.
  it('opens a plain New registration empty, leaving the one kept for later; keeping another says it takes its place', async () => {
    renderPage()
    await casesList()
    fill(await openNew(), { fullName: 'Patient Three', age: '40', phone: '08031234567' })
    await press(formBack())
    expect(within(asked()).queryByText(KEPT_REPLACES)).toBeNull()
    await press(within(asked()).getByRole('button', { name: 'Keep it for later' }))

    const form = await openNew()
    expect((within(form).getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('')
    expect((within(form).getByLabelText(/^Phone/) as HTMLInputElement).value).toBe('')
    expect(screen.queryByText(NEW_REGISTRATION_KEPT)).toBeNull()
    // Left with nothing typed, the one kept for later is still offered.
    await press(screen.getByRole('button', { name: 'Cancel' }))
    expect(heading().textContent).toBe('Outreach')
    expect(continueButton()).toBeTruthy()
    // Discarding another one leaves it too.
    fill(await openNew(), { fullName: 'Patient Four' })
    await press(formBack())
    await press(within(asked()).getByRole('button', { name: 'Discard' }))
    await press(continueButton()!)
    expect((screen.getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('Patient Three')

    // Kept for later instead of it, another one takes its place, and the question says so first.
    await press(formBack())
    await press(within(asked()).getByRole('button', { name: 'Keep it for later' }))
    fill(await openNew(), { fullName: 'Patient Four' })
    await press(formBack())
    expect(within(asked()).getByText(KEPT_REPLACES)).toBeTruthy()
    await press(within(asked()).getByRole('button', { name: 'Keep it for later' }))
    await press(continueButton()!)
    expect((screen.getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('Patient Four')
  })

  // The No-signal page keeps the form for the tab (OfflineOutreach.tsx): once the signal is back the list offers it, and
  // continued, it moves to the page's memory.
  it('offers a registration begun on the No-signal page once there is signal, and moves it out of the tab’s storage', async () => {
    keepNewRegistration('staff-demo-1', DEMO_HOSPITAL_ID, { fields: { fullName: 'Patient Five' }, language: 'en', chosenMethod: 'verbal_read_aloud' })
    expect(JSON.stringify({ ...sessionStorage })).toContain('Patient Five')
    // Written by the No-signal page, not by this one (the afterEach above checks what this page writes).
    setItem.mockClear()
    renderPage()
    await casesList()
    await press(continueButton()!)
    expect(heading().textContent).toBe('New registration')
    expect((screen.getByLabelText(/^Full name/) as HTMLInputElement).value).toBe('Patient Five')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('Patient Five')
    expect(halfTypedRegistrationFor('staff-demo-1')).toBe(true)
  })

  it('asks on the phone’s Back too, keeping the form and its history entry until it is answered', async () => {
    renderPage()
    await casesList()
    const list = mark()
    fill(await openNew(), { fullName: 'Patient Three' })
    const opened = mark()
    await phoneBack()
    await waitFor(() => expect(asked()).toBeTruthy())
    // Still on the form, its entry put back while the question is open.
    expect(heading().textContent).toBe('New registration')
    await waitFor(() => expect(mark()).toBe(opened))
    await press(within(asked()).getByRole('button', { name: 'Keep it for later' }))
    expect(heading().textContent).toBe('Outreach')
    await waitFor(() => expect(mark()).toBe(list))
    expect(continueButton()).toBeTruthy()
  })
})

describe('sensitive results waiting on this device, on a person’s card', () => {
  it('say only “More results waiting to send”, with no count (the clinical lead’s final check of #399)', () => {
    const kept = { state: 'waiting', tests: [{ test: 'hiv', result: 'reactive' }, { test: 'pregnancy', result: 'positive' }] } as unknown as PendingSensitiveTests
    renderDept(<ul><CaseCard item={{ ...pendingCase, fullName: 'Ada Bello' } as never} campaign={undefined} canLink={false} group onOpen={() => undefined}
      sensitiveKept={kept} /></ul>)
    const card = screen.getByText('Ada Bello').closest('li')!
    expect(within(card).getByText('More results waiting to send')).toBeTruthy()
    expect(card.textContent).not.toMatch(/sensitive|waiting to send: \d|hiv|pregnan/i)
  })
})

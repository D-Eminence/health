import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { memoryQueueStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'

/*
 * New registration on a phone (outreach phone review, 17 Dec 2026). Names are typed as said: iPhone's autocorrect does
 * not turn "Oluwaseun" into a dictionary word, and each word starts with a capital. "Next" on the keyboard goes to the
 * next box instead of sending a half-typed registration. Its Cancel and Save bar is pinned (data-form-actions="sticky")
 * with a way out of its own, which is what lets the bottom menu step aside for the form (index.css). Fictional data.
 */

vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write'],
      { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Ajegunle Health Volunteers', roles: ['outreach_volunteer'] })),
  }
})

const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), outreachScreening: vi.fn(), createOutreachCase: vi.fn(),
  linkExistingOutreachCase: vi.fn(), outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(),
  outreachInvitations: vi.fn(), createOutreachInvitation: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const CAMPAIGNS = [{ id: 'campaign-1', name: 'Ajegunle health week', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', rowVersion: 2 }]

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  forgetOutreachServed()
  vi.clearAllMocks()
  api.outreachCasesPage.mockImplementation(async (facilityId: string) => ({ items: await api.outreachCases(facilityId), nextCursor: null }))
  api.outreachScreening.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'API_ROUTE_NOT_FOUND' }))
  setOutreachQueueStore(memoryQueueStore())
  api.outreachCampaigns.mockResolvedValue(CAMPAIGNS)
  api.outreachCases.mockResolvedValue([])
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockImplementation(async (_facilityId: string, campaignId: string) =>
    [{ id: `m-${campaignId}`, campaignId, membershipId: 'membership-demo-1', role: 'member', createdAt: '2026-11-01T00:00:00.000Z' }])
  api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'member', people: [] })
  api.outreachInvitations.mockResolvedValue({ members: [], invitations: [] })
})
afterEach(() => setOutreachQueueStore(null))

async function openNewRegistration() {
  renderDept(<Outreach />)
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'New registration' })) })
  await screen.findByRole('heading', { level: 1, name: 'New registration' })
  await waitFor(() => expect(screen.getByRole('option', { name: 'Ajegunle health week' })).toBeTruthy())
}
const box = (id: string) => document.getElementById(id) as HTMLInputElement
/** jsdom has no matchMedia: a touch screen answers `(pointer: coarse)`, a computer's mouse does not. */
function touchScreen(coarse: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: coarse && query === '(pointer: coarse)', media: query, addEventListener() {}, removeEventListener() {} }))
}
afterEach(() => vi.unstubAllGlobals())
const DRAFT = 'hid-outreach:new-registration:'
const kept = () => Object.keys(sessionStorage).filter(key => key.startsWith(DRAFT))

describe('New registration on a phone', () => {
  it('types names as they are said: no autocorrect or spelling check, a capital for each word', async () => {
    await openNewRegistration()
    for (const id of ['outreach-case-name', 'outreach-consent-guardian']) {
      expect(box(id).getAttribute('autocapitalize')).toBe('words')
      expect(box(id).getAttribute('autocorrect')).toBe('off')
      expect(box(id).getAttribute('spellcheck')).toBe('false')
    }
  })

  it('offers "Next" on the keyboard of each one-line box, and Next goes to the next box without sending', async () => {
    touchScreen(true)
    await openNewRegistration()
    for (const id of ['outreach-consent-guardian', 'outreach-case-name', 'outreach-case-age', 'outreach-case-phone']) {
      expect(box(id).getAttribute('enterkeyhint')).toBe('next')
    }
    const name = box('outreach-case-name')
    name.focus()
    fireEvent.change(name, { target: { value: 'Oluwaseun Adebayo' } })
    const notCancelled = fireEvent.keyDown(name, { key: 'Enter' })

    expect(notCancelled).toBe(false)
    expect(document.activeElement).toBe(document.getElementById('outreach-case-sex'))
    fireEvent.keyDown(box('outreach-case-age'), { key: 'Enter' })
    expect(api.createOutreachCase).not.toHaveBeenCalled()
    expect(screen.queryByText('Complete this field.')).toBeNull()
  })

  it('keeps Enter as "Save" on a computer\'s keyboard: only a touch screen\'s Next moves to the next box', async () => {
    touchScreen(false)
    await openNewRegistration()
    const name = box('outreach-case-name')
    name.focus()
    fireEvent.change(name, { target: { value: 'Oluwaseun Adebayo' } })
    expect(fireEvent.keyDown(name, { key: 'Enter' })).toBe(true)
    expect(document.activeElement).toBe(name)
  })

  it('skips a box that cannot take focus (disabled by its fieldset) and goes on to the next that can', async () => {
    touchScreen(true)
    await openNewRegistration()
    const phone = box('outreach-case-phone')
    const fieldset = document.createElement('fieldset')
    fieldset.disabled = true
    // A box disabled by its fieldset (not by its own attribute) is passed over.
    const blocked = document.createElement('input')
    fieldset.append(blocked)
    phone.after(fieldset)
    phone.focus()
    expect(fireEvent.keyDown(phone, { key: 'Enter' })).toBe(false)
    expect(document.activeElement).not.toBe(blocked)
    expect(document.activeElement).not.toBe(phone)
    fieldset.remove()
  })

  it('asks before Cancel deletes what was typed: "Keep typing" keeps it, "Discard" deletes it', async () => {
    await openNewRegistration()
    fireEvent.change(box('outreach-case-name'), { target: { value: 'Oluwaseun Adebayo' } })
    fireEvent.change(box('outreach-case-age'), { target: { value: '34' } })
    await waitFor(() => expect(kept()).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    let dialog = await screen.findByRole('dialog', { name: 'Discard this registration?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(box('outreach-case-name').value).toBe('Oluwaseun Adebayo')
    expect(screen.getByRole('heading', { level: 1, name: 'New registration' })).toBeTruthy()
    expect(kept()).toHaveLength(1)

    // Back to list asks the same.
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }))
    dialog = await screen.findByRole('dialog', { name: 'Discard this registration?' })
    // A solid red button, as round 1's sign-out "Discard" is: it deletes what was typed.
    expect(within(dialog).getByRole('button', { name: 'Discard' }).className).toContain('bg-danger-fill')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' })) })
    expect(await screen.findByRole('heading', { level: 1, name: 'Outreach' })).toBeTruthy()
    expect(kept()).toHaveLength(0)
  })

  it('leaves at once, asking nothing, when nothing was typed', async () => {
    await openNewRegistration()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByRole('heading', { level: 1, name: 'Outreach' })).toBeTruthy()
  })

  it('pins Cancel and Save together, with Cancel as the way out, so the bottom menu can step aside for the form', async () => {
    await openNewRegistration()
    const bar = document.querySelector('[data-form-actions]')!
    expect(bar.getAttribute('data-form-actions')).toBe('sticky')
    expect([...bar.children].map(button => button.textContent)).toEqual(['Cancel', 'Save registration'])
    // The condition index.css hides the bottom menu on: a form whose pinned bar has a second button.
    expect(document.querySelector("form [data-form-actions='sticky'] > :nth-child(2)")?.textContent).toBe('Save registration')
  })
})

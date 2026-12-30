import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { renderDept } from '../harness'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { REMOVE_EFFECT, REMOVE_UNSENT } from '../../../../ehr-blue/departments/outreach/TeamMembers'
import { queueSyncText } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import {
  forgetOutreachSendOrder, memoryChecksStore, memoryQueueStore, outreachWorkKept, sendHealthChecksNow, sendSensitiveNow, sendWaitingOutreachEntriesFor, setOutreachChecksStore,
  setOutreachQueueStore, useOutreachQueue, type HealthChecksStore, type PendingHealthChecks, type PendingRegistration,
} from '../../../../ehr-blue/departments/outreach/offlineQueue'
import {
  memorySensitiveStore, setOutreachSensitiveStore, type PendingSensitiveTests, type SensitiveStore,
} from '../../../../ehr-blue/departments/outreach/sensitiveQueue'
import { formOfInput, keptForm } from '../../../../ehr-blue/departments/outreach/screening'
import type { OutreachScreeningInput, OutreachSensitiveTestInput } from '../../../../staff/api'

/*
 * An organiser ends a helper's access to the group (owner, 29 December 2026): asked first, sent once, and shown as
 * Removed only when Health ID said so. And what becomes of work still on the helper's phone, which the question warns
 * of. Fictional data only.
 */
const GROUP = '0e7c0000-0000-4000-8000-000000000001'
const session = vi.hoisted(() => ({ membershipId: 'b2000000-0000-4000-8000-0000000000aa', roles: ['outreach_organiser'] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(['outreach.campaign.read', 'outreach.campaign.write', 'outreach.registration.read',
      'outreach.registration.write'], { id: '0e7c0000-0000-4000-8000-000000000001', name: 'Ajegunle Health Volunteers',
      roles: session.roles, membershipId: session.membershipId })),
  }
})
const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCases: vi.fn(), outreachCasesPage: vi.fn(), outreachScreening: vi.fn(), createOutreachCase: vi.fn(),
  outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(), outreachInvitations: vi.fn(), createOutreachInvitation: vi.fn(),
  removeOutreachTeamMember: vi.fn(), saveOutreachScreening: vi.fn(), outreachSensitiveTests: vi.fn(), saveOutreachSensitiveTests: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const ME = 'b2000000-0000-4000-8000-0000000000aa'
const BISI = 'b2000000-0000-4000-8000-000000000001'
const TAYO = 'b2000000-0000-4000-8000-000000000002'
const member = (membershipId: string, name: string, roleCode: string | null = 'outreach_volunteer', status = 'active') => ({ membershipId, name,
  email: `${name.split(' ')[0]!.toLowerCase()}@example.test`, roleCode, status, joinedAt: '2026-11-10T09:00:00.000Z' })
const TEAM = [member(ME, 'Funke Ade', 'outreach_organiser'), member(BISI, 'Bisi Adeyemi'), member(TAYO, 'Tayo Ojo')]
const team = (members: unknown[]) => ({ members, invitations: [] })
const REMOVED = { membershipId: BISI, status: 'ended', endedAt: '2026-12-29T10:00:00.000Z', campaignsHandedOver: 0 }

beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  session.roles = ['outreach_organiser']
  forgetOutreachServed()
  setOutreachQueueStore(memoryQueueStore())
  api.outreachCampaigns.mockResolvedValue([{ id: 'campaign-1', name: 'Ajegunle health week', status: 'active', services: ['registration'],
    startsAt: '2026-11-01T00:00:00.000Z', rowVersion: 2 }])
  api.outreachCasesPage.mockResolvedValue({ items: [], nextCursor: null })
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockResolvedValue([])
  api.outreachScreening.mockRejectedValue(new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }))
  api.outreachInvitations.mockResolvedValue(team(TEAM))
})
afterEach(() => { setOutreachQueueStore(null) })

const press = async (button: HTMLElement) => { await act(async () => { fireEvent.click(button) }) }
async function openTeam() {
  renderDept(<Outreach />)
  const card = await screen.findByRole('region', { name: 'Your team' })
  await within(card).findByText('Bisi Adeyemi')
  return card
}
const question = (card: HTMLElement) => within(card).getByRole('group', { name: 'Remove Bisi Adeyemi from Ajegunle Health Volunteers?' })
async function ask(card: HTMLElement) {
  await press(within(card).getByRole('button', { name: 'Remove Bisi Adeyemi' }))
  return question(card)
}
const names = (card: HTMLElement) => within(within(card).getByRole('list', { name: 'Team members' })).getAllByRole('listitem')
  .map(row => ['Funke Ade', 'Bisi Adeyemi', 'Tayo Ojo'].find(name => row.textContent!.includes(name)))
const rowOf = (card: HTMLElement, name: string) => within(card).getByText(name).closest('li')!

const NO_SIGNAL = new HidApiError(0, 'x', { code: 'NETWORK_ERROR' })
const said = () => document.getElementById('outreach-team-said')!

describe('removing a helper from an outreach group', () => {
  it('is offered for each active helper, never for an organiser, oneself or someone already removed', async () => {
    api.outreachInvitations.mockResolvedValue(team([member(TAYO, 'Tayo Ojo', 'outreach_volunteer', 'ended'), ...TEAM.slice(0, 2),
      member('b2000000-0000-4000-8000-000000000003', 'Ngozi Eze', 'outreach_organiser')]))
    const card = await openTeam()
    expect(within(card).getAllByRole('button', { name: /^Remove / }).map(button => button.getAttribute('aria-label'))).toEqual(['Remove Bisi Adeyemi'])
    // Someone removed is said so, under those still in the team.
    expect(within(rowOf(card, 'Tayo Ojo')).getByText('Removed')).toBeTruthy()
    expect(card.textContent).not.toContain('Not active')
    expect(names(card)).toEqual(['Funke Ade', 'Bisi Adeyemi', undefined, 'Tayo Ojo'])
  })

  it('is not offered on the organiser’s own row, whatever role it is listed with', async () => {
    api.outreachInvitations.mockResolvedValue(team([member(ME, 'Funke Ade'), TEAM[1]]))
    const card = await openTeam()
    expect(within(card).queryByRole('button', { name: 'Remove Funke Ade' })).toBeNull()
  })

  it('asks first, in plain words with the warning about unsent work; Keep sends nothing and gives the focus back', async () => {
    const card = await openTeam()
    const asked = await ask(card)
    expect(document.activeElement?.textContent).toBe('Remove Bisi Adeyemi from Ajegunle Health Volunteers?')
    expect(asked.textContent).toContain(REMOVE_EFFECT)
    expect(within(asked).getByRole('note').textContent).toContain(REMOVE_UNSENT)
    expect(within(asked).getAllByRole('button').map(button => button.textContent)).toEqual(['Remove', 'Keep'])
    await press(within(asked).getByRole('button', { name: 'Keep' }))
    expect(within(card).queryByRole('group')).toBeNull()
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: 'Remove Bisi Adeyemi' }))
    expect(api.removeOutreachTeamMember).not.toHaveBeenCalled()
  })

  it('sends one request for two quick taps, says it is busy, then says it is done and shows them as Removed, lower down', async () => {
    let answer!: (value: unknown) => void
    api.removeOutreachTeamMember.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const card = await openTeam()
    const asked = await ask(card)
    const remove = within(asked).getByRole('button', { name: 'Remove' })
    await act(async () => { fireEvent.click(remove); fireEvent.click(remove) })
    expect(api.removeOutreachTeamMember.mock.calls).toEqual([[GROUP, BISI]])
    expect(within(asked).getByRole('button', { name: 'Removing…' }).getAttribute('aria-busy')).toBe('true')
    // Not said to be removed before the answer, and Keep can't pretend to stop it.
    expect(within(rowOf(card, 'Bisi Adeyemi')).getByText('Joined')).toBeTruthy()
    await press(within(asked).getByRole('button', { name: 'Keep' }))
    expect(question(card)).toBeTruthy()
    api.outreachInvitations.mockResolvedValue(team([TEAM[0], member(BISI, 'Bisi Adeyemi', 'outreach_volunteer', 'ended'), TEAM[2]]))
    await act(async () => { answer(REMOVED) })
    expect(within(card).getByText('Bisi Adeyemi was removed from Ajegunle Health Volunteers.')).toBeTruthy()
    expect(document.activeElement?.textContent).toContain('Bisi Adeyemi was removed')
    expect(card.textContent).not.toContain('You are now an admin')
    await waitFor(() => expect(api.outreachInvitations).toHaveBeenCalledTimes(2))
    expect(within(rowOf(card, 'Bisi Adeyemi')).getByText('Removed')).toBeTruthy()
    expect(within(rowOf(card, 'Bisi Adeyemi')).queryByRole('button')).toBeNull()
    expect(names(card)).toEqual(['Funke Ade', 'Tayo Ojo', 'Bisi Adeyemi'])
  })

  it('shows them as Removed even when the list can’t be read again, since Health ID said so', async () => {
    api.removeOutreachTeamMember.mockResolvedValue(REMOVED)
    const card = await openTeam()
    api.outreachInvitations.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    await press(within(await ask(card)).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(api.outreachInvitations).toHaveBeenCalledTimes(2))
    expect(within(rowOf(card, 'Bisi Adeyemi')).getByText('Removed')).toBeTruthy()
  })

  it.each([[1, 'You are now an admin of 1 campaign they were running.'], [3, 'You are now an admin of 3 campaigns they were running.']])(
    'says so when %i campaign(s) were handed over, and reads who is in the campaigns again', async (campaignsHandedOver, said) => {
      api.removeOutreachTeamMember.mockResolvedValue({ ...REMOVED, campaignsHandedOver })
      const card = await openTeam()
      await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(1))
      await press(within(await ask(card)).getByRole('button', { name: 'Remove' }))
      expect(within(card).getByText(new RegExp(said))).toBeTruthy()
      await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(2))
    })

  it.each([
    ['a server without the route', new HidApiError(404, 'x', { code: 'NOT_FOUND' }), /can’t be done right now\. Nobody was removed/],
    ['a gateway without the route', new HidApiError(404, 'x', { code: 'API_ROUTE_NOT_FOUND' }), /can’t be done right now\. Nobody was removed/],
    ['someone who isn’t the organiser', new HidApiError(403, 'x', { code: 'OUTREACH_ORGANISER_REQUIRED' }), /You can’t remove people from this group right now/],
    ['a paused group', new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }), /not while Health ID has paused the group/],
    ['too many tries', new HidApiError(429, 'x', { code: 'RATE_LIMITED' }), /wait a few minutes/],
    ['a session that ended', new HidApiError(401, 'x', { code: 'AUTHENTICATION_REQUIRED' }), /sign in again/],
    ['no signal', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), /couldn’t check whether Bisi Adeyemi was removed.*press Remove again/],
    ['no answer in time', new HidApiError(0, 'x', { code: 'REQUEST_TIMEOUT' }), /couldn’t check whether Bisi Adeyemi was removed/],
    ['a server fault', new HidApiError(503, 'x', { code: 'SERVICE_UNAVAILABLE' }), /couldn’t check whether Bisi Adeyemi was removed/],
  ])('%s: said in plain words in the question, nobody shown as removed, and it can be tried again', async (_, refusal, words) => {
    api.removeOutreachTeamMember.mockRejectedValueOnce(refusal).mockResolvedValueOnce(REMOVED)
    const card = await openTeam()
    const asked = await ask(card)
    await press(within(asked).getByRole('button', { name: 'Remove' }))
    expect(within(asked).getByRole('alert').textContent).toMatch(words)
    expect(asked.textContent).not.toMatch(/OUTREACH_|NOT_FOUND|40\d/)
    expect(within(rowOf(card, 'Bisi Adeyemi')).getByText('Joined')).toBeTruthy()
    expect(within(card).queryByText('Removed')).toBeNull()
    await press(within(asked).getByRole('button', { name: 'Remove' }))
    expect(within(card).getByText(/^Bisi Adeyemi was removed from Ajegunle Health Volunteers\./)).toBeTruthy()
  })

  it.each([
    ['OUTREACH_TEAM_MEMBER_NOT_FOUND', 404, 'This person is not in your team any more. The list has been read again.'],
    ['OUTREACH_TEAM_MEMBER_ORGANISER', 409, 'This person is an organiser of the group. An organiser can’t be removed here.'],
  ])('%s closes the question, says why and reads the list again', async (code, status, words) => {
    api.removeOutreachTeamMember.mockRejectedValue(new HidApiError(status, 'x', { code }))
    const card = await openTeam()
    await press(within(await ask(card)).getByRole('button', { name: 'Remove' }))
    expect(within(card).queryByRole('group')).toBeNull()
    expect(within(card).getByRole('alert').textContent).toBe(words)
    expect(document.activeElement?.textContent).toBe(words)
    await waitFor(() => expect(api.outreachInvitations).toHaveBeenCalledTimes(2))
  })

  it('shows nobody as removed for an answer that does not say so', async () => {
    api.removeOutreachTeamMember.mockResolvedValue({})
    const card = await openTeam()
    const asked = await ask(card)
    await press(within(asked).getByRole('button', { name: 'Remove' }))
    expect(within(asked).getByRole('alert').textContent).toMatch(/couldn’t check whether/)
    expect(within(card).queryByText('Removed')).toBeNull()
  })

  it('leaves the focus with someone who is typing an invitation when a slow answer comes, and still says it', async () => {
    let answer!: (value: unknown) => void
    api.removeOutreachTeamMember.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const card = await openTeam()
    await press(within(await ask(card)).getByRole('button', { name: 'Remove' }))
    const email = within(card).getByLabelText(/Their email/)
    email.focus()
    await act(async () => { answer(REMOVED) })
    expect(document.activeElement).toBe(email)
    expect(within(said()).getByRole('status').textContent).toContain('Bisi Adeyemi was removed')
  })

  it('leaves it there too when the answer closes the question without removing anyone', async () => {
    let refuse!: (reason: unknown) => void
    api.removeOutreachTeamMember.mockReturnValue(new Promise((_, reject) => { refuse = reject }))
    const card = await openTeam()
    await press(within(await ask(card)).getByRole('button', { name: 'Remove' }))
    const email = within(card).getByLabelText(/Their email/)
    email.focus()
    await act(async () => { refuse(new HidApiError(409, 'x', { code: 'OUTREACH_TEAM_MEMBER_ORGANISER' })) })
    expect(document.activeElement).toBe(email)
    expect(within(said()).getByRole('alert').textContent).toMatch(/is an organiser/)
  })

  it('a lost answer, then Remove again: who is in the campaigns is read again, and what may have been handed over is said', async () => {
    api.removeOutreachTeamMember.mockRejectedValueOnce(NO_SIGNAL).mockResolvedValueOnce(REMOVED)
    const card = await openTeam()
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(1))
    const asked = await ask(card)
    await press(within(asked).getByRole('button', { name: 'Remove' }))
    await press(within(asked).getByRole('button', { name: 'Remove' }))
    expect(within(card).getByText('Bisi Adeyemi was removed from Ajegunle Health Volunteers. If they were the only admin of a campaign that isn’t finished, you are now its admin.')).toBeTruthy()
    await waitFor(() => expect(api.outreachCampaignMembers).toHaveBeenCalledTimes(2))
  })

  it('a lost answer, then Keep: the list is read again and shows what Health ID holds', async () => {
    api.removeOutreachTeamMember.mockRejectedValueOnce(NO_SIGNAL)
    const card = await openTeam()
    const asked = await ask(card)
    await press(within(asked).getByRole('button', { name: 'Remove' }))
    api.outreachInvitations.mockResolvedValue(team([TEAM[0], member(BISI, 'Bisi Adeyemi', null, 'ended'), TEAM[2]]))
    await press(within(asked).getByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(within(rowOf(card, 'Bisi Adeyemi')).getByText('Removed')).toBeTruthy())
    expect(api.outreachInvitations).toHaveBeenCalledTimes(2)
    expect(said().textContent).toBe('')
    // The Remove button it would have gone back to is not there any more: the focus stays above the list.
    expect(document.activeElement).toBe(said())
    expect(said().className).not.toContain('hidden')
  })

  it('a lost answer, then Keep, still with no signal: it goes on saying that it couldn’t be checked', async () => {
    api.removeOutreachTeamMember.mockRejectedValueOnce(NO_SIGNAL)
    const card = await openTeam()
    const asked = await ask(card)
    await press(within(asked).getByRole('button', { name: 'Remove' }))
    api.outreachInvitations.mockRejectedValue(NO_SIGNAL)
    await press(within(asked).getByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(api.outreachInvitations).toHaveBeenCalledTimes(2))
    expect(within(said()).getByRole('alert').textContent).toMatch(/couldn’t check whether Bisi Adeyemi was removed/)
    // Asked again and answered: said to be removed, and not that it couldn't be checked.
    api.removeOutreachTeamMember.mockResolvedValueOnce(REMOVED)
    await press(within(await ask(card)).getByRole('button', { name: 'Remove' }))
    expect(said().textContent).toMatch(/Bisi Adeyemi was removed from/)
    expect(said().textContent).not.toMatch(/couldn’t check/)
  })

  it('shows them as Removed when the list was read again on the way and can’t be read after', async () => {
    let answer!: (value: unknown) => void
    api.removeOutreachTeamMember.mockReturnValue(new Promise(resolve => { answer = resolve }))
    api.createOutreachInvitation.mockResolvedValue({ deliveryOutcome: 'sent' })
    const card = await openTeam()
    await press(within(await ask(card)).getByRole('button', { name: 'Remove' }))
    api.outreachInvitations.mockResolvedValue(team(TEAM.map(one => ({ ...one }))))
    fireEvent.change(within(card).getByLabelText(/Their name/), { target: { value: 'Ngozi Eze' } })
    fireEvent.change(within(card).getByLabelText(/Their email/), { target: { value: 'ngozi@example.test' } })
    await press(within(card).getByRole('button', { name: 'Send invitation' }))
    await waitFor(() => expect(api.outreachInvitations).toHaveBeenCalledTimes(2))
    api.outreachInvitations.mockRejectedValue(NO_SIGNAL)
    await act(async () => { answer(REMOVED) })
    await waitFor(() => expect(api.outreachInvitations).toHaveBeenCalledTimes(3))
    expect(within(rowOf(card, 'Bisi Adeyemi')).getByText('Removed')).toBeTruthy()
    expect(within(rowOf(card, 'Bisi Adeyemi')).queryByRole('button')).toBeNull()
  })

  it('names no role for someone removed: their roles ended with their access, so the list gives none', async () => {
    api.outreachInvitations.mockResolvedValue(team([TEAM[0], TEAM[1], member(TAYO, 'Tayo Ojo', null, 'ended')]))
    const card = await openTeam()
    expect(rowOf(card, 'Tayo Ojo').textContent).toContain('tayo@example.test')
    expect(rowOf(card, 'Tayo Ojo').textContent).not.toMatch(/Team member|Helper|·/)
    expect(rowOf(card, 'Bisi Adeyemi').textContent).toContain('Helper · bisi@example.test')
  })
})

/*
 * As the queue really behaves (offlineQueue.ts): what the phone tries to send after the access was ended (401
 * OUTREACH_MEMBERSHIP_ENDED) waits, and goes by itself once the helper is back in the group. A login that is not in the
 * team for another reason (403) is refused, and that work never goes again by itself.
 */
describe('work still on a removed helper’s phone', () => {
  const kept: PendingRegistration = { localCommandId: 'c0000000-0000-4000-8000-000000000001', temporaryPatientId: 'tmp_1', accountId: 'helper-1',
    facilityId: GROUP, savedAt: new Date().toISOString(), state: 'waiting', input: { campaignId: 'campaign-1', fullName: 'Kemi Balogun', sex: 'female', ageYears: 30 } }

  const ENDED_WORDS = 'Your access to this group has ended. What is saved on this phone is not sent yet. Ask the organiser for a new '
    + 'invitation: after you accept it, it is sent by itself. After 14 days it can be deleted from this phone. Then it is gone.'

  it('waits when the access has ended (401 OUTREACH_MEMBERSHIP_ENDED), says so in the clinical lead’s words, and goes by itself after a new invitation', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    setOutreachChecksStore(memoryChecksStore())
    forgetOutreachSendOrder()
    await store.put(kept)
    api.createOutreachCase.mockRejectedValue(new HidApiError(401, 'x', { code: 'OUTREACH_MEMBERSHIP_ENDED' }))
    const { result } = renderHook(() => useOutreachQueue('helper-1', GROUP, () => undefined))
    await waitFor(() => expect(api.createOutreachCase).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.syncing).toBe(false))
    let round: Awaited<ReturnType<typeof result.current.sync>> = null
    await act(async () => { round = await result.current.sync() })
    expect(await store.list()).toEqual([kept])
    // Signing in again would change nothing, so it is never said.
    expect(queueSyncText(round!)).toBe(ENDED_WORDS)
    expect(await outreachWorkKept('helper-1')).toBe(true)
    expect(await outreachWorkKept('helper-2')).toBe(false)
    api.createOutreachCase.mockResolvedValue({ id: 'case-1' })
    await act(async () => { round = await result.current.sync() })
    expect(queueSyncText(round!)).toBe('Sent 1 registration to Health ID.')
    expect(await store.list()).toEqual([])
  })

  it('is told to the organiser as it is, before they remove anyone', () => {
    expect(REMOVE_UNSENT).toContain('can’t be sent after you remove them. If you invite them again and they accept, it is sent by itself. '
      + 'After 14 days it can be deleted from their phone. Then it is gone.')
    expect(REMOVE_UNSENT).not.toContain('never')
  })

  /** What Identity answers a login that is not in the team: in no group, in another, or in a hospital that does no outreach. */
  const NOT_IN_TEAM = ['NO_ACTIVE_FACILITY_MEMBERSHIP', 'FACILITY_ACCESS_DENIED', 'PRODUCT_NOT_AUTHORISED']
  const REFUSED = 'Health ID didn’t take this registration, because you were not in this outreach team when it was sent. '
    + 'It is not sent again by itself. If you are in the team now, register this person again.'

  it.each(NOT_IN_TEAM)('is refused when they are not in the team (403 %s), stays on the phone, and does not go by itself', async code => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    setOutreachChecksStore(memoryChecksStore())
    forgetOutreachSendOrder()
    await store.put(kept)
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(403, 'x', { code }))
    await sendWaitingOutreachEntriesFor('helper-1')
    expect(await store.list()).toEqual([{ ...kept, state: 'refused', refusal: REFUSED }])
    api.createOutreachCase.mockResolvedValue({ id: 'case-1' })
    await sendWaitingOutreachEntriesFor('helper-1')
    expect(api.createOutreachCase).toHaveBeenCalledTimes(1)
  })

  it('that was not tried while they were out goes when they are back', async () => {
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    setOutreachChecksStore(memoryChecksStore())
    forgetOutreachSendOrder()
    await store.put(kept)
    api.createOutreachCase.mockResolvedValue({ id: 'case-1' })
    await sendWaitingOutreachEntriesFor('helper-1')
    expect(await store.list()).toEqual([])
  })

  it('says nothing untrue once they are back in the group: when it was sent, not that they are out now', async () => {
    session.roles = ['outreach_volunteer']
    const { fakeFacility, staffContext } = await import('../harness')
    const accountId = staffContext(fakeFacility([])).state.session.actor.id
    const store = memoryQueueStore()
    setOutreachQueueStore(store)
    setOutreachChecksStore(memoryChecksStore())
    forgetOutreachSendOrder()
    await store.put({ ...kept, accountId })
    api.createOutreachCase.mockRejectedValueOnce(new HidApiError(403, 'x', { code: 'NO_ACTIVE_FACILITY_MEMBERSHIP' }))
    await sendWaitingOutreachEntriesFor(accountId)
    renderDept(<Outreach />)
    const row = (await screen.findByText('Kemi Balogun')).closest('li')!
    expect(within(row).getByRole('alert').textContent).toBe(REFUSED)
    expect(row.textContent).not.toMatch(/any more|invite you again/)
  })

  describe('results for someone already registered', () => {
    const READING = { bpSystolic: 120, bpDiastolic: 80 } as unknown as OutreachScreeningInput
    const health: PendingHealthChecks = { entryId: 'e0000000-0000-4000-8000-000000000001', accountId: 'helper-1', facilityId: GROUP, target: { caseId: 'case-1' },
      personName: 'Kemi Balogun', input: READING, idempotencyKey: 'k-1', baseVersion: null, base: null, form: keptForm(formOfInput(READING)), attempted: false,
      savedAt: new Date().toISOString(), state: 'waiting' }
    const hiv = { test: 'hiv', result: 'non_reactive', consented: true, consentMethod: 'self' } as unknown as OutreachSensitiveTestInput
    const sensitive = { entryId: 's0000000-0000-4000-8000-000000000001', accountId: 'helper-1', facilityId: GROUP, target: { caseId: 'case-1' }, tests: [hiv],
      idempotencyKey: 'k-2', baseVersion: null, base: {}, attempted: false, savedAt: new Date().toISOString(), keptAt: new Date().toISOString(),
      state: 'waiting' } as unknown as PendingSensitiveTests
    const HEALTH_REFUSED = 'Health ID didn’t take these health checks, because you were not in this outreach team when they were sent. '
      + 'They are not sent again by themselves. If you are in the team now, open this person’s registration and save them again.'
    const SENSITIVE_REFUSED = 'Health ID didn’t take these results, because you were not in this outreach team when they were sent. '
      + 'They are not sent again by themselves. If you are in the team now, open this person’s registration and save them again.'
    let checks: HealthChecksStore
    let results: SensitiveStore
    beforeEach(() => {
      forgetOutreachSendOrder()
      setOutreachChecksStore(checks = memoryChecksStore())
      setOutreachSensitiveStore(results = memorySensitiveStore())
    })
    afterEach(() => { setOutreachChecksStore(null); setOutreachSensitiveStore(null) })

    it.each(NOT_IN_TEAM)('health checks are kept with the true reason, not as wrong values (403 %s)', async code => {
      await checks.change(() => ({ put: [health], result: undefined }))
      api.saveOutreachScreening.mockRejectedValue(new HidApiError(403, 'x', { code }))
      await sendWaitingOutreachEntriesFor('helper-1')
      expect((await checks.list())[0]).toMatchObject({ state: 'refused', refusal: HEALTH_REFUSED, input: READING })
      await sendWaitingOutreachEntriesFor('helper-1')
      expect(api.saveOutreachScreening).toHaveBeenCalledTimes(1)
    })

    it('health checks opened with signal are told the same', async () => {
      await checks.change(() => ({ put: [health], result: undefined }))
      api.saveOutreachScreening.mockRejectedValue(new HidApiError(403, 'x', { code: 'NO_ACTIVE_FACILITY_MEMBERSHIP' }))
      expect(await sendHealthChecksNow(health.entryId)).toEqual({ kind: 'refused', refusal: HEALTH_REFUSED })
      expect((await checks.list())[0]).toMatchObject({ state: 'refused', refusal: HEALTH_REFUSED })
    })

    it.each(NOT_IN_TEAM)('sensitive results are kept with the true reason, not as wrong results (403 %s)', async code => {
      await results.change(() => ({ put: [sensitive], result: undefined }))
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(403, 'x', { code }))
      api.outreachSensitiveTests.mockRejectedValue(new HidApiError(403, 'x', { code }))
      await sendWaitingOutreachEntriesFor('helper-1')
      expect((await results.list())[0]).toMatchObject({ state: 'refused', refusal: SENSITIVE_REFUSED, tests: [hiv] })
    })

    it('sensitive results opened with signal are told the same', async () => {
      await results.change(() => ({ put: [sensitive], result: undefined }))
      api.saveOutreachSensitiveTests.mockRejectedValue(new HidApiError(403, 'x', { code: 'NO_ACTIVE_FACILITY_MEMBERSHIP' }))
      api.outreachSensitiveTests.mockRejectedValue(new HidApiError(403, 'x', { code: 'NO_ACTIVE_FACILITY_MEMBERSHIP' }))
      expect(await sendSensitiveNow(sensitive.entryId)).toEqual({ kind: 'refused', refusal: SENSITIVE_REFUSED })
      expect((await results.list())[0]).toMatchObject({ state: 'refused', refusal: SENSITIVE_REFUSED })
    })
  })
})

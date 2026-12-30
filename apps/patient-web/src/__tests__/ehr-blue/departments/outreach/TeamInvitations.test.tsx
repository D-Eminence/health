import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
const api = vi.hoisted(() => ({ outreachInvitations: vi.fn(), createOutreachInvitation: vi.fn(), cancelOutreachInvitation: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
import { OutreachTeam } from '../../../../ehr-blue/departments/outreach/outreachGroup'
import { CANCEL_EFFECT } from '../../../../ehr-blue/departments/outreach/TeamInvitations'

/* An organiser cancels an invitation nobody has accepted yet (owner, 30 December 2026). Fictional data only. */
const GROUP = 'group-1'
const ORGANISER = { membershipId: 'm-1', name: 'Demo Organiser', email: 'organiser@example.test', roleCode: 'outreach_organiser', status: 'active', joinedAt: '2026-12-01T08:00:00.000Z' }
const waiting = (n: number, name: string) => ({ invitationId: `b1000000-0000-4000-8000-00000000000${n}`, name, email: `person${n}@example.test`, status: 'pending',
  expiresAt: '2027-01-05T08:00:00.000Z', createdAt: '2026-12-29T08:00:00.000Z', acceptedAt: null })
const [TAYO, NGOZI] = [waiting(1, 'Tayo Ojo'), waiting(2, 'Ngozi Bello')]
const team = (invitations: readonly unknown[], members: readonly unknown[] = [ORGANISER]) => ({ members, invitations })
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const open = async () => {
  render(<OutreachTeam groupName="Demo Volunteers" facilityId={GROUP} />)
  await screen.findByText('Tayo Ojo')
}
/** Presses "Cancel invitation" beside Tayo, and answers the question. */
const ask = () => click(button('Cancel invitation to Tayo Ojo'))
const confirm = () => click(within(screen.getByRole('group')).getByRole('button', { name: 'Cancel invitation' }))

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset()
  api.outreachInvitations.mockResolvedValue(team([TAYO, NGOZI]))
  api.cancelOutreachInvitation.mockResolvedValue({ revoked: true, invitationId: TAYO.invitationId })
})
afterEach(cleanup)

describe('cancelling a waiting invitation', () => {
  it('asks first, says what happens to the link, and cancels only that one', async () => {
    await open()
    await ask()
    expect(api.cancelOutreachInvitation).not.toHaveBeenCalled()
    expect(document.activeElement?.textContent).toBe('Cancel the invitation to Tayo Ojo?')
    expect(screen.getByText(CANCEL_EFFECT)).toBeTruthy()
    api.outreachInvitations.mockResolvedValue(team([NGOZI]))
    await confirm()
    expect(api.cancelOutreachInvitation.mock.calls).toEqual([[GROUP, TAYO.invitationId]])
    expect(screen.getByText('The invitation to Tayo Ojo was cancelled.')).toBeTruthy()
    expect(document.activeElement?.textContent).toContain('was cancelled')
    expect(within(screen.getByRole('list', { name: 'Team invitations' })).queryByText('Tayo Ojo')).toBeNull()
    expect(screen.getByText('Ngozi Bello')).toBeTruthy()
    expect(api.outreachInvitations).toHaveBeenCalledTimes(2)
  })

  it('"Keep it" sends nothing and goes back to its button', async () => {
    await open()
    await ask()
    await click(button('Keep it'))
    expect(api.cancelOutreachInvitation).not.toHaveBeenCalled()
    expect(screen.queryByRole('group')).toBeNull()
    expect(document.activeElement).toBe(button('Cancel invitation to Tayo Ojo'))
  })

  it('two quick taps send one request', async () => {
    let answer: (value: unknown) => void = () => undefined
    api.cancelOutreachInvitation.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    await open()
    await ask()
    const sure = within(screen.getByRole('group')).getByRole('button', { name: 'Cancel invitation' })
    act(() => { fireEvent.click(sure); fireEvent.click(sure) })
    expect(api.cancelOutreachInvitation).toHaveBeenCalledTimes(1)
    await click(button('Keep it'))
    expect(screen.getByRole('group')).toBeTruthy()
    await act(async () => { answer({ revoked: true, invitationId: TAYO.invitationId }) })
    expect(screen.getByText('The invitation to Tayo Ojo was cancelled.')).toBeTruthy()
  })

  it('stays gone although the list can’t be read again', async () => {
    await open()
    await ask()
    api.outreachInvitations.mockRejectedValue(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    await confirm()
    expect(screen.queryByText('Tayo Ojo')).toBeNull()
    expect(screen.getByText('The invitation to Tayo Ojo was cancelled.')).toBeTruthy()
  })

  it('someone who has just joined: says so, and the list read again shows them', async () => {
    await open()
    await ask()
    api.cancelOutreachInvitation.mockRejectedValue(new HidApiError(404, 'x', { code: 'OUTREACH_INVITATION_NOT_FOUND' }))
    api.outreachInvitations.mockResolvedValue(team([NGOZI], [ORGANISER, { ...ORGANISER, membershipId: 'm-2', name: 'Tayo Ojo', email: TAYO.email, roleCode: 'outreach_volunteer' }]))
    await confirm()
    expect(screen.getByRole('alert').textContent).toBe('The invitation to Tayo Ojo isn’t waiting any more. It may already have been cancelled, or they may have joined: look for their name in the list above.')
    expect(screen.queryByRole('group')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Team members' })).getByText('Tayo Ojo')).toBeTruthy()
  })

  it.each([
    ['no signal', new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }), /^We couldn’t check whether the invitation to Tayo Ojo was cancelled\./],
    ['stopped before the answer', new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }), /^We couldn’t check whether/],
    ['an answer that doesn’t say so', null, /^We couldn’t check whether/],
    ['an older Health ID without it', new HidApiError(404, 'x', { code: 'NOT_FOUND' }), /^Invitations can’t be cancelled right now\. Nothing was cancelled\./],
    ['not the organiser any more', new HidApiError(403, 'x', { code: 'OUTREACH_ORGANISER_REQUIRED' }), /^You can’t cancel invitations right now\./],
    ['the group paused', new HidApiError(423, 'x', { code: 'OUTREACH_ORGANISER_SUSPENDED' }), /paused by Health ID/],
  ])('%s: never said to be cancelled, and can be tried again', async (_name, refusal, words) => {
    await open()
    await ask()
    if (refusal) api.cancelOutreachInvitation.mockRejectedValueOnce(refusal)
    else api.cancelOutreachInvitation.mockResolvedValueOnce(undefined)
    await confirm()
    expect(screen.getByRole('alert').textContent).toMatch(words)
    expect(screen.queryByText('The invitation to Tayo Ojo was cancelled.')).toBeNull()
    expect(screen.getByText('Tayo Ojo')).toBeTruthy()
    await confirm()
    expect(screen.getByText('The invitation to Tayo Ojo was cancelled.')).toBeTruthy()
  })

  it('kept after an unclear answer: the list is read again, which tells', async () => {
    await open()
    await ask()
    api.cancelOutreachInvitation.mockRejectedValueOnce(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))
    await confirm()
    api.outreachInvitations.mockResolvedValue(team([NGOZI]))
    await click(button('Keep it'))
    expect(screen.queryByText('Tayo Ojo')).toBeNull()
  })

  it('invited again: what was said about the cancelled one goes, and an email that may not have gone is said', async () => {
    await open()
    await ask()
    api.outreachInvitations.mockResolvedValue(team([NGOZI]))
    await confirm()
    api.outreachInvitations.mockResolvedValue(team([TAYO, NGOZI]))
    api.createOutreachInvitation.mockResolvedValue({ invitationId: 'b9', expiresAt: null, deliveryOutcome: 'unknown', replayed: false })
    fireEvent.change(screen.getByRole('textbox', { name: /Their name/ }), { target: { value: 'Tayo Ojo' } })
    fireEvent.change(screen.getByRole('textbox', { name: /Their email/ }), { target: { value: 'person1@example.test' } })
    await click(button('Send invitation'))
    expect(screen.queryByText('The invitation to Tayo Ojo was cancelled.')).toBeNull()
    expect(screen.getByText(/^The invitation to Tayo Ojo was made, but we can’t be sure the email went out\./)).toBeTruthy()
    expect(screen.queryByText(/^Invitation sent to/)).toBeNull()
  })

  it('the one asked about leaves the list meanwhile: said, with the focus on it', async () => {
    await open()
    await ask()
    api.outreachInvitations.mockResolvedValue(team([NGOZI]))
    api.createOutreachInvitation.mockResolvedValue({ invitationId: 'b9', expiresAt: null, deliveryOutcome: 'accepted', replayed: false })
    fireEvent.change(screen.getByRole('textbox', { name: /Their name/ }), { target: { value: 'Ada Eze' } })
    fireEvent.change(screen.getByRole('textbox', { name: /Their email/ }), { target: { value: 'ada@example.test' } })
    await click(button('Send invitation'))
    expect(screen.queryByRole('group')).toBeNull()
    expect(screen.getByRole('alert').textContent).toMatch(/^The invitation to Tayo Ojo isn’t waiting any more\./)
    expect(api.cancelOutreachInvitation).not.toHaveBeenCalled()
  })

  it('offers it only for one still waiting', async () => {
    api.outreachInvitations.mockResolvedValue(team([TAYO, { ...NGOZI, status: 'expired' }]))
    await open()
    expect(screen.getAllByRole('button', { name: /^Cancel invitation to/ })).toHaveLength(1)
    expect(screen.getByText('Expired')).toBeTruthy()
  })
})

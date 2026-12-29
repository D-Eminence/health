import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import {
  AGENT_ID, AGENT_ROW, expectPlainWords, INVITATION_ID, json, ME, MASTER_ID, meBody, NEW_AGENT_ID, openHub, PARTNER, problem, sentTo, serve,
  session, SESSION,
} from './partnerHarness'

/**
 * A master's team (contract section 9, functions 12 to 16) and the Partner Hub's defect 13: after a master adds an
 * agent, saves an agent's details or resends an invitation, a dialog says what was done. Writes carry an
 * Idempotency-Key, and an edit the row's version as If-Match. Fictional partners only.
 */
vi.mock('../../env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../Turnstile', () => ({ Turnstile: () => null }))
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/
const SELF_ROW = { ...AGENT_ROW, id: MASTER_ID, fullName: 'Partner One', email: 'partner@example.test', memberType: 'master', parentMemberId: null,
  invitationStatus: 'accepted', agreementAccepted: true }
const MEMBERS = `GET ${PARTNER}/members`
const page = (items: unknown[]) => json({ items, page: 1, pageSize: 50, total: items.length })
const AGENT_DETAIL = { ...AGENT_ROW, address: '2 Example Road', finance: null }
const NEW_AGENT = { fullName: 'Agent Three', email: 'agent3@example.test', phone: '+2348000000003', state: 'Lagos', city: 'Surulere', address: '3 Example Close' }

async function press(name: string, within_: HTMLElement | Document = document) {
  const button = within_ === document ? await screen.findByRole('button', { name }) : within(within_ as HTMLElement).getByRole('button', { name })
  await act(async () => { fireEvent.click(button) })
}

async function addAgent() {
  await press('Add agent')
  const form = await screen.findByRole('dialog', { name: 'Add a field agent' })
  const field = (label: string, value: string) => fireEvent.change(within(form).getByLabelText(label), { target: { value } })
  field('Full name', NEW_AGENT.fullName); field('Email', NEW_AGENT.email); field('Phone number', NEW_AGENT.phone)
  field('State', NEW_AGENT.state); field('City or town', NEW_AGENT.city); field('Address', NEW_AGENT.address)
  await press('Add and invite', form)
}

describe('a master’s team', () => {
  it('lists the agents with their invitation and agreement in words, without the master’s own row', async () => {
    serve({ [MEMBERS]: [page([SELF_ROW, AGENT_ROW])] })
    await openHub('/team')
    const row = (await screen.findByRole('link', { name: 'Agent Two' })).closest('tr')!
    expect(within(row).getByText('Invitation sent')).toBeTruthy()
    expect(within(row).getByText('Agreement not accepted yet')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Partner One' })).toBeNull()
    expectPlainWords()
  })

  it('adds an agent and says the invitation went (defect 13)', async () => {
    const calls = serve({ [MEMBERS]: [page([SELF_ROW, AGENT_ROW])],
      [`POST ${PARTNER}/members`]: [json({ id: NEW_AGENT_ID, invitationId: INVITATION_ID, invitationSent: true, replayed: false }, 201)] })
    await openHub('/team')
    await addAgent()
    const [sent] = sentTo(calls, 'POST', `${PARTNER}/members`)
    expect(sent!.body).toEqual(NEW_AGENT)
    expect(sent!.headers.get('Idempotency-Key')).toMatch(KEY)
    const dialog = await screen.findByRole('dialog', { name: 'Agent added' })
    expect(within(dialog).getByText('We sent an invitation to agent3@example.test. Agent Three can sign in once they accept it.')).toBeTruthy()
    expectPlainWords()
    await press('Done', dialog)
    expect(screen.queryByRole('dialog')).toBeNull()
    // The list is read again with the new agent.
    expect(sentTo(calls, 'GET', `${PARTNER}/members`).length).toBeGreaterThan(1)
  })

  it('says when the invitation email could not be sent, and resends it from the dialog', async () => {
    const calls = serve({ [MEMBERS]: [page([SELF_ROW])],
      [`POST ${PARTNER}/members`]: [json({ id: NEW_AGENT_ID, invitationId: INVITATION_ID, invitationSent: false, replayed: false }, 201)],
      [`POST ${PARTNER}/members/${NEW_AGENT_ID}/invitation`]: [json({ invitationId: INVITATION_ID, invitationSent: true, replayed: false }, 202)] })
    await openHub('/team')
    await addAgent()
    const dialog = await screen.findByRole('dialog', { name: 'Agent added' })
    expect(within(dialog).getByText('Agent Three is added, but the invitation email could not be sent. Use Resend invitation to try again.')).toBeTruthy()
    await press('Resend invitation', dialog)
    const [resent] = sentTo(calls, 'POST', `${PARTNER}/members/${NEW_AGENT_ID}/invitation`)
    expect(resent!.body).toEqual({})
    expect(resent!.headers.get('Idempotency-Key')).toMatch(KEY)
    const after = await screen.findByRole('dialog', { name: 'Invitation sent' })
    expect(within(after).getByText('We sent a new invitation to agent3@example.test. The earlier one no longer works.')).toBeTruthy()
  })

  it('shows an address another partner has under the email field, and no dialog', async () => {
    serve({ [MEMBERS]: [page([SELF_ROW])], [`POST ${PARTNER}/members`]: [problem(409, 'EMAIL_IN_USE', 'Email in use')] })
    await openHub('/team')
    await addAgent()
    const form = screen.getByRole('dialog', { name: 'Add a field agent' })
    expect(within(form).getByText('Another partner already uses this email address.')).toBeTruthy()
    expect(within(form).getByLabelText('Email').getAttribute('aria-invalid')).toBe('true')
    expect(screen.queryByRole('dialog', { name: 'Agent added' })).toBeNull()
    expectPlainWords()
  })

  it('says an address this team cannot use without naming why, on 422 QA_ADDRESS_REQUIRED', async () => {
    serve({ [MEMBERS]: [page([SELF_ROW])], [`POST ${PARTNER}/members`]: [problem(422, 'QA_ADDRESS_REQUIRED', 'QA address required')] })
    await openHub('/team')
    await addAgent()
    expect(await screen.findByText('Use an address this team’s accounts can use. Ask Health ID if you are not sure.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/\bQA\b/)
  })
})

describe('one agent', () => {
  it('saves the agent’s details with If-Match and says so (defect 13)', async () => {
    const calls = serve({ [`GET ${PARTNER}/members/${AGENT_ID}`]: [json(AGENT_DETAIL)],
      [`PATCH ${PARTNER}/members/${AGENT_ID}`]: [json({ ...AGENT_DETAIL, fullName: 'Agent Two Renamed', rowVersion: 3 })] })
    await openHub(`/team/${AGENT_ID}`)
    await press('Edit details')
    const form = await screen.findByRole('dialog', { name: 'Edit agent details' })
    expect(within(form).queryByLabelText('Email')).toBeNull()
    fireEvent.change(within(form).getByLabelText('Full name'), { target: { value: 'Agent Two Renamed' } })
    await press('Save changes', form)
    const [patched] = sentTo(calls, 'PATCH', `${PARTNER}/members/${AGENT_ID}`)
    expect(patched!.headers.get('If-Match')).toBe('"2"')
    expect(patched!.headers.get('Idempotency-Key')).toMatch(KEY)
    expect(patched!.body).toEqual({ fullName: 'Agent Two Renamed', phone: '+2348000000002', state: 'Lagos', city: 'Yaba', address: '2 Example Road' })
    const dialog = await screen.findByRole('dialog', { name: 'Changes saved' })
    expect(within(dialog).getByText('Agent Two Renamed’s details are saved.')).toBeTruthy()
  })

  it('resends an invitation and says so (defect 13)', async () => {
    const calls = serve({ [`GET ${PARTNER}/members/${AGENT_ID}`]: [json(AGENT_DETAIL)],
      [`POST ${PARTNER}/members/${AGENT_ID}/invitation`]: [json({ invitationId: INVITATION_ID, invitationSent: true, replayed: false }, 202)] })
    await openHub(`/team/${AGENT_ID}`)
    await press('Resend invitation')
    expect(sentTo(calls, 'POST', `${PARTNER}/members/${AGENT_ID}/invitation`)[0]!.headers.get('Idempotency-Key')).toMatch(KEY)
    const dialog = await screen.findByRole('dialog', { name: 'Invitation sent' })
    expect(within(dialog).getByText('We sent a new invitation to agent2@example.test. The earlier one no longer works.')).toBeTruthy()
    expectPlainWords()
  })

  it('says an agent who has joined has no invitation to resend, on 409 ALREADY_ACCEPTED', async () => {
    serve({ [`GET ${PARTNER}/members/${AGENT_ID}`]: [json(AGENT_DETAIL)],
      [`POST ${PARTNER}/members/${AGENT_ID}/invitation`]: [problem(409, 'ALREADY_ACCEPTED', 'Already accepted')] })
    await openHub(`/team/${AGENT_ID}`)
    await press('Resend invitation')
    expect(await screen.findByText('This agent has already joined, so there is no invitation to resend.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expectPlainWords()
  })
})

describe('a field agent', () => {
  it('has no Team page: no link to it, and the address is not found', async () => {
    serve({ [SESSION]: [session('field')], [ME]: [json(meBody('field'))] })
    await openHub('/team')
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Team' })).toBeNull()
    expect(screen.getAllByText(/Partner One’s team/).length).toBeGreaterThan(0)
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { address, expectPlainWords, json, ME, meBody, openHub, PARTNER, problem, sentTo, serve } from './partnerHarness'

/**
 * The agreement gate (contract sections 9 and 13): until the current version is accepted every route but `/me`,
 * `/agreement` and its acceptance answers 428 `PARTNER_AGREEMENT_REQUIRED`, so the hub opens on the agreement.
 * `IF_MATCH_REQUIRED` shares the status and is not the gate. Fictional partners and text only.
 */
vi.mock('../../env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../Turnstile', () => ({ Turnstile: () => null }))
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

const AGREEMENT = {
  version: '1.0', title: 'Health ID partner terms', effectiveOn: '2026-12-01', bodySha256: 'a1'.repeat(32),
  bodyMarkdown: '# Commissions\n\nPartner One earns a commission on **each** facility.\n\n- Paid monthly\n- In naira\n\n<script>alert(1)</script>',
}
const REQUIRED = json(meBody('master', { required: true, reason: 'NOT_ACCEPTED', acceptedVersion: null } as never))
const AGREEMENT_ROUTE = `GET ${PARTNER}/agreement`
const ACCEPT = `POST ${PARTNER}/agreement/acceptances`

describe('the agreement gate', () => {
  it('opens on the agreement while it is required, and accepts the version read with an Idempotency-Key', async () => {
    const calls = serve({ [ME]: [REQUIRED, json(meBody())], [AGREEMENT_ROUTE]: [json(AGREEMENT)],
      [ACCEPT]: [json({ acceptanceId: 'acc-1', version: '1.0', acceptedAt: '2026-12-03T09:00:00Z', replayed: false }, 201)] })
    await openHub('/facilities')
    expect(await screen.findByRole('heading', { name: 'Health ID partner terms' })).toBeTruthy()
    expect(address()).toBe('/agreement')
    expect(screen.getByText(/Version 1\.0/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Commissions' })).toBeTruthy()
    expect(screen.getByText('each').tagName).toBe('STRONG')
    expect(screen.getByText('Paid monthly').tagName).toBe('LI')
    // The text is drawn as text: nothing in it becomes markup.
    expect(document.querySelector('main script')).toBeNull()
    expect(screen.getByText('<script>alert(1)</script>')).toBeTruthy()
    // No navigation to pages the gate refuses.
    expect(screen.queryByRole('link', { name: 'Facilities' })).toBeNull()
    expectPlainWords()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Accept the agreement' })) })
    const [accepted] = sentTo(calls, 'POST', `${PARTNER}/agreement/acceptances`)
    expect(accepted!.body).toEqual({ version: '1.0', bodySha256: AGREEMENT.bodySha256 })
    expect(accepted!.headers.get('Idempotency-Key')).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/)
    expect(await screen.findByRole('heading', { name: 'Welcome, Partner' })).toBeTruthy()
    expect(address()).toBe('/')
  })

  it('says no agreement is ready yet while no version is active, with nothing to accept', async () => {
    serve({ [ME]: [json(meBody('master', { required: true, reason: 'NO_ACTIVE_AGREEMENT', currentVersion: null, acceptedVersion: null } as never))],
      [AGREEMENT_ROUTE]: [problem(404, 'NO_ACTIVE_AGREEMENT', 'No active agreement')] })
    await openHub('/')
    expect(await screen.findByText('No agreement is ready yet')).toBeTruthy()
    expect(screen.getByText('Health ID will email you when the partner agreement is ready to accept.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Accept the agreement' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expectPlainWords()
  })

  it('returns to the agreement when any page’s route answers 428 PARTNER_AGREEMENT_REQUIRED', async () => {
    serve({ [ME]: [json(meBody()), REQUIRED], [AGREEMENT_ROUTE]: [json(AGREEMENT)],
      [`GET ${PARTNER}/leads`]: [problem(428, 'PARTNER_AGREEMENT_REQUIRED', 'Accept the partner agreement first.', { reason: 'NOT_ACCEPTED' })] })
    await openHub('/facilities')
    expect(await screen.findByRole('heading', { name: 'Health ID partner terms' })).toBeTruthy()
    await waitFor(() => expect(address()).toBe('/agreement'))
  })

  it('does not take 428 IF_MATCH_REQUIRED for the gate', async () => {
    const calls = serve({ [`GET ${PARTNER}/leads`]: [problem(428, 'IF_MATCH_REQUIRED', 'If-Match is required.')] })
    await openHub('/facilities')
    expect(await screen.findByText('Couldn’t load your facilities')).toBeTruthy()
    expect(address()).toBe('/facilities')
    expect(sentTo(calls, 'GET', `${PARTNER}/me`)).toHaveLength(1)
    expectPlainWords()
  })

  it('shows the new text when the version changed before it was accepted', async () => {
    const calls = serve({ [ME]: [REQUIRED], [AGREEMENT_ROUTE]: [json(AGREEMENT), json({ ...AGREEMENT, version: '1.1', bodySha256: 'b2'.repeat(32) })],
      [ACCEPT]: [problem(409, 'AGREEMENT_NOT_CURRENT', 'Not current')] })
    await openHub('/agreement')
    const accept = await screen.findByRole('button', { name: 'Accept the agreement' })
    await act(async () => { fireEvent.click(accept) })
    expect(await screen.findByText('The agreement has changed. Read the new version and accept it.')).toBeTruthy()
    expect(await screen.findByText(/Version 1\.1/)).toBeTruthy()
    expect(sentTo(calls, 'GET', `${PARTNER}/agreement`)).toHaveLength(2)
  })

  it('signs out on Decline', async () => {
    const calls = serve({ [ME]: [REQUIRED], [AGREEMENT_ROUTE]: [json(AGREEMENT)] })
    await openHub('/agreement')
    const decline = await screen.findByRole('button', { name: 'Decline and sign out' })
    await act(async () => { fireEvent.click(decline) })
    expect(sentTo(calls, 'POST', '/api/v1/auth/logout')).toHaveLength(1)
    expect(sentTo(calls, 'POST', `${PARTNER}/agreement/acceptances`)).toHaveLength(0)
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
  })

  it('offers Sign out with the error when the required agreement cannot be loaded', async () => {
    const calls = serve({ [ME]: [REQUIRED], [AGREEMENT_ROUTE]: [problem(500, 'INTERNAL_ERROR', 'Something failed.')] })
    await openHub('/agreement')
    expect(await screen.findByText('Couldn’t load the agreement')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Accept the agreement' })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
    expect(sentTo(calls, 'POST', '/api/v1/auth/logout')).toHaveLength(1)
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
    expectPlainWords()
  })
})

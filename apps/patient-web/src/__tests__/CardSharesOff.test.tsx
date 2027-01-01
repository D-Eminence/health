import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { App } from '../App'
import type * as BackendContract from '../backendContract'
import { json, problem, profile } from './portalHarness'

/**
 * The card by email stays off: with `card_shares` exactly as config/production.json and config/staging.json have it, put into
 * the build as scripts/build-staging.py puts it (VITE_HID_CARD_SHARES), on the patient portal's own host and against a backend
 * that would serve all of it, nothing of it is shown, none of its files is loaded, nothing of it is asked for, and each of
 * its addresses leads where it led before. The last tests turn only that value to `true`, to show that the same look would
 * have seen it.
 */
const ROOT = [process.cwd(), resolve(process.cwd(), '../..')].find(folder => existsSync(resolve(folder, 'config/production.json')))!
const config = (name: string) => JSON.parse(readFileSync(resolve(ROOT, `config/${name}.json`), 'utf8')) as
  { environment: string; api_origin: string; portal_origin: string; card_shares: unknown; turnstile_site_key: string; hosts: { web: string } }

const build = vi.hoisted(() => {
  const held = { environment: {} as Record<string, string | undefined>, loaded: [] as string[] }
  /** The build's configuration, read by the site's own rules and kept for that build, as env.ts keeps it. */
  const reader = async () => {
    const { assertPublicEnvironment, resolveEnvironment } = await import('@hid/config')
    let of: unknown, read: ReturnType<typeof resolveEnvironment>
    return () => {
      if (of !== held.environment) { assertPublicEnvironment(held.environment); read = resolveEnvironment(held.environment, 'VITE_HID_'); of = held.environment }
      return read
    }
  }
  return Object.assign(held, { reader })
})
vi.mock('../env', async () => ({ getEnvironment: await build.reader() }))
vi.mock('../staff/env', async () => ({ getEnvironment: await build.reader() }))
vi.mock('../backendContract', async original => ({ ...await original<typeof BackendContract>(), usesNovuBackend: () => true }))
vi.mock('../routes/CardReceiver', async original => { build.loaded.push('CardReceiver'); return original() })
vi.mock('../routes/CardLinkPreview', async original => { build.loaded.push('CardLinkPreview'); return original() })
vi.mock('../routes/ShareCard', async original => { build.loaded.push('ShareCard'); return original() })
vi.mock('../routes/SharedCardLinks', async original => { build.loaded.push('SharedCardLinks'); return original() })
vi.mock('../cardShares', async original => { build.loaded.push('cardShares'); return original() })

const { jsdom } = globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }
const SERVED_FROM = window.location.href
const TOKEN = 'k3Jx9QpLm2Vt7RwYz5NcBd8FgHs4Ae6UoP1qR2sT3uV'
const at = '2026-12-30T09:00:00.000Z', actorName = 'd•••@example.com', facilityName = null
const LINK = { id: 'cs-1', reference: 'K7P2-QX9M', recipientEmail: 'dr.bello@example.com', label: 'Dr Bello', recipientHint: actorName, scope: 'card', duration: '24h',
  createdAt: at, expiresAt: '2027-12-30T09:00:00.000Z', status: 'active', endedAt: null, endedReason: null, lockedUntil: null, delivery: 'sent', openCount: 1, lastOpenedAt: at }

/** A backend that serves card links, with one sent and opened, and everything beside them. */
function answer(path: string): Response {
  switch (path) {
    case '/auth/session': return json({ actor: { kind: 'patient', subject: 'patient:1', patientId: 'patient-1', accountId: 'account-1', authenticationMethod: 'local' }, expiresAt: new Date(Date.now() + 3600_000).toISOString() })
    case '/identity/me': return json(profile)
    case '/identity/me/card-shares': return json({ items: [LINK], createdToday: 1, dailyLimit: 5, liveCount: 1, liveLimit: 20 })
    case '/identity/me/share-invitations': return json({ items: [] })
    case '/identity/me/access-history': return json({ items: [] })
    case '/identity/me/access-log': return json({ nextBefore: null, events: [
      { id: 'v1', at, action: 'viewed', actorKind: 'clinician', actorName: 'Dr Demo', facilityName: 'Demo Hospital' },
      { id: 'c1', at, action: 'card_shared', actorKind: 'patient', actorName: null, facilityName, recipientHint: actorName },
      { id: 'c2', at, action: 'card_opened', actorKind: 'card_recipient', actorName: null, facilityName, recipientHint: actorName },
      { id: 'c3', at, action: 'card_ended', actorKind: 'system', actorName: null, facilityName, recipientHint: actorName, reason: 'expired' }] })
    case '/identity/me/notifications': return json([{ id: 'n-1', notificationCode: 'SHARED_CARD_OPENED', resourceType: 'card-share', resourceId: null,
      metadata: { recipientHint: actorName, opens: 2 }, readAt: null, createdAt: at }])
    case '/ehr/me/records': return json({ encounters: [], notes: [], limit: 50 })
    case '/ehr/me/health-profile': return json({ bloodGroup: 'O+', genotype: 'AA', allergies: 'Penicillin', currentMedications: null, chronicConditions: null, medicalNotes: null, rowVersion: 1, updatedAt: at })
    case '/card-share/availability': return new Response(null, { status: 204 })
    default: return problem(404, 'NOT_FOUND', `Cannot answer ${path}`)
  }
}

const asked: string[] = []
function Where() { const { pathname, search } = useLocation(); return <output data-testid="where">{pathname + search}</output> }

/** Opens an address of the site built with `value`, and waits until it has settled. */
async function open(name: 'production' | 'staging', value: unknown, address: string) {
  const { environment, api_origin, portal_origin, turnstile_site_key, hosts } = config(name)
  build.environment = { VITE_HID_ENVIRONMENT: environment, VITE_HID_API_BASE_URL: api_origin, VITE_HID_APP_ORIGIN: portal_origin,
    VITE_HID_TURNSTILE_SITE_KEY: turnstile_site_key, VITE_HID_CARD_SHARES: String(value) }
  jsdom.reconfigure({ url: `https://${hosts.web}${address}` })
  render(<MemoryRouter initialEntries={[address]}><Where /><App /></MemoryRouter>)
  await waitFor(() => expect(screen.queryAllByRole('heading').length).toBeGreaterThan(0))
  for (let turn = 0; turn < 5; turn++) await act(async () => { await new Promise(done => setTimeout(done, 0)) })
}
const where = () => screen.getByTestId('where').textContent
/** Everything written on the page, and every address it leads to. */
const page = () => [document.title, document.body.textContent, ...[...document.querySelectorAll('[href],[aria-label],[title],[alt]')]
  .flatMap(element => ['href', 'aria-label', 'title', 'alt'].map(name => element.getAttribute(name)))].join('\n').replace(where() ?? '', '')
const OF_IT = /card link|shared card|card by email|send (?:my|your) card|sent your card|shared by email|opened your card|share\/card|card\/(?:preview|stop|privacy)|d•••@|dr\.bello|K7P2/i

beforeEach(() => {
  asked.length = 0; build.loaded.length = 0
  window.localStorage.clear(); window.sessionStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input), window.location.href).pathname.replace('/api/v1/', '/')
    asked.push(path)
    return answer(path)
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); jsdom.reconfigure({ url: SERVED_FROM }) })

const ofCardShares = () => asked.filter(path => path.includes('card-share'))
const PAGES = ['/', '/records', '/profile', '/notifications', '/access', '/access?tab=granted', '/access?tab=activity', '/access/share']

describe.each(['production', 'staging'] as const)('config/%s.json', name => {
  const value = config(name).card_shares

  it('says false', () => { expect(value).toBe(false) })

  it.each(PAGES)('%s shows and asks for nothing of it', async address => {
    await open(name, value, address)
    // Signed in, on the page asked for, with what it read on it.
    expect(where()).toBe(address)
    expect(asked).toContain('/identity/me')
    expect(page()).not.toMatch(OF_IT)
    expect(ofCardShares()).toEqual([])
    expect(build.loaded).toEqual([])
  })

  it.each(['/card', `/card#${TOKEN}`, `/card/${TOKEN}`, '/card/privacy', '/card/stop', `/card/stop#3f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f.${TOKEN}`])(
    '%s is the page of a link that can’t be opened, as before', async address => {
      await open(name, value, address)
      expect(screen.getByRole('heading', { level: 1, name: 'This link can’t be opened' })).toBeTruthy()
      expect(page()).not.toMatch(OF_IT)
      expect(page()).not.toContain(TOKEN)
      expect(ofCardShares()).toEqual([])
      expect(build.loaded).toEqual([])
    })

  it('/card/preview leads to Access and sharing, as before', async () => {
    await open(name, value, '/card/preview')
    await waitFor(() => expect(where()).toBe('/access'))
    expect(screen.getByRole('heading', { level: 1, name: 'Access & sharing' })).toBeTruthy()
    expect(ofCardShares()).toEqual([])
    expect(build.loaded).toEqual([])
  })

  it('/access/share/card is an address without a page, as before', async () => {
    await open(name, value, '/access/share/card')
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy()
    expect(page()).not.toMatch(OF_IT)
    expect(ofCardShares()).toEqual([])
    expect(build.loaded).toEqual([])
  })

  it('no guide and no way back from a sign-in leads to it', async () => {
    await open(name, value, '/')
    const { portalGuideFor } = await import('../routes/portalGuides')
    const { isSafeReturnPath } = await import('../sso/handOff')
    expect(portalGuideFor('/access/share/card')).toEqual(portalGuideFor('/access/share'))
    expect(JSON.stringify(portalGuideFor('/access/share/card'))).not.toMatch(OF_IT)
    expect(isSafeReturnPath('/access/share/card', config(name).hosts.web)).toBe(false)
  })
})

describe('with that one value turned to true, here only', () => {
  it.each([['/', /Send my card by email/], ['/notifications', /opened your card 2 times/], ['/access?tab=granted', /Your card, shared by email/], ['/access?tab=activity', /Sent your card to d•••@/],
    ['/access/share', /send your card to anyone by email/], ['/access/share/card', /Send your card by email/], ['/card/preview', /This is what someone you send your card to sees/],
    ['/card/privacy', /This is for people who were sent a Health ID card/], [`/card`, /Open the link in your email again/]])('%s shows it', async (address, words) => {
    await open('production', true, address)
    await waitFor(() => expect(page()).toMatch(words))
    // The privacy notice asks for nothing: its file is what gives it away.
    expect([...ofCardShares(), ...build.loaded].length).toBeGreaterThan(0)
  })
})

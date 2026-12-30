import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProductHostname from '../../../../productHostname'
import type { HealthChecksStore, OutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { OFFLINE_SIGN_OUT_KEY, OUTREACH_SNAPSHOT_KEY, outreachSnapshotOf, readOutreachSnapshot } from '../../../../ehr-blue/departments/outreach/offlineStart'
import { NEEDS_SIGNAL_EHR } from '../../../../ehr-blue/departments/outreach/OfflineOutreach'
import { json, openStaffApp, serve as serveRoutes, SESSION, where, type Answer } from '../../frame/blueHarness'
import { aSecondLater, clockBack } from '../harness'
import { fakeIndexedDb } from '../../../fakeIndexedDb'

/*
 * Opening Outreach with no signal (owner, 13 November 2026): on Health ID Outreach's own site, when the session can't be
 * read for want of a connection, the last confirmed session's facts (under 24 hours old) open Outreach in "No signal"
 * mode: new registrations are kept on this device, the waiting ones are shown, and whatever needs Health ID says
 * "Needs signal". Once Health ID answers again the session is read as usual. Anywhere else, or with no facts, start-up is
 * as before. Every account, group, campaign and person here is fictional.
 */
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
const host = vi.hoisted(() => ({ site: 'outreach' as 'outreach' | 'ehr' | null }))
vi.mock('../../../../productHostname', async importOriginal => {
  const actual = await importOriginal<typeof ProductHostname>()
  return { ...actual, offlineShellSite: () => host.site, offlineShellHere: () => host.site !== null }
})

const NOW = Date.now()
const CAMPAIGN = { id: 'c0a00000-0000-4000-8000-000000000101', name: 'Ilorin health day', status: 'active', services: ['registration'],
  startsAt: new Date(NOW - 60 * 60 * 1000).toISOString(), endsAt: new Date(NOW + 10 * 60 * 60 * 1000).toISOString(), rowVersion: 1 }
const snapshot = (savedAt = NOW) => outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1',
  facilityName: 'Ilorin Health Volunteers', healthChecksServed: false, campaigns: [CAMPAIGN], now: savedAt })
const keepFacts = (savedAt = NOW) => {
  const raw = JSON.stringify(snapshot(savedAt))
  sessionStorage.setItem(OUTREACH_SNAPSHOT_KEY, raw)
  localStorage.setItem(OUTREACH_SNAPSHOT_KEY, raw)
}

const online = { value: true }
const noNetwork = () => Promise.reject(new TypeError('Failed to fetch'))
let store: OutreachQueueStore
let checksStore: HealthChecksStore
// The app's HTTP client takes the fetch it finds as it loads (here, before a test names its answers): it goes through
// this one, which asks the test's answers (serve). Nothing reaches a network.
let answerWith: typeof fetch = () => Promise.reject(new TypeError('No answer set'))
const delegate = ((...args: Parameters<typeof fetch>) => answerWith(...args)) as typeof fetch
function serve(routes: Record<string, Answer[]>) {
  const sent = serveRoutes(routes)
  answerWith = globalThis.fetch
  vi.stubGlobal('fetch', delegate)
  return sent
}

/** This browser's other tabs, as BroadcastChannel connects them: a channel never hears its own messages. */
class TabBus extends EventTarget {
  static open = new Set<TabBus>()
  constructor(readonly name: string) { super(); TabBus.open.add(this) }
  postMessage(data: unknown) {
    for (const other of TabBus.open) {
      if (other !== this && other.name === this.name) setTimeout(() => other.dispatchEvent(new MessageEvent('message', { data })), 0)
    }
  }
  close() { TabBus.open.delete(this) }
}
/** Another tab of this browser says the browser's session changed (a sign-out there, say). */
const anotherTab = async () => { await act(async () => { new TabBus('hid-session-change').postMessage('changed'); await new Promise(resolve => setTimeout(resolve, 0)) }) }
/** What a sign-out in another tab leaves in this browser's shared storage: no facts and, for "Sign out of this device", the account kept. */
const signedOutInAnotherTab = (offline: boolean) => {
  localStorage.removeItem(OUTREACH_SNAPSHOT_KEY)
  if (offline) localStorage.setItem(OFFLINE_SIGN_OUT_KEY, JSON.stringify({ version: 1, actorId: 'staff-demo-1' }))
}
const SIGNED_OUT_HERE = 'Signed out of this device'
const ENDS_WITH_SIGNAL = 'Your session ends with Health ID the next time the EHR opens here with signal.'
const SIGNED_OUT_ELSEWHERE = 'This device no longer keeps your Outreach details. Sign in again once there is signal.'

beforeEach(async () => {
  TabBus.open.clear()
  host.site = 'outreach'
  // Nothing a last test's page wrote after its own afterEach (it is unmounted only then) reaches this one.
  localStorage.clear()
  sessionStorage.clear()
  online.value = true
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online.value })
  // The app's own modules, fresh for each test (its HTTP client takes the test's fetch), with a queue in memory.
  answerWith = () => Promise.reject(new TypeError('No answer set'))
  vi.stubGlobal('fetch', delegate)
  vi.resetModules()
  const { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
  store = memoryQueueStore()
  setOutreachQueueStore(store)
  checksStore = { ...memoryChecksStore(), durable: true }
  setOutreachChecksStore(checksStore)
})
afterEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  Reflect.deleteProperty(navigator, 'onLine')
  vi.unstubAllGlobals()
  vi.useRealTimers()
  clockBack()
})

describe('opening Outreach with no signal', () => {
  it('on a phone that knows it is offline: "No signal" mode at once, without asking Health ID', async () => {
    keepFacts()
    online.value = false
    const sent = serve({})
    await openStaffApp('/provider/outreach')
    expect(await screen.findByText('No signal. You can keep registering. Your work stays on this phone.')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Outreach' })).toBeTruthy()
    expect(screen.getByText('Ilorin Health Volunteers · Demo Volunteer')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Needs signal' })).getByText(/registrations list from Health ID, Create Health ID and export/)).toBeTruthy()
    expect(sent).toEqual([])
  })

  it('shows one banner, the same one and the same words as the open workspace with no signal', async () => {
    keepFacts()
    online.value = false
    serve({})
    await openStaffApp('/provider/outreach')
    await screen.findByText('No signal. You can keep registering. Your work stays on this phone.')
    const banners = document.querySelectorAll('.staff-no-signal')
    expect(banners).toHaveLength(1)
    expect(banners[0]!.getAttribute('role')).toBe('status')
    expect(banners[0]!.textContent).toBe('No signal. You can keep registering. Your work stays on this phone.')
    // No second, differently worded "No signal" notice on the page.
    expect(screen.getAllByText(/No signal/)).toHaveLength(1)
    expect(screen.queryByText(/You can still register people/)).toBeNull()
  })

  it('when the session read gets no answer: "No signal" mode, from the facts kept', async () => {
    keepFacts()
    serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
    await openStaffApp('/provider/outreach')
    expect(await screen.findByText(/No signal. You can keep registering/, {}, { timeout: 5000 })).toBeTruthy()
  })

  it('registers a person on this device, sends nothing, and lists them with those already waiting', async () => {
    keepFacts()
    await store.put({ localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    // Someone else's, on the same phone: never shown.
    await store.put({ localCommandId: 'cmd-other', temporaryPatientId: 'tmp_other', accountId: 'staff-other', facilityId: 'group-1',
      input: { fullName: 'Not Mine', sex: 'male', ageYears: 30 }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    const sent = serve({})
    await openStaffApp('/provider/outreach')
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(within(queue).getByText('Bola Adewale')).toBeTruthy()
    expect(within(queue).queryByText('Not Mine')).toBeNull()
    expect(within(queue).queryByRole('button', { name: 'Send now' })).toBeNull()
    expect(within(queue).getByText(/Needs signal to send/)).toBeTruthy()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    expect((screen.getByRole('option', { name: 'Ilorin health day' }) as HTMLOptionElement).selected).toBe(true)
    fireEvent.click(document.getElementById('outreach-consent-method-verbal_read_aloud')!)
    fireEvent.change(document.getElementById('outreach-case-name')!, { target: { value: 'Ada Bello' } })
    fireEvent.change(document.getElementById('outreach-case-age')!, { target: { value: '34' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save registration' })) })

    expect(await screen.findByText('No connection: Ada Bello’s registration is saved on this device. It is sent when you are back online. You can add their health checks now. They are sent after the registration.')).toBeTruthy()
    const after = screen.getByRole('region', { name: 'Saved on this device' })
    expect(within(after).getByText('Ada Bello')).toBeTruthy()
    expect(within(after).getByText('Bola Adewale')).toBeTruthy()
    const kept = (await store.list()).find(entry => entry.input.fullName === 'Ada Bello')!
    expect(kept).toMatchObject({ accountId: 'staff-demo-1', facilityId: 'group-1', state: 'waiting',
      input: { campaignId: CAMPAIGN.id, ageYears: 34, consent: { method: 'verbal_read_aloud' } } })
    expect(sent).toEqual([])
  })

  it('when the campaigns could not be read last time: says so and what to do, never that the volunteer is in no campaign', async () => {
    const raw = JSON.stringify(outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1',
      facilityName: 'Ilorin Health Volunteers', healthChecksServed: false, campaigns: null, now: NOW }))
    localStorage.setItem(OUTREACH_SNAPSHOT_KEY, raw)
    online.value = false
    serve({})
    await openStaffApp('/provider/outreach')
    const start = await screen.findByRole('button', { name: 'New registration' })
    await act(async () => { fireEvent.click(start) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    const unread = 'Your campaigns couldn’t be loaded without signal. Open Outreach again once you have signal, and keep it open to register people offline.'
    expect(screen.getByText(unread)).toBeTruthy()
    expect(screen.queryByText(/You aren’t in a running registration campaign/)).toBeNull()
  })

  it('brings a registration half typed back after a reload with no signal, and lets it go once kept on this device', async () => {
    keepFacts()
    online.value = false
    serve({})
    await openStaffApp('/provider/outreach')
    await screen.findByText('Nothing is waiting on this device.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    fireEvent.click(document.getElementById('outreach-consent-method-self_ticked')!)
    fireEvent.change(document.getElementById('outreach-case-name')!, { target: { value: 'Ada Bello' } })
    fireEvent.change(document.getElementById('outreach-case-age')!, { target: { value: '34' } })
    // Kept for this tab only: never in localStorage.
    expect(JSON.stringify({ ...localStorage })).not.toContain('Ada Bello')

    // The tab is reloaded (or the phone closed it in the background), still with no signal: the app's memory is lost,
    // the tab's own storage and this device's queue are not.
    cleanup()
    vi.resetModules()
    const { setOutreachQueueStore } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
    setOutreachQueueStore(store)
    serve({})
    await openStaffApp('/provider/outreach')
    await screen.findByText('Nothing is waiting on this device.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    expect((document.getElementById('outreach-case-name') as HTMLInputElement).value).toBe('Ada Bello')
    expect((document.getElementById('outreach-case-age') as HTMLInputElement).value).toBe('34')
    expect((document.getElementById('outreach-consent-method-self_ticked') as HTMLInputElement).checked).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save registration' })) })
    await screen.findByText(/Ada Bello’s registration is saved on this device/)
    expect(Object.keys(sessionStorage).filter(key => key.includes('new-registration:'))).toEqual([])
    expect((await store.list()).filter(entry => entry.input.fullName === 'Ada Bello')).toHaveLength(1)
  })

  // Phone round 2, M3: kept for later with no signal, the No-signal list offers it, as the list with signal does.
  it('offers a registration kept for later as "Continue the registration you started", also after a reload', async () => {
    keepFacts()
    online.value = false
    serve({})
    await openStaffApp('/provider/outreach')
    await screen.findByText('Nothing is waiting on this device.')
    const continueButton = () => screen.queryByRole('button', { name: 'Continue the registration you started' })
    expect(continueButton()).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    fireEvent.change(document.getElementById('outreach-case-name')!, { target: { value: 'Ada Bello' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to list' })) })
    const asked = screen.getByRole('dialog', { name: 'Discard this registration?' })
    await act(async () => { fireEvent.click(within(asked).getByRole('button', { name: 'Keep it for later' })) })
    await screen.findByText('Nothing is waiting on this device.')
    await act(async () => { fireEvent.click(continueButton()!) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    expect((document.getElementById('outreach-case-name') as HTMLInputElement).value).toBe('Ada Bello')
    expect(JSON.stringify({ ...localStorage })).not.toContain('Ada Bello')

    // Reloaded with no signal: the list offers it at once.
    cleanup()
    vi.resetModules()
    const { setOutreachQueueStore } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
    setOutreachQueueStore(store)
    serve({})
    await openStaffApp('/provider/outreach')
    await screen.findByText('Nothing is waiting on this device.')
    expect(continueButton()).toBeTruthy()
  })

  it('once Health ID answers again, reads the session as usual: an ended one goes to sign-in', async () => {
    keepFacts()
    online.value = false
    const sent = serve({ [SESSION]: [
      () => json({ code: 'UNAUTHENTICATED', detail: 'Sign in.' }, 401),
      () => json({ code: 'UNAUTHENTICATED', detail: 'Sign in.' }, 401),
    ], 'POST /api/v1/auth/refresh': [() => json({ code: 'UNAUTHENTICATED', detail: 'Sign in.' }, 401)] })
    await openStaffApp('/provider/outreach')
    await screen.findByText(/No signal. You can keep registering/)
    online.value = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(where()).toBe('/provider/sign-in'), { timeout: 5000 })
    expect(sent.filter(request => request.route === SESSION).length).toBeGreaterThanOrEqual(2)
    // Health ID said the session ended: the facts go, so nothing opens "No signal" mode for it again. What waits on
    // the phone stays (offlineQueue.ts) and is sent once the same account signs in.
    expect(readOutreachSnapshot()).toBeNull()
  })

  it('closes when a sign-out in another tab of this browser deletes the facts, and says so (second review, finding 1)', async () => {
    vi.stubGlobal('BroadcastChannel', TabBus)
    keepFacts()
    await store.put({ localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
    await openStaffApp('/provider/outreach')
    expect(within(await screen.findByRole('region', { name: 'Saved on this device' })).getByText('Bola Adewale')).toBeTruthy()
    signedOutInAnotherTab(false)
    await anotherTab()
    expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
    expect(screen.getByText(SIGNED_OUT_ELSEWHERE)).toBeTruthy()
    expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
    expect(screen.queryByText('Bola Adewale')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New registration' })).toBeNull()
  })

  it('stays open when another tab\'s change leaves the facts of the account it shows', async () => {
    vi.stubGlobal('BroadcastChannel', TabBus)
    keepFacts()
    online.value = false
    const sent = serve({})
    await openStaffApp('/provider/outreach')
    await screen.findByText(/No signal. You can keep registering/)
    await anotherTab()
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: OUTREACH_SNAPSHOT_KEY })) })
    expect(screen.getByText(/No signal. You can keep registering/)).toBeTruthy()
    expect(sent).toEqual([])
  })
})

describe('a slow start that opened "No signal" mode (findings 2, 4 and 7)', () => {
  const group = { id: 'group-1', name: 'Ilorin Health Volunteers' }
  const confirmed = () => json({ actor: { id: 'staff-demo-1', displayName: 'Demo Volunteer', roles: [], permissions: [], facilities: [group] },
    expiresAt: '2026-11-30T12:00:00.000Z' })

  it('keeps a registration being typed when the first session read answers late, and goes online once it is closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    keepFacts()
    // The first session read gets through, but only after "No signal" mode has opened (6 seconds).
    let answerLate!: (response: Response) => void
    const late = new Promise<Response>(resolve => { answerLate = resolve })
    serve({ [SESSION]: [() => late, confirmed, confirmed] })
    await openStaffApp('/provider/outreach')
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    await screen.findByText(/No signal. You can keep registering/)

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    fireEvent.change(document.getElementById('outreach-case-name')!, { target: { value: 'Ada Bello' } })

    // The late answer arrives while the volunteer types: the form, and what is typed in it, stay on screen.
    await act(async () => { answerLate(confirmed()); await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByRole('heading', { level: 1, name: 'New registration' })).toBeTruthy()
    expect((document.getElementById('outreach-case-name') as HTMLInputElement).value).toBe('Ada Bello')

    // "No signal" mode's own check finds signal and says so, still without taking the form away.
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(await screen.findByText('Signal is back. Save or cancel this registration to go online.')).toBeTruthy()
    expect((document.getElementById('outreach-case-name') as HTMLInputElement).value).toBe('Ada Bello')

    // Back on the list (what was typed discarded), the session is read again and the workspace opens as usual.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to list' })) })
    const discard = screen.getByRole('dialog', { name: 'Discard this registration?' })
    await act(async () => { fireEvent.click(within(discard).getByRole('button', { name: 'Discard' })) })
    await waitFor(() => expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull())
    expect(screen.queryByRole('heading', { level: 1, name: 'New registration' })).toBeNull()
  })

  it('goes online on a link that is slow but works: every session read takes 8 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    keepFacts()
    const slow = () => new Promise<Response>(resolve => { window.setTimeout(() => resolve(confirmed()), 8_000) })
    serve({ [SESSION]: [slow, slow, slow, slow] })
    await openStaffApp('/provider/outreach')
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    await screen.findByText(/No signal. You can keep registering/)
    // Its own check reaches Health ID (8 s), then the hand-back reads the session again (8 s more): the workspace opens,
    // and "No signal" mode is not opened again on the way.
    await act(async () => { await vi.advanceTimersByTimeAsync(40_000) })
    await waitFor(() => expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull())
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
  })
})

describe('a sign-out in another tab while this tab is still starting', () => {
  it('a sign-out in another tab while this tab reads the session (Outreach site)', async () => {
    vi.stubGlobal('BroadcastChannel', TabBus)
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    keepFacts()
    const never = () => new Promise<Response>(() => undefined)
    serve({ [SESSION]: [never, never, never, never] })
    await openStaffApp('/provider/outreach')
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    // Another tab signs out (with signal there, or as the session ends): the facts go, the tabs are told.
    signedOutInAnotherTab(false)
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: OUTREACH_SNAPSHOT_KEY })) })
    await anotherTab()
    expect(readOutreachSnapshot()).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
    expect(screen.queryByText('Ilorin Health Volunteers · Demo Volunteer')).toBeNull()
  })
})

describe('start-up as before', () => {
  it('with no facts kept: "Session unavailable"', async () => {
    serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
    await openStaffApp('/provider/outreach')
    expect(await screen.findByRole('heading', { name: 'Session unavailable' }, { timeout: 5000 })).toBeTruthy()
    expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
  })

  it('with facts over 24 hours old: "Session unavailable", and the facts are deleted', async () => {
    keepFacts(NOW - 25 * 60 * 60 * 1000)
    serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
    await openStaffApp('/provider/outreach')
    expect(await screen.findByRole('heading', { name: 'Session unavailable' }, { timeout: 5000 })).toBeTruthy()
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  it('on any other site (Laboratory, Pharmacy, the patient portal), even with facts in storage: "Session unavailable"', async () => {
    host.site = null
    keepFacts()
    serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
    await openStaffApp('/provider')
    expect(await screen.findByRole('heading', { name: 'Session unavailable' }, { timeout: 5000 })).toBeTruthy()
  })

  it('with Health ID unavailable just now (a 5xx): "No signal" mode, not "Session unavailable"', async () => {
    keepFacts()
    const fault = () => json({ code: 'INTERNAL', detail: 'x' }, 500)
    serve({ [SESSION]: [fault, fault, fault, fault] })
    await openStaffApp('/provider/outreach')
    expect(await screen.findByText(/No signal. You can keep registering/, undefined, { timeout: 5000 })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Session unavailable' })).toBeNull()
  })

  it('with no facts kept and a 5xx: "Session unavailable", as before', async () => {
    const fault = () => json({ code: 'INTERNAL', detail: 'x' }, 500)
    serve({ [SESSION]: [fault, fault, fault, fault] })
    await openStaffApp('/provider/outreach')
    expect(await screen.findByRole('heading', { name: 'Session unavailable' }, { timeout: 5000 })).toBeTruthy()
  })
})

describe('the facts and the accounts', () => {
  async function staffProvider() {
    const { StaffProvider, useStaff } = await import('../../../../staff/App')
    function Probe() {
      const { state, signOut } = useStaff()
      return <div><output data-testid="status">{state.status}</output><button type="button" onClick={() => void signOut()}>Sign out</button></div>
    }
    render(<MemoryRouter><StaffProvider><Probe /></StaffProvider></MemoryRouter>)
  }
  const group = { id: 'group-1', name: 'Ilorin Health Volunteers' }
  const sessionOf = (id: string, facilities: unknown[] = []) => () => json({ actor: { id, displayName: 'Someone', roles: [], permissions: [], facilities }, expiresAt: '2026-11-30T12:00:00.000Z' })

  it('are kept when the same account\'s session is confirmed at the same outreach group', async () => {
    keepFacts()
    serve({ [SESSION]: [sessionOf('staff-demo-1', [group])] })
    await staffProvider()
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
    expect(readOutreachSnapshot()).not.toBeNull()
  })

  it('are deleted when the same account\'s confirmed session no longer includes the outreach group', async () => {
    keepFacts()
    serve({ [SESSION]: [sessionOf('staff-demo-1')] })
    await staffProvider()
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
    expect(readOutreachSnapshot()).toBeNull()
  })

  it('are deleted when another account\'s session is confirmed on this browser', async () => {
    keepFacts()
    serve({ [SESSION]: [sessionOf('staff-someone-else')] })
    await staffProvider()
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(sessionStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  it('are deleted on a deliberate sign-out', async () => {
    keepFacts()
    serve({ [SESSION]: [sessionOf('staff-demo-1')], 'POST /api/v1/auth/logout': [() => new Response(null, { status: 204 })] })
    await staffProvider()
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('signed-out'))
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    expect(sessionStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })
})

describe('health checks in "No signal" mode', () => {
  it('records health checks for a registration on this device, sends nothing, and lists them under it', async () => {
    const raw = JSON.stringify(outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1',
      facilityName: 'Ilorin Health Volunteers', healthChecksServed: true, campaigns: [CAMPAIGN], now: NOW }))
    localStorage.setItem(OUTREACH_SNAPSHOT_KEY, raw)
    await store.put({ localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    const sent = serve({})
    await openStaffApp('/provider/outreach')
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    await act(async () => { fireEvent.click(within(queue).getByRole('button', { name: 'Add health checks' })) })
    expect(await screen.findByRole('heading', { level: 1, name: 'Bola Adewale' })).toBeTruthy()
    const section = await screen.findByRole('region', { name: 'Health checks' })
    fireEvent.change(within(section).getByRole('textbox', { name: /^Pulse/, hidden: true }), { target: { value: '81' } })
    aSecondLater()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save health checks' })) })
    expect(await screen.findByText('Saved on this device. They are sent after Bola Adewale’s registration, when you have signal.')).toBeTruthy()
    expect((await checksStore.list())[0]).toMatchObject({ accountId: 'staff-demo-1', facilityId: 'group-1',
      target: { localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier' }, input: { pulseBpm: 81 }, state: 'waiting' })

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to list' })) })
    const after = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(await within(after).findByText('Health checks: waiting to send')).toBeTruthy()
    expect(within(after).getByText(/Needs signal to send/)).toBeTruthy()
    expect(sent).toEqual([])
  })

  it('“Save and next person” with no signal: kept on this device, then a new registration that starts with what the last person had', async () => {
    const raw = JSON.stringify(outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1',
      facilityName: 'Ilorin Health Volunteers', healthChecksServed: true, campaigns: [CAMPAIGN], now: NOW }))
    localStorage.setItem(OUTREACH_SNAPSHOT_KEY, raw)
    await store.put({ localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    const sent = serve({})
    await openStaffApp('/provider/outreach')
    // Each tap a second after the page it is on: a person's page takes none in its first.
    const press = (button: HTMLElement) => act(async () => { aSecondLater(); fireEvent.click(button) })
    await press(within(await screen.findByRole('region', { name: 'Saved on this device' })).getByRole('button', { name: 'Add health checks' }))
    expect(await screen.findByText('41 years · Female')).toBeTruthy()
    const section = await screen.findByRole('region', { name: 'Health checks' })
    fireEvent.change(within(section).getByRole('textbox', { name: /Main complaint/, hidden: true }), { target: { value: 'Headache' } })
    await press(screen.getByRole('button', { name: 'Save and next person' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'New registration' })).toBeTruthy()
    expect(screen.getByText('Bola Adewale is saved on this device.')).toBeTruthy()
    expect((await checksStore.list())[0]).toMatchObject({ target: { localCommandId: 'cmd-earlier' }, input: { mainComplaint: 'Headache' }, state: 'waiting' })
    // The next one, registered with no signal too, starts with it.
    fireEvent.change(screen.getByRole('textbox', { name: /Full name/ }), { target: { value: 'Sade Ojo' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /Age in years/ }), { target: { value: '30' } })
    await press(screen.getByRole('button', { name: 'Save registration' }))
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    await press(within(within(queue).getByText('Sade Ojo').closest('li')!).getByRole('button', { name: 'Add health checks' }))
    expect(await screen.findByText(/Also saved for this person:/)).toBeTruthy()
    await press(screen.getByRole('button', { name: 'Next person' }))
    // Nothing typed for her: nothing kept, and said so, and the way back opens her page again.
    expect(await screen.findByText('Sade Ojo is saved on this device. No health checks or medicines were saved for them.')).toBeTruthy()
    expect(await checksStore.list()).toHaveLength(1)
    await press(screen.getByRole('button', { name: 'Go back to Sade Ojo' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Sade Ojo' })).toBeTruthy()
    expect(sent).toEqual([])
  })

  it('medicines that came from the last person stay as the clock ticks and the phone is unlocked while something is typed, and are kept with their doses', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    localStorage.setItem(OUTREACH_SNAPSHOT_KEY, JSON.stringify(outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1',
      facilityName: 'Ilorin Health Volunteers', healthChecksServed: true, campaigns: [CAMPAIGN], now: NOW })))
    await store.put({ localCommandId: 'cmd-next', temporaryPatientId: 'tmp_next', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Sade Ojo', sex: 'female', ageYears: 30, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    serve({})
    await openStaffApp('/provider/outreach')
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    const { checksSaved, personRegistered } = await import('../../../../ehr-blue/departments/outreach/nextPerson')
    checksSaved('staff-demo-1', 'group-1', { mainComplaint: '', medicines: [{ key: 'a', name: 'Amoxicillin', dose: '500 mg three times a day' }] }, { ageYears: 41, campaignId: CAMPAIGN.id })
    personRegistered('staff-demo-1', 'group-1', 'pending-cmd-next', { campaignId: CAMPAIGN.id })
    await act(async () => { fireEvent.click(within(queue).getByRole('button', { name: 'Add health checks' })) })
    expect((await screen.findByText(/Also saved for this person:/)).parentElement!.textContent).toContain('Amoxicillin, 500 mg three times a day')
    const section = screen.getByRole('region', { name: 'Health checks' })
    fireEvent.change(within(section).getByRole('textbox', { name: /^Pulse/, hidden: true }), { target: { value: '81' } })
    for (let turn = 0; turn < 2; turn += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(50) })
    }
    expect(screen.getByText(/Also saved for this person:/).parentElement!.textContent).toContain('Amoxicillin, 500 mg three times a day')
    aSecondLater()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save and next person' })) })
    expect(await screen.findByText('Sade Ojo is saved on this device. Medicines saved: Amoxicillin, 500 mg three times a day.')).toBeTruthy()
    expect((await checksStore.list())[0]!.input).toMatchObject({ pulseBpm: 81, medicinesGiven: [{ name: 'Amoxicillin', dose: '500 mg three times a day' }] })
  })

  it('offers no health checks where Outreach did not take them the last time it was open with signal', async () => {
    keepFacts()
    await store.put({ localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    serve({})
    await openStaffApp('/provider/outreach')
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(within(queue).queryByRole('button', { name: 'Add health checks' })).toBeNull()
  })

  it('shows, with no signal, the health checks of a registration Health ID did not accept, and moves them to the person’s new registration', async () => {
    keepFacts()
    await store.put({ localCommandId: 'cmd-refused', temporaryPatientId: 'tmp_refused', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 120_000).toISOString(),
      state: 'refused', refusal: 'This campaign is finished.' })
    await store.put({ localCommandId: 'cmd-again', temporaryPatientId: 'tmp_again', accountId: 'staff-demo-1', facilityId: 'group-1',
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    const input = { bpSystolic: null, bpDiastolic: null, pulseBpm: 81, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
      glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: 'Cough-5521',
      seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null }
    const { formOfInput, keptForm } = await import('../../../../ehr-blue/departments/outreach/screening')
    await checksStore.change(() => ({ put: [{ entryId: 'e0000000-0000-4000-8000-000000000051', accountId: 'staff-demo-1', facilityId: 'group-1',
      target: { localCommandId: 'cmd-refused', temporaryPatientId: 'tmp_refused' }, personName: 'Bola Adewale', input, idempotencyKey: 'k-51',
      baseVersion: null, base: null, form: keptForm(formOfInput(input)), attempted: false, savedAt: new Date(NOW - 100_000).toISOString(), state: 'waiting' }],
    result: undefined }))
    online.value = false
    const sent = serve({})
    await openStaffApp('/provider/outreach')
    const queue = await screen.findByRole('region', { name: 'Saved on this device' })
    await act(async () => { fireEvent.click(await within(queue).findByRole('button', { name: 'Show health checks' })) })
    expect(await screen.findByRole('heading', { level: 1, name: 'Bola Adewale: health checks' })).toBeTruthy()
    const readings = screen.getByRole('region', { name: 'Readings' })
    expect(readings.textContent).toContain('Pulse81 beats a minute')
    expect(readings.textContent).toContain('Main complaintCough-5521')
    const move = screen.getByRole('region', { name: 'Send them with a new registration' })
    fireEvent.change(within(move).getByRole('combobox', { name: 'Registration saved on this device' }), { target: { value: 'cmd-again' } })
    await act(async () => { fireEvent.click(within(move).getByRole('button', { name: 'Move health checks' })) })
    expect(await screen.findByText('Health checks moved to Bola Adewale’s registration. They are sent after it.')).toBeTruthy()
    expect((await checksStore.list())[0]).toMatchObject({ target: { localCommandId: 'cmd-again', temporaryPatientId: 'tmp_again' }, state: 'waiting' })
    expect(sent).toEqual([])
  })
})

/*
 * The hospital EHR's site (owner, 14 December 2026: "yes make hospital EHR open offline too"): the facts of a hospital
 * outreach team member who may register people open Outreach alone in "No signal" mode, whatever EHR page is opened;
 * every department and patient record says it needs signal, and nothing is sent. Without those facts, start-up is as
 * before. The facts go once a confirmed session no longer may register people at that hospital.
 */
describe('the hospital EHR opened with no signal', () => {
  const HOSPITAL = { id: 'hospital-1', name: 'Ilorin General Hospital' }
  const hospitalFacts = (savedAt = NOW) => localStorage.setItem(OUTREACH_SNAPSHOT_KEY, JSON.stringify(outreachSnapshotOf({ actorId: 'staff-demo-1',
    displayName: 'Demo Nurse', facilityId: HOSPITAL.id, facilityName: HOSPITAL.name, healthChecksServed: true, campaigns: [CAMPAIGN], now: savedAt })))
  beforeEach(() => { host.site = 'ehr' })

  it.each(['/provider/clinical', '/provider', '/provider/outreach'])('opens Outreach alone from a hospital outreach team member\'s facts, at %s', async path => {
    hospitalFacts()
    await store.put({ localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier', accountId: 'staff-demo-1', facilityId: HOSPITAL.id,
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    const sent = serve({})
    await openStaffApp(path)
    expect(await screen.findByText('No signal. You can keep registering. Your work stays on this device.')).toBeTruthy()
    expect(document.querySelectorAll('.staff-no-signal')).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Outreach' })).toBeTruthy()
    expect(screen.getByText('Ilorin General Hospital · Demo Nurse')).toBeTruthy()
    const needs = screen.getByRole('region', { name: 'Needs signal' })
    expect(within(needs).getByText(NEEDS_SIGNAL_EHR)).toBeTruthy()
    expect(NEEDS_SIGNAL_EHR).toMatch(/everything else in the EHR, including departments and patient records/)
    expect(within(await screen.findByRole('region', { name: 'Saved on this device' })).getByText('Bola Adewale')).toBeTruthy()
    // Nothing of the EHR's own: no department, patient list or navigation opens.
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByRole('link', { name: /Patients/ })).toBeNull()
    expect(sent).toEqual([])
  })

  it('registers a person on this device and sends nothing', async () => {
    hospitalFacts()
    online.value = false
    const sent = serve({})
    await openStaffApp('/provider/clinical')
    const start = await screen.findByRole('button', { name: 'New registration' })
    await act(async () => { fireEvent.click(start) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    fireEvent.click(document.getElementById('outreach-consent-method-verbal_read_aloud')!)
    fireEvent.change(document.getElementById('outreach-case-name')!, { target: { value: 'Ada Bello' } })
    fireEvent.change(document.getElementById('outreach-case-age')!, { target: { value: '34' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save registration' })) })
    expect(within(await screen.findByRole('region', { name: 'Saved on this device' })).getByText('Ada Bello')).toBeTruthy()
    expect((await store.list()).find(entry => entry.input.fullName === 'Ada Bello')).toMatchObject({ accountId: 'staff-demo-1', facilityId: HOSPITAL.id, state: 'waiting' })
    expect(sent).toEqual([])
  })

  const nurseSession = () => json({ actor: { id: 'staff-demo-1', displayName: 'Demo Nurse', roles: ['nurse'], permissions: [], facilities: [] },
    expiresAt: '2026-11-30T12:00:00.000Z' })

  it('once Health ID answers again with something kept on the device, goes online on the EHR\'s Outreach page after reading the session', async () => {
    hospitalFacts()
    await store.put({ localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier', accountId: 'staff-demo-1', facilityId: HOSPITAL.id,
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    const sent = serve({ [SESSION]: [nurseSession, nurseSession, nurseSession] })
    await openStaffApp('/provider/clinical')
    await screen.findByText(/No signal. You can keep registering/)
    expect(where()).toBe('/provider/clinical')
    online.value = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(where()).toBe('/provider/outreach'), { timeout: 5000 })
    await waitFor(() => expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull())
    expect(sent.filter(request => request.route === SESSION).length).toBeGreaterThanOrEqual(2)
  })

  it('once Health ID answers again with nothing kept on the device, goes online on the page that was opened', async () => {
    hospitalFacts()
    // Another account's, and this account's at another facility: neither is this hospital's Outreach page's to send.
    await store.put({ localCommandId: 'cmd-other', temporaryPatientId: 'tmp_other', accountId: 'staff-other', facilityId: HOSPITAL.id,
      input: { fullName: 'Not Mine', sex: 'male', ageYears: 30 }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    const sent = serve({ [SESSION]: [nurseSession, nurseSession, nurseSession] })
    await openStaffApp('/provider/clinical')
    await screen.findByText(/No signal. You can keep registering/)
    online.value = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull(), { timeout: 5000 })
    await waitFor(() => expect(sent.filter(request => request.route === SESSION).length).toBeGreaterThanOrEqual(2))
    expect(where()).toBe('/provider/clinical')
  })

  it('with signal and a slow session read: waits for it, never opens "No signal" mode, and stays on the page opened', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    hospitalFacts()
    // Every read answers, after 8 seconds (past the outreach site's 6-second "No signal" start).
    const slow = () => new Promise<Response>(resolve => { window.setTimeout(() => resolve(nurseSession()), 8_000) })
    serve({ [SESSION]: [slow, slow, slow, slow] })
    await openStaffApp('/provider/clinical')
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000) })
    expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
    expect(screen.getByRole('heading', { name: 'Checking your secure session…' })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Checking your secure session…' })).toBeNull())
    expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
    expect(where()).toBe('/provider/clinical')
    expect(readOutreachSnapshot()).toBeNull()
  })

  it('with signal and Health ID unavailable (a 503): "Session unavailable" with Try again, not "No signal" mode', async () => {
    hospitalFacts()
    const fault = () => json({ code: 'UNAVAILABLE', detail: 'x' }, 503)
    serve({ [SESSION]: [fault, fault, fault, fault] })
    await openStaffApp('/provider/clinical')
    expect(await screen.findByRole('heading', { name: 'Session unavailable' }, { timeout: 5000 })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
    expect(where()).toBe('/provider/clinical')
    // The facts stay: only a lack of connection opens them, and a 503 says nothing about the session.
    expect(readOutreachSnapshot()).not.toBeNull()
  })

  it('with no connection to read the session (not a known-offline browser): "No signal" mode from the facts', async () => {
    hospitalFacts()
    serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
    await openStaffApp('/provider/clinical')
    expect(await screen.findByText(/No signal. You can keep registering/, {}, { timeout: 5000 })).toBeTruthy()
  })

  it('in "No signal" mode, once the connection is back but Health ID is unavailable: "Session unavailable" with Try again', async () => {
    hospitalFacts()
    online.value = false
    const fault = () => json({ code: 'UNAVAILABLE', detail: 'x' }, 503)
    serve({ [SESSION]: [fault, fault, fault, fault, fault, fault] })
    await openStaffApp('/provider/clinical')
    await screen.findByText(/No signal. You can keep registering/)
    online.value = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByRole('heading', { name: 'Session unavailable' }, { timeout: 5000 })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('with no facts kept (anyone else on the EHR): "Session unavailable", as before', async () => {
    serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
    await openStaffApp('/provider/clinical')
    expect(await screen.findByRole('heading', { name: 'Session unavailable' }, { timeout: 5000 })).toBeTruthy()
    expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
  })

  it('with facts over 24 hours old: "Session unavailable", and the facts are deleted', async () => {
    hospitalFacts(NOW - 25 * 60 * 60 * 1000)
    online.value = false
    serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
    await openStaffApp('/provider/clinical')
    expect(await screen.findByRole('heading', { name: 'Session unavailable' }, { timeout: 5000 })).toBeTruthy()
    expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
  })

  describe('the facts and the confirmed session', () => {
    async function staffProvider() {
      const { StaffProvider, useStaff } = await import('../../../../staff/App')
      function Probe() {
        const { state } = useStaff()
        return <output data-testid="status">{state.status}</output>
      }
      render(<MemoryRouter><StaffProvider><Probe /></StaffProvider></MemoryRouter>)
    }
    const membership = (permissions: string[], roles = ['nurse']) => ({ ...HOSPITAL, membershipId: 'membership-1', organizationId: 'org-1', isPrimary: true, roles, permissions })
    const sessionWith = (facilities: unknown[]) => () => json({ actor: { id: 'staff-demo-1', displayName: 'Demo Nurse', roles: [], permissions: [], facilities },
      expiresAt: '2026-11-30T12:00:00.000Z' })

    it('are kept while the confirmed session may still register people at that hospital', async () => {
      hospitalFacts()
      serve({ [SESSION]: [sessionWith([membership(['outreach.registration.read', 'outreach.registration.write'])])] })
      await staffProvider()
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      expect(readOutreachSnapshot()).not.toBeNull()
    })

    it('are deleted when a session check of the open workspace finds the membership may no longer register people there', async () => {
      hospitalFacts()
      const allowed = sessionWith([membership(['outreach.registration.read', 'outreach.registration.write'])])
      const readOnly = sessionWith([membership(['outreach.registration.read'])])
      serve({ [SESSION]: [allowed, readOnly, readOnly] })
      await staffProvider()
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      expect(readOutreachSnapshot()).not.toBeNull()
      // A check of the open workspace (as on a request refused, or a return to the page): the session is read in full,
      // still alive, at the same hospital, without outreach.registration.write.
      const { reportStaffSessionEnded, staffSessionGeneration } = await import('../../../../staff/session')
      await act(async () => { reportStaffSessionEnded(staffSessionGeneration()) })
      await waitFor(() => expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull())
      expect(screen.getByTestId('status').textContent).toBe('ready')
    })

    it.each([
      ['may only read registrations there now', [membership(['outreach.registration.read'])]],
      ['is no longer a member there', []],
    ])('are deleted when the confirmed session %s', async (_name, facilities) => {
      hospitalFacts()
      serve({ [SESSION]: [sessionWith(facilities)] })
      await staffProvider()
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    })
  })

  describe('signing out on a shared workstation (review finding 1)', () => {
    const membership = { ...HOSPITAL, membershipId: 'membership-1', organizationId: 'org-1', isPrimary: true, roles: ['nurse'],
      permissions: ['outreach.registration.read', 'outreach.registration.write'] }
    const member = () => json({ actor: { id: 'staff-demo-1', displayName: 'Demo Nurse', roles: [], permissions: [], facilities: [membership] },
      expiresAt: '2026-11-30T12:00:00.000Z' })
    async function staffProvider() {
      const { StaffProvider, useStaff } = await import('../../../../staff/App')
      function Probe() {
        const { state, lock, signOut } = useStaff()
        const [failed, setFailed] = useState('')
        return <div><output data-testid="status">{state.status}</output><output data-testid="lock">{String(lock)}</output>
          <output data-testid="failed">{failed}</output>
          <button type="button" onClick={() => { signOut().catch((caught: unknown) => setFailed(caught instanceof Error ? caught.message : 'failed')) }}>Sign out</button></div>
      }
      render(<MemoryRouter><StaffProvider><Probe /></StaffProvider></MemoryRouter>)
    }

    it('deletes the facts on a sign-out that gets no answer (no connection), before Health ID is asked', async () => {
      hospitalFacts()
      serve({ [SESSION]: [member], 'POST /api/v1/auth/logout': [noNetwork, noNetwork, noNetwork] })
      await staffProvider()
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      expect(readOutreachSnapshot()).not.toBeNull()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
      await waitFor(() => expect(screen.getByTestId('failed').textContent).not.toBe(''))
      // The sign-out failed and says so; the session stays as it was, but nothing opens "No signal" mode for it any more.
      expect(screen.getByTestId('status').textContent).toBe('ready')
      expect(readOutreachSnapshot()).toBeNull()
      expect(localStorage.getItem(OUTREACH_SNAPSHOT_KEY)).toBeNull()
    })

    it('deletes the facts on a sign-out from a locked workspace whose session check can\'t be answered', async () => {
      hospitalFacts()
      serve({ [SESSION]: [member, noNetwork, noNetwork, noNetwork, noNetwork, noNetwork, noNetwork, noNetwork, noNetwork, noNetwork] })
      await staffProvider()
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      const { reportStaffSessionEnded, staffSessionGeneration } = await import('../../../../staff/session')
      await act(async () => { reportStaffSessionEnded(staffSessionGeneration()) })
      await waitFor(() => expect(screen.getByTestId('lock').textContent).toBe('unconfirmed'), { timeout: 5000 })
      expect(readOutreachSnapshot()).not.toBeNull()
      const { PLAIN } = await import('@hid/http')
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
      await waitFor(() => expect(screen.getByTestId('failed').textContent).toBe(PLAIN.signOutFailed), { timeout: 5000 })
      expect(readOutreachSnapshot()).toBeNull()
    })

    const waitingHere = () => store.put({ localCommandId: 'cmd-waiting', temporaryPatientId: 'tmp_waiting', accountId: 'staff-demo-1', facilityId: HOSPITAL.id,
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })

    it('"Sign out of this device" in "No signal" mode deletes the facts and goes back to the start-up', async () => {
      hospitalFacts()
      online.value = false
      serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
      await openStaffApp('/provider/clinical')
      await screen.findByText(/No signal. You can keep registering/)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out of this device' })) })
      // Said plainly (second review, finding 4), never the generic "Session unavailable".
      expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
      expect(screen.getByText(ENDS_WITH_SIGNAL)).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
      expect(screen.queryByRole('heading', { name: 'Session unavailable' })).toBeNull()
      // The tab is named in an effect, which can run a moment after the heading is drawn.
      await waitFor(() => expect(document.title).toBe('Signed out · Health ID Provider'))
      expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
      expect(readOutreachSnapshot()).toBeNull()
      // Only the account id waits for the sign-out to reach Health ID.
      expect(JSON.parse(localStorage.getItem(OFFLINE_SIGN_OUT_KEY) ?? 'null')).toMatchObject({ actorId: 'staff-demo-1' })
    })

    it('asks first, as the sign-out question does, while registrations wait on this device: "Stay signed in" keeps everything', async () => {
      hospitalFacts()
      await waitingHere()
      online.value = false
      serve({})
      await openStaffApp('/provider/clinical')
      await screen.findByText(/No signal. You can keep registering/)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out of this device' })) })
      const question = await screen.findByRole('alertdialog', { name: 'Sign out?' })
      // Nothing can be sent with no signal: the question offers no "Send now".
      expect(within(question).queryByRole('button', { name: 'Send now' })).toBeNull()
      expect(within(question).getByText(/1 registration is saved on this device and not sent yet\. It needs signal to be sent/)).toBeTruthy()
      await act(async () => { fireEvent.click(within(question).getByRole('button', { name: 'Stay signed in' })) })
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
      expect(screen.getByText(/No signal. You can keep registering/)).toBeTruthy()
      expect(readOutreachSnapshot()).not.toBeNull()
      expect(await store.list()).toHaveLength(1)
    })

    it('"Sign out and delete them" deletes what the question listed and the facts, and goes back to the start-up', async () => {
      hospitalFacts()
      await waitingHere()
      online.value = false
      serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
      await openStaffApp('/provider/clinical')
      await screen.findByText(/No signal. You can keep registering/)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out of this device' })) })
      const question = await screen.findByRole('alertdialog', { name: 'Sign out?' })
      await act(async () => { fireEvent.click(within(question).getByRole('button', { name: /^Sign out and delete / })) })
      expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
      expect(await store.list()).toEqual([])
      expect(readOutreachSnapshot()).toBeNull()
    })

    /** Sensitive results kept on this device: one waiting to be sent, one someone else recorded otherwise. */
    async function resultsHere() {
      const { memorySensitiveStore, setOutreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
      const kept = memorySensitiveStore()
      const savedAt = new Date(NOW - 60_000).toISOString()
      const tests = [{ test: 'syphilis', result: 'non_reactive', consented: false, consentMethod: null, guardianName: null, hivPretestCounselled: null, repeatedAfterInvalid: false,
        resultGivenInPerson: null, posttestCounselled: null, referredTo: null, testerName: null, counsellorName: null, testerTrained: null, consentNoticeVersion: null }] as const
      const entry = (n: number, state: 'waiting' | 'clash') => ({ entryId: `e-${n}`, accountId: 'staff-demo-1', facilityId: HOSPITAL.id, target: { caseId: `case-${n}` }, tests, idempotencyKey: `k-${n}`,
        baseVersion: null, base: {}, attempted: false, savedAt, keptAt: savedAt, state, ...(state === 'clash' ? { stopped: { syphilis: 'clash' as const } } : {}) })
      await kept.change(() => ({ put: [entry(1, 'waiting'), entry(2, 'clash')], result: undefined }))
      setOutreachSensitiveStore(kept)
      return kept
    }

    it('counts the sensitive results on this device, those that need checking apart, and deletes them only once told to', async () => {
      hospitalFacts()
      const kept = await resultsHere()
      online.value = false
      serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
      await openStaffApp('/provider/clinical')
      await screen.findByText(/No signal. You can keep registering/)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out of this device' })) })
      const question = await screen.findByRole('alertdialog', { name: 'Sign out?' })
      expect(within(question).getByText('Sensitive results for 1 person are saved on this device and not sent yet. They need signal to be sent, and will be deleted when you sign out.')).toBeTruthy()
      expect(within(question).getByText('Sensitive results for 1 person couldn’t be sent. They will be deleted when you sign out. Stay signed in, and open each person’s registration with signal to check them first.')).toBeTruthy()
      expect(await kept.list()).toHaveLength(2)
      await act(async () => { fireEvent.click(within(question).getByRole('button', { name: 'Sign out and delete sensitive results for 2 people' })) })
      expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
      expect(await kept.list()).toEqual([])
    })

    it('"Send now" at a sign-out, where this device’s storage couldn’t take off what was sent: signing out does', async () => {
      hospitalFacts()
      const [waiting] = await (await resultsHere()).list()
      const { indexedDbSensitiveStore, setOutreachSensitiveStore } = await import('../../../../ehr-blue/departments/outreach/sensitiveQueue')
      const device = fakeIndexedDb('entryId')
      device.rows.set(waiting!.entryId, waiting)
      setOutreachSensitiveStore(await indexedDbSensitiveStore(device.factory))
      let refusals = 0
      const saves = 'PUT /api/v1/outreach/registration-cases/case-1/sensitive-tests'
      serve({ [SESSION]: [member], 'POST /api/v1/auth/logout': [() => new Response(null, { status: 204 })], [saves]: [() => { device.refuses.delete = () => (refusals += 1) <= 2; return json({ sensitiveTests: { caseId: 'case-1', version: 1, tests: [] } }) }] })
      const { StaffProvider, useStaff } = await import('../../../../staff/App')
      function Probe() {
        const { signOut, signOutQuestion: asked, answerSignOut, state } = useStaff()
        return <div><output data-testid="status">{state.status}</output><output data-testid="asked">{asked ? `${asked.sensitiveWaiting} waiting` : 'nothing'}</output>
          <button type="button" onClick={() => { void signOut() }}>Sign out</button>
          <button type="button" onClick={() => answerSignOut('send')}>Send now</button></div>
      }
      render(<MemoryRouter><StaffProvider><Probe /></StaffProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
      await waitFor(() => expect(screen.getByTestId('asked').textContent).toBe('1 waiting'))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send now' })) })
      await waitFor(() => expect(screen.getByTestId('status').textContent).not.toBe('ready'))
      expect(refusals).toBeGreaterThan(2)
      expect(device.rows.size).toBe(0)
    })

    it('"Send now" at a sign-out with signal sends the results that wait, and still asks about those that need checking', async () => {
      hospitalFacts()
      const kept = await resultsHere()
      const saves = 'PUT /api/v1/outreach/registration-cases/case-1/sensitive-tests'
      const sent = serve({ [SESSION]: [member], [saves]: [() => json({ sensitiveTests: { caseId: 'case-1', version: 1, tests: [] } })] })
      const { StaffProvider, useStaff } = await import('../../../../staff/App')
      function Probe() {
        const { state, signOut, signOutQuestion: asked, answerSignOut } = useStaff()
        return <div><output data-testid="status">{state.status}</output><output data-testid="asked">{`${asked?.sensitiveWaiting ?? 0} waiting, ${asked?.sensitiveNeedChecking ?? 0} to check`}</output>
          <button type="button" onClick={() => { void signOut() }}>Sign out</button>
          <button type="button" onClick={() => answerSignOut('send')}>Send now</button></div>
      }
      render(<MemoryRouter><StaffProvider><Probe /></StaffProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
      await waitFor(() => expect(screen.getByTestId('asked').textContent).toBe('1 waiting, 1 to check'))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send now' })) })
      await waitFor(() => expect(screen.getByTestId('asked').textContent).toBe('0 waiting, 1 to check'))
      expect(sent.filter(request => request.route === saves)).toHaveLength(1)
      expect((await kept.list()).map(entry => entry.entryId)).toEqual(['e-2'])
      expect(screen.getByTestId('status').textContent).toBe('ready')
    })

    it('ends the session on Health ID once the EHR is next opened with signal, before anything opens', async () => {
      hospitalFacts()
      online.value = false
      const sent = serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork, nurseSession],
        'POST /api/v1/auth/logout': [() => new Response(null, { status: 204 })] })
      await openStaffApp('/provider/clinical')
      await screen.findByText(/No signal. You can keep registering/)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out of this device' })) })
      await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })
      online.value = true
      // The way to sign in again: with signal, the session is ended on Health ID first, then the sign-in opens.
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign in again' })) })
      await waitFor(() => expect(where()).toBe('/provider/sign-in'), { timeout: 5000 })
      expect(sent.filter(request => request.route === 'POST /api/v1/auth/logout')).toHaveLength(1)
      expect(localStorage.getItem(OFFLINE_SIGN_OUT_KEY)).toBeNull()
    })

    it('ends the session of an account signed out in "No signal" mode when a check of a workspace still open finds it', async () => {
      hospitalFacts()
      const sent = serve({ [SESSION]: [member, member, member], 'POST /api/v1/auth/logout': [() => new Response(null, { status: 204 })] })
      await staffProvider()
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      // Signed out in "No signal" mode in another tab of this browser.
      localStorage.setItem(OFFLINE_SIGN_OUT_KEY, JSON.stringify({ version: 1, actorId: 'staff-demo-1' }))
      const { reportStaffSessionEnded, staffSessionGeneration } = await import('../../../../staff/session')
      await act(async () => { reportStaffSessionEnded(staffSessionGeneration()) })
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('signed-out'))
      expect(sent.filter(request => request.route === 'POST /api/v1/auth/logout')).toHaveLength(1)
      expect(localStorage.getItem(OFFLINE_SIGN_OUT_KEY)).toBeNull()
    })

    it('"Stay signed in" at a sign-out with signal keeps the facts (second review, finding 2)', async () => {
      hospitalFacts()
      await waitingHere()
      const sent = serve({ [SESSION]: [member] })
      const { StaffProvider, useStaff } = await import('../../../../staff/App')
      function Probe() {
        const { state, signOut, signOutQuestion, answerSignOut } = useStaff()
        return <div><output data-testid="status">{state.status}</output><output data-testid="asked">{String(signOutQuestion?.waiting ?? 'none')}</output>
          <button type="button" onClick={() => { void signOut() }}>Sign out</button>
          <button type="button" onClick={() => answerSignOut('stay')}>Stay signed in</button></div>
      }
      render(<MemoryRouter><StaffProvider><Probe /></StaffProvider></MemoryRouter>)
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
      await waitFor(() => expect(screen.getByTestId('asked').textContent).toBe('1'))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' })) })
      await waitFor(() => expect(screen.getByTestId('asked').textContent).toBe('none'))
      expect(screen.getByTestId('status').textContent).toBe('ready')
      // Nothing was signed out: the facts stay for this account, and Health ID was not asked.
      expect(readOutreachSnapshot()).toMatchObject({ actorId: 'staff-demo-1' })
      expect(sent.filter(request => request.route === 'POST /api/v1/auth/logout')).toEqual([])
      expect(await store.list()).toHaveLength(1)
    })

    it('"Sign out of this device" goes ahead when signal comes back while the device is read (second review, finding 3)', async () => {
      hospitalFacts()
      online.value = false
      const sent = serve({ [SESSION]: [nurseSession, nurseSession, nurseSession], 'POST /api/v1/auth/logout': [() => new Response(null, { status: 204 })] })
      // Opened on the EHR's Outreach page: the hand-back reads the session at once, without reading the device first.
      await openStaffApp('/provider/outreach')
      await screen.findByText(/No signal. You can keep registering/)
      // The sign-out's read of this device's registrations waits until the test lets it go.
      const list = store.list.bind(store)
      let release!: () => void
      const held = new Promise<void>(resolve => { release = resolve })
      let reads = 0
      store.list = async () => { reads += 1; await held; return list() }
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out of this device' })) })
      await waitFor(() => expect(reads).toBe(1))
      // Meanwhile signal comes back, and "No signal" mode hands back: the session is read (and opens) before the sign-out goes on.
      online.value = true
      await act(async () => { window.dispatchEvent(new Event('online')) })
      await waitFor(() => expect(sent.filter(request => request.route === SESSION).length).toBeGreaterThanOrEqual(1))
      await waitFor(() => expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull())
      await act(async () => { release() })
      // The sign-out asked for still happens: the session is ended on Health ID, and the sign-in opens.
      await waitFor(() => expect(where()).toBe('/provider/sign-in'), { timeout: 5000 })
      expect(sent.filter(request => request.route === 'POST /api/v1/auth/logout')).toHaveLength(1)
      expect(readOutreachSnapshot()).toBeNull()
      expect(localStorage.getItem(OFFLINE_SIGN_OUT_KEY)).toBeNull()
    })

    describe('other tabs of this browser (second review, finding 1)', () => {
      it('"Sign out of this device" in another tab closes this tab\'s "No signal" Outreach and its waiting registrations', async () => {
        vi.stubGlobal('BroadcastChannel', TabBus)
        hospitalFacts()
        await waitingHere()
        online.value = false
        const sent = serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
        await openStaffApp('/provider/clinical')
        expect(within(await screen.findByRole('region', { name: 'Saved on this device' })).getByText('Bola Adewale')).toBeTruthy()
        signedOutInAnotherTab(true)
        await anotherTab()
        expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
        expect(screen.getByText(ENDS_WITH_SIGNAL)).toBeTruthy()
        expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
        expect(screen.queryByText('Bola Adewale')).toBeNull()
        expect(screen.queryByRole('button', { name: 'New registration' })).toBeNull()
        expect(sent.filter(request => request.route === 'POST /api/v1/auth/logout')).toEqual([])
        // What waits stays on the device, for that account only, as at the sign-out itself.
        expect(await store.list()).toHaveLength(1)
      })

      it('closes on the storage change alone, where the browser has no channel between tabs', async () => {
        vi.stubGlobal('BroadcastChannel', undefined)
        hospitalFacts()
        await waitingHere()
        online.value = false
        serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
        await openStaffApp('/provider/clinical')
        await screen.findByText('Bola Adewale')
        signedOutInAnotherTab(true)
        await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: OUTREACH_SNAPSHOT_KEY })) })
        expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
        expect(screen.queryByText('Bola Adewale')).toBeNull()
      })

      it('a sign-out with signal in another tab closes this tab\'s "No signal" Outreach too', async () => {
        vi.stubGlobal('BroadcastChannel', TabBus)
        hospitalFacts()
        await waitingHere()
        online.value = false
        serve({ [SESSION]: [noNetwork, noNetwork, noNetwork, noNetwork] })
        await openStaffApp('/provider/clinical')
        await screen.findByText('Bola Adewale')
        signedOutInAnotherTab(false)
        await anotherTab()
        expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
        expect(screen.getByText(SIGNED_OUT_ELSEWHERE)).toBeTruthy()
        expect(screen.queryByText('Bola Adewale')).toBeNull()
      })

      it('a sign-out with signal in another tab, heard with signal here: the sign-in opens', async () => {
        vi.stubGlobal('BroadcastChannel', TabBus)
        hospitalFacts()
        online.value = false
        serve({ [SESSION]: [() => json({ code: 'UNAUTHENTICATED', detail: 'Sign in.' }, 401)],
          'POST /api/v1/auth/refresh': [() => json({ code: 'UNAUTHENTICATED', detail: 'Sign in.' }, 401)] })
        await openStaffApp('/provider/clinical')
        await screen.findByText(/No signal. You can keep registering/)
        online.value = true
        signedOutInAnotherTab(false)
        await anotherTab()
        await waitFor(() => expect(where()).toBe('/provider/sign-in'), { timeout: 5000 })
      })

      const openWithSignal = async (routes: Record<string, Answer[]>) => {
        vi.stubGlobal('BroadcastChannel', TabBus)
        hospitalFacts()
        const sent = serve({ [SESSION]: [member], ...routes })
        await openStaffApp('/provider/clinical')
        await waitFor(() => expect(screen.queryByRole('heading', { name: 'Checking your secure session…' })).toBeNull())
        expect(screen.queryByRole('heading', { level: 1, name: SIGNED_OUT_HERE })).toBeNull()
        const workspace = document.querySelector('main')
        expect(workspace).toBeTruthy()
        return sent
      }

      it('a workspace open since before the outage, with no signal now: closed as signed out on this device, nothing sent', async () => {
        const sent = await openWithSignal({})
        online.value = false
        signedOutInAnotherTab(true)
        await anotherTab()
        expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
        expect(screen.getByText(ENDS_WITH_SIGNAL)).toBeTruthy()
        // The workspace is gone, not merely hidden behind a lock.
        expect(screen.queryByRole('heading', { name: 'We could not confirm your session' })).toBeNull()
        expect(document.querySelectorAll('[hidden]')).toHaveLength(0)
        expect(sent.filter(request => request.route === 'POST /api/v1/auth/logout')).toEqual([])
        expect(localStorage.getItem(OFFLINE_SIGN_OUT_KEY)).not.toBeNull()
      })

      it('a workspace open since before the outage, with no answer to the sign-out: closed as signed out on this device', async () => {
        const sent = await openWithSignal({ 'POST /api/v1/auth/logout': [noNetwork, noNetwork, noNetwork, noNetwork] })
        signedOutInAnotherTab(true)
        await anotherTab()
        expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
        expect(document.querySelectorAll('[hidden]')).toHaveLength(0)
        expect(sent.filter(request => request.route === 'POST /api/v1/auth/logout').length).toBeGreaterThanOrEqual(1)
        expect(localStorage.getItem(OFFLINE_SIGN_OUT_KEY)).not.toBeNull()
      })

      it('storage only (no BroadcastChannel): no channel, the pending key alone closes the workspace', async () => {
        vi.stubGlobal('BroadcastChannel', undefined)
        hospitalFacts()
        serve({ [SESSION]: [member] })
        await openStaffApp('/provider/clinical')
        await waitFor(() => expect(screen.queryByRole('heading', { name: 'Checking your secure session…' })).toBeNull())
        online.value = false
        signedOutInAnotherTab(true)
        await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: OFFLINE_SIGN_OUT_KEY })) })
        expect(await screen.findByRole('heading', { level: 1, name: SIGNED_OUT_HERE }, { timeout: 5000 })).toBeTruthy()
      })

      it('a workspace open with signal: its session is ended on Health ID, and the sign-in opens', async () => {
        const sent = await openWithSignal({ 'POST /api/v1/auth/logout': [() => new Response(null, { status: 204 })] })
        signedOutInAnotherTab(true)
        await anotherTab()
        await waitFor(() => expect(where()).toBe('/provider/sign-in'), { timeout: 5000 })
        expect(sent.filter(request => request.route === 'POST /api/v1/auth/logout')).toHaveLength(1)
        expect(localStorage.getItem(OFFLINE_SIGN_OUT_KEY)).toBeNull()
      })
    })
  })

  describe('a session read that times out with signal (review finding 2)', () => {
    // A link that connects but never answers: every attempt ends at the HTTP client's own deadline (REQUEST_TIMEOUT).
    const hangs: typeof fetch = (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
    })

    it('at the start: "Session unavailable" with Try again, not "No signal" mode', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      hospitalFacts()
      answerWith = hangs
      await openStaffApp('/provider/clinical')
      for (let second = 0; second < 90 && !screen.queryByRole('heading', { name: 'Session unavailable' }); second += 5) {
        await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
        expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
      }
      expect(screen.getByRole('heading', { name: 'Session unavailable' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
      expect(where()).toBe('/provider/clinical')
      // A read that timed out says nothing about the session: the facts stay.
      expect(readOutreachSnapshot()).not.toBeNull()
    })

    it('in "No signal" mode, once the browser is back online but reads time out: "Session unavailable" with Try again', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      hospitalFacts()
      online.value = false
      answerWith = hangs
      await openStaffApp('/provider/clinical')
      await screen.findByText(/No signal. You can keep registering/)
      online.value = true
      await act(async () => { window.dispatchEvent(new Event('online')) })
      for (let second = 0; second < 240 && !screen.queryByRole('heading', { name: 'Session unavailable' }); second += 5) {
        await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      }
      expect(screen.getByRole('heading', { name: 'Session unavailable' })).toBeTruthy()
      expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull()
    })
  })

  it('hands back once while the device\'s queue is read, however often the page renders meanwhile (review finding 3)', async () => {
    hospitalFacts()
    await store.put({ localCommandId: 'cmd-earlier', temporaryPatientId: 'tmp_earlier', accountId: 'staff-demo-1', facilityId: HOSPITAL.id,
      input: { fullName: 'Bola Adewale', sex: 'female', ageYears: 41, campaignId: CAMPAIGN.id }, savedAt: new Date(NOW - 60_000).toISOString(), state: 'waiting' })
    online.value = false
    let navigations = 0
    function Where() {
      const { pathname, key } = useLocation()
      const seen = useState(() => new Set<string>())[0]
      if (!seen.has(key)) { seen.add(key); if (seen.size > 1) navigations += 1 }
      return <output data-testid="where">{pathname}</output>
    }
    const sent = serve({ [SESSION]: [nurseSession, nurseSession, nurseSession, nurseSession, nurseSession, nurseSession] })
    const { App } = await import('../../../../staff/App')
    const tree = () => <MemoryRouter initialEntries={['/provider/clinical']}><Where /><Routes><Route path="/provider/*" element={<App />} /></Routes></MemoryRouter>
    const view = render(tree())
    await screen.findByText(/No signal. You can keep registering/)
    // The hand-back's read of the device's registrations waits until the test lets it go.
    const list = store.list.bind(store)
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let handBackReads = 0
    store.list = async () => { handBackReads += 1; await held; return list() }
    online.value = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(handBackReads).toBe(1))
    const reads = () => sent.filter(request => request.route === SESSION).length
    expect(reads()).toBe(1)
    // Meanwhile the page renders again several times: each render gives "No signal" mode a new onSignal, which it calls.
    for (let round = 0; round < 3; round += 1) {
      await act(async () => { view.rerender(tree()) })
    }
    expect(handBackReads).toBe(1)
    await act(async () => { release() })
    await waitFor(() => expect(screen.queryByText(/No signal. You can keep registering/)).toBeNull(), { timeout: 5000 })
    expect(screen.getByTestId('where').textContent).toBe('/provider/outreach')
    expect(navigations).toBe(1)
    await waitFor(() => expect(reads()).toBe(2))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(reads()).toBe(2)
  })
})

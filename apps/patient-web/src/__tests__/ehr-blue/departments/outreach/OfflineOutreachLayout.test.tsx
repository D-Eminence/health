import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProductHostname from '../../../../productHostname'
import { OUTREACH_SNAPSHOT_KEY, outreachSnapshotOf } from '../../../../ehr-blue/departments/outreach/offlineStart'
import { openStaffApp, serve } from '../../frame/blueHarness'

/*
 * "No signal" mode's New registration looks as it does with signal (outreach phone review, 17 Dec 2026): its boxes
 * are the EHR's (their border, background and height come from rules scoped to .hid-ehr, which the page had no part
 * of, so the boxes could not be seen), and its Cancel and Save bar is pinned with nothing under it (there is no bottom
 * menu on this page). The bar's place is index.css's; this guards that the page has what those rules need. Fictional.
 */
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../../../productHostname', async importOriginal => {
  const actual = await importOriginal<typeof ProductHostname>()
  return { ...actual, offlineShellSite: () => 'outreach', offlineShellHere: () => true }
})

const NOW = Date.now()
const CAMPAIGN = { id: 'c0a00000-0000-4000-8000-000000000101', name: 'Ilorin health day at the central mosque and the market square', status: 'active',
  services: ['registration'], startsAt: new Date(NOW - 60 * 60 * 1000).toISOString(), endsAt: new Date(NOW + 10 * 60 * 60 * 1000).toISOString(), rowVersion: 1 }

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  const raw = JSON.stringify(outreachSnapshotOf({ actorId: 'staff-demo-1', displayName: 'Demo Volunteer', facilityId: 'group-1',
    facilityName: 'Ilorin Health Volunteers', healthChecksServed: false, campaigns: [CAMPAIGN], now: NOW }))
  sessionStorage.setItem(OUTREACH_SNAPSHOT_KEY, raw)
  localStorage.setItem(OUTREACH_SNAPSHOT_KEY, raw)
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
  vi.resetModules()
  const { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } = await import('../../../../ehr-blue/departments/outreach/offlineQueue')
  setOutreachQueueStore(memoryQueueStore())
  setOutreachChecksStore({ ...memoryChecksStore(), durable: true })
})
afterEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  Reflect.deleteProperty(navigator, 'onLine')
  vi.unstubAllGlobals()
})

describe('New registration with no signal', () => {
  it('draws its boxes as the EHR\'s, and pins its buttons with no bottom menu under them', async () => {
    serve({})
    await openStaffApp('/provider/outreach')
    await screen.findByText('No signal. You can keep registering. Your work stays on this phone.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })

    for (const id of ['outreach-case-name', 'outreach-case-age', 'outreach-case-campaign']) {
      const control = document.getElementById(id)
      expect(control?.classList.contains('hid-ehr-control')).toBe(true)
      expect(control?.closest('.hid-ehr')).not.toBeNull()
    }
    expect(document.querySelector('[data-form-actions]')?.getAttribute('data-form-actions')).toBe('sticky')
    expect(document.querySelector('[data-hid-bottom-nav]')).toBeNull()
  })

  it('asks "Discard this registration?" on the screen: beside the page, not in the box the page is measured by', async () => {
    serve({})
    await openStaffApp('/provider/outreach')
    await screen.findByText('No signal. You can keep registering. Your work stays on this phone.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New registration' })) })
    await screen.findByRole('heading', { level: 1, name: 'New registration' })
    const name = document.getElementById('outreach-case-name')!
    expect(name.closest('[class~="@container"]')).not.toBeNull()
    fireEvent.change(name, { target: { value: 'Patient One' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    const question = screen.getByRole('dialog', { name: 'Discard this registration?' })
    expect(question.parentElement!.closest('[class~="@container"]')).toBeNull()
    // Still the EHR's look, and still inside what a question about signing out makes unusable.
    expect(question.closest('.hid-ehr')).not.toBeNull()
    expect(question.closest('main')).toBe(name.closest('main'))
  })
})

import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_HOSPITAL, REQUESTS, SESSION, facility, json, openStaffApp, serve, sessionAt, withFramePages } from './blueHarness'

/** The short notes of the staff pages ("Payment setup saved"): the workspace shows them, for every page. The facility is fictional. */
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))

const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', ['identity.consent.write'])

// The app's first reading takes the longest: not a test's own time.
beforeAll(async () => { await import('../../../staff/App'); await import('../../../ehr-blue/EhrBlueApp') }, 90_000)
beforeEach(() => { vi.resetModules() })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules() })

async function openPage() {
  // The app's own copy of the kit, after resetModules.
  const { useToast } = await import('../../../kasuwa/toast')
  function Setup() {
    const toast = useToast()
    return <><h1>Payment setup</h1><button type="button" onClick={() => toast.success('Payment setup saved')}>Save</button></>
  }
  withFramePages(() => [{ path: 'setup-example', label: 'Payment setup', group: 'Work', status: 'live', element: <Setup /> }])
  serve({ [REQUESTS]: Array.from({ length: 8 }, () => () => json([])), [SESSION]: [sessionAt(demo, [demo])] })
  await openStaffApp('/provider/setup-example')
  return screen.findByRole('button', { name: 'Save' })
}

describe('a page’s short note in the workspace', () => {
  it('is shown, and said, once', async () => {
    fireEvent.click(await openPage())
    const note = (await screen.findAllByText('Payment setup saved')).filter(words => words.closest('[role=status]'))
    expect(note).toHaveLength(1)
  })

  it('never says “Back online” or that changes won’t save: Outreach keeps its entries without signal', async () => {
    await openPage()
    act(() => { window.dispatchEvent(new Event('offline')) })
    expect(screen.queryByText('You’re offline')).toBeNull()
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(screen.queryByText('Back online')).toBeNull()
  })
})

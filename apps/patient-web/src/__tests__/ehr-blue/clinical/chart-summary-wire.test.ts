import type * as Contracts from '@hid/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * The chart summary's call through the real staff client and its boundary, with only the network stubbed: refused before it
 * is sent while the boundary holds it back, and, once let through, sent once with an end to the wait, as the card itself
 * offers to ask again. Everything is fictional.
 */
const boundary = vi.hoisted(() => ({ open: false }))
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test' }) }))
vi.mock('@hid/contracts', async original => {
  const real = await original<typeof Contracts>()
  return { ...real, assertEndpointAllowed: (app: Parameters<typeof real.assertEndpointAllowed>[0], name: string) => {
    if (!(boundary.open && name === 'ehr.chartSummary')) real.assertEndpointAllowed(app, name)
  } }
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

async function staffClient(open: boolean, answer: (init: RequestInit) => Promise<Response>) {
  boundary.open = open
  vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
  const fetched = vi.fn((_url: unknown, init: RequestInit) => answer(init))
  vi.stubGlobal('fetch', fetched)
  const { setStaffSessionReady } = await import('../../../staff/session')
  setStaffSessionReady(true)
  const { staffApi } = await import('../../../staff/api')
  const { chartSummaryAllowed } = await import('../../../ehr-blue/clinical/patients/chartSummary')
  return { fetched, chartSummaryAllowed, read: () => staffApi.chartSummary('facility-demo-hospital', 'a0000000-0000-4000-8000-000000000001') }
}
const unavailable = async () => new Response(JSON.stringify({ code: 'SERVICE_UNAVAILABLE' }), { status: 503, headers: { 'Content-Type': 'application/problem+json' } })

describe('the chart summary on the wire', () => {
  it('is held back by the boundary, and the page knows it', async () => {
    const { fetched, chartSummaryAllowed, read } = await staffClient(false, unavailable)
    expect(chartSummaryAllowed()).toBe(false)
    await expect(read()).rejects.toMatchObject({ name: 'BoundaryViolationError' })
    expect(fetched).not.toHaveBeenCalled()
  })

  it('is sent once, however it fails', async () => {
    const { fetched, chartSummaryAllowed, read } = await staffClient(true, unavailable)
    expect(chartSummaryAllowed()).toBe(true)
    await expect(read()).rejects.toMatchObject({ status: 503 })
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('ends after 15 seconds with no answer', async () => {
    const { fetched, read } = await staffClient(true, init => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    vi.useFakeTimers()
    let ended: unknown
    void read().catch((caught: unknown) => { ended = caught })
    await vi.advanceTimersByTimeAsync(14_900)
    expect(ended).toBeUndefined()
    await vi.advanceTimersByTimeAsync(200)
    expect(ended).toMatchObject({ status: 408 })
    expect(fetched).toHaveBeenCalledTimes(1)
  })
})

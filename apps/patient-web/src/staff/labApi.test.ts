import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test' }) }))
// The staff client binds fetch when its module loads, so each test loads it afresh.
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

/**
 * The staff API with a session in use and ready, as the provider portal sets it
 * once signed in: protected requests wait for that, and these tests have no portal.
 */
async function signedInStaffApi() {
  const { setStaffSessionReady } = await import('./session')
  setStaffSessionReady(true)
  return import('./api')
}

/**
 * The HTTP client merges identical GETs that are in flight together. Lab result
 * and accession reads must not: after the Laboratory page hides results, or a
 * specimen step fails, it reads them again to confirm access, and that
 * confirmation has to be a request of its own, never an answer to one sent before.
 */
describe('Lab result reads', () => {
  function stubFetch(body: unknown) {
    const settle: Array<() => void> = []
    const fetch = vi.fn((_url: string | URL | Request, _init?: RequestInit) => new Promise<Response>(resolve => {
      settle.push(() => resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    }))
    vi.stubGlobal('fetch', fetch)
    return { fetch, settleAll: () => { for (const done of settle.splice(0)) done() } }
  }

  it('sends a new request for each specimen execution-list read, even while an identical one is in flight', async () => {
    const { fetch, settleAll } = stubFetch({ items: [] })
    const { staffApi } = await signedInStaffApi()

    const earlier = staffApi.labExecutions('facility-1', 'specimen-1')
    const later = staffApi.labExecutions('facility-1', 'specimen-1')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    settleAll()

    await expect(Promise.all([earlier, later])).resolves.toEqual([{ items: [] }, { items: [] }])
    for (const [url] of fetch.mock.calls) expect(new URL(String(url)).pathname).toBe('/api/v1/lab/specimens/specimen-1/executions')
  })

  it('sends a new request for each accession read, even while an identical one is in flight', async () => {
    const { fetch, settleAll } = stubFetch({ id: 'accession-1', specimens: [] })
    const { staffApi } = await signedInStaffApi()

    const earlier = staffApi.labAccession('facility-1', 'accession-1')
    const later = staffApi.labAccession('facility-1', 'accession-1')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    settleAll()

    await Promise.all([earlier, later])
    for (const [url] of fetch.mock.calls) expect(new URL(String(url)).pathname).toBe('/api/v1/lab/accessions/accession-1')
  })

  it('sends a new request for each result-history read, even while an identical one is in flight', async () => {
    const { fetch, settleAll } = stubFetch({ id: 'result-1', revisions: [] })
    const { staffApi } = await signedInStaffApi()

    const earlier = staffApi.labResultHistory('facility-1', 'result-1')
    const later = staffApi.labResultHistory('facility-1', 'result-1')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    settleAll()

    await Promise.all([earlier, later])
    for (const [url] of fetch.mock.calls) expect(new URL(String(url)).pathname).toBe('/api/v1/lab/results/result-1/history')
  })
})

describe('the steps of a sample', () => {
  it('send the time it was taken only where somebody typed it, and never the time of this device', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ id: 'specimen-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    const { staffApi } = await signedInStaffApi()
    const specimen = { id: 'specimen-1', version: 2 } as Parameters<typeof staffApi.transitionSpecimen>[2]
    await staffApi.transitionSpecimen('facility-1', 'accession-1', specimen, 'collect', 'Left arm')
    await staffApi.transitionSpecimen('facility-1', 'accession-1', specimen, 'collect', '', '2026-09-01T08:10:00.000Z')
    await staffApi.transitionSpecimen('facility-1', 'accession-1', specimen, 'receive', 'Intact')
    await staffApi.transitionSpecimen('facility-1', 'accession-1', specimen, 'reject', 'Broken tube')
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { expectedVersion: 2, notes: 'Left arm' },
      { expectedVersion: 2, collectedAt: '2026-09-01T08:10:00.000Z', notes: '' },
      { expectedVersion: 2, condition: 'Intact' },
      { expectedVersion: 2, reason: 'Broken tube' },
    ])
  })
})

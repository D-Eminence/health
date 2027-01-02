import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test' }) }))
// The staff client binds fetch when its module loads, so each test loads it afresh.
afterEach(() => {
  vi.unstubAllGlobals(); vi.resetModules()
  document.cookie = 'hid_access_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
})

async function signedInStaffApi() {
  const { setStaffSessionReady } = await import('./session')
  setStaffSessionReady(true)
  return import('./api')
}

interface Recorded { url: URL; headers: Headers; method: string; body: unknown }

function recordFetch(body: unknown) {
  const requests: Recorded[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init: RequestInit) => {
    requests.push({ url: new URL(String(url)), headers: new Headers(init.headers), method: String(init.method),
      body: init.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return requests
}

/** INTERFACE_CONTRACT.md, "Withdrawing a result": the body is exactly the version read and one of five reasons. */
describe('withdrawing a lab result', () => {
  it('posts the version read and the reason only, with the facility, direct care and the caller’s key', async () => {
    document.cookie = 'hid_access_csrf=csrf-1'
    const requests = recordFetch({ alreadyWithdrawn: false })
    const { staffApi } = await signedInStaffApi()
    await staffApi.withdrawLabResult('facility-1', { id: 'result-1', currentVersion: 2 }, 'other_person', 'withdraw-key-00000001')
    expect(requests).toHaveLength(1)
    expect(requests[0]!.method).toBe('POST')
    expect(requests[0]!.url.pathname).toBe('/api/v1/lab/results/result-1/withdraw')
    expect(requests[0]!.body).toEqual({ expectedResultVersion: 2, reason: 'other_person' })
    expect(requests[0]!.headers.get('idempotency-key')).toBe('withdraw-key-00000001')
    expect(requests[0]!.headers.get('x-facility-id')).toBe('facility-1')
    expect(requests[0]!.headers.get('x-purpose-of-use')).toBe('direct-care')
  })

  it('says of a walk-in’s result that nobody had checked whether it needs a doctor now', async () => {
    const requests = recordFetch({ alreadyWithdrawn: false })
    const { staffApi } = await signedInStaffApi()
    await staffApi.withdrawLabResult('facility-1', { id: 'result-1', currentVersion: 2 }, 'result_not_reliable', 'withdraw-key-00000002', false)
    expect(requests[0]!.body).toEqual({ expectedResultVersion: 2, reason: 'result_not_reliable', critical: false })
  })
})

describe('finding a lab request by its sample number', () => {
  const NUMBER = 'LAB-20261229-0000000001'
  const item = (id: string, accessionNumber: string | null) => ({ id, accessionNumber })

  it('asks for one number, tidied, and answers the request that has it', async () => {
    const requests = recordFetch({ items: [item('w-1', NUMBER)], since: '2026-09-30' })
    const { staffApi } = await signedInStaffApi()
    const found = await staffApi.labWorkItemBySampleNumber('facility-1', ' lab-20261229-0000000001 ')
    expect(requests[0]!.url.pathname).toBe('/api/v1/lab/work-items')
    expect(requests[0]!.url.searchParams.get('accessionNumber')).toBe(NUMBER)
    expect(found).toEqual({ item: item('w-1', NUMBER), searched: true })
  })

  it('answers none where the laboratory has no such number', async () => {
    recordFetch({ items: [] })
    const { staffApi } = await signedInStaffApi()
    expect(await staffApi.labWorkItemBySampleNumber('facility-1', NUMBER)).toEqual({ item: null, searched: true })
  })

  it('never takes another request for it where an older backend answers its whole list', async () => {
    recordFetch({ items: [item('w-2', 'LAB-20261229-0000000002'), item('w-3', null)] })
    const { staffApi } = await signedInStaffApi()
    expect(await staffApi.labWorkItemBySampleNumber('facility-1', NUMBER)).toEqual({ item: null, searched: false })
  })

  it('finds it in an older backend’s whole list where it is there', async () => {
    recordFetch({ items: [item('w-2', 'LAB-20261229-0000000002'), item('w-1', NUMBER)] })
    const { staffApi } = await signedInStaffApi()
    expect((await staffApi.labWorkItemBySampleNumber('facility-1', NUMBER)).item).toEqual(item('w-1', NUMBER))
  })
})

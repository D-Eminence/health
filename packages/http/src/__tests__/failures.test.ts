import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_ROUTE_WORDS } from '../apiRouteWords'
import { createApiClient } from '../client'
import { HidApiError } from '../errors'
import { NO_RETRY } from '../retry'
import { apiFailureCode, apiRouteTemplate, setApiFailureListener, type ApiFailure } from '../failures'

/**
 * API failures reach error reporting as fixed codes (W2): a 5xx, a timeout, an unreadable answer and no answer at all,
 * once per request after its retries, with the status, the API route template and the correlation id only. A refusal
 * (4xx) and a cancellation are never reported.
 */

const BASE_URL = 'https://gateway.staging.example'
const HEALTH_ID = 'HID-ADA2345'
const EMAIL = 'ada@example.com'
const UUID = '123e4567-e89b-42d3-a456-426614174000'

afterEach(() => setApiFailureListener(null))

function respond(status: number, body: unknown = {}, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

function client(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, onFailure?: (failure: ApiFailure) => void, extra = {}) {
  return createApiClient({
    baseUrl: BASE_URL, clientId: 'test-web', sessionMode: 'cookie', fetchImpl: fetchImpl as unknown as typeof fetch,
    sleep: async () => {}, random: () => 1, ...(onFailure ? { onFailure } : {}), ...extra,
  })
}

describe('apiRouteTemplate', () => {
  it('keeps the API\'s own words and writes every other segment :id, without the query', () => {
    expect(apiRouteTemplate(`/api/v1/ehr/patients/${HEALTH_ID}/allergy-check?medicine=x`)).toBe('/api/v1/ehr/patients/:id/allergy-check')
    expect(apiRouteTemplate(`/api/v1/ehr/patients/${UUID}/records/${encodeURIComponent(EMAIL)}`)).toBe('/api/v1/ehr/patients/:id/records/:id')
    expect(apiRouteTemplate('/api/v1/admin/operations/services')).toBe('/api/v1/admin/operations/services')
    // One lowercase word that is not an API word (a token, a name) is an id too.
    expect(apiRouteTemplate('/api/v1/identity/adaeze')).toBe('/api/v1/identity/:id')
    expect(apiRouteTemplate('')).toBe('/')
  })

  it('stays within 200 characters', () => {
    const long = `/api/v1${'/patients'.repeat(40)}`
    expect(apiRouteTemplate(long).length).toBeLessThanOrEqual(200)
    expect(apiRouteTemplate(long).endsWith('/*')).toBe(true)
  })
})

describe('apiFailureCode', () => {
  it('names a 5xx by its status, a timeout, an unreadable answer and no answer', () => {
    expect(apiFailureCode(new HidApiError(500, 'x'))).toBe('API_500')
    expect(apiFailureCode(new HidApiError(503, 'x', { code: 'UPSTREAM_UNAVAILABLE' }))).toBe('API_503')
    expect(apiFailureCode(new HidApiError(502, 'x', { code: 'INVALID_RESPONSE' }))).toBe('API_502')
    expect(apiFailureCode(new HidApiError(408, 'x', { code: 'REQUEST_TIMEOUT' }))).toBe('API_TIMEOUT')
    expect(apiFailureCode(new HidApiError(0, 'x', { code: 'NETWORK_ERROR' }))).toBe('API_NETWORK')
  })

  it('reports no refusal, no cancellation, no switched-off feature and nothing that is not an API error', () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429]) expect(apiFailureCode(new HidApiError(status, 'x'))).toBeNull()
    expect(apiFailureCode(new HidApiError(0, 'x', { code: 'REQUEST_CANCELLED' }))).toBeNull()
    for (const code of ['FEATURE_NOT_AVAILABLE', 'APPOINTMENTS_NOT_AVAILABLE', 'ED_BOARD_NOT_AVAILABLE', 'not_configured']) {
      expect(apiFailureCode(new HidApiError(503, 'x', { code }))).toBeNull()
    }
    expect(apiFailureCode(new Error('x'))).toBeNull()
    expect(apiFailureCode(null)).toBeNull()
  })
})

describe('the client\'s onFailure hook', () => {
  it('is told once, after the retries, of a read that kept failing, with the route template and the correlation id', async () => {
    const failures: ApiFailure[] = []
    const fetchImpl = vi.fn(async () => respond(503, { code: 'UPSTREAM_UNAVAILABLE', detail: `down for ${EMAIL}` }))
    const api = client(fetchImpl, failure => failures.push(failure))
    await expect(api.get(`/api/v1/ehr/patients/${HEALTH_ID}?email=${EMAIL}`)).rejects.toMatchObject({ status: 503 })
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(1)
    expect(failures).toHaveLength(1)
    const [failure] = failures
    expect(failure).toEqual({ code: 'API_503', status: 503, method: 'GET', route: '/api/v1/ehr/patients/:id', correlationId: expect.any(String) })
    const sent = new Headers((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers).get('X-Correlation-ID')
    expect(failure?.correlationId).toBe(sent)
    expect(JSON.stringify(failures)).not.toContain(EMAIL)
    expect(JSON.stringify(failures)).not.toContain(HEALTH_ID)
  })

  it('reports a timeout, no answer and an answer that could not be read', async () => {
    const failures: ApiFailure[] = []
    const never = (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })
    await expect(client(never, failure => failures.push(failure), { timeoutMs: 5 }).post('/api/v1/ehr/records', {})).rejects.toMatchObject({ status: 408 })
    await expect(client(async () => { throw new TypeError('Failed to fetch') }, failure => failures.push(failure))
      .post('/api/v1/ehr/records', {})).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    await expect(client(async () => new Response('<html>', { status: 200 }), failure => failures.push(failure))
      .post('/api/v1/ehr/records', {})).rejects.toMatchObject({ status: 502, code: 'INVALID_RESPONSE' })
    expect(failures.map(failure => [failure.code, failure.status, failure.method, failure.route])).toEqual([
      ['API_TIMEOUT', 408, 'POST', '/api/v1/ehr/records'],
      ['API_NETWORK', 0, 'POST', '/api/v1/ehr/records'],
      ['API_502', 502, 'POST', '/api/v1/ehr/records'],
    ])
  })

  it('is never told of a refusal, a cancellation, a switched-off feature or a success', async () => {
    const onFailure = vi.fn()
    for (const [status, body] of [[400, {}], [403, {}], [404, {}], [409, {}], [503, { code: 'FEATURE_NOT_AVAILABLE' }], [200, { ok: true }]] as const) {
      await client(async () => respond(status, body), onFailure).post('/api/v1/ehr/records', {}).catch(() => undefined)
    }
    const controller = new AbortController()
    await client(async () => { controller.abort(); throw new DOMException('Aborted', 'AbortError') }, onFailure)
      .get('/api/v1/ehr/records', { signal: controller.signal }).catch(() => undefined)
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('is never told of a failure the request takes as its answer, and still of every other failure', async () => {
    const onFailure = vi.fn()
    const switchedOff = (error: HidApiError) => error.status === 503
    const api = client(async () => respond(503, { code: 'UPSTREAM_UNAVAILABLE' }), onFailure)
    await expect(api.get('/api/v1/ehr/appointment-clinics', { retry: NO_RETRY, failureIsAnswer: switchedOff }))
      .rejects.toMatchObject({ status: 503, code: 'UPSTREAM_UNAVAILABLE' })
    expect(onFailure).not.toHaveBeenCalled()
    await client(async () => respond(500), onFailure).get('/api/v1/ehr/appointment-clinics', { failureIsAnswer: switchedOff })
      .catch(() => undefined)
    await api.get('/api/v1/ehr/appointment-clinics').catch(() => undefined)
    expect(onFailure.mock.calls.map(([failure]) => (failure as ApiFailure).code)).toEqual(['API_500', 'API_503'])
    // A judge that throws leaves the failure reported, and the request failing as it was.
    const broken = client(async () => respond(500), onFailure)
    await expect(broken.post('/api/v1/ehr/records', {}, { failureIsAnswer: () => { throw new Error('judge broke') } }))
      .rejects.toMatchObject({ status: 500 })
    expect(onFailure).toHaveBeenCalledTimes(3)
  })

  it('leaves the failure as it was when the hook throws', async () => {
    const api = client(async () => respond(500), () => { throw new Error('hook broke') })
    await expect(api.post('/api/v1/ehr/records', {})).rejects.toMatchObject({ status: 500 })
  })

  it('tells the listener set for every client when a client has no hook of its own', async () => {
    const heard = vi.fn()
    const api = client(async () => respond(500))
    setApiFailureListener(heard)
    await api.post('/api/v1/ehr/records', {}).catch(() => undefined)
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ code: 'API_500', route: '/api/v1/ehr/records' }))
    const own = vi.fn()
    await client(async () => respond(500), own).post('/api/v1/ehr/records', {}).catch(() => undefined)
    expect(own).toHaveBeenCalledTimes(1)
    expect(heard).toHaveBeenCalledTimes(1)
    setApiFailureListener(null)
    await api.post('/api/v1/ehr/records', {}).catch(() => undefined)
    expect(heard).toHaveBeenCalledTimes(1)
  })
})

describe('the API route words', () => {
  it('are words only', () => {
    for (const word of API_ROUTE_WORDS) expect(word).toMatch(/^[a-z][a-z0-9_-]{0,39}$/)
  })
})

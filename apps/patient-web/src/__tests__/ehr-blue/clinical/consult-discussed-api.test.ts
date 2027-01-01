import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test' }) }))
// The client binds fetch when it is first made, so each test loads the modules afresh.
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

/**
 * "Discussed with the patient"'s three lab-api routes (hid-system #466) on the staff portal's registered HTTP client:
 * the paths, headers and bodies lab-api reads, and a 404 or 403 on the list read as "not offered". Fictional ids.
 */
const FACILITY = 'f0000000-0000-4000-8000-000000000001'
const PATIENT = 'a0000000-0000-4000-8000-000000000001'
const RESULT = 'b0000000-0000-4000-8000-000000000002'
const KEY = 'd0000000-0000-4000-8000-000000000003'
const CURSOR = 'e0000000-0000-4000-8000-000000000004'

function stubFetch(status: number, body: unknown) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': status < 400 ? 'application/json' : 'application/problem+json' } }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

/** A fetch that answers each call with the next of `answers`, the last one for every call after it. */
function stubFetches(...answers: readonly (readonly [number, unknown])[]) {
  let call = 0
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const [status, body] = answers[Math.min(call, answers.length - 1)]!
    call += 1
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': status < 400 ? 'application/json' : 'application/problem+json' } })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const item = (resultId: string) => ({ resultId, resultVersion: 1, test: { codeSystem: null, code: null, name: 'Sample' },
  releasedAt: '2026-11-03T10:00:00.000Z', gate: { sensitive: true, critical: false }, finishedVisit: true, discussion: null, visibleToPatient: false })
const queries = (fetch: ReturnType<typeof stubFetches>) => fetch.mock.calls.map(([url]) => Object.fromEntries(new URL(String(url)).searchParams))

async function discussedApi() {
  const { setStaffSessionReady } = await import('../../../staff/session')
  setStaffSessionReady(true)
  return (await import('../../../ehr-blue/clinical/consult/orders/discussedApi')).discussedApi
}

const problem = (status: number, code: string) => ({ type: 'about:blank', title: code, status, code, detail: code })

function sent(fetch: ReturnType<typeof stubFetch>) {
  const [url, init] = fetch.mock.calls[0]!
  const headers = new Headers(init?.headers)
  return { method: init?.method, path: new URL(String(url)).pathname, headers, body: init?.body ? JSON.parse(String(init.body)) as unknown : undefined }
}

describe('the result-discussion routes', () => {
  it('reads the patient’s held results under direct care at the facility', async () => {
    const fetch = stubFetch(200, { results: [{ resultId: RESULT, resultVersion: 2, test: { codeSystem: null, code: null, name: 'Sample' },
      releasedAt: '2026-11-03T10:00:00.000Z', gate: { sensitive: true, critical: false, earlierVersion: false }, finishedVisit: true, discussion: null,
      fromMergedRecord: true, visibleToPatient: false }], nextCursor: null })
    const answer = await (await discussedApi()).list(FACILITY, PATIENT)
    expect(answer?.results.get(RESULT)).toMatchObject({ resultVersion: 2, discussion: null, fromMergedRecord: true, visibleToPatient: false })
    const request = sent(fetch)
    expect(request.method).toBe('GET')
    expect(request.path).toBe(`/api/v1/lab/patients/${PATIENT}/result-discussions`)
    expect(request.headers.get('X-Facility-ID')).toBe(FACILITY)
    expect(request.headers.get('X-Purpose-Of-Use')).toBe('direct-care')
    expect(queries(fetch)).toEqual([{ limit: '100' }])
  })

  it('follows nextCursor to the end of the list, past a page that holds none of the held results', async () => {
    const next = 'e0000000-0000-4000-8000-000000000005'
    const fetch = stubFetches([200, { results: [item('result-1')], nextCursor: CURSOR }], [200, { results: [], nextCursor: next }],
      [200, { results: [item('result-2')], nextCursor: null }])
    const answer = await (await discussedApi()).list(FACILITY, PATIENT)
    expect([...answer!.results.keys()]).toEqual(['result-1', 'result-2'])
    expect(answer!.nextCursor).toBeNull()
    expect(queries(fetch)).toEqual([{ limit: '100' }, { limit: '100', cursor: CURSOR }, { limit: '100', cursor: next }])
  })

  it('stops after 40 pages when the list never ends', async () => {
    const fetch = stubFetches([200, { results: [item('result-1')], nextCursor: CURSOR }])
    const answer = await (await discussedApi()).list(FACILITY, PATIENT)
    expect(fetch).toHaveBeenCalledTimes(40)
    expect(answer!.nextCursor).toBe(CURSOR)
  })

  it('answers no list when a later page is refused, so nothing is offered from half a list', async () => {
    stubFetches([200, { results: [item('result-1')], nextCursor: CURSOR }], [403, problem(403, 'PATIENT_ACCESS_DENIED')])
    await expect((await discussedApi()).list(FACILITY, PATIENT)).resolves.toBeNull()
  })

  it.each([
    ['a page that is not that shape', [[200, { items: [] }]]],
    ['a later page that is not that shape', [[200, { results: [item('result-1')], nextCursor: CURSOR }], [200, { items: [] }]]],
    ['a 503', [[503, problem(503, 'LAB_SERVICE_UNAVAILABLE')]]],
  ] as Array<[string, Array<[number, unknown]>]>)('throws for a served list that can’t be read (%s), for the screen to say so', async (_, answers) => {
    stubFetches(...answers)
    await expect((await discussedApi()).list(FACILITY, PATIENT)).rejects.toThrow()
  })

  it.each([
    ['the gateway’s 404 (not served)', 404, 'API_ROUTE_NOT_FOUND'],
    ['a plain 404', 404, 'NOT_FOUND'],
    ['a 404 with a code of its own', 404, 'RESULT_NOT_FOUND'],
    ['a 501', 501, 'NOT_IMPLEMENTED'],
    ['403 PERMISSION_DENIED', 403, 'PERMISSION_DENIED'],
    ['403 PATIENT_ACCESS_DENIED', 403, 'PATIENT_ACCESS_DENIED'],
  ])('answers no list for %s, so nothing is offered', async (_, status, code) => {
    stubFetch(status, problem(status, code))
    await expect((await discussedApi()).list(FACILITY, PATIENT)).resolves.toBeNull()
  })

  it('marks the version shown, with the Idempotency-Key given', async () => {
    const fetch = stubFetch(201, { resultId: RESULT, resultVersion: 2, state: 'discussed', eventNo: 4, discussedAt: '2026-11-04T09:30:00.000Z',
      fromMergedRecord: true, visibleToPatient: false, replayed: false })
    const answer = await (await discussedApi()).mark(FACILITY, PATIENT, RESULT, 2, KEY)
    expect(answer).toEqual({ resultId: RESULT, resultVersion: 2, state: 'discussed', eventNo: 4, at: '2026-11-04T09:30:00.000Z',
      fromMergedRecord: true, visibleToPatient: false })
    const request = sent(fetch)
    expect(request.method).toBe('POST')
    expect(request.path).toBe(`/api/v1/lab/patients/${PATIENT}/results/${RESULT}/discussion`)
    expect(request.body).toEqual({ resultVersion: 2 })
    expect(request.headers.get('Idempotency-Key')).toBe(KEY)
    expect(request.headers.get('X-Facility-ID')).toBe(FACILITY)
    expect(request.headers.get('X-Purpose-Of-Use')).toBe('direct-care')
  })

  it('withdraws with the version, the reason code and the reason, with the Idempotency-Key given', async () => {
    const fetch = stubFetch(200, { resultId: RESULT, resultVersion: 2, state: 'withdrawn', eventNo: 5, withdrawnAt: '2026-11-04T11:00:00.000Z',
      visibleToPatient: false, replayed: false })
    const answer = await (await discussedApi()).withdraw(FACILITY, PATIENT, RESULT, 2, 'not_yet_discussed', 'Patient left before we spoke', KEY)
    expect(answer).toMatchObject({ state: 'withdrawn', at: '2026-11-04T11:00:00.000Z', visibleToPatient: false })
    const request = sent(fetch)
    expect(request.method).toBe('POST')
    expect(request.path).toBe(`/api/v1/lab/patients/${PATIENT}/results/${RESULT}/discussion/withdrawal`)
    expect(request.body).toEqual({ resultVersion: 2, reasonCode: 'not_yet_discussed', reason: 'Patient left before we spoke' })
    expect(request.headers.get('Idempotency-Key')).toBe(KEY)
  })

  it('throws a refused mark with its status and code, for the screen to say in words', async () => {
    stubFetch(409, problem(409, 'RESULT_VERSION_CHANGED'))
    await expect((await discussedApi()).mark(FACILITY, PATIENT, RESULT, 1, KEY)).rejects.toMatchObject({ status: 409, code: 'RESULT_VERSION_CHANGED' })
  })
})

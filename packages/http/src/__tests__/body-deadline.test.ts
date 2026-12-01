import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApiClient } from '../client'
import type { ApiClientOptions, DownloadResult } from '../client'
import { HidApiError } from '../errors'
import { plainErrorText } from '../plain'
import { PLAIN } from '../plainWords'

/**
 * The per-attempt deadline and the caller's abort cover the body read, not only the wait for headers (hid-system #350
 * follow-up): a body that stalls after its headers ends at the deadline as the same retryable 408 as a fetch that
 * timed out.
 */

const BASE_URL = 'https://gateway.staging.example/api'
const TIMEOUT_MS = 1_000
const NO_RETRY = { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 }

interface BodyControl {
  /** Errors the body stream, as a browser does when the connection drops mid-body. */
  fail(error: unknown): void
  /** Sends the rest of the body and closes it. */
  finish(text: string): void
}

interface StalledBody {
  /** Errors the body when the request's signal aborts, as Chromium does ("TypeError: Failed to fetch"). */
  readonly failOnAbort?: boolean
  readonly status?: number
  readonly contentType?: string
}

/**
 * A fetch whose response has its headers but a body that sends `{"da` and then stalls until the test says otherwise.
 * Each call answers with the next queued shape; a string is a whole JSON body sent at once.
 */
function stalledFetch(queue: (StalledBody | string)[]) {
  const bodies: BodyControl[] = []
  const signals: AbortSignal[] = []
  let index = 0
  const impl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const next = queue[Math.min(index, queue.length - 1)]!
    index += 1
    if (init?.signal) signals.push(init.signal)
    if (typeof next === 'string') {
      return new Response(next, { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller
        controller.enqueue(new TextEncoder().encode('{"da'))
      },
    })
    let closed = false
    const control: BodyControl = {
      fail(error) { if (!closed) { closed = true; stream.error(error) } },
      finish(text) {
        if (closed) return
        closed = true
        stream.enqueue(new TextEncoder().encode(text))
        stream.close()
      },
    }
    if (next.failOnAbort) {
      init?.signal?.addEventListener('abort', () => control.fail(new TypeError('Failed to fetch')), { once: true })
    }
    bodies.push(control)
    return new Response(body, {
      status: next.status ?? 200,
      headers: { 'Content-Type': next.contentType ?? 'application/json' },
    })
  })
  return { impl: impl as unknown as typeof fetch, bodies, signals, calls: impl }
}

function makeClient(fetchImpl: typeof fetch, overrides: Partial<ApiClientOptions> = {}) {
  return createApiClient({
    baseUrl: BASE_URL,
    clientId: 'test-web',
    fetchImpl,
    timeoutMs: TIMEOUT_MS,
    sleep: async () => {},
    random: () => 1,
    ...overrides,
  })
}

/** Records how a promise ends without awaiting it, so a request that never ends fails the test instead of hanging it. */
function watch<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false }
  promise.then(
    value => { state.settled = true; state.value = value },
    (error: unknown) => { state.settled = true; state.error = error },
  )
  return state
}

/** Lets the fetch stub answer and the body read start. */
async function headersArrive() {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the deadline covers the body read', () => {
  it('ends a body that stalls after its headers at the deadline, as a retryable 408 REQUEST_TIMEOUT', async () => {
    const fetchStub = stalledFetch([{}])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get('/patients-records', { auth: 'none', retry: NO_RETRY }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1)
    expect(outcome.settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeInstanceOf(HidApiError)
    expect(outcome.error).toMatchObject({ status: 408, code: 'REQUEST_TIMEOUT', retryable: true })
    // The same words as a fetch that timed out.
    expect((outcome.error as HidApiError).message).toBe(PLAIN.timeout)
    expect(plainErrorText(outcome.error, 'fallback')).toBe(PLAIN.timeout)
    expect(fetchStub.signals[0]?.aborted).toBe(true)
  })

  it('reports a body that fails with "Failed to fetch" once the deadline aborts it as the 408, not a network error', async () => {
    const fetchStub = stalledFetch([{ failOnAbort: true }])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get('/patients-records', { auth: 'none', retry: NO_RETRY }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)
    expect(outcome.settled).toBe(true)
    expect(outcome.error).toMatchObject({ status: 408, code: 'REQUEST_TIMEOUT', retryable: true })
    expect((outcome.error as HidApiError).cause).toBeDefined()
  })

  it('reports a body that fails with "Failed to fetch" after the deadline as the 408', async () => {
    const fetchStub = stalledFetch([{}])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get('/patients-records', { auth: 'none', retry: NO_RETRY }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 50)
    fetchStub.bodies[0]!.fail(new TypeError('Failed to fetch'))
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toMatchObject({ status: 408, code: 'REQUEST_TIMEOUT', retryable: true })
  })

  it('keeps a body that fails with "Failed to fetch" before the deadline a retryable network error', async () => {
    const fetchStub = stalledFetch([{}])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get('/patients-records', { auth: 'none', retry: NO_RETRY }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS / 2)
    fetchStub.bodies[0]!.fail(new TypeError('Failed to fetch'))
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeInstanceOf(HidApiError)
    expect(outcome.error).toMatchObject({ status: 0, code: 'NETWORK_ERROR', retryable: true })
    expect(plainErrorText(outcome.error, 'fallback')).toBe(PLAIN.network)
    // Nothing is left armed: the deadline passing later changes nothing.
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports the caller\'s abort during the body read as REQUEST_CANCELLED', async () => {
    const fetchStub = stalledFetch([{ failOnAbort: true }])
    const client = makeClient(fetchStub.impl)
    const caller = new AbortController()
    const outcome = watch(client.post('/records-create', {}, { auth: 'none', signal: caller.signal }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS / 2)
    caller.abort()
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toMatchObject({ status: 0, code: 'REQUEST_CANCELLED', retryable: false })
    expect(fetchStub.signals[0]?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports the caller\'s abort as REQUEST_CANCELLED even when the body is not tied to the signal', async () => {
    const fetchStub = stalledFetch([{}])
    const client = makeClient(fetchStub.impl)
    const caller = new AbortController()
    const outcome = watch(client.post('/records-create', {}, { auth: 'none', signal: caller.signal }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS / 2)
    caller.abort()
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toMatchObject({ status: 0, code: 'REQUEST_CANCELLED', retryable: false })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops the body read of a shared read once every caller has left it', async () => {
    const fetchStub = stalledFetch([{}])
    const client = makeClient(fetchStub.impl)
    const callers = [new AbortController(), new AbortController()]
    const outcomes = callers.map(caller => watch(client.get('/patients-records', { auth: 'none', signal: caller.signal })))

    await headersArrive()
    callers[0]!.abort()
    await vi.advanceTimersByTimeAsync(0)
    // One caller still waits: the shared read and its deadline go on.
    expect(fetchStub.signals[0]?.aborted).toBe(false)
    expect(vi.getTimerCount()).toBe(1)

    callers[1]!.abort()
    await vi.advanceTimersByTimeAsync(0)

    for (const outcome of outcomes) {
      expect(outcome.error).toMatchObject({ status: 0, code: 'REQUEST_CANCELLED', retryable: false })
    }
    expect(fetchStub.signals[0]?.aborted).toBe(true)
    expect(fetchStub.calls).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a download whose blob fails before the deadline a retryable network error', async () => {
    const fetchStub = stalledFetch([{ contentType: 'text/csv' }])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get('/exports/users', { auth: 'none', responseType: 'download', retry: NO_RETRY }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS / 2)
    fetchStub.bodies[0]!.fail(new TypeError('Failed to fetch'))
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toMatchObject({ status: 0, code: 'NETWORK_ERROR', retryable: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends a download whose blob stalls at the deadline as the 408', async () => {
    const fetchStub = stalledFetch([{ contentType: 'text/csv' }])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get('/exports/users', { auth: 'none', responseType: 'download', retry: NO_RETRY }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toMatchObject({ status: 408, code: 'REQUEST_TIMEOUT', retryable: true })
  })

  it('ends an error answer\'s stalled problem body at the deadline with its own status, which decides', async () => {
    const fetchStub = stalledFetch([{ status: 500 }])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.post('/records-create', {}, { auth: 'none' }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1)
    expect(outcome.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeInstanceOf(HidApiError)
    expect(outcome.error).toMatchObject({ status: 500, retryable: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a 4xx whose problem body fails before the deadline the 4xx, not a retryable network error', async () => {
    const fetchStub = stalledFetch([{ status: 403 }])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get('/patients-records', { auth: 'none' }))

    await headersArrive()
    fetchStub.bodies[0]!.fail(new TypeError('Failed to fetch'))
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toMatchObject({ status: 403, retryable: false })
    expect(fetchStub.calls).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still refreshes the session for a 401 whose problem body stalled until the deadline', async () => {
    const fetchStub = stalledFetch([{ status: 401, failOnAbort: true }, '{"ok":true}'])
    const refreshSession = vi.fn(async () => {})
    const onUnauthorized = vi.fn()
    const client = makeClient(fetchStub.impl, { sessionMode: 'cookie', refreshSession, onUnauthorized })
    const outcome = watch(client.post('/records-create', {}))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeUndefined()
    expect(outcome.value).toEqual({ ok: true })
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(onUnauthorized).not.toHaveBeenCalled()
    expect(fetchStub.calls).toHaveBeenCalledTimes(2)
  })

  it('keeps the caller\'s abort during an error answer\'s body read REQUEST_CANCELLED', async () => {
    const fetchStub = stalledFetch([{ status: 500 }])
    const client = makeClient(fetchStub.impl)
    const caller = new AbortController()
    const outcome = watch(client.post('/records-create', {}, { auth: 'none', signal: caller.signal }))

    await headersArrive()
    caller.abort()
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.error).toMatchObject({ status: 0, code: 'REQUEST_CANCELLED', retryable: false })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries a read whose body stalled, exactly as it retries a fetch that timed out', async () => {
    const fetchStub = stalledFetch([{ failOnAbort: true }, '{"data":{"ok":true}}'])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get('/patients-records', { auth: 'none' }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeUndefined()
    expect(outcome.value).toEqual({ ok: true })
    expect(fetchStub.calls).toHaveBeenCalledTimes(2)
  })

  it('never retries a write whose body stalled', async () => {
    const fetchStub = stalledFetch([{ failOnAbort: true }, '{"data":{"ok":true}}'])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.post('/records-create', {}, { auth: 'none' }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)

    expect(outcome.error).toMatchObject({ status: 408, code: 'REQUEST_TIMEOUT' })
    expect(fetchStub.calls).toHaveBeenCalledTimes(1)
  })

  it('ends every caller of a shared read whose body stalled with the 408', async () => {
    const fetchStub = stalledFetch([{}])
    const client = makeClient(fetchStub.impl)
    const first = watch(client.get('/patients-records', { auth: 'none', retry: NO_RETRY }))
    const second = watch(client.get('/patients-records', { auth: 'none', retry: NO_RETRY }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)

    expect(fetchStub.calls).toHaveBeenCalledTimes(1)
    expect(first.error).toMatchObject({ status: 408, code: 'REQUEST_TIMEOUT' })
    expect(second.error).toMatchObject({ status: 408, code: 'REQUEST_TIMEOUT' })
  })
})

describe('a body that arrives in time', () => {
  it('is read whole and clears the deadline and the caller\'s listener after it', async () => {
    const fetchStub = stalledFetch([{}])
    const client = makeClient(fetchStub.impl)
    const caller = new AbortController()
    const add = vi.spyOn(caller.signal, 'addEventListener')
    const remove = vi.spyOn(caller.signal, 'removeEventListener')
    const outcome = watch(client.post<{ ok: boolean }>('/records-create', {}, { auth: 'none', signal: caller.signal }))

    await headersArrive()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS / 2)
    // The deadline is still armed while the body is on its way.
    expect(outcome.settled).toBe(false)
    expect(vi.getTimerCount()).toBe(1)

    fetchStub.bodies[0]!.finish('ta":{"ok":true}}')
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.error).toBeUndefined()
    expect(outcome.value).toEqual({ ok: true })
    expect(vi.getTimerCount()).toBe(0)
    expect(add).toHaveBeenCalledWith('abort', expect.any(Function), { once: true })
    for (const [type, listener] of add.mock.calls) expect(remove).toHaveBeenCalledWith(type, listener)
    expect(fetchStub.signals[0]?.aborted).toBe(false)

    // Nothing fires later.
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 2)
    expect(fetchStub.signals[0]?.aborted).toBe(false)
  })

  it('downloads a whole blob and clears the deadline after it', async () => {
    const fetchStub = stalledFetch([{ contentType: 'text/csv' }])
    const client = makeClient(fetchStub.impl)
    const outcome = watch(client.get<DownloadResult>('/exports/users', { auth: 'none', responseType: 'download' }))

    await headersArrive()
    fetchStub.bodies[0]!.finish('ta')
    await vi.advanceTimersByTimeAsync(0)

    expect(outcome.error).toBeUndefined()
    await expect(outcome.value?.blob.text()).resolves.toBe('{"data')
    expect(outcome.value?.headers.get('Content-Type')).toBe('text/csv')
    expect(vi.getTimerCount()).toBe(0)
  })
})

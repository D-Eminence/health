import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApiClient, setUnreachableListener } from '../index'

/** The one browser signal kept for API failures (monitoring plan, 3 Dec 2026): an API that cannot be reached at all. */

afterEach(() => setUnreachableListener(null))

function client(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  return createApiClient({ baseUrl: 'https://api.example.test', clientId: 'patient-web', sessionMode: 'cookie',
    sleep: async () => {}, timeoutMs: 5, fetchImpl: fetchImpl as unknown as typeof fetch })
}

describe('unreachable API listener', () => {
  it('is told once per request that finally got no answer, after its retries, with nothing about the request', async () => {
    const heard = vi.fn()
    setUnreachableListener(heard)
    const fetchImpl = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    await expect(client(fetchImpl).get('/api/v1/identity/me')).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' })
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(1)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard.mock.calls[0]).toEqual([])
  })

  it('is never told of an answer, a timeout or a cancelled request', async () => {
    const heard = vi.fn()
    setUnreachableListener(heard)
    await expect(client(async () => new Response('{}', { status: 503 })).post('/api/v1/x', {})).rejects.toMatchObject({ status: 503 })
    await expect(client(async () => new Response('{}', { status: 403 })).post('/api/v1/x', {})).rejects.toMatchObject({ status: 403 })
    const hang = (_: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })
    await expect(client(hang).post('/api/v1/x', {})).rejects.toMatchObject({ status: 408 })
    const stop = new AbortController()
    const cancelled = client(hang).get('/api/v1/x', { signal: stop.signal })
    stop.abort()
    await expect(cancelled).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(heard).not.toHaveBeenCalled()
  })

  it('never changes how the request fails when the listener throws, and is quiet once removed', async () => {
    setUnreachableListener(() => { throw new Error('listener failed') })
    const unreachable = async () => { throw new TypeError('Failed to fetch') }
    await expect(client(unreachable).post('/api/v1/x', {})).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' })
    const heard = vi.fn()
    setUnreachableListener(heard)
    setUnreachableListener(null)
    await expect(client(unreachable).post('/api/v1/x', {})).rejects.toMatchObject({ status: 0 })
    expect(heard).not.toHaveBeenCalled()
  })
})

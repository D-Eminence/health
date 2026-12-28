import { describe, expect, it, vi } from 'vitest'
import { readSignedObject } from '../upload'

const LINK = 'https://storage.example.org/signed?token=fictional'
const parts = (...sizes: number[]) => new Response(new ReadableStream<Uint8Array>({
  start(controller) { sizes.forEach((size, at) => controller.enqueue(new Uint8Array(size).fill(at + 1))); controller.close() },
}))
const reading = (response: Response | Promise<Response>) => vi.fn(async () => response) as unknown as typeof fetch

describe('a stored object read from its signed link', () => {
  it('gives its first bytes once, as soon as there are enough, then all of them, with no cookies, storing or referrer', async () => {
    const fetchImpl = reading(parts(3, 4, 5))
    const heads: Uint8Array[] = []
    const bytes = await readSignedObject({ url: LINK, headBytes: 6, onHead: head => heads.push(head), fetchImpl })
    expect([...bytes]).toEqual([1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3])
    expect(heads.map(head => head.length)).toEqual([7])
    expect(fetchImpl).toHaveBeenCalledWith(LINK, expect.objectContaining({ method: 'GET', credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer' }))
  })

  it('asks its caller again with more bytes while it answers false, and holds the object once whatever its length says', async () => {
    const heads: number[] = []
    const read = async (response: Response) => [...await readSignedObject({ url: LINK, headBytes: 2, fetchImpl: reading(response),
      onHead: head => { heads.push(head.length); return head.length >= 9 } })]
    const whole = [1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 4]
    expect(await read(parts(3, 4, 5, 1))).toEqual(whole)
    expect(heads).toEqual([3, 7, 12])
    for (const length of ['13', '2', '999999999999', 'nonsense']) {
      const response = parts(3, 4, 5, 1)
      response.headers.set('content-length', length)
      expect(await read(response)).toEqual(whole)
    }
    // All of it came and it was never enough.
    await expect(readSignedObject({ url: LINK, headBytes: 2, fetchImpl: reading(parts(3, 4)), onHead: () => false })).rejects.toMatchObject({ code: 'STORAGE_READ_FAILED' })
  })

  it('refuses a link that is not one, a refusal, an object too short, one the browser may not read, and one its caller refuses', async () => {
    const read = (fetchImpl: typeof fetch, url = LINK, onHead: (head: Uint8Array) => void = () => {}) => readSignedObject({ url, headBytes: 6, onHead, fetchImpl })
    const never = reading(parts(9))
    await expect(read(never, 'javascript:alert(1)')).rejects.toMatchObject({ code: 'INVALID_STORAGE_URL' })
    expect(never).not.toHaveBeenCalled()
    await expect(read(reading(new Response('no', { status: 403 })))).rejects.toMatchObject({ status: 403, code: 'STORAGE_READ_FAILED' })
    await expect(read(reading(parts(2)))).rejects.toMatchObject({ code: 'STORAGE_READ_FAILED' })
    await expect(read(reading(Promise.reject(new TypeError('Failed to fetch'))))).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    await expect(read(reading(parts(9)), LINK, () => { throw new Error('not this') })).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  })
})

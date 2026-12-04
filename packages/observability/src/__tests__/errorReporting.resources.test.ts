// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { startErrorReporting } from '../errorReporting'

/**
 * A script or stylesheet that fails to load fires `error` on its element, which does not bubble: the reporter hears it
 * on the window in the capture phase, and sends the element's kind and its origin only. An image that fails to load (a
 * poor connection, mostly) is not reported.
 */

const KEY = '0123456789abcdef0123456789abcdef'
const DSN = `https://${KEY}@o12345.ingest.de.sentry.io/4504123456789`
const EMAIL = 'ada@example.com'

function sentTags(fetch: ReturnType<typeof transport>, call = 0): Record<string, string> {
  const init = fetch.mock.calls[call]?.[1]
  return (JSON.parse(String(init?.body).split('\n')[2] ?? '{}') as { tags: Record<string, string> }).tags
}

function transport() {
  return vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response(null, { status: 200 })))
}

describe('resource load failures', () => {
  it('reports a script or stylesheet that failed to load by its kind and origin, and never an image', () => {
    const fetch = transport()
    const reporter = startErrorReporting({ dsn: DSN, build: 'abc123def456', environment: 'production', currentPath: () => '/records', fetch })
    const script = document.createElement('script')
    script.src = `https://app.example/assets/index-abc.js?email=${EMAIL}`
    const style = document.createElement('link')
    style.rel = 'stylesheet'
    style.href = `https://cdn.example/assets/index-abc.css?email=${EMAIL}`
    const blob = document.createElement('script')
    blob.src = 'blob:https://app.example/123e4567-e89b-12d3-a456-426614174000'
    const image = document.createElement('img')
    image.src = `https://files.example/photos/${EMAIL}.jpg`
    const div = document.createElement('div')
    document.body.append(script, style, blob, image, div)
    for (const element of [script, style, blob, image, div]) element.dispatchEvent(new Event('error'))
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(sentTags(fetch, 0)).toMatchObject({ code: 'SCRIPT_LOAD_FAILED', resource: 'script', origin: 'https://app.example' })
    expect(sentTags(fetch, 1)).toMatchObject({ code: 'RESOURCE_LOAD_FAILED', resource: 'link', origin: 'https://cdn.example' })
    expect(sentTags(fetch, 2)).toMatchObject({ code: 'SCRIPT_LOAD_FAILED', resource: 'script', origin: 'blob' })
    for (const call of [0, 1, 2]) {
      const body = String(fetch.mock.calls[call]?.[1].body)
      expect(body).not.toContain(EMAIL)
      expect(body).not.toContain('/assets/')
      expect(body).not.toContain('/photos/')
      expect(body).not.toContain('files.example')
    }
    // A thrown error on the window is still the error listener's, reported once.
    window.dispatchEvent(Object.assign(new Event('error'), { error: new TypeError('x'), message: 'x' }))
    expect(fetch).toHaveBeenCalledTimes(4)
    reporter?.stop()
    document.body.replaceChildren()
  })
})

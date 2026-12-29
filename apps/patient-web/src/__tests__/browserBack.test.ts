import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdBack, holdPage, leaveFor, listenForBack } from '../browserBack'

/** The browser's Back, heard before the router (src/browserBack.ts), so a page with something unfinished can ask first. */
describe('the browser’s Back', () => {
  const router = vi.fn()
  afterEach(() => { window.removeEventListener('popstate', router); router.mockReset() })

  it('is heard before the router by the page that holds it, until that page lets go', () => {
    listenForBack(window)
    window.addEventListener('popstate', router)
    const held = vi.fn((event: PopStateEvent) => event.stopImmediatePropagation())
    const letGo = holdBack(held)
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(held).toHaveBeenCalledTimes(1)
    expect(router).not.toHaveBeenCalled()
    letGo()
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(held).toHaveBeenCalledTimes(1)
    expect(router).toHaveBeenCalledTimes(1)
  })

  it('a page that lets go late does not end the hold of the page after it', () => {
    listenForBack(window)
    const next = vi.fn()
    const letGo = holdBack(vi.fn())
    const letNextGo = holdBack(next)
    letGo()
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(next).toHaveBeenCalled()
    letNextGo()
  })

  it('main.tsx listens for it before the router starts', () => {
    const main = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../main.tsx'), 'utf8')
    expect(main.indexOf('listenForBack(window)')).toBeGreaterThan(0)
    expect(main.indexOf('listenForBack(window)')).toBeLessThan(main.indexOf('createRoot(container'))
  })
})

describe('a button that opens another page', () => {
  it('goes at once where no page asks, and is the page’s to answer while one does', () => {
    const go = vi.fn()
    leaveFor(go)
    expect(go).toHaveBeenCalledTimes(1)
    const ask = vi.fn()
    const letGo = holdPage(ask)
    leaveFor(go)
    expect(ask).toHaveBeenCalledExactlyOnceWith(go)
    expect(go).toHaveBeenCalledTimes(1)
    letGo()
    leaveFor(go)
    expect(go).toHaveBeenCalledTimes(2)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('a page that lets go late does not end the asking of the page after it', () => {
    const next = vi.fn()
    const letGo = holdPage(vi.fn())
    const letNextGo = holdPage(next)
    letGo()
    leaveFor(vi.fn())
    expect(next).toHaveBeenCalledTimes(1)
    letNextGo()
  })
})

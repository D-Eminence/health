import { afterEach, describe, expect, it } from 'vitest'
import { CHOOSER_SCRIPT } from '@/components/layout/AudienceChooser'

/** The first-visit chooser shows when a visit starts at the home address from outside the site (owner, 2026-12-27). */
function run(path: string, referrer: string) {
  window.history.replaceState(null, '', path)
  Object.defineProperty(document, 'referrer', { value: referrer, configurable: true })
  // The same text the layout puts in <head>.
  new Function(CHOOSER_SCRIPT)()
  return document.documentElement.hasAttribute('data-chooser')
}

afterEach(() => { document.documentElement.removeAttribute('data-chooser'); window.history.replaceState(null, '', '/') })

describe('first-visit chooser', () => {
  it('shows on the home address when the visitor arrives from outside', () => {
    expect(run('/', '')).toBe(true)
    document.documentElement.removeAttribute('data-chooser')
    expect(run('/', 'https://www.google.com/')).toBe(true)
  })

  it('does not show when moving around the site, or on any other page', () => {
    expect(run('/', `${window.location.origin}/patients`)).toBe(false)
    expect(run('/patients', '')).toBe(false)
  })

  it('keeps nothing in browser storage', () => {
    expect(CHOOSER_SCRIPT).not.toMatch(/localStorage|sessionStorage|cookie/)
  })
})

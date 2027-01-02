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

  it('never shows on a product site or the patient app, whose front pages are these same pages', () => {
    const script = CHOOSER_SCRIPT
    const runOn = (hostname: string, referrer: string) => {
      document.documentElement.removeAttribute('data-chooser')
      // A stand-in for location on another host: the script reads only hostname and pathname.
      new Function('location', 'document', script)({ hostname, pathname: '/' }, { referrer, documentElement: document.documentElement })
      return document.documentElement.hasAttribute('data-chooser')
    }
    for (const host of ['ehr.healthidentitydirectory.com', 'lab.healthidentitydirectory.com', 'pharmacy.healthidentitydirectory.com',
      'outreach.healthidentitydirectory.com', 'app.healthidentitydirectory.com', 'ehr.staging.healthidentitydirectory.com'])
      expect(runOn(host, 'https://healthidentitydirectory.com/providers')).toBe(false)
    // The main website, on its own addresses, still shows it to a visitor from outside.
    expect(runOn('healthidentitydirectory.com', 'https://www.google.com/')).toBe(true)
    expect(runOn('www.staging.healthidentitydirectory.com', '')).toBe(true)
    // Coming back to the main home page from a product's site is moving around the site.
    expect(runOn('healthidentitydirectory.com', 'https://ehr.healthidentitydirectory.com/')).toBe(false)
  })

  it('keeps nothing in browser storage', () => {
    expect(CHOOSER_SCRIPT).not.toMatch(/localStorage|sessionStorage|cookie/)
  })
})

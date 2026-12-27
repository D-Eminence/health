import { createElement } from 'react'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MEASURED_PAGES } from '@/lib/web-analytics-pages'

/**
 * Cloudflare Web Analytics runs on the website only (owner's decision, 3 Dec 2026): its own host, a production build
 * and its own pages, once per page load. Never on the portal, the product sites or admin, where the same pages open as
 * a signed-out front page, and never at an address that is not one of the website's pages.
 */

const APEX = 'healthidentitydirectory.com'
const OTHER_HOSTS = ['app', 'ehr', 'lab', 'pharmacy', 'migrate', 'outreach', 'admin']
  .map(subdomain => `${subdomain}.${APEX}`)
const PAGES = new Set(MEASURED_PAGES)
const BEACON = 'script[data-cf-beacon]'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetModules()
  document.head.querySelectorAll(BEACON).forEach(script => script.remove())
})

function configure(environment: string) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_HID_ENVIRONMENT', environment)
  vi.stubEnv('NEXT_PUBLIC_HID_API_BASE_URL', `https://${APEX}`)
  vi.stubEnv('NEXT_PUBLIC_HID_APP_ORIGIN', `https://${APEX}`)
}

async function startAt(hostname: string, pathname: string, environment = 'production', referrer = '') {
  configure(environment)
  const { startWebAnalytics } = await import('@/lib/web-analytics')
  startWebAnalytics(PAGES, { hostname, pathname }, referrer)
  return document.querySelectorAll<HTMLScriptElement>(BEACON)
}

describe('Cloudflare Web Analytics on the public site', () => {
  it('adds the beacon Cloudflare added until now on the website, in production', async () => {
    const scripts = await startAt(APEX, '/')
    expect(scripts).toHaveLength(1)
    const script = scripts[0]!
    expect(script.parentElement).toBe(document.head)
    expect(script.type).toBe('module')
    expect(script.getAttribute('src')).toBe(
      'https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092')
    expect(script.getAttribute('integrity')).toBe(
      'sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/BikHawapSCaiD2XCmp+Bw==')
    expect(script.getAttribute('crossorigin')).toBe('anonymous')
    expect(JSON.parse(script.getAttribute('data-cf-beacon') ?? '')).toEqual(
      { token: 'c6f1249ec9a44f72aff3a79ec70374be' })
  })

  it('is the script Cloudflare injected (same address, integrity and token), configured as the manual snippet', async () => {
    configure('production')
    const { BEACON_CONFIG, BEACON_INTEGRITY, BEACON_SRC } = await import('@/lib/web-analytics')
    const here = dirname(fileURLToPath(import.meta.url))
    const insertions = JSON.parse(readFileSync(resolve(here, '../../../config/production-html-insertions.json'), 'utf8')) as
      { exact_insertions: string[] }
    const injected = insertions.exact_insertions[0]!
    expect(injected).toContain(`src="${BEACON_SRC}" integrity="${BEACON_INTEGRITY}"`)
    const injectedConfig = JSON.parse(/data-cf-beacon='([^']+)'/.exec(injected)![1]!) as { token: string, r?: number }
    expect(JSON.parse(BEACON_CONFIG)).toEqual({ token: injectedConfig.token })
    // "r":1 sent visits to the site's own /cdn-cgi/rum, which answers 404 once Cloudflare stops injecting the beacon.
    expect(BEACON_CONFIG).not.toContain('"r"')
  })

  it.each(['/pricing', '/pricing/', '/blog/why-every-access-is-recorded', '/products/api', '/provider/complete'])(
    'measures the website page %s', async pathname => {
      expect(await startAt(APEX, pathname)).toHaveLength(1)
    })

  it('measures www. too, should it ever serve pages', async () => {
    expect(await startAt(`www.${APEX}`, '/')).toHaveLength(1)
  })

  it.each(OTHER_HOSTS)('adds nothing on %s, where the same pages open as the signed-out front page', async hostname => {
    expect(await startAt(hostname, '/')).toHaveLength(0)
    expect(await startAt(hostname, '/products/ehr')).toHaveLength(0)
  })

  it.each([
    'www.staging.healthidentitydirectory.com', 'staging.healthidentitydirectory.com', 'ehr.staging.healthidentitydirectory.com',
    'localhost', '127.0.0.1', `${APEX}.example.com`, `evil${APEX}`, 'HEALTHIDENTITYDIRECTORY.COM.',
  ])('adds nothing on %s', async hostname => {
    expect(await startAt(hostname, '/')).toHaveLength(0)
  })

  it.each([
    // Any address the "page not found" page answers: private links typed or forwarded to the website by mistake.
    '/card/HID-4F7Q-2K9M', '/share/0f3c2a9be1d84c55', '/invite/7a1d0c', '/provider/invitation', '/access',
    '/records', '/sign-in', '/blog/not-a-post', '/products/identity', '/products/0f3c2a9be1d84c55', '/404',
    '/pricing/extra', '/PRICING', '/pricing.html',
  ])('adds nothing at %s, which is not one of the website pages', async pathname => {
    expect(await startAt(APEX, pathname)).toHaveLength(0)
  })

  it.each([
    '', `https://${APEX}/`, `https://${APEX}/pricing`, `https://${APEX}/blog/why-every-access-is-recorded`,
    `https://www.${APEX}/about`, `https://app.${APEX}/`, `https://ehr.${APEX}/`, 'https://www.google.com/search?q=health+id',
    'https://example.org/card/HID-4F7Q-2K9M',
  ])('measures a website page opened from %s', async referrer => {
    expect(await startAt(APEX, '/', 'production', referrer)).toHaveLength(1)
  })

  it.each([
    // The "page not found" page at a private link, then the front page opened from it as a new document (its link or
    // logo in a new tab, or a hard navigation): the referrer is that whole address, which the beacon would report.
    `https://${APEX}/card/HID-4F7Q-2K9M`, `https://${APEX}/share/0f3c2a9be1d84c55`, `https://${APEX}/invite/7a1d0c`,
    `https://${APEX}/products/0f3c2a9be1d84c55`, `https://www.${APEX}/card/HID-4F7Q-2K9M`,
    `https://${APEX.toUpperCase()}./card/HID-4F7Q-2K9M`,
    // Another site of ours, should it ever send more than its origin.
    `https://app.${APEX}/card/HID-4F7Q-2K9M`, `https://staging.${APEX}/share/0f3c2a9be1d84c55`,
    'not an address',
  ])('adds nothing on a website page opened from %s', async referrer => {
    expect(await startAt(APEX, '/', 'production', referrer)).toHaveLength(0)
    expect(await startAt(APEX, '/pricing', 'production', referrer)).toHaveLength(0)
  })

  it('reads the referrer from the document by default', async () => {
    configure('production')
    const { startWebAnalytics } = await import('@/lib/web-analytics')
    const referrer = vi.spyOn(document, 'referrer', 'get').mockReturnValue(`https://${APEX}/card/HID-4F7Q-2K9M`)
    startWebAnalytics(PAGES, { hostname: APEX, pathname: '/' })
    expect(document.querySelectorAll(BEACON)).toHaveLength(0)
    referrer.mockReturnValue(`https://${APEX}/pricing`)
    startWebAnalytics(PAGES, { hostname: APEX, pathname: '/' })
    expect(document.querySelectorAll(BEACON)).toHaveLength(1)
  })

  it.each(['staging', 'local'])('adds nothing in a %s build, even on the website host', async environment => {
    expect(await startAt(APEX, '/', environment)).toHaveLength(0)
  })

  it('adds nothing when the build has no valid environment', async () => {
    vi.resetModules()
    vi.stubEnv('NEXT_PUBLIC_HID_ENVIRONMENT', 'production')
    vi.stubEnv('NEXT_PUBLIC_HID_API_BASE_URL', '')
    vi.stubEnv('NEXT_PUBLIC_HID_APP_ORIGIN', '')
    const { startWebAnalytics } = await import('@/lib/web-analytics')
    startWebAnalytics(PAGES, { hostname: APEX, pathname: '/' }, '')
    expect(document.querySelectorAll(BEACON)).toHaveLength(0)
  })

  it('adds the beacon once per page load, however often it is asked', async () => {
    configure('production')
    const { startWebAnalytics } = await import('@/lib/web-analytics')
    startWebAnalytics(PAGES, { hostname: APEX, pathname: '/' }, '')
    startWebAnalytics(PAGES, { hostname: APEX, pathname: '/pricing' }, '')
    expect(document.querySelectorAll(BEACON)).toHaveLength(1)
  })

  it('adds none beside a beacon Cloudflare already put in the page', async () => {
    const existing = document.createElement('script')
    existing.setAttribute('data-cf-beacon', '{}')
    document.head.appendChild(existing)
    expect(await startAt(APEX, '/')).toHaveLength(1)
  })

  it('renders nothing, and in tests (jsdom serves localhost) adds nothing', async () => {
    configure('production')
    const { WebAnalytics } = await import('../app/WebAnalytics')
    const { container, unmount } = render(createElement(WebAnalytics, { pages: MEASURED_PAGES }))
    expect(container.innerHTML).toBe('')
    expect(document.querySelectorAll(BEACON)).toHaveLength(0)
    unmount()
  })

  it('is rendered once, by the root layout, with the list of the website pages', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const layout = readFileSync(resolve(here, '../app/layout.tsx'), 'utf8')
    expect(layout.match(/<WebAnalytics pages=\{MEASURED_PAGES\} \/>/g)).toHaveLength(1)
    expect(layout).toMatch(/import \{ WebAnalytics \} from '\.\/WebAnalytics'/)
  })
})

describe('the pages Web Analytics may measure', () => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '../app')

  function pageRoutes(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) return pageRoutes(path)
      if (entry.name !== 'page.tsx') return []
      const route = relative(app, folder).split(sep).filter(Boolean).join('/')
      return [`/${route}`]
    })
  }

  it('are exactly the pages app/ builds: every static page, and each built page of a dynamic one', async () => {
    const routes = pageRoutes(app)
    const dynamic = routes.filter(route => route.includes('['))
    // A new dynamic page must be looked at first: its address may carry a private code, and then it is not measured.
    expect(dynamic.sort()).toEqual(['/blog/[slug]', '/products/[slug]'])
    const { generateStaticParams: blogParams } = await import('../app/blog/[slug]/page')
    const { generateStaticParams: productParams } = await import('../app/products/[slug]/page')
    const built = [
      ...routes.filter(route => !route.includes('[')),
      ...blogParams().map(({ slug }) => `/blog/${slug}`),
      ...productParams().map(({ slug }) => `/products/${slug}`),
    ]
    expect([...MEASURED_PAGES].sort()).toEqual(built.sort())
    expect(new Set(MEASURED_PAGES).size).toBe(MEASURED_PAGES.length)
  })

  it('carry no code, token or id: every address is a fixed public one', () => {
    for (const page of MEASURED_PAGES) expect(page).toMatch(/^\/(?:[a-z]+(?:-[a-z]+)*(?:\/[a-z]+(?:-[a-z]+)*)*)?$/)
  })
})

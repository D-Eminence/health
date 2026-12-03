import { getEnvironment } from './env'

/**
 * Cloudflare Web Analytics on the website, and nowhere else (owner's decision, 3 Dec 2026). Cloudflare no longer adds
 * the beacon to pages by itself ("Enable with JS Snippet installation"), so it runs only where this module adds it:
 *
 * - on the website's own host, read from the browser at run time. The same pages also open as the signed-out front
 *   page of the patient portal (app.) and of each product site (ehr., lab., pharmacy., migrate., outreach.), through
 *   the edge's PUBLIC_SITE binding, and the beacon must never run there, or on admin.;
 * - in a production build (NEXT_PUBLIC_HID_ENVIRONMENT), never in staging, local development or tests;
 * - on one of the website's own pages, by exact address (lib/web-analytics-pages.ts). The beacon reports the page's
 *   address, so anything else stays unmeasured: above all the "page not found" page, which answers any address,
 *   including a mistyped or forwarded private link (a card, share or invitation code);
 * - when the page was not opened from another address of ours that is not one of those pages. The beacon also reports
 *   the referrer, and the browser sends a same-origin referrer in full (Referrer-Policy strict-origin-when-cross-origin,
 *   infra/cloudflare/src/frontend-worker.mjs): the front page opened in a new tab from the "page not found" page at
 *   /card/<code>, say, has that whole address as its referrer.
 *
 * The script is the one Cloudflare added until now (config/production-html-insertions.json): the same versioned
 * address, Subresource Integrity hash and site token. The token is public; it was in every page's HTML. Web Analytics
 * sets no cookie. app/WebAnalytics.tsx calls this once, from the root layout.
 *
 * The configuration is the manual snippet's (token only), not the injected one's: the injected `"r":1` sends each visit
 * to this site's own /cdn-cgi/rum, which Cloudflare answers only while it injects the beacon itself. With the token alone
 * the beacon reports to cloudflareinsights.com, as the dashboard's "Enable with JS Snippet installation" expects.
 */

export const BEACON_SRC =
  'https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092'
export const BEACON_INTEGRITY =
  'sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/BikHawapSCaiD2XCmp+Bw=='
export const BEACON_CONFIG = '{"token":"c6f1249ec9a44f72aff3a79ec70374be"}'

/**
 * The website's hosts. www. only redirects to the apex today (infra/cloudflare/src/www-redirect-worker.mjs), so no page
 * opens there; it is listed so that the website is still measured if it ever serves pages itself.
 */
export const ANALYTICS_HOSTS: ReadonlySet<string> = new Set([
  'healthidentitydirectory.com',
  'www.healthidentitydirectory.com',
])

/** The address as the page list writes it: without a trailing slash, except for the front page. */
function pageOf(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname
}

/**
 * Whether the referrer the beacon would report is safe to send. Any address on one of our hosts (the website, the
 * portal, the product sites, admin, staging) must be one of the website's pages: the other sites send only their
 * origin ("/") under their Referrer-Policy, and the website its full address, which outside its own pages can be a
 * private link. Another site's address is that site's own, and no referrer at all is fine. A referrer the browser
 * cannot read is refused.
 */
function referrerIsSafe(referrer: string, pages: ReadonlySet<string>): boolean {
  if (referrer === '') return true
  let from: URL
  try {
    from = new URL(referrer)
  } catch {
    return false
  }
  const hostname = from.hostname.toLowerCase().replace(/\.$/, '')
  const ours = hostname === 'healthidentitydirectory.com' || hostname.endsWith('.healthidentitydirectory.com')
  return !ours || pages.has(pageOf(from.pathname))
}

/**
 * Whether the beacon may run here: the website's host, a production build, one of the website's own pages, and a
 * referrer that is not another address of ours outside those pages.
 */
export function measuresThisPage(
  location: Pick<Location, 'hostname' | 'pathname'>,
  pages: ReadonlySet<string>,
  referrer: string,
): boolean {
  if (!ANALYTICS_HOSTS.has(location.hostname)) return false
  let environment
  try {
    environment = getEnvironment()
  } catch {
    return false
  }
  if (environment.name !== 'production') return false
  return pages.has(pageOf(location.pathname)) && referrerIsSafe(referrer, pages)
}

/**
 * Adds the beacon to this page when measuresThisPage allows it, at most once per page load. A page that already has a
 * beacon (one Cloudflare added to HTML an edge or browser still holds from before the switch) gets no second one.
 */
export function startWebAnalytics(
  pages: ReadonlySet<string>,
  location: Pick<Location, 'hostname' | 'pathname'> = window.location,
  referrer: string = document.referrer,
): void {
  if (!measuresThisPage(location, pages, referrer)) return
  if (document.querySelector('script[data-cf-beacon]')) return
  // Every attribute is set before the element joins the page, which is when the browser fetches it.
  const script = document.createElement('script')
  script.setAttribute('type', 'module')
  script.setAttribute('src', BEACON_SRC)
  script.setAttribute('integrity', BEACON_INTEGRITY)
  script.setAttribute('data-cf-beacon', BEACON_CONFIG)
  script.setAttribute('crossorigin', 'anonymous')
  document.head.appendChild(script)
}

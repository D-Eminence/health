import { setUnreachableListener } from '@hid/http'
import { startErrorReporting, type ErrorReporter } from '@hid/observability'
import { getEnvironment } from './env'
import { PUBLIC_ROUTE_WORDS } from './route-words'

/**
 * Error reporting for the public site (owner's approval, 2026-11-03). It starts only when the build carries
 * NEXT_PUBLIC_HID_SENTRY_DSN; without one there is no listener and no request. A report holds the error's type, its
 * stack, the route name (only the site's own route words are kept: route-words.ts), the site (`public`) and the build
 * (NEXT_PUBLIC_HID_BUILD), nothing else: see @hid/observability's errorReporting.ts. Crashes only: a failed API call is
 * not reported from here, as the backend and AWS count server failures already (monitoring plan, 3 Dec 2026), except an
 * API that cannot be reached at all, which no server sees: API_NETWORK with status 0, at most once per page load, with
 * no API route, method or correlation id, and nothing while the device says it is offline.
 * app/ErrorReporting.tsx starts it once from the root layout; app/error.tsx reports what it shows.
 */

let active: ErrorReporter | null = null

/** Starts reporting when a DSN is configured, and returns what stops it. */
export function startSiteErrorReporting(): () => void {
  let environment
  try {
    environment = getEnvironment()
  } catch {
    return () => {}
  }
  if (environment.sentryDsn === null) return () => {}
  const reporter = startErrorReporting({
    dsn: environment.sentryDsn,
    build: environment.build ?? 'unknown',
    environment: environment.name,
    currentPath: () => window.location.pathname,
    site: 'public',
    routeWords: PUBLIC_ROUTE_WORDS,
  })
  if (reporter === null) return () => {}
  active = reporter
  // The site's API clients (support, facility sign-up, pricing) tell it when the API could not be reached at all.
  setUnreachableListener(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    reporter.reportHandled('API_NETWORK', { status: 0 }, { oncePerPageLoad: true })
  })
  return () => {
    reporter.stop()
    if (active === reporter) {
      active = null
      setUnreachableListener(null)
    }
  }
}

/** Reports an error a page's error boundary caught and showed, as handled. Nothing happens while reporting is off. */
export function reportSiteError(error: unknown): void {
  active?.report(error, 'react.boundary', true)
}

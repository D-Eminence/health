import type { RootOptions } from 'react-dom/client'
import { setUnreachableListener } from '@hid/http'
import { startErrorReporting, type ErrorReporter, type ReportingSite } from '@hid/observability'
import { getEnvironment } from './env'
import { isPlatformAdminHostname, resolveStaffProductHostname } from './productHostname'
import { PORTAL_ROUTE_WORDS } from './routeWords'

/**
 * The site a report names: the product site (ehr, lab, pharmacy, migrate, outreach) or the admin site the host is, and
 * `app` for the portal and any other host (staging's portal, a local or preview build). One of fixed names only.
 */
export function reportingSite(hostname: string): ReportingSite {
  if (isPlatformAdminHostname(hostname)) return 'admin'
  return resolveStaffProductHostname(hostname)?.key ?? 'app'
}

/**
 * Error reporting for the portal (owner's approval, 2026-11-03): crashes only. It starts only when the build carries
 * VITE_HID_SENTRY_DSN; without one there is no listener and no request. A report holds the error's type, its stack, the
 * route name (only the portal's own route words are kept: routeWords.ts), the site and the build (VITE_HID_BUILD),
 * nothing else: see @hid/observability's errorReporting.ts. A failed API call is not reported from here: the backend and
 * AWS count server failures already (monitoring plan, 3 Dec 2026). The one exception is an API that cannot be reached
 * at all (apiUnreachableReporter), which no server ever sees.
 */
export function startPortalErrorReporting(): ErrorReporter | null {
  let environment
  try {
    environment = getEnvironment()
  } catch {
    // A build with incomplete configuration shows its own failure where the portal reads it; reporting stays off.
    return null
  }
  if (environment.sentryDsn === null) return null
  const reporter = startErrorReporting({
    dsn: environment.sentryDsn,
    build: environment.build ?? 'unknown',
    environment: environment.name,
    currentPath: () => window.location.pathname,
    site: reportingSite(window.location.hostname),
    routeWords: PORTAL_ROUTE_WORDS,
  })
  // Every API client of the portal (the sign-in and session check, the staff app's, each department's) tells it.
  if (reporter !== null) setUnreachableListener(apiUnreachableReporter(reporter))
  return reporter
}

/**
 * Reports, at most once per page load, that the API could not be reached at all (a request's final failure with no
 * answer, status 0): an outage at the edge, in DNS, TLS or CORS, which never reaches the load balancer or its alarms
 * (monitoring plan, 3 Dec 2026, challenge to the API_NETWORK drop). The fixed code API_NETWORK and status 0 only: no
 * API route, method or correlation id. Nothing while the device itself says it is offline.
 */
export function apiUnreachableReporter(reporter: ErrorReporter): () => void {
  return () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    reporter.reportHandled('API_NETWORK', { status: 0 }, { oncePerPageLoad: true })
  }
}

/**
 * The React root's error handlers. Without a reporter, none: React keeps its own. With one, each error React meets
 * is reported, and React's own handling of it still follows: one an error boundary such as AppErrorBoundary caught and
 * showed as handled (`react.boundary`), one no boundary caught as not handled (`react`).
 */
export function rootErrorOptions(reporter: ErrorReporter | null): RootOptions {
  if (reporter === null) return {}
  return {
    onCaughtError: error => {
      reporter.report(error, 'react.boundary', true)
      // React's default for a caught error (react-dom's defaultOnCaughtError), which passing onCaughtError replaces.
      // eslint-disable-next-line no-restricted-syntax -- the same console line React writes without these handlers
      console.error(error)
    },
    onUncaughtError: error => {
      reporter.report(error, 'react')
      // React's default for an uncaught error: the browser's own report, which the reporter hears too and does not
      // send twice (one report per type and place).
      if (typeof globalThis.reportError === 'function') globalThis.reportError(error)
      // eslint-disable-next-line no-restricted-syntax -- React's fallback where the browser has no reportError
      else console.error(error)
    },
  }
}

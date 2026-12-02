import type { RootOptions } from 'react-dom/client'
import { setApiFailureListener, type ApiFailureListener } from '@hid/http'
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
 * Error reporting for the portal (owner's approval, 2026-11-03), and the API failures of every client it makes. It
 * starts only when the build carries VITE_HID_SENTRY_DSN; without one there is no listener and no request. A report holds the error's type, its stack,
 * the route name (only the portal's own route words are kept: routeWords.ts), the site and the build (VITE_HID_BUILD),
 * nothing else: see @hid/observability's errorReporting.ts.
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
  // Every API client of the portal (the portal's, the staff app's, each department's) reports its failures through it.
  if (reporter !== null) setApiFailureListener(apiFailureReporter(reporter))
  return reporter
}

/**
 * Reports an API failure (@hid/http's onFailure: a 5xx, a timeout, an unreadable answer or no answer; never a 4xx) by
 * its fixed code, with its status, the API route template and the X-Correlation-ID, which link the report to the
 * backend's own report of the same request. Nothing else of the request is sent.
 */
export function apiFailureReporter(reporter: ErrorReporter): ApiFailureListener {
  return failure => reporter.reportHandled(failure.code, {
    status: failure.status, correlationId: failure.correlationId, apiRoute: failure.route,
  })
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

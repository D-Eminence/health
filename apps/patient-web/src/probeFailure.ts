import { isHidApiError, isStoppedRequest } from '@hid/http'
import { reportHandled } from '@hid/observability'

/** The fixed code each served probe reports when its answer says nothing either way. */
export type ProbeFailureCode =
  | 'ACCOUNT_DELETION_PROBE_FAILED'
  | 'WEB_PUSH_PROBE_FAILED'
  | 'MY_APPOINTMENTS_PROBE_FAILED'
  | 'SHARE_PROBE_FAILED'
  | 'APPOINTMENTS_PROBE_FAILED'
  | 'ED_BOARD_PROBE_FAILED'
  | 'BILLING_PROBE_FAILED'
  | 'READING_QUALITY_PROBE_FAILED'
  | 'WRONG_PATIENT_PROBE_FAILED'
  | 'VITAL_RANGES_PROBE_FAILED'

/**
 * The refusals of an ordinary request, which a probe's catch also hears from the page's own reads and writes (learnFrom
 * runs on every appointments write, commerce's call on every billing request): a 400 (validation), 401 (the session
 * ended, which the sign-in handles), 403 (not in the member's role), 404 (not served), 409 (a conflict) and 429 (too
 * many requests). Each is the backend's answer, never a contract that moved.
 */
const REFUSALS: ReadonlySet<number> = new Set([400, 401, 403, 404, 409, 429])

/**
 * Whether a caught failure is one only the browser sees (monitoring plan, 3 Dec 2026: Sentry hears of these alone), and
 * the status it is reported with: no answer (status 0), a timeout (408), a 4xx that is not one of `ordinary`, or an
 * answer that could not be read (the app's own 502 INVALID_RESPONSE, or anything thrown that is not an API error, which
 * has no status). Never a server failure (5xx, the production gateway's 503 UPSTREAM_UNAVAILABLE included): the backend
 * and AWS count those already. Never a cancelled request. Null when there is nothing to report.
 */
export function browserSideFailure(caught: unknown, ordinary: ReadonlySet<number>): { readonly status?: number } | null {
  if (isStoppedRequest(caught)) return null
  if (!isHidApiError(caught)) return {}
  const { status } = caught
  if (caught.code === 'INVALID_RESPONSE' || status === 0 || status === 408) return { status }
  if (status >= 400 && status <= 499 && !ordinary.has(status)) return { status }
  return null
}

/**
 * Reports a served probe (a read that learns whether the backend serves a feature: learn*Served) that met a failure
 * only the browser sees (browserSideFailure), so a contract that moved, or a site nobody can reach, is heard of: by the
 * probe's fixed code with the status only. Never reported: a cancelled request, an ordinary refusal (REFUSALS) and a
 * server failure (5xx), which the backend's own records and AWS alarms count.
 */
export function reportProbeFailure(code: ProbeFailureCode, caught: unknown): void {
  const failure = browserSideFailure(caught, REFUSALS)
  if (failure) reportHandled(code, failure.status === undefined ? undefined : { status: failure.status })
}

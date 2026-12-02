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

/**
 * The refusals of an ordinary request, which a probe's catch also hears from the page's own reads and writes (learnFrom
 * runs on every appointments write, commerce's call on every billing request): a 400 (validation), 401 (the session
 * ended, which the sign-in handles), 403 (not in the member's role), 404 (not served), 409 (a conflict) and 429 (too
 * many requests). Each is the backend's answer, never a contract that moved.
 */
const REFUSALS: ReadonlySet<number> = new Set([400, 401, 403, 404, 409, 429])

/**
 * Reports a served probe (a read that learns whether the backend serves a feature: learn*Served) that met an answer it
 * cannot learn from, so a contract that moved is heard of: an answer that could not be read (the app's own 502
 * INVALID_RESPONSE, or anything thrown that is not an API error) and a 4xx that is not an ordinary refusal (REFUSALS: a
 * 405, a 410, a 422 ...), by the probe's fixed code with the status only.
 *
 * Never reported here: a cancelled request; an ordinary refusal; and no answer, a timeout or a server failure (status 0,
 * 408, 5xx), which @hid/http's failure listener reports already by route (API_NETWORK, API_TIMEOUT, API_5xx), so one
 * failure is one report. A probe read whose 503 means "switched off here" says so to the listener (failureIsAnswer):
 * the production gateway renames that 503 to its own UPSTREAM_UNAVAILABLE, so neither the listener nor this reports it.
 */
export function reportProbeFailure(code: ProbeFailureCode, caught: unknown): void {
  if (isStoppedRequest(caught)) return
  if (isHidApiError(caught)) {
    const { status } = caught
    if (caught.code === 'INVALID_RESPONSE' || (status >= 400 && status <= 499 && status !== 408 && !REFUSALS.has(status))) {
      reportHandled(code, { status })
    }
    return
  }
  reportHandled(code)
}

/**
 * A probe read's `failureIsAnswer` (@hid/http): any 503 is the feature saying "not switched on here", never a failure to
 * report by route. The flag's own 503 (APPOINTMENTS_NOT_AVAILABLE, BILLING_UNAVAILABLE ...) reaches the browser as the
 * production gateway's 503 UPSTREAM_UNAVAILABLE (proxy_intercept_errors, seen on production on 1 Dec 2026), which reads
 * the same as ehr-api restarting: on a probe read, sent on every page load while the feature is off, it is taken as the
 * answer. A real outage is still heard of on every other read.
 */
export const SWITCHED_OFF_ANSWER = (error: { readonly status: number }): boolean => error.status === 503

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

/** A 503 that says a feature is switched off (FEATURE_NOT_AVAILABLE, APPOINTMENTS_NOT_AVAILABLE, ...): an answer. */
const SWITCHED_OFF = /(?:^|_)NOT_AVAILABLE$/

/**
 * Reports a served probe (a read that learns whether the backend serves a feature: learn*Served) that met an answer it
 * cannot learn from. A 404 and a 503 that says the feature is switched off are the backend saying "not served", never
 * reported. Nor is a request that was cancelled, that had no answer (status 0: @hid/http reports it as API_NETWORK), or
 * a 401 (the session ended, which the sign-in handles). Anything else (a 5xx, a 403, a 400, an answer that is not the
 * contract's) is reported by the probe's fixed code, with the status only, so a contract that moved is heard of.
 */
export function reportProbeFailure(code: ProbeFailureCode, caught: unknown): void {
  if (isStoppedRequest(caught)) return
  if (isHidApiError(caught)) {
    const { status } = caught
    if (status === 0 || status === 401 || status === 404) return
    if (status === 503 && SWITCHED_OFF.test(caught.code.toUpperCase())) return
    reportHandled(code, { status })
    return
  }
  reportHandled(code)
}

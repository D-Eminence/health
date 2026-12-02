/**
 * API failures worth reporting, as fixed codes. A server failure (5xx), a timeout (408), an answer that could not be
 * read (502 INVALID_RESPONSE) and no answer at all (status 0, NETWORK_ERROR) are failures; a refusal (any other 4xx)
 * is the backend's answer, never reported, and neither is a request its caller cancelled. A 503 that says a feature is
 * switched off or not set up (`*_NOT_AVAILABLE`, `NOT_CONFIGURED`) is the backend's deliberate answer, not a failure.
 *
 * What a failure carries is fixed too: the code, the status number, the method, the API path as a route template
 * (words from API_ROUTE_WORDS and `:id`, nothing else) and the correlation id the request carried. Never the path's
 * ids, the query, a body or the server's words.
 */

import { API_ROUTE_WORDS } from './apiRouteWords'
import { HidApiError } from './errors'

export type ApiFailureCode = `API_${number}` | 'API_TIMEOUT' | 'API_NETWORK'

export interface ApiFailure {
  readonly code: ApiFailureCode
  /** The HTTP status (0 when nothing answered). */
  readonly status: number
  readonly method: string
  /** The API path as a route template: `/api/v1/ehr/patients/:id/allergy-check`. */
  readonly route: string
  /** The X-Correlation-ID (or X-Request-ID) of the request, as the client sent it or the backend answered it. */
  readonly correlationId: string | null
}

export type ApiFailureListener = (failure: ApiFailure) => void

const MAX_ROUTE_LENGTH = 200
/** A 503 that is the backend's deliberate "not switched on here" or "not set up yet", not a failure. */
const SWITCHED_OFF = /(?:^|_)NOT_AVAILABLE$|^NOT_CONFIGURED$/

/**
 * The route template of an API path: no query or hash, and every segment that is not one of the API's own words
 * becomes `:id`. `/api/v1/ehr/patients/HID-ADA2345/allergy-check?x=1` is `/api/v1/ehr/patients/:id/allergy-check`.
 */
export function apiRouteTemplate(path: string): string {
  const bare = (typeof path === 'string' ? path : '').split(/[?#]/, 1)[0] ?? ''
  const segments = bare.split('/').filter(segment => segment !== '')
    .map(segment => (API_ROUTE_WORDS.has(segment) ? segment : ':id'))
  let template = `/${segments.join('/')}`
  while (template.length > MAX_ROUTE_LENGTH) {
    segments.pop()
    template = `/${segments.join('/')}/*`
  }
  return template
}

/** The fixed code of an API failure worth reporting, or null for a refusal, a cancellation or anything else. */
export function apiFailureCode(error: unknown): ApiFailureCode | null {
  if (!(error instanceof HidApiError)) return null
  const { status } = error
  const code = typeof error.code === 'string' ? error.code.toUpperCase() : ''
  if (status === 408) return 'API_TIMEOUT'
  if (status === 0) return code === 'NETWORK_ERROR' ? 'API_NETWORK' : null
  if (status >= 500 && status <= 599) {
    if (status === 503 && SWITCHED_OFF.test(code)) return null
    return `API_${status}`
  }
  return null
}

/** Whether a request's own judge takes its failure as an answer; a judge that throws takes nothing. */
function answers(isAnswer: ((error: HidApiError) => boolean) | undefined, error: HidApiError): boolean {
  try {
    return isAnswer?.(error) === true
  } catch {
    return false
  }
}

let defaultListener: ApiFailureListener | null = null

/**
 * The listener every API client without its own `onFailure` tells of a failure: the app sets it once, as error
 * reporting starts, so every client (the portal's, the staff app's, each department's) reports alike. Null removes it.
 */
export function setApiFailureListener(listener: ApiFailureListener | null): void {
  defaultListener = listener
}

/**
 * Tells `listener` (else the default one) of a failure worth reporting, unless the request's `isAnswer` takes it as an
 * answer its caller expects (a probe's "switched off here"). Never throws.
 */
export function notifyApiFailure(listener: ApiFailureListener | undefined, method: string, path: string, error: unknown,
  isAnswer?: (error: HidApiError) => boolean): void {
  const hear = listener ?? defaultListener
  if (!hear) return
  try {
    const code = apiFailureCode(error)
    if (code === null || !(error instanceof HidApiError)) return
    if (answers(isAnswer, error)) return
    hear({ code, status: error.status, method, route: apiRouteTemplate(path), correlationId: error.requestId })
  } catch {
    // Reporting a failure must never change how the request fails.
  }
}

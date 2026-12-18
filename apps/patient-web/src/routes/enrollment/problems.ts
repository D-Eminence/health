import { isHidApiError } from '@hid/http'

/** Whether `reason` is Identity's refusal with this status and one of these codes. */
export function refusedWith(reason: unknown, status: number, ...codes: string[]) {
  return isHidApiError(reason) && reason.status === status && codes.includes(reason.code)
}

/**
 * A start refused because registration is closed: no route to prove the NIN
 * holder is on (`PATIENT_REGISTRATION_NOT_OPEN`, hid-system #84, ADR-062), or
 * the QoreID gate is shut (hid-system#68). Each carries the not-open detail;
 * the page shows its closed notice, as an availability read would now say.
 */
export const registrationClosed = (reason: unknown) =>
  refusedWith(reason, 503, 'PATIENT_REGISTRATION_NOT_OPEN', 'QOREID_DISABLED', 'QOREID_NIN_ONLY_DISABLED')

/**
 * An outage, a timeout or a lost connection: the step may be tried again as it
 * is. It never signs anyone out (ADR-059): nothing here calls sign-out or
 * leaves the page. Identity's other 5xx carry a generic detail, so the page
 * keys its own text on the code (INTERFACE_CONTRACT.md, "The NIN holder step").
 */
export function temporarilyUnavailable(reason: unknown) {
  // The client turns every failed or timed-out request into a HidApiError; anything else is a fault of the page.
  if (!isHidApiError(reason)) return false
  return reason.status === 0 || reason.status === 408 || reason.status >= 500
    || reason.code === 'NETWORK_ERROR' || reason.code === 'REQUEST_TIMEOUT'
}

/** Identity's own text for a NIN lookup that could not be completed (ADR-062), also said for any start outage. */
export const NIN_CHECK_UNAVAILABLE = 'We could not check your NIN now. Try again later.'
/** Any other step's outage: the step is kept. */
export const STEP_UNAVAILABLE = 'Registration is temporarily unavailable. Try again in a few minutes.'

/**
 * 429 ENROLLMENT_RATE_LIMITED: Identity counts sign-ups, NIN starts and codes sent per network address over 15 minutes
 * (OTP_RATE_WINDOW_SECONDS, 900). Many people on one network, such as an event's Wi-Fi, share that count, so the page
 * offers mobile data, which has its own address, or the wait.
 */
export const enrollmentRateLimited = (reason: unknown) => refusedWith(reason, 429, 'ENROLLMENT_RATE_LIMITED')
export const BUSY_NETWORK = 'Lots of people are signing up on this network. Switch to your mobile data and try again, or wait 15 minutes.'

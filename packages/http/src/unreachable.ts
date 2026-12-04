import { HidApiError } from './errors'

/**
 * Told, with nothing about the request, that a request finally got no answer at all (status 0 NETWORK_ERROR, after
 * any retries): never of a cancelled request, a timeout or any answer. Must not throw; what it throws is ignored.
 */
export type UnreachableListener = () => void

let listener: UnreachableListener | null = null

/**
 * Sets the one listener every API client tells when the API could not be reached (monitoring plan, 3 Dec 2026: an
 * outage at the edge, in DNS, TLS or CORS never reaches the load balancer, so only the browser sees it). The listener
 * gets no method, path, route, correlation id or error: only the fact. Null removes it.
 */
export function setUnreachableListener(next: UnreachableListener | null): void {
  listener = next
}

/** Tells the listener when `error` is a request's final failure with no answer. */
export function notifyUnreachable(error: unknown): void {
  if (listener === null || !(error instanceof HidApiError) || error.status !== 0 || error.code !== 'NETWORK_ERROR') return
  try {
    listener()
  } catch {
    // Reporting must never change how a request fails.
  }
}

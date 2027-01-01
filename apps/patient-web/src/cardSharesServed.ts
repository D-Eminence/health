import { useSyncExternalStore } from 'react'
import { isHidApiError } from '@hid/http'
import { cardSharesEnabled } from './cardSharesFlag'

/**
 * Whether the backend serves card links, as this page has learned it: GET identity/me/card-shares answering 200 says
 * served; its 404 (NOT_FOUND, as if unrouted, while the backend's switch is off) says not, only while nothing has said
 * otherwise. Asked only while the build's switch is on. Held in memory for the page's life, as shareServed.ts holds its
 * own. `null` until an answer has said either (treated as not served), and while the build's switch is off.
 *
 * Small, and apart from cardShares.ts, because every page of the portal loads it: what reads and words the links comes only
 * with the pages that need it.
 */
type Served = boolean | null
let served: Served = null
const listeners = new Set<() => void>()
function changed() { for (const listener of listeners) listener() }

export function learnCardSharesServed(value: boolean): void {
  if (served === true || served === value) return
  served = value
  changed()
}
export function cardSharesServed(): Served { return cardSharesEnabled() ? served : null }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export function useCardSharesServed(): Served { return useSyncExternalStore(subscribe, cardSharesServed, cardSharesServed) }
/** For tests: forget what was learned, as a new page would. */
export function forgetCardSharesServed(): void { served = null; changed() }

/** Whether a refusal says the routes are not served: any 404 of the list itself, which has no 404 of its own. */
export const saysCardSharesNotServed = (error: unknown) => isHidApiError(error) && error.status === 404

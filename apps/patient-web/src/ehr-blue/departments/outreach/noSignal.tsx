import { useSyncExternalStore } from 'react'
import { isHidApiError } from '@hid/http'
import { onStandIn, standInsNow } from './offlineDb'

/** While this page's own memory alone keeps something of another account's, or of another place, until they are signed in on it again and it is sent. Names nobody. */
export const KEPT_FOR_OTHERS = 'Something recorded here by someone else, or at another place, is on this page only. Keep this page open, and don’t clear the browser: it is sent once the person who recorded it is signed in here again at the same place.'

/** The one line Outreach shows while Health ID can't be reached: the same words wherever the volunteer is. */
export const NO_SIGNAL_TEXT = 'No signal. You can keep registering. Your work stays on this phone.'

/** The same line on the hospital EHR's site, where staff are as often on a computer as on a phone. */
export const NO_SIGNAL_DEVICE_TEXT = 'No signal. You can keep registering. Your work stays on this device.'

/**
 * Outreach with no signal: a calm line at the top of the page (styled by staff/style.css, `.staff-no-signal`). The staff
 * app shows it over the open workspace while its session check gets no answer (staff/App.tsx), and "No signal" mode
 * shows it over its own page (OfflineOutreach.tsx), so the volunteer sees one banner with one wording. `children`
 * replaces the words only for what follows from them (signal back while a registration is half typed). Where the work stays
 * is left out while this device can't keep it: the page says that itself (phoneRoom.tsx).
 */
export function NoSignalBanner({ children }: { readonly children?: string }) {
  const text = children ?? NO_SIGNAL_TEXT
  return <p role="status" className="staff-no-signal">{useSyncExternalStore(onStandIn, standInsNow).length > 0 ? text.replace(/ Your work stays on this (phone|device)\.$/, '') : text}</p>
}

/**
 * Whether a read failed for want of a network (phone round 2, M10): the browser says it is offline, the request never
 * left (a fetch that failed), or Health ID's client says no answer came at all (status 0). Judged by the status alone,
 * never by an error's code. Not a timeout (408): a slow connection that works is not "no signal". The list reads this is
 * asked of are never stopped on purpose, so a status 0 is always a request that got no answer.
 */
export function readFailedForLackOfNetwork(caught: unknown): boolean {
  if (caught === null || caught === undefined) return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  if (caught instanceof TypeError) return true
  return isHidApiError(caught) && caught.status === 0
}

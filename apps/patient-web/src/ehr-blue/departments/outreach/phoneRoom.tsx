import { useEffect, useState } from 'react'
import { Alert } from '../../../kasuwa/ui'
import { offlineShellHere, offlineShellSite } from '../../../productHostname'
import { nothingKept, type useOutreachQueue } from './offlineQueue'

/** Something is kept on this device that can't be read just now: never that nothing waits. The page looks again by itself. */
export const KEPT_UNREAD = 'What is saved on this phone can’t be read just now. Make room on the phone and keep this page open: it looks again by itself. Don’t sign out or clear the browser until then.'
/** The same, while this page alone holds something recorded since (`onPage`). */
export const KEPT_ON_PAGE = 'Some of what you recorded is on this page only until it is sent. Don’t close this page, sign out or clear the browser until then. Make room on the phone too: what was saved on it before is still there, and is read again once this page has sent the rest.'
/** This device has no room for a new release of Outreach beside the one kept, or for any to open with no signal. */
export const PHONE_FULL = 'Make room, for example by deleting photos or videos, then open Outreach again with signal. Don’t clear the browser’s data.'
/** The same on the hospital EHR's site, which is opened on the hospital's computers too. */
export const COMPUTER_FULL = 'Make room, or ask whoever looks after this computer to make some, then open Outreach again with signal. Don’t clear the browser’s data.'

/** A little after the page opens, once the worker has asked for room, and then every so often. */
const FIRST_LOOK_MS = 5_000
const LOOK_MS = 15_000

/** How long Outreach has been sending nothing before the worker is told what waits here. */
const QUIET_MS = 2_000

/**
 * Tells the worker whether anything waits on this device to be sent (public/sw-outreach.js keepShell): it keeps another
 * release only when nothing does. That something does is said at once, that nothing does once Outreach has been quiet a
 * little; `opened`: this page has opened as far as Outreach, its "No signal" page loaded too.
 */
export function useWhatWaitsTold({ entries, checks, sensitive, unread, syncing }: Pick<ReturnType<typeof useOutreachQueue>, 'entries' | 'checks' | 'sensitive' | 'unread' | 'syncing'>, opened: boolean) {
  const something = entries.length + checks.length + sensitive.length > 0
  useEffect(() => {
    if (something && offlineShellHere(window.location.hostname)) void import('../../../outreachShell').then(shell => shell.somethingWaits(), () => undefined)
  }, [something])
  useEffect(() => {
    if (!opened || syncing || unread === undefined || !offlineShellHere(window.location.hostname)) return
    const timer = window.setTimeout(() => { void Promise.all([import('../../../outreachShell'), nothingKept()]).then(([shell, nothing]) => shell.keepOpenedApp(nothing), () => undefined) }, QUIET_MS)
    return () => window.clearTimeout(timer)
  }, [opened, something, syncing, unread])
}

/** Whether the worker found this device too full (public/sw-outreach.js); false where none runs. */
function usePhoneFull(): boolean {
  const [full, setFull] = useState(false)
  useEffect(() => {
    if (!offlineShellHere(window.location.hostname)) return
    let open = true
    const look = () => { void import('../../../outreachShell').then(shell => shell.phoneFull()).then(now => { if (open) setFull(now) }, () => undefined) }
    const first = window.setTimeout(look, FIRST_LOOK_MS)
    const timer = window.setInterval(look, LOOK_MS)
    return () => {
      open = false
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [])
  return full
}

/** The one notice of a full device, first what matters most: what only this page holds, what can't be read, else that it is almost full. */
export function PhoneRoomNote({ unread, onPage = false }: { readonly unread: boolean | undefined; readonly onPage?: boolean }) {
  const full = usePhoneFull()
  // The hospital EHR's site is opened on computers too.
  const ehr = offlineShellSite(window.location.hostname) === 'ehr'
  const here = (words: string) => (ehr ? words.replaceAll('phone', 'device') : words)
  if (onPage) return <Alert intent="warning" title="Keep this page open">{here(KEPT_ON_PAGE)}</Alert>
  if (unread) return <Alert intent="warning" title={here('Can’t read what is saved on this phone')}>{here(KEPT_UNREAD)}</Alert>
  return full ? <Alert intent="warning" title={here('This phone is almost full')}>{ehr ? COMPUTER_FULL : PHONE_FULL}</Alert> : null
}

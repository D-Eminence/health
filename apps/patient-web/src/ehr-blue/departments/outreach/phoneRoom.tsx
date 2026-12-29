import { useEffect, useState } from 'react'
import { Alert } from '../../../kasuwa/ui'
import { offlineShellHere, offlineShellSite } from '../../../productHostname'
import { nothingKept, type useOutreachQueue } from './offlineQueue'

/** Something is kept on this device that can't be read just now: never that nothing waits. */
export const KEPT_UNREAD = 'What is saved on this phone can’t be read just now. Make room on the phone, then open Outreach again. Don’t sign out or clear the browser until then.'
/** This device has no room for a new release of Outreach beside the one kept, or for any to open with no signal. */
export const PHONE_FULL = 'Make room, for example by deleting photos or videos, then open Outreach again with signal. Don’t clear the browser’s data.'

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

/** The one notice of a full device, first what matters most: that what is saved can't be read, else that it is almost full. */
export function PhoneRoomNote({ unread }: { readonly unread: boolean | undefined }) {
  const full = usePhoneFull()
  // The hospital EHR's site is opened on computers too.
  const here = (words: string) => (offlineShellSite(window.location.hostname) === 'ehr' ? words.replaceAll('phone', 'device') : words)
  if (unread) return <Alert intent="warning" title={here('Can’t read what is saved on this phone')}>{here(KEPT_UNREAD)}</Alert>
  return full ? <Alert intent="warning" title={here('This phone is almost full')}>{here(PHONE_FULL)}</Alert> : null
}

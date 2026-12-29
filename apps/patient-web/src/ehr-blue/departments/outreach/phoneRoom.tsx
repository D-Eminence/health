import { useEffect, useState, useSyncExternalStore } from 'react'
import { Alert } from '../../../kasuwa/ui'
import { offlineShellHere, offlineShellSite } from '../../../productHostname'
import { onStandIn, standInsNow, writeRefusedNow, type KeptQueue } from './offlineDb'
import { KEPT_FOR_OTHERS } from './noSignal'
import { nothingKept, onSendingChange, sendingNow, type useOutreachQueue } from './offlineQueue'
import { databases } from './sensitiveQueue'
import { typedInTab } from './tabMemory'

/** What is kept on this device can't be read just now: never that nothing waits. Only the page opened anew looks again. */
export const KEPT_UNREAD = 'What is saved on this phone can’t be read just now. Make room on the phone, then close this page and open Outreach again. Don’t sign out or clear the browser until then.'
/** The same, while this page alone holds something recorded since (`onPage`), or something of someone else's (KEPT_FOR_OTHERS): never to open Outreach again then. */
export const KEPT_ON_PAGE = 'Some of what you recorded is on this page only. Keep this page open until it is sent, and don’t sign out or clear the browser.'
export const KEPT_BEFORE = 'Make room on the phone. What was saved on it before can’t be read just now.'
/** In the health checks and results sections, while this page's own memory stands in for the phone's storage. */
export const KEPT_HERE_ON_PAGE = 'What is saved on this phone can’t be read just now. What you record here is on this page only until it is sent.'
/** This device has no room for a new release of Outreach beside the one kept, or for any to open with no signal. */
export const PHONE_FULL = 'Make room, for example by deleting photos or videos, then close this page and open Outreach again with signal. Don’t clear the browser’s data.'
/** The same on the hospital EHR's site, which is opened on the hospital's computers too. */
export const COMPUTER_FULL = 'Make room, or ask whoever looks after this computer to make some, then close this page and open Outreach again with signal. Don’t clear the browser’s data.'

/** A little after the page opens, once the worker has asked for room, and then every so often. */
const FIRST_LOOK_MS = 5_000
const LOOK_MS = 15_000

/** How long Outreach has been sending nothing before the worker is told what waits here, and how long until it is asked again for the page's files (askToFill). */
const [QUIET_MS, AGAIN_MS] = [2_000, 30_000]

/**
 * Tells the worker whether anything waits on this device to be sent (public/sw-outreach.js keepShell): it keeps another
 * release only when nothing does. That something does is said at once, that nothing does once Outreach has been quiet a
 * little; `opened`: this page has opened as far as Outreach, its "No signal" page loaded too.
 */
export function useWhatWaitsTold({ entries, checks, sensitive, unread, syncing }: Pick<ReturnType<typeof useOutreachQueue>, 'entries' | 'checks' | 'sensitive' | 'unread' | 'syncing'>, opened: boolean) {
  const something = entries.length + checks.length + sensitive.length > 0
  // What the form sends itself counts too, not only a round.
  const sending = useSyncExternalStore(onSendingChange, sendingNow)
  useEffect(() => {
    if (something && offlineShellHere(window.location.hostname)) void import('../../../outreachShell').then(shell => shell.somethingWaits(), () => undefined)
  }, [something])
  useEffect(() => {
    if (!opened || syncing || sending || unread === undefined || !offlineShellHere(window.location.hostname)) return
    let quiet = true
    const say = (again = false) => {
      void Promise.all([import('../../../outreachShell'), nothingKept()]).then(([shell, nothing]) => quiet && shell.keepOpenedApp(nothing, again))
        .then(more => { if (more && quiet) timer = window.setTimeout(() => say(true), AGAIN_MS) }, () => undefined)
    }
    let timer = window.setTimeout(() => say(), QUIET_MS)
    return () => {
      quiet = false
      window.clearTimeout(timer)
    }
  }, [opened, something, syncing, sending, unread])
}

/** Whether the worker found this device too full (public/sw-outreach.js); false where none runs. */
function usePhoneFull(): boolean {
  const [full, setFull] = useState(false)
  useEffect(() => {
    if (!offlineShellHere(window.location.hostname)) return
    let open = true
    const look = () => { void import('../../../outreachShell').then(shell => shell.phoneFull()).then(now => { if (open) setFull(now) }, () => undefined) }
    // At once too: it may have said so before this page of Outreach was opened.
    look()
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

// The hospital EHR's site is opened on computers too.
const onEhr = () => offlineShellSite(window.location.hostname) === 'ehr'
const here = (words: string) => (onEhr() ? words.replaceAll('phone', 'device') : words)

/** Whether this page's own memory stands in for this device's storage of `queue` (noteStandIn): only for what is said. */
const useStandsIn = (queue: KeptQueue) => useSyncExternalStore(onStandIn, standInsNow).includes(queue)
/** Where what is saved is, in words. */
export const useWhereKept = (queue: KeptQueue) => (useStandsIn(queue) ? 'on this page only' : 'on this device')
/** Whether everything listed as saved here is still there after a reload: a queue that can't be opened, with none of it listed, changes nothing. */
export const staysAfterReload = ({ entries, checks, durable, checksDurable, onPage }: Pick<ReturnType<typeof useOutreachQueue>, 'entries' | 'checks' | 'durable' | 'checksDurable' | 'onPage'>) =>
  !onPage && (durable || entries.length === 0) && (checksDurable || checks.length === 0)
/** Said in a section that records, while it does. */
export function StandInNote({ queue }: { readonly queue: KeptQueue }) {
  return useStandsIn(queue) ? <Alert intent="warning" live={false}>{here(KEPT_HERE_ON_PAGE)}</Alert> : null
}

/**
 * The one notice of a full device, first what matters most: what only this page holds (`onPage`, and `others`: something
 * of another account's or another place's), what can't be read, else that it is almost full.
 */
export function PhoneRoomNote({ unread, onPage = false, others = false, accountId = '' }: { readonly unread: boolean | undefined; readonly onPage?: boolean; readonly others?: boolean; readonly accountId?: string }) {
  // Found by the worker as it asks for room, or by this page as soon as a write is refused.
  const found = usePhoneFull()
  const full = useSyncExternalStore(onStandIn, writeRefusedNow) || found
  if (onPage || others) {
    return <Alert intent="warning" title="Keep this page open">{here([onPage ? KEPT_ON_PAGE : '', others ? KEPT_FOR_OTHERS : '', KEPT_BEFORE].filter(Boolean).join(' '))}</Alert>
  }
  // To close this page is said only where nothing goes with it: something typed, or kept by a browser with no databases.
  const text = (words: string) => (typedInTab(accountId) || !databases() ? words.replace('close this page and ', '') : words)
  // A phone too full to keep any release opens Outreach only with signal.
  const unreadHere = full ? KEPT_UNREAD.replace('open Outreach again', 'open Outreach again with signal') : KEPT_UNREAD
  if (unread) return <Alert intent="warning" title={here('Can’t read what is saved on this phone')}>{here(text(unreadHere))}</Alert>
  return full ? <Alert intent="warning" title={here('This phone is almost full')}>{text(onEhr() ? COMPUTER_FULL : PHONE_FULL)}</Alert> : null
}

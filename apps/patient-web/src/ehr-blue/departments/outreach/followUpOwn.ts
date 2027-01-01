import { useEffect, useRef } from 'react'

/*
 * Whether what Health ID holds for someone may be this person's own, saved from somewhere one page of "Follow-up needed"
 * (FollowUpTests.tsx) doesn't see. Nothing Health ID answers says who saved last, so "Someone else recorded" is said only
 * where none of these is so:
 * - a save of theirs had no answer yet, or none at all, and the person was opened again while it may still get there;
 * - they were saved from another tab of this browser while this page was open, here or at their registration;
 * - this phone held results for them, or may, which it sends by itself;
 * - the site was opened or reloaded in the last minutes: what was sent before that isn't known any more.
 *
 * Kept in the page's memory only, by the registration's id. Between tabs only that id is said, and nothing is stored.
 */

/** How long after the site was opened a save from before it may still get there: longer than any request lives. */
export const OWN_AFTER_OPENING_MS = 5 * 60_000
/** How long ago the site was opened. */
export const sinceOpening = { ms: () => performance.now() }
const CHANNEL = 'hid-outreach-follow-up-saved'

/** The registrations with a save that has no answer: the version it was sent on, as it may get there while Health ID holds that one. */
const unanswered = new Map<string, number>()
/** For tests: another page's memory. */
export const forgetOwnFollowUps = () => unanswered.clear()

/** Tells the pages that have this person open, in any tab, that results of theirs are on the way from this browser. Only the registration's id is said. */
export function tellOfSave(caseId: string): void {
  if (typeof BroadcastChannel !== 'function') return
  try {
    const channel = new BroadcastChannel(CHANNEL)
    channel.postMessage(caseId)
    channel.close()
  } catch { /* A browser that refuses it: the other pages are told by nothing else. */ }
}

export interface OwnFollowUps {
  /** Whether what is there may be this person's own. */
  readonly maybe: () => boolean
  /** A save is on its way from this page, on this version: known from now on to a page that is opened before it is answered. */
  readonly sending: (version: number) => void
  /** The version Health ID was just read to hold. */
  readonly read: (version: number) => void
  /** The same once a save has ended, with the version that one from here with no answer waits on, if any. */
  readonly ended: (version: number, waitsOn: number | undefined) => void
}

/** For one person's page. `unsent`: this phone holds results for them that were not sent; `unread`: that can't be known. */
export function useOwnFollowUps(caseId: string, unsent: boolean, unread: boolean): OwnFollowUps {
  const elsewhere = useRef(false)
  // Left by an earlier opening, and on its way yet when this one read them. This page's own saves are known to it.
  const earlier = useRef<number | null | undefined>(undefined)
  const held = useRef(unsent)
  held.current ||= unsent
  const untold = useRef(unread)
  untold.current = unread
  const channel = useRef<BroadcastChannel | null>(null)
  useEffect(() => {
    if (typeof BroadcastChannel !== 'function') return undefined
    let opened: BroadcastChannel
    try { opened = new BroadcastChannel(CHANNEL) } catch { return undefined }
    opened.onmessage = ({ data }) => { if (data === caseId) elsewhere.current = true }
    channel.current = opened
    return () => { channel.current = null; opened.close() }
  }, [caseId])
  const own = useRef<OwnFollowUps | null>(null)
  own.current ??= {
    maybe: () => elsewhere.current || typeof earlier.current === 'number' || held.current || untold.current || sinceOpening.ms() < OWN_AFTER_OPENING_MS,
    sending: version => {
      unanswered.set(caseId, version)
      channel.current?.postMessage(caseId)
    },
    read: version => {
      const on = unanswered.get(caseId)
      if (earlier.current === undefined) earlier.current = on === version ? on : null
      else if (typeof earlier.current === 'number' && version > earlier.current) earlier.current = null
      if (on !== undefined && on < version) unanswered.delete(caseId)
    },
    ended: (version, waitsOn) => {
      own.current!.read(version)
      if (waitsOn !== undefined) unanswered.set(caseId, waitsOn)
      // Answered, or refused: nothing of this page's is on its way. One from an earlier opening may be.
      else if (typeof earlier.current !== 'number') unanswered.delete(caseId)
    },
  }
  return own.current
}

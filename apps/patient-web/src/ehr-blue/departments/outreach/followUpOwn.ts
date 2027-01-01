import { useEffect, useRef } from 'react'

/*
 * Whether what Health ID holds for someone may be this person's own, saved from somewhere one page of "Follow-up needed"
 * (FollowUpTests.tsx) doesn't see. Nothing Health ID answers says who saved last, so "Someone else recorded" is said only
 * where none of these is so:
 * - a save of theirs was left without an answer, and the person was opened again while it may still get there;
 * - they were saved from another tab of this browser while this page was open;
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

/** The registrations with a save that had no answer: the version it was sent on, as it may get there while Health ID holds that one. */
const unanswered = new Map<string, number>()
/** For tests: another page's memory. */
export const forgetOwnFollowUps = () => unanswered.clear()

export interface OwnFollowUps {
  /** Whether what is there may be this person's own. */
  readonly maybe: () => boolean
  /** A save is on its way from this page. */
  readonly sending: () => void
  /** The version Health ID was just read to hold, and the one a save from here with no answer waits on, if any. */
  readonly read: (version: number, waitsOn: number | undefined) => void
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
    sending: () => channel.current?.postMessage(caseId),
    read: (version, waitsOn) => {
      const on = unanswered.get(caseId)
      if (earlier.current === undefined) earlier.current = on === version ? on : null
      else if (typeof earlier.current === 'number' && version > earlier.current) earlier.current = null
      if (waitsOn !== undefined) unanswered.set(caseId, waitsOn)
      else if (on !== undefined && on < version) unanswered.delete(caseId)
    },
  }
  return own.current
}

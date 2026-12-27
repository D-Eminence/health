import { useEffect, type MutableRefObject } from 'react'

/**
 * The phone's Back (and the iPhone's edge swipe) inside Outreach (phone round 2, M2): each view opened over the list (a
 * registration, New registration, a campaign, health checks, a section on the phone's switcher) adds one entry to the
 * browser's history, so Back closes it and comes back to the list instead of leaving the page.
 *
 * The entries hold no address of their own (the address never changes) and nothing about a person or a record: only a
 * mark, counted for the page's life, that says which of the page's own views each stands for. The router's own state on
 * the entry ({ usr, key, idx }) is kept as it was, so the router sees the same place and nothing else on the page moves.
 */
const MARK = 'hidOutreachView'

let lastEntry = 0

/** A new mark for an entry: a count kept for the page's life, never anything about what the view shows. */
export function newHistoryEntry(): string {
  lastEntry += 1
  return `outreach-${lastEntry}`
}

/** The router's state on the current entry, with this mark added. */
function marked(entry: string): Record<string, unknown> {
  const state = window.history.state as unknown
  return { ...(state && typeof state === 'object' ? state as Record<string, unknown> : {}), [MARK]: entry }
}

/** Adds an entry for a view opened over the one shown, with no change to the address. */
export function pushHistoryEntry(entry: string) {
  window.history.pushState(marked(entry), '')
}

/** Marks the current entry as the view shown, with no change to the address. */
export function markHistoryEntry(entry: string) {
  window.history.replaceState(marked(entry), '')
}

/** The mark on an entry's state, or null for an entry Outreach did not mark (another page's, or one the router replaced). */
export function historyEntryOf(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null
  const entry = (state as Record<string, unknown>)[MARK]
  return typeof entry === 'string' ? entry : null
}

/**
 * What a view does before it is left by Back: `go` leaves it, called now, later (after a question), or never (something
 * must be finished first, such as a send under way or health checks not saved).
 */
export type LeaveGuard = (go: () => void) => void

/** Lets the page ask the view shown, as Back is pressed, whether it may be left: `guard` stands while the view is mounted. */
export function useLeaveGuard(ref: MutableRefObject<LeaveGuard | null> | undefined, guard: LeaveGuard) {
  useEffect(() => {
    if (!ref) return undefined
    ref.current = guard
    return () => { if (ref.current === guard) ref.current = null }
  })
}

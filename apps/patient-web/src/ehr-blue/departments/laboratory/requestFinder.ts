import { useRef, useState } from 'react'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import type { FoundRequest } from '../../../staff/labWalkIns'
import { walkInAnswer } from './walkInAnswer'

/** A search as it stands: `shown` is what was typed for it, and `next` the page that comes next. */
export interface Found {
  readonly q: string; readonly shown: string
  readonly items: readonly FoundRequest[]; readonly next: number | null
  readonly busy: boolean; readonly problem: string
}

/**
 * The requests found by a number, a phone number or a name, a page at a time. `places` are where the focus goes when the button that
 * was pressed is gone: the button to try again, the one for older ones, one found, and what stands above them all.
 */
export function useRequestFinder(facilityId: string, places: { readonly top: string; readonly again: string; readonly more: string; readonly item: (requestId: string) => string }) {
  const focus = useFocusById()
  const [found, setFound] = useState<Found | null>(null)
  /** The last search asked for: an answer to one before it is dropped. */
  const turn = useRef(0)

  async function look(q: string, shown: string, page = 1, before: readonly FoundRequest[] = []) {
    const mine = turn.current += 1
    setFound({ q, shown, items: before, next: page, busy: true, problem: '' })
    const came = await walkInAnswer(staffApi.findLabWalkIns(facilityId, q, page))
    if (turn.current !== mine) return
    const news = came.ok ? came.data.items.filter(item => !before.some(({ id: had }) => had === item.id)) : []
    // Those it had may say something else by now: one was opened meanwhile, and its tests cancelled.
    setFound(current => {
      const items = current?.items ?? before
      return came.ok ? { q, shown, items: [...items, ...news], next: came.data.nextPage, busy: false, problem: '' }
        : { q, shown, items, next: page, busy: false, problem: came.notAvailable ? 'Requests can’t be searched here yet.' : came.error }
    })
    // The button for older ones goes with the last of them, and where none came.
    if (page > 1) focus(came.ok ? [...news.slice(0, 1).map(item => places.item(item.id)), places.top] : places.again, true)
  }
  /** The button goes with the words it stands beside. */
  function again({ q, shown, next, items }: Found) { void look(q, shown, next ?? 1, items); focus([places.more, places.top], true) }
  return { found, setFound, look, again }
}

/** How many were found, or that none was; nothing while it isn't known. `other`: where the request it is asked from is left out. */
export function foundWords(found: Found | null, other: '' | 'other ' = ''): string {
  const count = found?.items.length ?? 0
  if (!found || (found.problem && count === 0)) return ''
  if (count === 0) return found.busy ? 'Searching…' : `No ${other}request found for “${found.shown}”. Check the spelling, or search by another name or number.`
  return `${count === 1 ? `1 ${other}request` : found.next !== null ? `The ${count} newest requests` : `${count} ${other}requests`} for “${found.shown}”.`
}

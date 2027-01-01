import { useLayoutEffect, useRef, type RefObject } from 'react'
import { focusLost } from '../../../pageFocus'
import { useFocusById } from '../../../staff/focus'

/**
 * A test opened by its address, from its request, shows once it is read; until then the list does, and the frame puts the focus on its
 * heading. What opens hides the list, so the focus goes along; and it goes from the page that waited to the test that takes its place.
 * Opened straight from an address, it is left as the browser has it. `opened`: the test shown, or that it is waited for.
 */
export function useFocusOnOpened(opened: string | undefined, list: RefObject<HTMLElement | null>) {
  const focus = useFocusById()
  const last = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const was = last.current
    last.current = opened
    if (opened && list.current?.contains(document.activeElement)) focus('lab-record-title')
    else if (opened && was) focus('lab-record-title', true)
  }, [opened, list, focus])
}

/**
 * Back from a test to its list: the focus goes to the first of `back(test)` that is there, its card, and last the list's heading. The list
 * may still be read then (`read` changes once it is), and come without that card: what the card had goes on to the heading.
 */
export function useFocusBack(id: string | null, read: unknown, back: (test: string) => readonly string[]) {
  const focus = useFocusById()
  const last = useRef(id), given = useRef<readonly string[] | null>(null)
  useLayoutEffect(() => {
    const ids = given.current
    given.current = null
    if (ids && !ids.slice(0, -1).some(one => document.getElementById(one))) focus(ids.slice(-1), true)
  }, [read, focus])
  useLayoutEffect(() => {
    const was = last.current
    last.current = id
    if (!was || id) { if (id) given.current = null; return }
    given.current = back(was)
    // Lost with the page they leave: the frame gives it to the heading before this does.
    focus(given.current, !focusLost())
  }, [id, back, focus])
}

/** Keeps the button that has the focus on the screen where words come in above it (`said`), and push it down. */
export function useStaysInView(said: boolean) {
  useLayoutEffect(() => { if (said && !focusLost()) document.activeElement?.scrollIntoView?.({ block: 'nearest' }) }, [said])
}

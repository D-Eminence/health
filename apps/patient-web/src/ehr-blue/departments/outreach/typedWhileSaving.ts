import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { focusLost } from '../../../pageFocus'

/** Beside a box typed in while it was read only for a save. */
export const TYPE_AGAIN = 'What you typed here while it was saving wasn’t taken. Type it again.'

/** What had the focus when the save under way was pressed, and whether keys were lost in a box while it ran. */
let from: Element | null = null
let keysLost = false

/** Said as a save is pressed, before anything is sent. */
export function savePressed(): void {
  from = document.activeElement
  keysLost = false
}

/**
 * Whether the volunteer went on to another box while it was saving. No field and no list may take the focus from there: the
 * next key would go into it, and in a list a letter chooses ("m" the unit mmol/L).
 */
export function goneOn(): boolean {
  const at = document.activeElement
  return keysLost || (at !== from && at instanceof HTMLElement && at.matches('input, textarea, select'))
}

/** Whether the focus is where the save was pressed, or nowhere: what has to be put right can take it. */
export const focusFree = (): boolean => !goneOn() && (focusLost() || document.activeElement === from)

type Box = HTMLInputElement | HTMLTextAreaElement
const EDITS = new Set(['Backspace', 'Delete', 'Unidentified', 'Process'])

/**
 * Keys pressed in a box while it is read only for a save go nowhere. Opened again in the middle of a number, the box would
 * take only the rest of it (18.5 as 8.5), so once the save ends it gives up the focus, and `onLost` says to type it again.
 * Returns the form's `onKeyDownCapture`.
 */
export function useTypedWhileSaving(readOnly: boolean, onLost: (names: readonly string[]) => void) {
  const boxes = useRef(new Set<Box>())
  useLayoutEffect(() => {
    if (readOnly || !boxes.current.size) return
    const lost = [...boxes.current]
    boxes.current.clear()
    // Whichever field or list has it now: the rest would go into that one.
    const at = document.activeElement
    if (at instanceof HTMLElement && at.matches('input, textarea, select')) at.blur()
    onLost(lost.map(box => box.name).filter(Boolean))
  })
  return (event: KeyboardEvent<HTMLElement>) => {
    const box = event.target
    if (!readOnly || !(box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) || !box.readOnly) return
    // Copying what is in it is no loss.
    if ((event.ctrlKey || event.metaKey) && !/^[vx]$/i.test(event.key)) return
    if (event.key.length !== 1 && !EDITS.has(event.key)) return
    boxes.current.add(box)
    keysLost = true
  }
}

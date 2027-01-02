import { useEffect, useState, type RefObject } from 'react'

type Box = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
const BOXES = 'input:not([type=hidden], [type=search], [type=password], [role=searchbox]), textarea, select'

function valueOf(box: Box): string {
  if (box instanceof HTMLInputElement && (box.type === 'checkbox' || box.type === 'radio')) return String(box.checked)
  if (box instanceof HTMLSelectElement) return Array.from(box.selectedOptions, option => option.value).join('\n')
  return box.value
}

/**
 * Whether a box inside `within` holds something else than what it came with: what the person would lose. Read from the page
 * itself, so no form has to say it: a form that was saved or emptied has nothing left to lose, and a word added by a button
 * counts as a typed one. What the page fills in by itself before the person does anything there is what the box came with.
 */
export function useTypedIn(within: RefObject<HTMLElement | null>, counts: boolean): boolean {
  const [typed, setTyped] = useState(false)
  useEffect(() => {
    const node = within.current
    if (!node || !counts) { setTyped(false); return undefined }
    const before = new WeakMap<Element, string>()
    let touched = false
    let soon: number | undefined
    const boxes = () => Array.from(node.querySelectorAll<Box>(BOXES))
    const look = () => {
      for (const box of boxes()) if (!touched || !before.has(box)) before.set(box, valueOf(box))
      setTyped(boxes().some(box => before.get(box) !== valueOf(box)))
    }
    // The press comes before what it changes, and what it changed is on the page a moment later. Where only the change itself
    // is heard (a voice, a filled-in box), that box keeps what was seen in it earlier.
    const onTouch = (event: Event) => {
      if (!touched) {
        const changed = /^(input|change|click)$/.test(event.type) ? event.target : null
        for (const box of boxes()) if (box !== changed || !before.has(box)) before.set(box, valueOf(box))
        touched = true
      }
      window.clearTimeout(soon)
      soon = window.setTimeout(look, 0)
    }
    look()
    const watcher = new MutationObserver(look)
    watcher.observe(node, { childList: true, subtree: true })
    const heard = ['pointerdown', 'keydown', 'beforeinput', 'input', 'change', 'click'] as const
    for (const kind of heard) node.addEventListener(kind, onTouch, true)
    return () => {
      window.clearTimeout(soon); watcher.disconnect()
      for (const kind of heard) node.removeEventListener(kind, onTouch, true)
    }
  }, [within, counts])
  return typed
}

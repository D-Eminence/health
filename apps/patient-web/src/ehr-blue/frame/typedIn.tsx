import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

type Box = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
const BOXES = '[data-holds], input:not([type=hidden], [type=search], [type=password], [role=searchbox]), textarea, select'
const KEPT = 'hid:form-kept'

/** For a form that stays as it was filled in once it is saved or sent: what stands in it isn't lost any more. */
export const formKept = (form: Element) => { form.dispatchEvent(new Event(KEPT, { bubbles: true })) }
/**
 * For a form that holds something which stands in no box, such as an item chosen from a list: a hidden box of it, there from the
 * start, with a word for what it holds.
 */
export const Holds = ({ what }: { readonly what: string }) => <input type="hidden" data-holds="" value={what} readOnly />

function valueOf(box: Box): string {
  if (box instanceof HTMLInputElement && (box.type === 'checkbox' || box.type === 'radio')) return String(box.checked)
  if (box instanceof HTMLSelectElement) return Array.from(box.selectedOptions, option => option.value).join('\n')
  // A date typed in part reads as empty.
  return box.validity?.badInput ? `${box.value}?` : box.value
}

/**
 * Whether a box inside `within` holds something else than what it came with: what the person would lose. Read from the page
 * itself, so no form has to say it: a form that was saved or emptied has nothing left to lose, and a word added by a button
 * counts as a typed one. What the page fills in by itself before the person does anything there is what the box came with.
 * With it comes the same, looked at now: what was typed in the same moment isn't known yet.
 */
export function useTypedIn(within: RefObject<HTMLElement | null>, counts: boolean): readonly [typed: boolean, now: () => boolean] {
  const [typed, setTyped] = useState(false)
  const looks = useRef<() => boolean>(() => false)
  useEffect(() => {
    const node = within.current
    if (!node || !counts) { looks.current = () => false; setTyped(false); return undefined }
    const before = new WeakMap<Element, string>()
    let touched = false
    let soon: number | undefined
    const boxes = () => Array.from(node.querySelectorAll<Box>(BOXES))
    const look = () => {
      for (const box of boxes()) if (!touched || !before.has(box)) before.set(box, valueOf(box))
      const holds = boxes().some(box => before.get(box) !== valueOf(box))
      setTyped(holds)
      return holds
    }
    looks.current = look
    const onKept = () => { for (const box of boxes()) before.set(box, valueOf(box)); look() }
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
    node.addEventListener(KEPT, onKept)
    return () => {
      window.clearTimeout(soon); watcher.disconnect()
      for (const kind of heard) node.removeEventListener(kind, onTouch, true)
      node.removeEventListener(KEPT, onKept)
    }
  }, [within, counts])
  return [typed, useCallback(() => looks.current(), [])]
}

/** The button that saves or sends the form it stands in, while it does. */
const SAVING = '[type=submit][aria-busy=true], [data-main][aria-busy=true]'
/** Whether the form inside `within` is being saved or sent, read while `asked`. */
export function useSavingIn(within: RefObject<HTMLElement | null>, asked: boolean): boolean {
  const [saving, setSaving] = useState(false)
  useLayoutEffect(() => {
    const node = within.current
    if (!node || !asked) { setSaving(false); return undefined }
    const look = () => setSaving(node.querySelector(SAVING) !== null)
    look()
    const watcher = new MutationObserver(look)
    watcher.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy'] })
    return () => watcher.disconnect()
  }, [within, asked])
  return saving
}

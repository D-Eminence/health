/**
 * What has the keyboard is never under a held bar. A form's Save at the foot of a phone, the patient's name at the top and the
 * bottom menu stay on the screen while the page goes by under them. A browser brings what takes the focus into view without
 * knowing of them: it can stop right under one, and the person types into a box they can't see (WCAG 2.4.11). Fixed room in the
 * style sheet (scroll-padding, scroll-margin) isn't enough: Safari doesn't use it for Tab, and a bar grows with the text.
 *
 * So once the browser has scrolled, this looks at what really lies over the two ends of the control, and scrolls by as much. What
 * is taller than the room between the bars keeps its beginning. For the keyboard it does so for every control; after a tap only
 * for a box to type in, which the person is about to look at: a tapped button doesn't move under the finger. A box pressed with
 * the mouse (or a pen) stays too: it is still held down, and the caret would land on another line. So does what had the focus as
 * somebody left the window: they come back to the place they were reading.
 */
const TYPED_IN = 'input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=file]),textarea,select'
/** Between the control, with its ring, and the bar. */
const ROOM = 8

export function keepFocusUncovered(page: Window & typeof globalThis): () => void {
  const { document } = page
  /** The last press of a finger or the mouse, until a key is pressed. */
  let pressed: PointerEvent | null = null
  /** What had the focus as the window was left: the browser tells of it again when somebody comes back. */
  let atLeaving: Element | null = null

  /** The held bar that lies over this point of `element`, if one does. */
  function over(element: Element, x: number, y: number): DOMRect | null {
    const top = document.elementFromPoint(x, y)
    if (element.contains(top)) return null
    for (let one = top; one && !one.contains(element); one = one.parentElement) {
      // A message goes by itself.
      if (one.matches('[data-notice]')) return null
      if (/sticky|fixed/.test(page.getComputedStyle(one).position)) return one.getBoundingClientRect()
    }
    return null
  }
  /** What scrolls around it: a drawer's own body, else the page. */
  function scroller(element: Element): Element | null {
    for (let one = element.parentElement; one && one !== document.body; one = one.parentElement)
      if (one.scrollHeight > one.clientHeight && /auto|scroll/.test(page.getComputedStyle(one).overflowY)) return one
    return document.scrollingElement
  }
  function uncover(element: Element) {
    const around = scroller(element)
    if (document.activeElement !== element || !around) return
    const edges = around === document.scrollingElement ? null : around.getBoundingClientRect()
    /** The room there is: what scrolls, less the bars found at its two ends. */
    let head = Math.max(edges?.top ?? 0, 0), foot = Math.min(edges?.bottom ?? page.innerHeight, page.innerHeight)
    const middle = (head + foot) / 2, at = element.getBoundingClientRect()
    // Scrolled away on purpose, or a whole region that only takes the focus.
    if (at.bottom <= head || at.top >= foot || at.height > page.innerHeight) return
    // Twice: what was brought out from under the one may be under the other.
    for (let turn = 0; turn < 2; turn++) {
      const { top, bottom, left, width } = element.getBoundingClientRect()
      const x = Math.min(Math.max(left + width / 2, 1), page.innerWidth - 1)
      for (const y of [Math.max(top + 2, head + 1), Math.min(bottom - 2, foot - 1)]) {
        const bar = over(element, x, y)
        // One bar can hide the whole control: the half of the room it is held in tells which one it is.
        if (bar && (bar.top + bar.bottom) / 2 < middle) head = Math.max(head, bar.bottom)
        else if (bar) foot = Math.min(foot, bar.top)
      }
      // Down by what is hidden at the foot, as long as the beginning stays in view: that comes first. Less than a pixel isn't hidden.
      const down = top < head - 1 ? top - head - ROOM : bottom > foot + 1 ? Math.min(bottom - foot + ROOM, top - head - ROOM) : 0
      if (Math.abs(down) < 1) return
      const was = around.scrollTop
      around.scrollBy({ top: down, behavior: 'instant' })
      // It stands in a held bar itself: then the page doesn't go by for nothing.
      if (Math.abs(element.getBoundingClientRect().top - top) < 1) { around.scrollTo({ top: was, behavior: 'instant' }); return }
    }
  }
  const onFocus = (event: FocusEvent) => {
    const element = event.target, again = element === atLeaving
    atLeaving = null
    if (again || !(element instanceof page.Element)) return
    if (pressed && (!element.matches(TYPED_IN) || (pressed.pointerType !== 'touch' && element.contains(pressed.target as Node)))) return
    // The browser scrolls with the focus, Safari a moment later. By then the keyboard may have gone on, and nothing is done.
    page.requestAnimationFrame(() => { page.requestAnimationFrame(() => uncover(element)) })
    page.setTimeout(() => uncover(element), 150)
  }
  const onKey = () => { pressed = null; atLeaving = null }
  const onPointer = (event: PointerEvent) => { pressed = event; atLeaving = null }
  const onLeave = () => { atLeaving = document.activeElement }
  document.addEventListener('focusin', onFocus)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('pointerdown', onPointer, true)
  page.addEventListener('blur', onLeave)
  return () => {
    document.removeEventListener('focusin', onFocus)
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('pointerdown', onPointer, true)
    page.removeEventListener('blur', onLeave)
  }
}

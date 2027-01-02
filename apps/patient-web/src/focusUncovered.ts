/**
 * What has the keyboard is never under a held bar. A form's Save at the foot of a phone, the patient's name at the top and the
 * bottom menu stay on the screen while the page goes by under them. A browser brings what takes the focus into view without
 * knowing of them: it can stop right under one, and the person types into a box they can't see (WCAG 2.4.11). Fixed room in the
 * style sheet (scroll-padding, scroll-margin) isn't enough: Safari doesn't use it for Tab, and a bar grows with the text.
 *
 * So once the browser has scrolled, this looks at what really lies over the two ends of the control, and scrolls by as much. What
 * is taller than the room between the bars keeps its beginning. For the keyboard it does so for every control; after a tap only
 * for a box to type in, which the person is about to look at: a tapped button doesn't move under the finger.
 */
const TYPED_IN = 'input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=file]),textarea,select'
/** Between the control, with its ring, and the bar. */
const ROOM = 8

export function keepFocusUncovered(page: Window & typeof globalThis): () => void {
  const { document } = page
  let byPointer = false
  let frame = 0
  let later: number | undefined

  /** The held bar that lies over this point of `element`, if one does. */
  function over(element: Element, x: number, y: number): DOMRect | null {
    const top = document.elementFromPoint(x, y)
    if (!top || top.contains(element) || element.contains(top)) return null
    for (let one: Element | null = top; one && !one.contains(element); one = one.parentElement) {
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
    if (document.activeElement !== element) return
    const around = scroller(element), edges = around === document.scrollingElement ? null : around?.getBoundingClientRect()
    // Twice: what was brought out from under the one may be under the other.
    for (let turn = 0; turn < 2; turn++) {
      const { top, bottom, left, width, height } = element.getBoundingClientRect()
      // Not shown, scrolled away on purpose, or a whole region that only takes the focus.
      if (height === 0 || height > page.innerHeight || bottom <= 0 || top >= page.innerHeight) return
      const x = Math.min(Math.max(left + width / 2, 1), page.innerWidth - 1)
      const bars = [over(element, x, Math.max(top + 2, 1)), over(element, x, Math.min(bottom - 2, page.innerHeight - 1))]
      // One bar can hide the whole control: where on the screen it is held tells which one it is.
      const head = bars.find(bar => bar && bar.top + bar.bottom < page.innerHeight)?.bottom ?? Math.max(edges?.top ?? 0, 0)
      const foot = bars.find(bar => bar && bar.top + bar.bottom >= page.innerHeight)?.top ?? Math.min(edges?.bottom ?? page.innerHeight, page.innerHeight)
      // Down by what is hidden at the foot, as long as the beginning stays in view: that comes first.
      const down = top < head ? top - head - ROOM : bottom > foot ? Math.min(bottom - foot + ROOM, top - head - ROOM) : 0
      if (Math.abs(down) < 1) return
      around?.scrollBy({ top: down, behavior: 'instant' })
    }
  }
  const onFocus = (event: FocusEvent) => {
    const element = event.target
    page.cancelAnimationFrame(frame); page.clearTimeout(later)
    if (!(element instanceof page.Element) || (byPointer && !element.matches(TYPED_IN))) return
    // The browser scrolls with the focus, Safari a moment later.
    frame = page.requestAnimationFrame(() => { frame = page.requestAnimationFrame(() => uncover(element)) })
    later = page.setTimeout(() => uncover(element), 150)
  }
  const onKey = () => { byPointer = false }
  const onPointer = () => { byPointer = true }
  document.addEventListener('focusin', onFocus)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('pointerdown', onPointer, true)
  return () => {
    page.cancelAnimationFrame(frame); page.clearTimeout(later)
    document.removeEventListener('focusin', onFocus)
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('pointerdown', onPointer, true)
  }
}

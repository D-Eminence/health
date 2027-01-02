/**
 * The keyboard never falls out of the page. A browser that takes away the control somebody is on, or switches it off while an
 * answer is awaited, leaves the focus on the page itself: the next Tab starts again from the top, and a screen reader says
 * nothing. Pages that know where the work goes on move the focus themselves, and they come first. Where none did, this puts it:
 *
 * - back on the button or box that was switched off, once it is on again;
 * - where a dialog, drawer or notice went away with the focus: on what had it before, also where that was drawn anew meanwhile;
 * - else on the heading the control stood under: the nearest one that is still there. At the end of a long list ("Show more")
 *   that one is screens away: then on the last row before the control. Never on another control: whoever presses Enter twice
 *   must not act on the next patient.
 *
 * What is drawn anew is the same only if its words, its address and the row it stands in are, and there is one of it. A place put
 * here counts as lost (`isLent`) until the person does something, so a page that moves the focus later still does.
 *
 * While a slow answer is awaited, what the button says by then ("Signing in…") is said once, also where Enter was pressed in a
 * box: the button is off, so nothing else would.
 */

/** The page's own handing on, and what it does once its answer is in, come first. */
const SETTLE_MS = 60
/** An answer that comes sooner speaks for itself. */
const SLOW_MS = 1500
/** How long a page may take to read its data again before the heading has to do. */
const SEEK_MS = 8000
/** How many places are remembered: a dialog over a drawer over a page, each with a few stops. */
const KEPT = 12
const LAYER = '[role="dialog"],[role="alertdialog"],[data-notice]'
const ROW = 'li,tr,article,[role="row"],[role="listitem"]'
const HEADING = 'h1,h2,h3,h4,h5,h6'
const TYPED_IN = 'input:not([type=button],[type=submit],[type=checkbox],[type=radio]),textarea'

interface Place {
  readonly element: HTMLElement
  /** The dialog, drawer or notice it stood in. */
  readonly layer: Element | null
  /** The headings it stood under, the nearest first. */
  readonly headings: readonly { readonly element: HTMLElement; readonly like: string }[]
  /** The last row of the list it stood below. */
  readonly row: HTMLElement | null
  readonly like: string
  /** Whether it was pressed while it had the focus: then it went because of that, and its like is another one. */
  pressed: boolean
}

let lent: Element | null = null
/** Whether the focus stands where it was put only because it was lost, and the person did nothing since. */
export const isLent = (element: Element | null): boolean => element !== null && element === lent

const words = (element: Element, most = 120) => (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, most)

/** What tells a control or heading from the others, also once the page is drawn anew. An id made up for one drawing is none. */
function likeOf(element: Element): string {
  const row = element.closest(ROW)
  return [element.tagName, element.getAttribute('role'), element.getAttribute('href'), element.getAttribute('name'), /^[a-z]/i.test(element.id) ? element.id : '',
    words(element), row && row !== element ? words(row, 80) : ''].join('\n')
}

export function keepKeyboardPlace(page: Window & typeof globalThis): () => void {
  const { document } = page
  const shown = (element: Element) => element.isConnected && !element.closest('[hidden],[inert]') && element.getClientRects().length > 0
  const off = (element: Element) => element.matches(':disabled')
  const usable = (element: Element) => shown(element) && !off(element)
  const nowhere = () => { const at = document.activeElement; return at === null || at === document.body || at === document.documentElement || !at.isConnected }

  let places: Place[] = []
  /** The place the focus was lost from, until somebody has it again. */
  let lost: Place | null = null
  let wasBusy = false
  /** What to go on to when it comes: a control drawn anew after its page has read its data. */
  let seek: { readonly like: string; readonly until: number } | null = null
  let byPointer = false
  let placing = false
  let timer: number | undefined
  let waiting: number | undefined
  const said = document.createElement('p')
  said.className = 'sr-only'
  said.setAttribute('role', 'status')
  document.body.append(said)
  /** When the person last pressed something: a list that reads itself again says nothing. */
  let pressedAt = -Infinity
  function saySoon(control: HTMLElement) {
    page.clearTimeout(waiting)
    said.textContent = ''
    waiting = page.setTimeout(() => { if (shown(control) && off(control)) said.textContent = words(control) || 'Please wait' }, SLOW_MS)
  }

  const layerOf = (element: Element) => element.closest(LAYER)
  function headingsOver(element: HTMLElement): Place['headings'] {
    const layer = layerOf(element), over: HTMLElement[] = []
    for (const heading of (layer ?? document).querySelectorAll<HTMLElement>(HEADING)) {
      if (!(heading.compareDocumentPosition(element) & page.Node.DOCUMENT_POSITION_FOLLOWING)) break
      // The heading of another row says nothing of this one.
      const row = heading.closest(ROW)
      if (layerOf(heading) === layer && shown(heading) && (!row || row.contains(element))) over.unshift(heading)
    }
    return over.slice(0, 6).map(heading => ({ element: heading, like: likeOf(heading) }))
  }

  function rowBefore(element: HTMLElement): HTMLElement | null {
    if (element.closest(ROW)) return null
    const layer = layerOf(element)
    const over = [...(layer ?? document).querySelectorAll<HTMLElement>(`${HEADING},${ROW}`)].filter(one => one.compareDocumentPosition(element) & page.Node.DOCUMENT_POSITION_FOLLOWING && layerOf(one) === layer && shown(one))
    // A heading after it says that the list was over, and is the nearer one.
    const last = over.reverse().find(one => one.matches(ROW) || !one.closest(ROW))
    return last?.matches(ROW) ? last : null
  }
  const onScreen = (element: Element) => { const { top, bottom } = element.getBoundingClientRect(); return bottom > 0 && top < page.innerHeight }

  function put(element: HTMLElement, scrolls = true) {
    if (!element.matches('a[href],button,input,select,textarea,summary,[tabindex]')) element.setAttribute('tabindex', '-1')
    placing = true
    element.focus({ preventScroll: byPointer || !scrolls })
    placing = false
    if (document.activeElement === element) lent = element
  }
  /** The one control or heading drawn like it, in the same dialog or on the page. */
  function drawnAnew(like: string, layer: Element | null): HTMLElement | null {
    const found = [...document.querySelectorAll<HTMLElement>(like.slice(0, like.indexOf('\n')))].filter(element => layerOf(element) === layer && usable(element) && likeOf(element) === like)
    return found.length === 1 ? found[0]! : null
  }

  function resolve() {
    timer = undefined
    const at = document.activeElement
    // Somebody has it: the person, or the page that handed it on. Or a heading has it until what was really left has come.
    if (!nowhere() && at !== lost?.element && !isLent(at)) { lost = null; seek = null; return }
    if (seek && page.performance.now() > seek.until) seek = null
    const sought = seek && drawnAnew(seek.like, null)
    if (sought) { lost = null; seek = null; put(sought); return }
    if (lost === null) return
    const from = lost
    let under = from
    if (shown(from.element)) {
      if (!off(from.element)) {
        lost = null
        // A phone's keyboard stays down: a box that is on again doesn't bring it back over the answer. And the answer may
        // stand where the page has just scrolled to.
        if (!(byPointer && from.element.matches(TYPED_IN))) put(from.element, false)
        return
      }
      if (from.element.getAttribute('aria-busy') === 'true') { wasBusy = true; return }
      // Off for good once its work is done: on to the heading. Else it may come on again.
      if (!wasBusy) return
    } else {
      // Its own dialog, drawer or notice went with it: back to where the person was before.
      const layer = from.layer
      const before = layer && !shown(layer) ? [...places].reverse().find(place => place.layer !== layer && !layer.contains(place.element)) : undefined
      if (before && usable(before.element)) { lost = null; put(before.element); return }
      // Pressed, it went because of that: one like it is another one. Not pressed, the page was drawn anew around it.
      if (before || !from.pressed) {
        const was = before ?? from, in_ = was.layer && shown(was.layer) ? was.layer : null
        const again = drawnAnew(was.like, in_)
        if (again) { lost = null; seek = null; put(again); return }
        if (!in_) seek ??= { like: was.like, until: page.performance.now() + SEEK_MS }
      }
      under = before ?? from
    }
    const layer = under.layer && shown(under.layer) ? under.layer : null
    const heading = under.headings.map(over => shown(over.element) ? over.element : drawnAnew(over.like, layer)).find(over => over !== null)
      // Another page by now: its own heading.
      ?? layer as HTMLElement | null ?? [...document.querySelectorAll<HTMLElement>('h1')].find(over => shown(over) && !layerOf(over))
    const row = under.row && shown(under.row) && onScreen(under.row) && !(heading && onScreen(heading)) ? under.row : null
    // Without any yet, the page is still coming: its next change looks again.
    if (row ?? heading) { lost = null; put((row ?? heading)!) }
  }
  const soon = () => { timer ??= page.setTimeout(resolve, SETTLE_MS) }

  /** After every change of the page: is what had the focus gone, hidden or off? */
  function look(changes: readonly MutationRecord[]) {
    if (lost === null) {
      const last = places.at(-1)
      const at = document.activeElement
      if (last && (nowhere() || at === last.element) && (!shown(last.element) || off(last.element))) { lost = last; wasBusy = last.element.getAttribute('aria-busy') === 'true' }
    }
    if (lost !== null || seek !== null) soon()
    // "Cancel" beside it is off too: the one that works, else the one that was pressed.
    const last = places.at(-1)
    const works = changes.find(({ target }) => target instanceof page.HTMLButtonElement && target.disabled && target.getAttribute('aria-busy') === 'true')?.target ?? (last?.pressed && off(last.element) ? last.element : null)
    if (works && page.performance.now() - pressedAt < 1000) { pressedAt = -Infinity; saySoon(works as HTMLElement) }
  }

  const watcher = new page.MutationObserver(look)
  watcher.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'inert', 'aria-busy'] })

  const onFocus = (event: FocusEvent) => {
    const element = event.target
    if (!(element instanceof page.HTMLElement) || element === document.body) return
    if (!placing) { lent = null; lost = null; seek = null }
    places = [...places.filter(place => place.element !== element || place.layer !== null), { element, layer: layerOf(element), headings: headingsOver(element), row: rowBefore(element), like: likeOf(element), pressed: false }].slice(-KEPT)
  }
  const onKey = (event: KeyboardEvent) => {
    byPointer = false
    // Before the browser's own Tab starts from the top.
    if (event.key === 'Tab' && lost !== null && timer !== undefined) { page.clearTimeout(timer); resolve() }
    lent = null; seek = null
  }
  const onPointer = () => { byPointer = true; lent = null; lost = null; seek = null }
  // Enter and the space bar click a button too.
  const onPress = (event: MouseEvent) => {
    pressedAt = page.performance.now()
    const last = places.at(-1)
    if (last && event.target instanceof page.Node && last.element.contains(event.target)) last.pressed = true
  }
  const listeners = [['focusin', onFocus], ['keydown', onKey], ['pointerdown', onPointer], ['click', onPress]] as const
  for (const [kind, heard] of listeners) document.addEventListener(kind, heard as EventListener, true)
  return () => {
    watcher.disconnect(); page.clearTimeout(timer); page.clearTimeout(waiting); said.remove(); lent = null
    for (const [kind, heard] of listeners) document.removeEventListener(kind, heard as EventListener, true)
  }
}

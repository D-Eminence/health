/**
 * The keyboard never falls out of the page. A browser that takes away the control somebody is on, or switches it off while an
 * answer is awaited, leaves the focus on the page itself: a screen reader says nothing, and the next Tab often starts again
 * from the top. Pages that know where the work goes on move the focus themselves, and they come first. Where none did, this puts it:
 *
 * - back on the button or box that was switched off, once it is on again, but never on a list that one key changes (a unit, a
 *   kind, a yes or no) when a key was pressed while it was away: that key would choose another answer, so the heading takes it;
 * - where a dialog, drawer or notice went away with the focus: on what had it before, also where that was drawn anew meanwhile;
 * - else on the heading the control stood under: the nearest one that is still there. In or under a long list that one may be
 *   screens away: then on the row it stood in, the one beside that where it went too, or the last one before it ("Show more"). Never on
 *   another control: whoever presses Enter twice must not act on the next patient.
 *
 * What is drawn anew is the same only if its words or its label, its address and the row it stands in are, and there is one of it. A place
 * put here counts as lost (`isLent`) until the person does something, so a page that moves the focus later still does. It never leaves the
 * dialog on top, and the screen stays where somebody went on reading. An Enter that follows at once, or is still held, was meant for what
 * was there before: it does nothing.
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
/** How often a page that is still reading its data is searched meanwhile. */
const SEEK_EVERY_MS = 250
/** An Enter so soon after the focus was put somewhere was meant for what was there before. */
const TWICE_MS = 500
/** How many places are remembered, and the last one of each dialog, drawer or notice besides. */
const KEPT = 12
const LAYER = '[role="dialog"],[role="alertdialog"],[data-notice]'
const ROW = 'li,tr,article,[role="row"],[role="listitem"]'
const HEADING = 'h1,h2,h3,h4,h5,h6'
const TYPED_IN = 'input:not([type=button],[type=submit],[type=checkbox],[type=radio]),textarea'
/** Keys that move the page under somebody who reads on. */
const READS_ON = /^(Arrow|Page|Home$|End$)/
/**
 * A control that one key changes at once, with nothing to see first: a unit, a kind, a yes or no. A key pressed while it was off was
 * meant for what was on the screen then, and on one of these it would choose another answer.
 */
const CHANGED_BY_KEY = 'select,input[type=radio],input[type=range],[role=radio],[role=option],[role=listbox],[role=spinbutton],[role=tab],[role=slider],[role=switch],[role=menuitemradio]'
/** What changes it: a letter, a digit or any single key, an arrow, Home, End, a page. */
const changesIt = (key: string) => READS_ON.test(key) || key.length === 1

interface Place {
  readonly element: HTMLElement
  /** The dialog, drawer or notice it stood in. */
  readonly layer: Element | null
  /** The headings it stood under, the nearest first. */
  readonly headings: readonly { readonly element: HTMLElement; readonly like: string }[]
  /** The row it stood in, else the last one of the list it stood below. */
  readonly row: HTMLElement | null
  /** Once that row is gone: the one after it, and the one before it. */
  beside: readonly (Node | null)[] | null
  readonly like: string
  /** Whether it was pressed while it had the focus: then it went because of that, and its like is another one. */
  pressed: boolean
}

let lent: Element | null = null
/** Whether the focus stands where it was put only because it was lost, and the person did nothing since. */
export const isLent = (element: Element | null): boolean => element !== null && element === lent

const words = (element: Element, most = 120) => (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, most)

/** A box's label, and what stands in it while it is empty. */
function labelOf(element: Element): string {
  const by = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => id && document.getElementById(id))
  const labels = [...by, ...Array.from((element as HTMLInputElement).labels ?? [])]
  return [...labels.map(label => label ? words(label) : ''), element.getAttribute('placeholder') ?? ''].join(' ').trim()
}
/** What tells a control or heading from the others, also once the page is drawn anew. An id made up for one drawing is none. */
function ownOf(element: Element): string {
  const type = /^[a-z-]+$/.exec(element.getAttribute('type') ?? '')
  return [element.tagName + (type ? `[type=${type[0]}]` : ''), element.getAttribute('role'), element.getAttribute('href'), element.getAttribute('name'),
    /^[a-z]/i.test(element.id) ? element.id : '', element.matches('input,select,textarea') ? labelOf(element) : words(element)].join('\n')
}
function likeOf(element: Element): string {
  const row = element.closest(ROW)
  return `${ownOf(element)}\n${row && row !== element ? words(row, 80) : ''}`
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
  /** With a finger: what the phone's own keyboard sends is no sign of somebody who moves by keyboard. */
  let byTouch = false
  /** Whether the person read on since they last pressed something or moved the focus: the screen is theirs then. */
  let reading = false
  let placing = false
  let placedAt = -Infinity
  let swallowed = false
  /** Whether a key was pressed while the place was lost: it went nowhere, and must not choose an answer on the way back. */
  let typedLost = false
  let timer: number | undefined
  let timerMs = 0
  let waiting: number | undefined
  const said = document.createElement('p')
  said.className = 'sr-only'
  said.setAttribute('role', 'status')
  document.body.append(said)
  /** When the person last pressed something: a list that reads itself again says nothing. */
  let pressedAt = -Infinity
  /** What the button said then: said again while it works, it would sound like the answer. */
  let pressedWords = ''
  /** The button whose words are said now. */
  let saying: HTMLElement | null = null
  const works = (control: Element) => off(control) || (control.getAttribute('aria-busy') === 'true' && control.getAttribute('aria-disabled') === 'true')
  function quiet() { page.clearTimeout(waiting); said.textContent = ''; saying = null }
  function saySoon(control: HTMLElement) {
    quiet()
    waiting = page.setTimeout(() => { if (shown(control) && works(control)) { said.textContent = words(control) === pressedWords ? 'Please wait' : words(control) || 'Please wait'; saying = control } }, SLOW_MS)
  }

  const layerOf = (element: Element) => element.closest(LAYER)
  /** The rows and headings before it, the nearest first, and those it stands in; not what is inside another row. */
  function* before(element: Element, layer: Element | null): Generator<HTMLElement> {
    for (let at: Element | null = element; at && at !== layer; at = at.parentElement) {
      if (at !== element && at.matches(`${HEADING},${ROW}`)) yield at as HTMLElement
      for (let one = at.previousElementSibling; one; one = one.previousElementSibling) {
        if (!one.matches(ROW)) yield* Array.from(one.querySelectorAll<HTMLElement>(`${HEADING},${ROW}`)).reverse()
        if (one.matches(`${HEADING},${ROW}`)) yield one as HTMLElement
      }
    }
  }
  function standsIn(element: HTMLElement): Pick<Place, 'layer' | 'headings' | 'row'> {
    const layer = layerOf(element), over: HTMLElement[] = []
    let row = element.closest<HTMLElement>(ROW)
    if (row && layerOf(row) !== layer) row = null
    let listOver = row !== null
    for (const one of before(element, layer)) {
      // The heading of another row says nothing of this one.
      const its = one.closest(ROW)
      const apart = its !== null && !its.contains(element)
      if ((apart && (listOver || its !== one)) || layerOf(one) !== layer || !shown(one)) continue
      // A heading after the list says that the list was over, and is the nearer one.
      if (!listOver) { if (apart) row = one; listOver = true }
      if (one.matches(HEADING) && over.push(one) === 6) break
    }
    return { layer, row, headings: over.map(heading => ({ element: heading, like: likeOf(heading) })) }
  }
  /** Whether the keyboard may go back on it: not on one that a key changes, where a key was pressed while it was away. */
  const mayPlace = (element: HTMLElement) => !typedLost || !element.matches(CHANGED_BY_KEY)
  const onScreen = (element: Element) => { const { top, bottom } = element.getBoundingClientRect(); return bottom > 0 && top < page.innerHeight }

  function put(to: HTMLElement, scrolls = true) {
    // Nothing under the dialog on top, which may have gone on without the one that closed over it.
    const top = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter(shown).at(-1)
    const element = !top || top.contains(to) || to.closest('[data-notice]') ? to : [...top.querySelectorAll<HTMLElement>(HEADING)].find(shown) ?? top
    // A phone's keyboard stays down, over the answer it would cover.
    if (byPointer && element.matches(TYPED_IN)) return
    if (!element.matches('a[href],button,input,select,textarea,summary,[tabindex]')) element.setAttribute('tabindex', '-1')
    placing = true
    element.focus({ preventScroll: byPointer || !scrolls })
    placing = false
    if (document.activeElement === element) { lent = element; placedAt = page.performance.now() }
  }
  /** The one control or heading drawn like it, in the same dialog or on the page. What nothing tells from others isn't found. */
  function drawnAnew(like: string, layer: Element | null): HTMLElement | null {
    const own = like.slice(0, like.lastIndexOf('\n')), kind = own.slice(0, own.indexOf('\n'))
    if (!own.slice(kind.length).trim()) return null
    const found = [...document.querySelectorAll<HTMLElement>(kind)].filter(element => ownOf(element) === own && layerOf(element) === layer && usable(element) && likeOf(element) === like)
    return found.length === 1 ? found[0]! : null
  }

  function resolve() {
    timer = undefined
    if (seek && page.performance.now() > seek.until) seek = null
    const sought = seek && drawnAnew(seek.like, null)
    if (sought && mayPlace(sought)) { lost = null; seek = null; put(sought, !reading); return }
    if (lost === null) return
    const from = lost
    let under = from
    if (shown(from.element)) {
      if (!off(from.element)) {
        lost = null
        // Where the browser never took it away nothing is put back. The answer may stand where the page has just scrolled to.
        if (document.activeElement === from.element) return
        if (mayPlace(from.element)) { put(from.element, false); return }
        // A key was pressed while it was off: on this one it would choose another answer. The heading above instead.
      } else if (from.element.getAttribute('aria-busy') === 'true') return
      // Off for good once its work is done: on to the heading. Else it may come on again.
      else if (!wasBusy) return
    } else {
      // Its own dialog, drawer or notice went with it: back to where the person was before.
      const layer = from.layer
      const before = layer && !shown(layer) ? [...places].reverse().find(place => place.layer !== layer && !layer.contains(place.element)) : undefined
      // What is under a dialog can't be read on; what is beside a notice can.
      if (before && usable(before.element) && mayPlace(before.element)) { lost = null; put(before.element, !reading || !layer!.matches('[data-notice]')); return }
      // Pressed, it went because of that: one like it is another one. Not pressed, the page was drawn anew around it.
      if (before || !from.pressed) {
        const was = before ?? from, in_ = was.layer && shown(was.layer) ? was.layer : null
        const again = drawnAnew(was.like, in_)
        if (again && mayPlace(again)) { lost = null; seek = null; put(again, !reading); return }
        if (!in_) seek ??= { like: was.like, until: page.performance.now() + SEEK_MS }
      }
      under = before ?? from
    }
    const layer = under.layer && shown(under.layer) ? under.layer : null
    const heading = under.headings.map(over => shown(over.element) ? over.element : drawnAnew(over.like, layer)).find(over => over !== null)
      // Another page by now: its own heading.
      ?? layer as HTMLElement | null ?? [...document.querySelectorAll<HTMLElement>('h1')].find(over => shown(over) && !layerOf(over))
    const row = heading && onScreen(heading) ? undefined : [under.row, ...under.beside ?? []].find((one): one is HTMLElement => one instanceof page.HTMLElement && one.matches(ROW) && shown(one))
    // Without any yet, the page is still coming: its next change looks again.
    if (row ?? heading) { lost = null; put((row ?? heading)!, !reading) }
    // Nothing to go to yet, and its own control is kept from it: look again at the next change of the page.
    else if (!mayPlace(from.element)) lost = from
  }
  function soon(ms: number) {
    if (timer !== undefined && timerMs <= ms) return
    page.clearTimeout(timer); timerMs = ms; timer = page.setTimeout(resolve, ms)
  }

  /** After every change of the page: is what had the focus gone, hidden or off? */
  function look(changes: readonly MutationRecord[]) {
    for (const place of places) {
      const { row } = place
      if (!row || row.isConnected || place.beside) continue
      const went = changes.find(({ removedNodes }) => Array.from(removedNodes).includes(row))
      place.beside = went ? [went.nextSibling, went.previousSibling] : []
    }
    if (saying && !(shown(saying) && works(saying))) quiet()
    if (lost === null) {
      const last = places.at(-1)
      const at = document.activeElement
      if (last && (nowhere() || at === last.element) && (!shown(last.element) || off(last.element))) { lost = last; wasBusy = last.element.getAttribute('aria-busy') === 'true' }
    }
    if (lost !== null) soon(SETTLE_MS)
    else if (seek !== null) soon(SEEK_EVERY_MS)
    // "Cancel" beside it is off too: the one that works, else the one that was pressed.
    const last = places.at(-1)
    const busy = changes.find(({ target }) => target instanceof page.HTMLButtonElement && works(target) && target.getAttribute('aria-busy') === 'true')?.target ?? (last?.pressed && off(last.element) ? last.element : null)
    if (busy && page.performance.now() - pressedAt < 1000) saySoon(busy as HTMLElement)
  }

  const watcher = new page.MutationObserver(look)
  watcher.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'inert', 'aria-busy'] })

  const onFocus = (event: FocusEvent) => {
    const element = event.target
    if (!(element instanceof page.HTMLElement) || element === document.body) return
    if (!placing) { lent = null; lost = null; seek = null; reading = false; typedLost = false }
    const kept = [...places.filter(place => place.element !== element), { element, ...standsIn(element), beside: null, like: likeOf(element), pressed: false }]
    places = kept.filter((place, at) => {
      // What an earlier page or dialog showed isn't kept; what is drawn anew under a dialog meanwhile is found by its like.
      if (!place.element.isConnected && (place.layer ? !place.layer.isConnected : layerOf(element) === null)) return false
      return kept.length - at <= KEPT || !kept.some((other, later) => later > at && other.layer === place.layer)
    })
  }
  const onKey = (event: KeyboardEvent) => {
    const { key } = event, on = document.activeElement
    // The space bar writes in a box, and Enter in a large one.
    const justPlaced = isLent(on) && page.performance.now() - placedAt < TWICE_MS
    swallowed = isLent(on) && (((key === 'Enter' && !on!.matches('textarea')) || (key === ' ' && !on!.matches(TYPED_IN))) && (event.repeat || justPlaced) && on!.matches('a[href],button,input,select,textarea,summary,[role]')
      // On a list the keyboard was just put back on, a key so soon was meant for what was on the screen before. A key held
      // down after that is somebody walking the list, and it works as always.
      || (justPlaced && changesIt(key) && !event.ctrlKey && !event.metaKey && !event.altKey && on!.matches(CHANGED_BY_KEY)))
    if (swallowed) { event.preventDefault(); event.stopPropagation(); return }
    // Only a key that could choose an answer, and only while the place is away: Escape or F5 takes nobody's place from them.
    if ((nowhere() || lost !== null) && changesIt(key) && !event.ctrlKey && !event.metaKey && !event.altKey) typedLost = true
    if (!byTouch || key === 'Tab') { byPointer = false; byTouch = false }
    // The space bar turns a page where it presses nothing.
    if (READS_ON.test(key) || (key === ' ' && !on?.matches('button,input,select,textarea,summary,[role]'))) reading = true
    // Before the browser's own Tab starts from the top.
    if (key === 'Tab' && lost !== null && timer !== undefined) { page.clearTimeout(timer); resolve() }
    lent = null; seek = null
  }
  // Firefox presses a button as the space bar comes up.
  const onKeyUp = (event: KeyboardEvent) => { if (swallowed) { swallowed = false; event.preventDefault() } }
  const onPointer = (event: PointerEvent) => { byPointer = true; byTouch = event.pointerType === 'touch'; lent = null; lost = null; seek = null; typedLost = false }
  const onMove = () => { reading = true }
  // Enter and the space bar click a button too.
  const onPress = (event: MouseEvent) => {
    pressedAt = page.performance.now()
    pressedWords = event.target instanceof page.Element ? words(event.target.closest('button') ?? said) : ''
    reading = false
    const last = places.at(-1)
    if (last && event.target instanceof page.Node && last.element.contains(event.target)) last.pressed = true
  }
  const listeners = [['focusin', onFocus], ['keydown', onKey], ['keyup', onKeyUp], ['pointerdown', onPointer], ['wheel', onMove], ['touchmove', onMove], ['click', onPress]] as const
  for (const [kind, heard] of listeners) document.addEventListener(kind, heard as EventListener, { capture: true, passive: kind === 'wheel' || kind === 'touchmove' })
  return () => {
    watcher.disconnect(); page.clearTimeout(timer); page.clearTimeout(waiting); said.remove(); lent = null
    for (const [kind, heard] of listeners) document.removeEventListener(kind, heard as EventListener, true)
  }
}

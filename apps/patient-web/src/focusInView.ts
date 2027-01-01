/**
 * The focus comes into view in Safari too. When a page gets longer or shorter in the same moment as the focus moves (a long
 * form is saved from its last line and gives way to a short page, a refusal appears at the top), Safari moves the focus and
 * then leaves the screen where it was: the person looks at the end of the page, or at nothing, and not at the title or the
 * box they are sent to. Reading the page's height first makes the browser settle the new layout, and `focus()` scrolls as it
 * should. Chromium does this by itself. A call that asks for no scrolling is left alone. It helps a focus that moves after the
 * page has changed; one moved first, before the page is drawn again, is as it was.
 * Safari scrolls a moment after `focus()`, and gives that up when the page gets shorter meanwhile, even by a line's width: what is
 * still out of view once the focus has moved is brought there at once, to the middle, as both browsers do. What had the focus
 * already, or doesn't take it, moves nothing in any browser, and nothing here: the person may have scrolled on since.
 */
export function keepFocusInView(page: Window & typeof globalThis): () => void {
  const elements = page.HTMLElement.prototype
  const before = elements.focus
  elements.focus = function focus(this: HTMLElement, options?: FocusOptions) {
    const had = page.document.activeElement === this
    if (!options?.preventScroll) void page.document.documentElement.scrollHeight
    before.call(this, options)
    if (options?.preventScroll || had || page.document.activeElement !== this) return
    const { top, bottom, height } = this.getBoundingClientRect()
    // Without a height it isn't shown, and there is nothing to bring into view.
    if (height > 0 && (bottom <= 0 || top >= page.innerHeight)) this.scrollIntoView({ block: 'center' })
  }
  return () => { elements.focus = before }
}

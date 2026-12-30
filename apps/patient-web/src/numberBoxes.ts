/**
 * A number box keeps what was typed. Browsers change the number in a focused `type="number"` box when the mouse wheel
 * turns over it, and by one for each press of the up or down key: an age typed as 63 was saved as another number after
 * scrolling down to Save. Here the wheel leaves the box first, so the page scrolls and the number stays, and the up and
 * down keys do nothing in it. The box's small arrows are hidden in index.css.
 */
function numberBox(target: EventTarget | null): HTMLInputElement | null {
  return target instanceof HTMLInputElement && target.type === 'number' ? target : null
}

function onWheel(event: Event): void {
  const box = numberBox(event.target)
  if (box && box === document.activeElement) box.blur()
}

function onKeyDown(event: KeyboardEvent): void {
  if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && numberBox(event.target)) event.preventDefault()
}

/** Listens before anything on the page does. Returns what takes the listeners off again. */
export function keepTypedNumbers(page: Window): () => void {
  page.addEventListener('wheel', onWheel, { capture: true, passive: true })
  page.addEventListener('keydown', onKeyDown, { capture: true })
  return () => {
    page.removeEventListener('wheel', onWheel, { capture: true })
    page.removeEventListener('keydown', onKeyDown, { capture: true })
  }
}

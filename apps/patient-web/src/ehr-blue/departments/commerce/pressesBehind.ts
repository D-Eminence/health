/** Long enough for the second tap of a double tap; too short for a press meant for the page behind. */
const DOUBLE_TAP_MS = 500

/**
 * As a drawer closes: the second tap of a double tap on Done would land on what was under it (the menu, on a phone), and
 * leave the page. Presses by hand do nothing for that long. The keyboard's go on: they land where the focus is.
 */
export function ignorePressesBehind() {
  const ignore = (event: MouseEvent) => {
    // A click the keyboard makes counts no presses.
    if (event.detail === 0) return
    event.preventDefault()
    event.stopPropagation()
  }
  // Taken now: a test's window has lost it by the time the timer ends.
  const stop = window.removeEventListener.bind(window)
  window.addEventListener('mousedown', ignore, true)
  window.addEventListener('click', ignore, true)
  setTimeout(() => {
    stop('mousedown', ignore, true)
    stop('click', ignore, true)
  }, DOUBLE_TAP_MS)
}

import { useEffect, useRef } from 'react'

/** How long after a press is let go its click may still come: a touch's click follows the touch. */
const CLICK_WAIT_MS = 300

/** A press that a page moving under it would lose: on something its click works. */
const pressable = (target: EventTarget | null) => target instanceof Element && target.closest('button, a') !== null

/**
 * Draws a change once no button or link is being pressed, at once where none is. A browser sends the click only where the
 * press began and ended on the same control: a line that comes or goes above a button meanwhile moves it away, the press
 * does nothing, and nothing says so. So an answer, or what leaving a field changes, is drawn when the press is over.
 */
export function useAfterPress(): (change: () => void) => void {
  const pressed = useRef(false)
  const waiting = useRef<(() => void)[]>([])
  useEffect(() => {
    let timer = 0
    const over = () => {
      pressed.current = false
      for (const change of waiting.current.splice(0)) change()
    }
    const overIn = (ms: number) => () => {
      if (!pressed.current) return
      window.clearTimeout(timer)
      timer = window.setTimeout(over, ms)
    }
    const [released, clicked] = [overIn(CLICK_WAIT_MS), overIn(0)]
    const down = (event: Event) => {
      // A press anywhere else: the one before it is over, though its end was never heard of.
      if (!pressable(event.target)) return released()
      window.clearTimeout(timer)
      pressed.current = true
    }
    const starts = ['pointerdown', 'mousedown']
    const ends = ['pointerup', 'pointercancel', 'mouseup', 'dragend', 'contextmenu']
    for (const type of starts) document.addEventListener(type, down, true)
    for (const type of ends) document.addEventListener(type, released, true)
    document.addEventListener('click', clicked, true)
    window.addEventListener('blur', released)
    return () => {
      window.clearTimeout(timer)
      for (const type of starts) document.removeEventListener(type, down, true)
      for (const type of ends) document.removeEventListener(type, released, true)
      document.removeEventListener('click', clicked, true)
      window.removeEventListener('blur', released)
    }
  }, [])
  return useRef((change: () => void) => { if (pressed.current) waiting.current.push(change); else change() }).current
}

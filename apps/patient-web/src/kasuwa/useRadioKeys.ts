import { useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'

/** The keys that move a one-of choice, and where each goes from `at` of `count`. */
const RADIO_KEYS: Readonly<Record<string, (at: number, count: number) => number>> = {
  ArrowRight: (at, count) => (at + 1) % count, ArrowDown: (at, count) => (at + 1) % count,
  ArrowLeft: (at, count) => (at - 1 + count) % count, ArrowUp: (at, count) => (at - 1 + count) % count,
  Home: () => 0, End: (_, count) => count - 1,
}

/**
 * The keyboard of a one-of choice made of buttons (role radio in a radiogroup), as the ARIA radio group pattern says: one
 * Tab stop, the chosen option (the first while none is), and the arrow keys, Home and End move the choice and the focus
 * with it. Gives what goes on the button of each option of `values`, by its place.
 */
export function useRadioKeys<T>(values: readonly T[], value: T | null, onChange: (value: T) => void) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const stop = Math.max(0, values.findIndex(option => option === value))
  return (index: number) => ({
    ref: (element: HTMLButtonElement | null) => { buttons.current[index] = element },
    tabIndex: index === stop ? 0 : -1,
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      const to = RADIO_KEYS[event.key]
      if (!to) return
      event.preventDefault()
      const next = to(index, values.length)
      onChange(values[next]!)
      buttons.current[next]?.focus()
    },
  })
}

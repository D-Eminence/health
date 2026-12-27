import { useCallback, useRef, useState } from 'react'

/**
 * One request at a time on a sign-up page. `busy` turns the buttons off, but a second tap can arrive before the page
 * has redrawn them (a double tap on a phone, or Go on the keyboard and a tap together), and every sign-up, code sent
 * and code checked counts against the network's limit. `hold` decides at once, outside React's state: it answers
 * false while a request is running, and the caller then sends nothing. `release` ends the hold when the answer is in.
 */
export function useOneRequest() {
  const [busy, setBusy] = useState(false)
  const held = useRef(false)
  const hold = useCallback(() => {
    if (held.current) return false
    held.current = true
    setBusy(true)
    return true
  }, [])
  const release = useCallback(() => {
    held.current = false
    setBusy(false)
  }, [])
  return { busy, hold, release }
}

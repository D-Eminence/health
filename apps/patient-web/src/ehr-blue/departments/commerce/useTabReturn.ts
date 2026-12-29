import { useEffect, useRef } from 'react'

/**
 * Runs `again` when the person comes back to this tab or window. Coming back often says so twice (the tab is shown, then
 * takes focus), so it runs once for both.
 */
export function useTabReturn(again: () => void) {
  const latest = useRef(again)
  useEffect(() => { latest.current = again })
  useEffect(() => {
    let last = -Infinity
    const back = () => {
      if (document.visibilityState === 'hidden' || performance.now() - last < 500) return
      last = performance.now()
      latest.current()
    }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back) }
  }, [])
}

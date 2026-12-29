import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAfterPress } from '../../clinical/parts/afterPress'

/**
 * Waits for an answer, and gives it on once no button or link is being pressed (useAfterPress): the screen it opens would move
 * the button away under the press, which then does nothing. What is still to be done with an answer goes on where the page was
 * left meanwhile, by that same press or before it: a Health ID that was made still goes on its own sale.
 */
export function useAnswers() {
  const afterPress = useAfterPress()
  const here = useRef(true)
  const held = useRef(new Set<() => void>())
  useLayoutEffect(() => {
    const waiting = held.current
    here.current = true
    return () => { here.current = false; for (const go of waiting) go() }
  }, [])
  return useCallback(<T,>(asked: Promise<T>): Promise<T> => asked.finally(() => new Promise<void>(resolve => {
    if (!here.current) { resolve(); return }
    const go = () => { held.current.delete(go); resolve() }
    held.current.add(go)
    afterPress(go)
  })), [afterPress])
}

import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { PdfLost } from './printPaper'

/*
 * What a page says of a paper that wasn't printed: the browser refused it, or its tab was closed before its PDF was made.
 * The browser doesn't tell whether a paper came out of the printer, nor when someone cancelled the print: then nothing is said.
 */

export const NOT_PRINTED_CLOSED = 'Not printed: its tab was closed before the paper was ready. Print it again.'
export const NOT_PRINTED_AGAIN = 'Not printed. Print it again.'

/**
 * For a page with a Print button. Call `tell` in the press and give what it returns to the print; `notPrinted` is the line that
 * says it, for beside that button (on a row of its own among the buttons of a bar). An earlier press says nothing over a later one.
 */
export function useNotPrinted(): { readonly tell: (onLost?: () => void) => (what: PdfLost) => void; readonly notPrinted: ReactNode } {
  const [said, setSaid] = useState('')
  const press = useRef(0)
  const tell = useCallback((onLost?: () => void) => {
    const mine = press.current += 1
    setSaid('')
    return (what: PdfLost) => {
      // 'page': its PDF couldn't be made, so the page prints itself after all.
      if (what === 'page' || press.current !== mine) return
      setSaid(what === 'closed' ? NOT_PRINTED_CLOSED : NOT_PRINTED_AGAIN)
      onLost?.()
    }
  }, [])
  // There from the start, as a screen reader reads out what changes in it; while empty it takes no room, and no gap.
  return { tell, notPrinted: <div role="status" data-not-printed="" className={said ? 'basis-full print:hidden' : 'sr-only'}>
    {said ? <p className="m-0 text-[14px] font-medium text-danger-ink">{said}</p> : null}</div> }
}

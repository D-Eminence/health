import { useCallback, useRef } from 'react'
import type { Bill, CommerceResult } from './api'
import { useCommerceRead } from './useCommerceRead'

/** Of the bill shown and one that answers later, the one to show: a slow reading never puts an older version back. */
export const newerBill = (shown: Bill | null, next: Bill): Bill => shown?.id === next.id && shown.version > next.version ? shown : next

/**
 * One bill read for the page that shows it (useCommerceRead), whose readings and copies saved here only ever move it on:
 * `replace` puts one in place unless a newer one is there, and answers the one that is. `given` is the copy to start from.
 */
export function useBillRead(key: string | null, loader: (signal: AbortSignal) => Promise<CommerceResult<Bill>>, given: Bill | null = null) {
  const newest = useRef(given)
  const keep = useCallback((next: Bill) => (newest.current = newerBill(newest.current, next)), [])
  const read = useCommerceRead<Bill>(key, async signal => {
    const result = await loader(signal)
    return result.ok ? { ok: true, data: keep(result.data) } : result
  })
  const put = read.replace
  const replace = useCallback((next: Bill): Bill => { const bill = keep(next); put(bill); return bill }, [keep, put])
  return { ...read, replace }
}

import { useCallback, useSyncExternalStore } from 'react'
import { staffSessionGeneration } from '../../../staff/session'
import type { PaymentInput } from './api'

/**
 * The payments sent whose answer never came, by bill, kept while the page is open: closing the payment drawer must not
 * forget them, or the bill's money could be asked for a second time. In this module's memory only, for the staff session
 * that sent them; never stored.
 */

/** One payment as sent: what it was, its Idempotency-Key, what the bill held before it, and the change its cash called for. */
export interface Attempt {
  readonly payment: PaymentInput; readonly key: string; readonly known: ReadonlySet<string>; readonly change: number | null
}
interface Held { readonly generation: number; readonly attempts: readonly Attempt[]; /** The bill has not been read since. */ readonly unread: boolean }

const held = new Map<string, Held>()
const listeners = new Set<() => void>()
const NONE: readonly Attempt[] = []
const keyOf = (facilityId: string, billId: string) => `${facilityId}|${billId}`

function current(facilityId: string, billId: string): Held | null {
  const entry = held.get(keyOf(facilityId, billId))
  return entry && entry.generation === staffSessionGeneration() ? entry : null
}
function put(facilityId: string, billId: string, next: Held | null) {
  // What an earlier session sent is not this one's to see.
  for (const [key, entry] of held) if (entry.generation !== staffSessionGeneration()) held.delete(key)
  if (next) held.set(keyOf(facilityId, billId), next)
  else held.delete(keyOf(facilityId, billId))
  listeners.forEach(listener => listener())
}

export const unansweredOn = (facilityId: string, billId: string): readonly Attempt[] => current(facilityId, billId)?.attempts ?? NONE
/** Whether a payment on this bill was sent and not answered, and the bill has not been read since: nobody knows if it was saved. */
export const notKnownYet = (facilityId: string, billId: string): boolean => current(facilityId, billId)?.unread ?? false

export function holdUnanswered(facilityId: string, billId: string, attempt: Attempt) {
  put(facilityId, billId, { generation: staffSessionGeneration(), attempts: [...unansweredOn(facilityId, billId), attempt], unread: true })
}
/** The bill was read and does not hold them: said as not saved, but still looked for, as one may land late. */
export function billReadSince(facilityId: string, billId: string) {
  const entry = current(facilityId, billId)
  if (entry?.unread) put(facilityId, billId, { ...entry, unread: false })
}
export function forgetUnanswered(facilityId: string, billId: string) {
  if (current(facilityId, billId)) put(facilityId, billId, null)
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
/** `notKnownYet`, for the page behind the payment drawer. */
export function useNotKnownYet(facilityId: string | null | undefined, billId: string): boolean {
  return useSyncExternalStore(subscribe, useCallback(() => Boolean(facilityId) && notKnownYet(facilityId!, billId), [facilityId, billId]))
}

import { useSyncExternalStore } from 'react'

/**
 * Whether Health ID bills a test another facility referred here (hid-system 0184), and takes a lab work item as a bill's
 * basis. No answer says so by itself: a bill that carries `referral` (also null) comes from a server that does, and one
 * without it from an earlier one, so the last bill read teaches it. Null until then: nothing new is offered.
 */
let served: boolean | null = null
const listeners = new Set<() => void>()

export function learnReferredBilling(value: boolean): void {
  if (served === value) return
  served = value
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const now = () => served
export const useReferredBilling = (): boolean | null => useSyncExternalStore(subscribe, now, now)
/** For tests: forget what was learned, as a new page would. */
export function forgetReferredBilling(): void {
  served = null
  for (const listener of listeners) listener()
}

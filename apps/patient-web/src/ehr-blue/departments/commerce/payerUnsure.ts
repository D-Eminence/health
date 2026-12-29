import { useCallback, useSyncExternalStore } from 'react'
import { staffSessionGeneration } from '../../../staff/session'

/**
 * The bills whose choice of payer was sent and not answered, and that couldn't be read since: nobody knows who pays them,
 * so no page says that the patient does. Kept while the page is open, for the staff session that sent it, and never
 * stored; a bill read again settles it.
 */
const held = new Map<string, { readonly generation: number; readonly loss: number }>()
const listeners = new Set<() => void>()
let losses = 0
const keyOf = (facilityId: string, billId: string) => `${facilityId}|${billId}`
const changed = () => listeners.forEach(listener => listener())

export const payerUnsure = (facilityId: string, billId: string): boolean => held.get(keyOf(facilityId, billId))?.generation === staffSessionGeneration()
export function holdPayerUnsure(facilityId: string, billId: string): void {
  losses += 1
  held.set(keyOf(facilityId, billId), { generation: staffSessionGeneration(), loss: losses })
  changed()
}
/** To pass to `settlePayer`, taken as a reading is asked for: one asked for before the answer was lost settles nothing. */
export const payerLosses = (): number => losses
export function settlePayer(facilityId: string, billId: string, asked = losses): void {
  const entry = held.get(keyOf(facilityId, billId))
  if (!entry || entry.loss > asked) return
  held.delete(keyOf(facilityId, billId))
  changed()
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export function usePayerUnsure(facilityId: string | null | undefined, billId: string): boolean {
  return useSyncExternalStore(subscribe, useCallback(() => Boolean(facilityId) && payerUnsure(facilityId!, billId), [facilityId, billId]))
}
/** For tests: forget them all, as a new page would. */
export function forgetPayerUnsure(): void { held.clear(); changed() }

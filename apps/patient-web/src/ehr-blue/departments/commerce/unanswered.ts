import { useCallback, useSyncExternalStore } from 'react'
import { staffSessionGeneration } from '../../../staff/session'
import { commerce, type Bill, type CommerceResult, type Payment, type PaymentInput } from './api'
import { payerLosses, settlePayer } from './payerUnsure'

/**
 * The payments sent whose answer never came, by bill, kept while the page is open: closing the payment drawer must not
 * forget them, or the bill's money could be asked for a second time. In this module's memory only, for the staff session
 * that sent them; never stored. A page reads its bill with `readBill`, which settles them on what it finds.
 */

/** One payment as sent: what it was, its Idempotency-Key, what the bill held before it, the cash given and the change it called for. */
export interface Attempt {
  readonly payment: PaymentInput; readonly key: string; readonly known: ReadonlySet<string>
  readonly given: number | null; readonly change: number | null
}
interface Held { readonly generation: number; readonly attempts: readonly Attempt[]; /** The bill has not been read since. */ readonly unread: boolean
  /** How many answers had been lost when this one was: only a reading asked for after that says whether it was saved. */
  readonly loss: number
}

const held = new Map<string, Held>()
const listeners = new Set<() => void>()
let losses = 0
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

/**
 * Keeps one sent in the staff session `sentIn`; one whose session has ended since is nobody's to see. The same payment
 * sent again (its key) takes the place of the try before it: the amount given may have been put right, and the change is
 * for the last one.
 */
export function holdUnanswered(facilityId: string, billId: string, attempt: Attempt, sentIn: number) {
  if (sentIn !== staffSessionGeneration()) return
  losses += 1
  put(facilityId, billId, { generation: sentIn, attempts: [...unansweredOn(facilityId, billId).filter(({ key }) => key !== attempt.key), attempt], unread: true, loss: losses })
}
/**
 * The bill was read and does not hold them: said as not saved, but still looked for, as one may land late. Not one sent
 * on an earlier version of the bill: the server refuses it now, so an equal payment made later is not it.
 */
export function billReadSince(facilityId: string, bill: Bill) {
  const entry = current(facilityId, bill.id)
  if (!entry) return
  const attempts = entry.attempts.filter(({ payment }) => payment.expectedVersion === undefined || payment.expectedVersion >= bill.version)
  if (entry.unread || attempts.length < entry.attempts.length) put(facilityId, bill.id, attempts.length ? { ...entry, attempts, unread: false } : null)
}
export function forgetUnanswered(facilityId: string, billId: string) {
  if (current(facilityId, billId)) put(facilityId, billId, null)
}

/**
 * Whether a bill holds this payment: one it did not hold before, the same way, for the same amount and with the same
 * reference (an HMO cover: the same HMO and approval code). Its receipt when it is a payment. `undone` looks for one
 * that was cancelled or refunded since instead.
 */
export function findPayment(bill: Bill, { payment, known }: Attempt, undone = false): { readonly made: Payment | null } | null {
  const same = (reference: string | null | undefined) => (reference ?? '').trim().toLowerCase() === (payment.reference ?? '').trim().toLowerCase()
  if (payment.method === 'hmo') {
    return (bill.hmoCovers ?? []).some(cover => !known.has(cover.id) && (cover.status === 'cancelled') === undone && cover.hmoId === payment.hmoId
      && cover.amountKobo === payment.amountKobo && same(cover.approvalCode)) ? { made: null } : null
  }
  const made = bill.payments.find(entry => !known.has(entry.id) && entry.voided === undone && entry.method === payment.method
    && entry.amountKobo === payment.amountKobo && same(entry.reference))
  return made ? { made } : null
}

/**
 * Which of the payments sent a bill holds. Two can look the same there and differ in the cash given: the one with the
 * paper receipt number the bill has, else the one sent last.
 */
export function findSent(bill: Bill, attempts: readonly Attempt[], undone = false): { readonly sent: Attempt; readonly made: Payment | null } | null {
  const found = [...attempts].reverse().flatMap(sent => { const on = findPayment(bill, sent, undone); return on ? [{ sent, made: on.made }] : [] })
  const samePaper = ({ sent, made }: (typeof found)[number]) => made?.paperReceiptNumber === undefined
    || (made.paperReceiptNumber ?? '').trim() === (sent.payment.paperReceiptNumber ?? '').trim()
  return found.find(samePaper) ?? found[0] ?? null
}

/** Whether a bill holds one of these, also one cancelled or refunded since. */
const holdsOneOf = (bill: Bill, attempts: readonly Attempt[]) => attempts.some(sent => findPayment(bill, sent) ?? findPayment(bill, sent, true))
/** Whether one of the payments sent on this bill whose answer never came is on it, as it is here. */
export const hasLanded = (facilityId: string, bill: Bill): boolean => holdsOneOf(bill, unansweredOn(facilityId, bill.id))
/** Whether nobody was told yet how a payment on this bill ended: not known, or on the bill as it is here (it may have landed late). */
export function notShownYet(facilityId: string, bill: Bill): boolean {
  const entry = current(facilityId, bill.id)
  return entry !== null && (entry.unread || holdsOneOf(bill, entry.attempts))
}

/** Reads a bill for the page that shows it: what it holds is then known, so the page no longer says that it isn't. */
export async function readBill(facilityId: string, billId: string, signal?: AbortSignal): Promise<CommerceResult<Bill>> {
  const asked = losses
  const payerAsked = payerLosses()
  const result = await (signal ? commerce.bill(facilityId, billId, signal) : commerce.bill(facilityId, billId))
  if (result.ok) settlePayer(facilityId, billId, payerAsked)
  const entry = current(facilityId, billId)
  // One lost after this reading was asked for stays: only the payment drawer, or a later reading, may settle it.
  if (!result.ok || !entry || entry.loss > asked) return result
  if (holdsOneOf(result.data, entry.attempts)) forgetUnanswered(facilityId, billId)
  else billReadSince(facilityId, result.data)
  return result
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
/** `notKnownYet`, for the page behind the payment drawer. */
export function useNotKnownYet(facilityId: string | null | undefined, billId: string): boolean {
  return useSyncExternalStore(subscribe, useCallback(() => Boolean(facilityId) && notKnownYet(facilityId!, billId), [facilityId, billId]))
}
/** Whether a payment on this bill is still being looked for: not known yet, or not on the bill when it was last read. */
export function useStillLookedFor(facilityId: string, billId: string): boolean {
  return useSyncExternalStore(subscribe, useCallback(() => unansweredOn(facilityId, billId).length > 0, [facilityId, billId]))
}

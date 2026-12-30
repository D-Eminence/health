import type { Bill, BillStatus } from './api'
import { billingOnly } from './served'

/**
 * What a bill's money means at the counter. The server calls a bill `paid` as soon as nothing is left to collect, also
 * while a transfer on it still waits for someone to confirm that the money arrived (`pendingCheckKobo`, BILL-1), and it
 * calls a counter sale `unpaid` again once its payment was given back. Read here once, so no page calls waiting money
 * paid and none asks for a refunded sale's money again.
 */

export const WAITING_FOR_CHECK = 'Waiting for check'
/** Who can confirm a transfer (billing.payment.confirm is an administrator's and a billing officer's). */
export const WHO_CONFIRMS = 'An administrator or a billing officer checks the bank account and confirms the money arrived, not the person who recorded it.'
export const KEEP_THE_ITEMS = 'Don’t give the items yet.'
export const DONT_ASK_AGAIN = 'The money was given back. Don’t ask for payment again.'

type Waiting = Pick<Bill, 'pendingCheckKobo'> & { readonly status: BillStatus; readonly payments?: Bill['payments'] }

/** The money recorded on a bill that nobody has confirmed yet; 0 on a cancelled bill. */
export function waitingForCheckKobo(bill: Waiting): number {
  if (bill.status === 'void') return 0
  const listed = (bill.payments ?? []).filter(payment => !payment.voided && payment.status === 'pending_check')
    .reduce((sum, payment) => sum + payment.amountKobo, 0)
  return Math.max(bill.pendingCheckKobo ?? 0, listed)
}

/** Paid for, with nothing waiting to be checked: only then may a sale's items be given. */
export function billCleared(bill: Waiting): boolean {
  return bill.status === 'paid' && waitingForCheckKobo(bill) === 0
}

const REFUND_REASON = /^\s*refund:/i
/** All that was paid on a bill was given back as a refund, not only cancelled as recorded by mistake. */
export function moneyGivenBack(bill: Bill): boolean {
  return bill.paidKobo === 0 && bill.payments.length > 0 && bill.payments.every(payment => payment.voided)
    && bill.payments.some(payment => REFUND_REASON.test(payment.voidReason ?? ''))
}
/**
 * A counter sale whose whole payment was given back. The server says `unpaid` with the full price due; nobody is to pay
 * it again. Not one whose lines were changed since (part of the sale was kept, and that part is owed), nor one whose
 * payment was cancelled as recorded by mistake.
 */
export function refundedSale(bill: Bill): boolean {
  return bill.counter === true && bill.status !== 'void' && bill.status !== 'paid' && moneyGivenBack(bill)
    && waitingForCheckKobo(bill) === 0 && (bill.waivedKobo ?? 0) === 0 && (bill.hmoCoveredKobo ?? 0) === 0
    && !bill.lines.some(line => line.cancelled)
}

/**
 * The payment a sale's receipt is for: the latest money taken that was not cancelled, the one `receiptNumber` names. Asked
 * for no payment, the server gives the latest one of all, also when it was given back. Undefined when no money was kept.
 */
export function keptPaymentId(bill: Bill): string | undefined {
  const kept = bill.payments.filter(payment => !payment.voided && payment.method !== 'waiver')
  return (kept.find(payment => payment.receiptNumber && payment.receiptNumber === bill.receiptNumber) ?? kept.at(-1))?.id
}

/** Whether a bill's one word is "Waiting for check": what was recorded on it is all still to be confirmed. */
export function onlyWaiting(bill: Bill): boolean {
  return waitingForCheckKobo(bill) > 0 && (bill.dueKobo === 0 || bill.paidKobo === 0)
}

/** Where a bill opens in Payments: Finance's page for a billing role, the pharmacy's for its own staff. */
export function paymentsHref(permissions: readonly string[], billId: string): string {
  return `${billingOnly(permissions) ? '/provider/payments' : '/provider/pharmacy/payments'}?bill=${encodeURIComponent(billId)}`
}

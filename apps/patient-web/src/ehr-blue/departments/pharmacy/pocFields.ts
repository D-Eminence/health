import type { Bill, CatalogueForm, OutsideOrder, PaymentSettings, WorkItemBill } from '../commerce/api'
import { waitingForCheckKobo } from '../commerce/billState'
import type { DrugForm } from './drugForm'

/*
 * What a pharmacy or lab work item carries of point of care (docs/POINT_OF_CARE_SPEC.md §3–§5), read without any
 * request: its bill summary, stock on hand and the outside order it came with. Pharmacy sends `bill` on the facility's
 * own prescriptions (hid-system BILL-1, pharmacy-api); the Lab sends none of them yet, and nothing sends stock or the
 * outside order yet. Each is read only where it arrives.
 */

/** A work item's stock on hand (§5), or null when Pharmacy sends none. */
export interface WorkItemStock { readonly onHand: number; readonly unit: string }

/** The point-of-care fields a pharmacy or lab work item may carry (§3, §4, §5); each absent where the backend sends none. */
interface PointOfCareFields { readonly bill?: WorkItemBill; readonly stock?: WorkItemStock | null; readonly outside?: OutsideOrder | null }

/** The bill summary on a work item: undefined when the backend sends none at all (payments not on), null when not billed. */
export function billOf(item: object): WorkItemBill | undefined {
  return (item as PointOfCareFields).bill
}
export function stockOf(item: object): WorkItemStock | null {
  return (item as PointOfCareFields).stock ?? null
}
export function outsideOf(item: object): OutsideOrder | null {
  return (item as PointOfCareFields).outside ?? null
}

/** Whether a bill holds the work back: unpaid or part paid. Paid, deferred, cancelled or none: no. */
export function billOwing(bill: WorkItemBill | undefined): boolean {
  return Boolean(bill && (bill.status === 'unpaid' || bill.status === 'part_paid'))
}

/**
 * Whether work that waits for payment still waits: owed, or recorded as a transfer nobody has confirmed yet (the server
 * refuses it PAYMENT_PENDING_CHECK until then). A bill with only that left has nothing to take.
 */
export function billHoldsWork(bill: WorkItemBill | undefined): boolean {
  return billOwing(bill) || Boolean(bill && bill.status === 'paid' && waitingForCheckKobo(bill) > 0)
}

/** The bill summary a full bill makes; the money waiting to be checked only where some is. */
export function summaryOf(bill: Bill): NonNullable<WorkItemBill> {
  const waiting = waitingForCheckKobo(bill)
  return { billId: bill.id, status: bill.status, dueKobo: bill.dueKobo, receiptNumber: bill.receiptNumber ?? null, ...(waiting > 0 ? { pendingCheckKobo: waiting } : {}) }
}

/**
 * Whether this session takes payment at the counter here (2A): the payment setup the facility answered has the counter
 * take payment (counter, or either), never a form default, and the role records payments. Before the setup is read, or
 * where it says the cashier, no.
 */
export function counterTakesPayment(settings: PaymentSettings | null | undefined, permissions: readonly string[]): boolean {
  return Boolean(settings) && settings!.wherePaid !== 'cashier' && permissions.includes('billing.payment.record')
}

/** A bill as Take payment at the counter last left it, kept over the work item's own until that says something new. */
export interface TakenBill {
  /** The work item's summary when the payment was taken: while it still says this, `after` is what the bill now is. */
  readonly before: NonNullable<WorkItemBill>
  readonly after: NonNullable<WorkItemBill>
}

/** The bill to show for a work item: as a payment taken here left it, until the work item's own summary has moved on. */
export function billNow(bill: WorkItemBill | undefined, taken: ReadonlyMap<string, TakenBill>): WorkItemBill | undefined {
  const kept = bill ? taken.get(bill.billId) : undefined
  return kept && bill && kept.before.status === bill.status && kept.before.dueKobo === bill.dueKobo ? kept.after : bill
}

/** Whether payment comes before the work here, for this kind of work. */
export function paysFirst(settings: PaymentSettings | null | undefined, source: 'pharmacy' | 'lab'): boolean {
  return Boolean(settings?.payBefore[source])
}

/** The price list's form, as the drawn tiles name it. */
export function drugFormFromCatalogue(form: CatalogueForm | string | null | undefined): DrugForm {
  switch (form) {
    case 'liquid': return 'syrup'
    case 'tablet': case 'capsule': case 'injection': case 'cream': case 'inhaler': case 'drops': return form
    default: return 'other'
  }
}

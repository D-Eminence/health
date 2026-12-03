import { CalendarCheck, HandCoins, SlidersHorizontal, Tags, Wallet } from 'lucide-react'
import type { StaffSession } from '../../../staff/api'
import { productHere } from '../../frame/product'
import type { EhrBluePage } from '../types'
import { EndOfDay } from './EndOfDay'
import { Payments } from './Payments'
import { PaymentSetup } from './PaymentSetup'
import { PriceList } from './PriceList'
import { BillingHidden } from './BillingHidden'
import { pointOfCareShown } from './served'

/**
 * Patient billing (hid-system BILL-1, on docs/POINT_OF_CARE_SPEC.md), under Finance: Payments (with Outstanding
 * balances), Take payment, Price list, End of day and Payment setup. A hospital lists them in its sidebar; the Lab,
 * Pharmacy and Migrate sites list them too (frame/product.ts FINANCE_SITES), each by financeListedHere. They show at the
 * demo facilities, and at any facility whose billing routes answer (served.ts); until then each address says why
 * (BillingHidden.tsx). A read that answers 404 says "Billing is not switched on at this facility yet" and saves nothing.
 */
export const COMMERCE_PATHS = ['payments', 'take-payment', 'price-list', 'end-of-day', 'payment-setup'] as const

const icon = (I: typeof Wallet) => <I aria-hidden strokeWidth={1.8} />

/**
 * Permissions of staff whose own department's menu already holds these pages (Pharmacy: Sales & receipts, Products &
 * prices, Till / End of day, Settings). For them Finance is not listed in the sidebar; its addresses still open.
 * Hospital finance staff keep it: anyone who confirms transfers or manages every cashier's day.
 */
export const COUNTER_MENU_PERMISSIONS: string[] = ['pharmacy.work-item.read', 'pharmacy.walk-in.create']
const FINANCE_PERMISSIONS: readonly string[] = ['billing.payment.confirm', 'billing.shift.manage']
/** Whether a hospital's sidebar (the EHR site, and the Migrate site, which follows it) lists Finance for this session. */
export const financeListed = (session: StaffSession) => {
  const held = session.actor.facility?.permissions ?? []
  return FINANCE_PERMISSIONS.some(permission => held.includes(permission)) || !COUNTER_MENU_PERMISSIONS.some(permission => held.includes(permission))
}

/**
 * The lab's and the pharmacy's own work. Staff who hold any of these, administrators among them, keep their own
 * department's money pages on the Lab and Pharmacy sites (Till / End of day, Settings, Tests & prices, Products &
 * prices), as before.
 */
export const COUNTER_WORK_PERMISSIONS: readonly string[] = ['lab.work-item.read', 'pharmacy.work-item.read', 'pharmacy.walk-in.create']

/**
 * Whether Finance is listed for this session on the site it is on. The EHR and Migrate sites: financeListed, as the
 * hospital's sidebar always had it. The Lab and Pharmacy sites: only for a session holding none of the lab's or the
 * pharmacy's work (a cashier or a billing officer), whose menu then lists Finance in place of the department's own
 * money pages (counterPageListed), so nothing is listed twice under two names.
 */
export function financeListedHere(session: StaffSession): boolean {
  const product = productHere(session)
  if (product !== 'lab' && product !== 'pharmacy') return financeListed(session)
  const held = session.actor.facility?.permissions ?? []
  return !COUNTER_WORK_PERMISSIONS.some(permission => held.includes(permission))
}

/**
 * Whether a lab's or pharmacy's own money page (Till / End of day, Payment setup) is listed: not where Finance lists the
 * facility's own, the same page under another name. Its address still opens.
 */
export const counterPageListed = (session: StaffSession): boolean => !financeListedHere(session)

/**
 * Whether a lab's or pharmacy's own price list (Tests & prices, Products & prices) is listed: everywhere but the Lab and
 * Pharmacy sites for a session whose menu lists Finance's Price list there. In a hospital it stays, as before.
 */
export const counterPriceListListed = (session: StaffSession): boolean => {
  const product = productHere(session)
  return (product !== 'lab' && product !== 'pharmacy') || !financeListedHere(session)
}

// Partial, never sample, which would change who may open them. BILL-1 is hid-system migrations 0157-0162.
export const commercePages: EhrBluePage[] = [
  { path: 'payments', group: 'Finance', label: 'Payments', permission: 'billing.bill.read', status: 'partial', icon: icon(Wallet), element: <Payments />, listed: financeListedHere, visible: pointOfCareShown, whyHidden: <BillingHidden label="Payments" /> },
  // Payments opened on its To pay tab with the search ready: find the bill, then Take payment on it (the same drawer).
  { path: 'take-payment', group: 'Finance', label: 'Take payment', permission: 'billing.payment.record', status: 'partial', icon: icon(HandCoins), element: <Payments takePayment />, listed: financeListedHere, visible: pointOfCareShown, whyHidden: <BillingHidden label="Take payment" /> },
  { path: 'price-list', group: 'Finance', label: 'Price list', permission: 'billing.catalogue.read', status: 'partial', icon: icon(Tags), element: <PriceList />, listed: financeListedHere, visible: pointOfCareShown, whyHidden: <BillingHidden label="Price list" /> },
  // Opening and closing a day is billing.shift.own; those who see every day (billing.shift.manage, an administrator) see
  // the overview even without a day of their own.
  { path: 'end-of-day', group: 'Finance', label: 'End of day', permission: 'billing.shift.own', orPermissions: ['billing.shift.manage'], status: 'partial', icon: icon(CalendarCheck), element: <EndOfDay />, listed: financeListedHere, visible: pointOfCareShown, whyHidden: <BillingHidden label="End of day" /> },
  { path: 'payment-setup', group: 'Finance', label: 'Payment setup', permission: 'billing.settings.manage', status: 'partial', icon: icon(SlidersHorizontal), element: <PaymentSetup />, listed: financeListedHere, visible: pointOfCareShown, whyHidden: <BillingHidden label="Payment setup" /> },
]

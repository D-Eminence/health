import { counterPageListed, counterPriceListListed } from '../commerce/page'
import { Navigate, useLocation } from 'react-router-dom'
import { CalendarCheck, PackageOpen, ReceiptText, ShoppingBag, SlidersHorizontal, Tags, Wallet } from 'lucide-react'
import { useStaff } from '../../../staff/App'
import type { EhrBluePage } from '../types'
import { pageAllowed } from '../../frame/pageAccess'
import { useBluePage } from '../../frame/pageContext'
import { productOf } from '../../frame/product'
import { DeptUnavailable } from '../parts/DeptPage'
import { PillIcon } from '../parts/icons'
import { useDeptAccess } from '../parts/access'
import { EndOfDay } from '../commerce/EndOfDay'
import { Payments } from '../commerce/Payments'
import { PaymentSetup } from '../commerce/PaymentSetup'
import { PriceList } from '../commerce/PriceList'
import { BillingHidden } from '../commerce/BillingHidden'
import { billingOnly, pointOfCareShown } from '../commerce/served'
import { pharmacyLanding } from './landing'
import { Prescriptions } from './Pharmacy'
import { pharmacyRefusalText } from './pharmacyText'
import { Sales } from './Sales'
import { Sell } from './Sell'
import { StockPage } from './Stock'

/**
 * Pharmacy (the owner's order of 2026-10-31: work first, identity optional). Eight pages, in this order, under one
 * group: in a pharmacy on its own they are the menu; in a hospital they are the Pharmacy group of the sidebar.
 * Sell, Sales & receipts, Payments, Stock, Products & prices, Till and Settings are patient billing release 1 with pharmacy
 * point-of-care stock (hid-system BILL-1, 0157-0162): they show at the demo facilities, and wherever billing's routes
 * answer (commerce/served.ts); until then their addresses say why (commerce/BillingHidden.tsx). Prescriptions is
 * today's pharmacy, at every facility.
 */
const GROUP = 'Pharmacy'
const icon = (I: typeof ShoppingBag) => <I aria-hidden strokeWidth={1.8} />
/**
 * Opened by its address without the permission: today's refusal in plain words (pharmacyRefusalText), and nothing is
 * read. A role that may open another Pharmacy page (Sell, Stock, Sales & receipts…) is told only prescriptions are not
 * in it: only where that page opens, so not at a facility where billing has not answered yet (commerce/served.ts).
 * There a seller or a stock reader is told their role doesn’t include pharmacy work. The sentence is staff/refusedWork.ts
 * refusedWorkText's, by who reads it, as the classic Pharmacy page's is.
 */
function PharmacyUnavailable() {
  const { state } = useStaff()
  const session = state.status === 'ready' ? state.session : null
  const { facility, permissions } = useDeptAccess()
  const otherPharmacyWork = pharmacyPages.some(page => page !== pharmacyPage && page.permission !== undefined && pageAllowed(page, session))
  const message = pharmacyRefusalText(otherPharmacyWork ? 'prescriptions' : 'pharmacy work', facility, permissions)
  return <DeptUnavailable title="Pharmacy unavailable" message={message} />
}

/**
 * The old addresses, so nothing breaks: /pharmacy opens the counter in a pharmacy and Prescriptions in a hospital (or
 * whichever the role may open), /pharmacy?rx=<id> the prescription, /pharmacy/new-sale the counter. A role that may
 * open neither goes to Prescriptions, which says why: never to Sell, which would send it back to /provider, and on the
 * pharmacy. site /provider comes back here. A cashier or billing officer goes to Sales & receipts or the Till once
 * billing answers here, and Home until then (landing.ts), from any of these addresses: the frame keeps them Home on the
 * Pharmacy site meanwhile.
 */
function PharmacyHome() {
  const { rest } = useBluePage()
  const { search } = useLocation()
  const { facilityId, permissions } = useDeptAccess()
  const rx = new URLSearchParams(search).get('rx')
  const below = rest.replace(/\/+$/, '')
  const landing = pharmacyLanding(facilityId, permissions, productOf(window.location.hostname, permissions) === 'pharmacy')
  // A cashier or billing officer may open neither a prescription nor Sell: an old ?rx= or new-sale address takes them
  // where the bare address does, never on to those pages' refusal.
  const to = billingOnly(permissions) ? landing : rx ? `prescriptions/${encodeURIComponent(rx)}` : below === 'new-sale' ? 'sell' : landing
  return <Navigate replace to={to === null ? '/provider' : `/provider/pharmacy/${to}`} />
}

export const pharmacyPages: EhrBluePage[] = [
  // Every page here is partial, not live. Prescriptions and the group's own address work on Health ID, but not yet with
  // today's words and steps throughout; Sell, Sales & receipts, Stock, Products & prices, Till and Settings are BILL-1's
  // (parity report #20), shown where billing answers.
  // Not listed: the group's own address, taken to its first page.
  { path: 'pharmacy/*', group: GROUP, label: 'Pharmacy', status: 'partial', icon: <PillIcon />, element: <PharmacyHome />, listed: () => false },
  { path: 'pharmacy/sell', group: GROUP, label: 'Sell', permission: 'pharmacy.walk-in.create', status: 'partial', icon: icon(ShoppingBag), element: <Sell />,
    visible: pointOfCareShown, whyHidden: <BillingHidden label="Sell" /> },
  { path: 'pharmacy/prescriptions/*', group: GROUP, label: 'Prescriptions', permission: 'pharmacy.work-item.read', status: 'partial', keepsState: true,
    icon: <PillIcon />, element: <Prescriptions />, refusal: <PharmacyUnavailable /> },
  { path: 'pharmacy/sales/*', group: GROUP, label: 'Sales & receipts', permission: 'billing.bill.read', status: 'partial', keepsState: true,
    icon: icon(ReceiptText), element: <Sales />, visible: pointOfCareShown, whyHidden: <BillingHidden label="Sales & receipts" /> },
  // Payments, where a transfer is confirmed: listed for whoever may confirm one (an administrator), who had no way to it
  // from the pharmacy's own menu. A cashier or billing officer has Finance's; the address opens for every role that reads bills.
  { path: 'pharmacy/payments', group: GROUP, label: 'Payments', permission: 'billing.bill.read', status: 'partial', icon: icon(Wallet), element: <Payments />,
    visible: pointOfCareShown, whyHidden: <BillingHidden label="Payments" />,
    listed: session => counterPageListed(session) && (session.actor.facility?.permissions ?? []).includes('billing.payment.confirm') },
  { path: 'pharmacy/stock/*', group: GROUP, label: 'Stock', permission: 'pharmacy.stock.read', status: 'partial', icon: icon(PackageOpen), element: <StockPage />,
    visible: pointOfCareShown, whyHidden: <BillingHidden label="Stock" /> },
  { path: 'pharmacy/products', group: GROUP, label: 'Products & prices', permission: 'billing.catalogue.read', status: 'partial', icon: icon(Tags),
    element: <PriceList kinds={['drug', 'other']} title="Products & prices" description="What you sell and what it costs: cash and each HMO’s price." />,
    visible: pointOfCareShown, whyHidden: <BillingHidden label="Products & prices" />, listed: counterPriceListListed },
  // The till and payment setup are the facility's, the same pages Finance lists: where Finance is in the menu, they are
  // listed there only, never twice under two names (flow review, 18 Nov 2026). Their addresses still open.
  { path: 'pharmacy/till', group: GROUP, label: 'Till / End of day', permission: 'billing.shift.own', status: 'partial', icon: icon(CalendarCheck), element: <EndOfDay />,
    visible: pointOfCareShown, whyHidden: <BillingHidden label="Till / End of day" />, listed: counterPageListed },
  { path: 'pharmacy/settings', group: GROUP, label: 'Payment setup', permission: 'billing.settings.manage', status: 'partial', icon: icon(SlidersHorizontal),
    element: <PaymentSetup />, visible: pointOfCareShown, whyHidden: <BillingHidden label="Payment setup" />, listed: counterPageListed },
]

/** Prescriptions, by the name earlier code knew Pharmacy's page by. */
export const pharmacyPage: EhrBluePage = pharmacyPages.find(page => page.path === 'pharmacy/prescriptions/*')!

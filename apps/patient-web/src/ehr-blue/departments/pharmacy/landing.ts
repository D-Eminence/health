import { billingOnly, pointOfCareOpen } from '../commerce/served'

/** The Pharmacy page its own address (/provider/pharmacy) goes on to. */
export type PharmacyLanding = 'sell' | 'prescriptions' | 'sales' | 'till'

/**
 * Where the Pharmacy's own address goes on to for this session, or null for nowhere: Home, where it stays.
 *  - Pharmacy staff, as before: Sell in a pharmacy (on its own site) where the counter shows, else Prescriptions, which
 *    says why where the role cannot read them.
 *  - A cashier or a billing officer (commerce/served.ts billingOnly), whose role holds none of the pharmacy's work: once
 *    billing answers at the facility, Sales & receipts, else the Till, each where the role holds it. Never
 *    Prescriptions, which would only refuse. Until billing answers, and for a role that holds neither, null.
 */
export function pharmacyLanding(facilityId: string | null | undefined, permissions: readonly string[], onPharmacySite: boolean): PharmacyLanding | null {
  // Sell and the money pages show only where the point-of-care routes may answer.
  const counter = pointOfCareOpen(facilityId)
  if (billingOnly(permissions)) {
    if (counter && permissions.includes('billing.bill.read')) return 'sales'
    if (counter && permissions.includes('billing.shift.own')) return 'till'
    return null
  }
  const sells = counter && permissions.includes('pharmacy.walk-in.create')
  const reads = permissions.includes('pharmacy.work-item.read')
  // `sells` already holds `counter`: where billing has not answered, neither branch picks Sell.
  return (onPharmacySite ? sells : sells && !reads) ? 'sell' : 'prescriptions'
}

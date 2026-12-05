import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { EhrEmptyState, EhrErrorState, EhrPageHeading } from '@hid/ui/ehr'
import { useStaff } from '../../../staff/App'
import {
  askBillingFor, billingHiddenWhy, billingMayAskAgain, billingServedVersion, subscribeBillingServed,
} from './served'

/**
 * A billing page's address while the page is not shown at this facility (served.ts pointOfCareShown), to a session
 * that holds the page's code (the frame tells any other session the page is not open to its role: BlueFrame.tsx
 * Refused). What it says follows what billing has answered here, and changes as soon as it answers:
 * - not asked yet, or the question is on its way: checking whether the page is open here;
 * - a server error or no answer: the page can't be reached just now, with Try again, which asks again at once, while
 *   the page's life allows (served.ts BILLING_PROBE_REASKS);
 * - 404: billing is not switched on at this facility yet.
 * Once billing answers, the frame opens the page in its place. It asks only the question the frame asks, never the
 * page's own reads.
 */
export function BillingHidden({ label }: { readonly label: string }) {
  const { state } = useStaff()
  const session = state.status === 'ready' ? state.session : null
  const facility = session?.actor.facility
  const facilityId = facility?.id
  const name = facility?.name ?? 'this facility'
  useSyncExternalStore(subscribeBillingServed, billingServedVersion, billingServedVersion)
  // A session the frame does not ask for (none of its billing reads) is asked from here, once.
  useEffect(() => { if (session) askBillingFor(session) }, [session, facilityId])
  const why = billingHiddenWhy(facilityId)
  const home = <Link className="hid-ehr-button hid-ehr-button-secondary" to="/provider">Go to Home</Link>

  if (why === 'not-switched-on') return <>
    <EhrPageHeading title={label} />
    <EhrEmptyState title={`Billing is not switched on at ${name} yet`} message={`${label} opens here once it is.`} action={home} />
  </>
  if (why === 'unavailable') {
    const again = session && billingMayAskAgain(facilityId) ? () => askBillingFor(session, true) : undefined
    return <>
      <EhrPageHeading title={label} />
      <EhrErrorState title={`${label} can’t be reached just now`}
        message={again ? 'Billing at this facility did not answer. Try again in a moment.' : 'Billing at this facility did not answer. Try again later.'}
        onRetry={again} />
    </>
  }
  return <>
    <EhrPageHeading title={label} />
    <div role="status">
      <EhrEmptyState title={`Checking whether ${label} is open at ${name}`} message="This takes a moment." />
    </div>
  </>
}

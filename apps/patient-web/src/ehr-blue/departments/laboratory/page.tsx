import { counterPageListed, counterPriceListListed } from '../commerce/page'
import { Navigate, useLocation } from 'react-router-dom'
import { CalendarCheck, ClipboardList, FileText, FlaskConical, Phone, Plus, Search, SlidersHorizontal, Tags } from 'lucide-react'
import type { StaffSession } from '../../../staff/api'
import { LAB_WORK, refusedWorkText } from '../../../staff/refusedWork'
import type { EhrBluePage } from '../types'
import { productOf } from '../../frame/product'
import { DeptUnavailable } from '../parts/DeptPage'
import { FlaskIcon } from '../parts/icons'
import { useDeptAccess } from '../parts/access'
import { EndOfDay } from '../commerce/EndOfDay'
import { PaymentSetup } from '../commerce/PaymentSetup'
import { PriceList } from '../commerce/PriceList'
import { BillingHidden } from '../commerce/BillingHidden'
import { labCounterOpen, labCounterShown, pointOfCareShown } from '../commerce/served'
import { CallsCard } from './CallsCard'
import { Calls } from './CallPage'
import { CALLS_PERMISSION } from './calls'
import { Laboratory } from './Laboratory'
import { NewRequest } from './NewRequest'
import { Requests } from './Requests'
import { Results } from './Results'

/**
 * Laboratory (the owner's order of 2026-10-31: work first, identity optional). Six pages, in this order: New request,
 * Work list, Results, Tests & prices, Till / End of day, Settings. In a lab on its own they are the whole menu, under
 * one group; in a hospital, the sidebar's one Laboratory item opens them as tabs.
 */
const GROUP = 'Laboratory'
// New request calls the lab's walk-in route, which no Health ID release serves yet: the demo facilities only, and its
// address says so elsewhere. Tests & prices, Till and Settings are BILL-1's: they show where billing answers, and their
// addresses say why until then (commerce/served.ts, BillingHidden.tsx). The work list and Results are today's lab, at
// every facility.
/**
 * The refusal at the Laboratory's entry, Work list and Results for a role that can't read the lab's work. Screens name
 * no permission (the owner's rule), so today's words, which named the one lacking, give way to plain words, chosen by who
 * reads them as the Pharmacy's refusal chooses its own (refusedWorkText): a self-signed-up facility's administrator is
 * never told to ask themselves. It names only what is refused: a role may still raise a New request without it.
 */
function LabUnavailable() {
  const { facility, permissions } = useDeptAccess()
  return <DeptUnavailable title="Laboratory unavailable" message={refusedWorkText(facility, permissions, LAB_WORK)} />
}
const icon = (I: typeof Plus) => <I aria-hidden strokeWidth={1.8} />

/** Listed in a hospital's sidebar only: a lab on its own lists its six pages instead. */
const inHospital = (session: StaffSession) => productOf(window.location.hostname, session.actor.facility?.permissions ?? []) === 'ehr'

/** The old addresses, so nothing breaks: /laboratory opens the work list, /laboratory?work=<id> that request. */
function LabHome() {
  const work = new URLSearchParams(useLocation().search).get('work')
  return <Navigate replace to={work ? `/provider/laboratory/work/${encodeURIComponent(work)}` : '/provider/laboratory/work'} />
}

/** Before the day is closed: the calls still to make, for those who make them. */
function CallsBeforeClosing() {
  const { facilityId, permissions } = useDeptAccess()
  return facilityId && labCounterOpen(facilityId) && permissions.includes(CALLS_PERMISSION) ? <CallsCard facilityId={facilityId} /> : null
}

export const laboratoryPage: EhrBluePage = {
  path: 'laboratory',
  group: 'Diagnostics',
  label: 'Laboratory',
  permission: 'lab.work-item.read',
  // Partial, not live: it works on Health ID, but checking, releasing and collecting differ from today's page.
  status: 'partial',
  icon: <FlaskIcon />,
  element: <LabHome />,
  ownTab: false,
  listed: inHospital,
  // Opened by its address without the permission: the Laboratory's own refusal, and nothing is read.
  refusal: <LabUnavailable />,
}

// Every page here is partial, not live. Tests & prices, Till and Settings are patient billing's (hid-system BILL-1): they
// show where billing answers (commerce/served.ts). New request and the old New walk-in address call the lab's walk-in
// route, which no Health ID release serves yet (it comes with the lab stream): the demo facilities only. The work list
// and Results work on Health ID, but checking, releasing and collecting differ from today's page.
export const labPages: EhrBluePage[] = [
  { path: 'laboratory/new', group: GROUP, label: 'New request', tabOf: 'laboratory', permission: 'lab.walk-in.create', status: 'partial',
    icon: icon(Plus), element: <NewRequest />, visible: labCounterShown },
  { path: 'laboratory/work/*', group: GROUP, label: 'Work list', tabOf: 'laboratory', permission: 'lab.work-item.read', status: 'partial', keepsState: true,
    icon: icon(ClipboardList), element: <Laboratory />, refusal: <LabUnavailable /> },
  // One call to make, opened from the work list: never listed and no tab.
  { path: 'laboratory/calls/*', group: GROUP, label: 'Calls', permission: CALLS_PERMISSION, status: 'partial', listed: () => false,
    icon: icon(Phone), element: <Calls />, visible: labCounterShown },
  // A request found again, however old, opened from the work list or Results: never listed and no tab.
  { path: 'laboratory/requests/*', group: GROUP, label: 'Find a request', permission: 'lab.work-item.read', status: 'partial', keepsState: true, listed: () => false,
    icon: icon(Search), element: <Requests />, visible: labCounterShown, refusal: <LabUnavailable /> },
  { path: 'laboratory/results/*', group: GROUP, label: 'Results', tabOf: 'laboratory', permission: 'lab.work-item.read', status: 'partial', keepsState: true,
    icon: icon(FileText), element: <Results />, refusal: <LabUnavailable /> },
  { path: 'laboratory/tests', group: GROUP, label: 'Tests & prices', tabOf: 'laboratory', permission: 'billing.catalogue.read', status: 'partial',
    icon: icon(Tags), element: <PriceList kinds={['lab_test']} title="Tests & prices" description="The tests you offer and what each costs: cash and each HMO’s price." />,
    visible: pointOfCareShown, whyHidden: <BillingHidden label="Tests & prices" />, listed: counterPriceListListed },
  // Till and payment setup are the facility's, as Finance lists them: where Finance is in the menu they are not repeated
  // here (commerce/page.tsx). On the Lab site that is a cashier's menu only: the lab's own staff keep these.
  { path: 'laboratory/till', group: GROUP, label: 'Till / End of day', tabOf: 'laboratory', permission: 'billing.shift.own', status: 'partial', listed: counterPageListed,
    icon: icon(CalendarCheck), element: <EndOfDay before={<CallsBeforeClosing />} />, visible: pointOfCareShown, whyHidden: <BillingHidden label="Till / End of day" /> },
  { path: 'laboratory/settings', group: GROUP, label: 'Payment setup', tabOf: 'laboratory', permission: 'billing.settings.manage', status: 'partial', listed: counterPageListed,
    icon: icon(SlidersHorizontal), element: <PaymentSetup />, visible: pointOfCareShown, whyHidden: <BillingHidden label="Payment setup" /> },
  // The old New walk-in address: never listed and no tab, it opens New request (where New request shows).
  { path: 'laboratory/new-walk-in', group: GROUP, label: 'New request', permission: 'lab.walk-in.create', status: 'partial', listed: () => false,
    icon: <FlaskConical aria-hidden strokeWidth={1.8} />, element: <Navigate replace to="/provider/laboratory/new" />, visible: labCounterShown },
]

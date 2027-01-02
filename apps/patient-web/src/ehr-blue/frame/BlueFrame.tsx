import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Navigate, Route, Routes, UNSAFE_RouteContext, useLocation, useNavigate, useOutlet } from 'react-router-dom'
import { EhrAppShell, EhrModuleTabs, type EhrNavGroup, type EhrNavItem } from '@hid/ui/ehr'
import { Activity, ArrowLeft, Check, CircleHelp, ExternalLink, Hospital, House, Search, ShieldCheck, ShieldX, UserPlus, UserRound } from 'lucide-react'
import { AppShell, type NavGroup, type NavItem } from '../../kasuwa/AppShell'
import { Alert, Badge, Button, cx, EmptyState, type Icon } from '../../kasuwa/ui'
import { useStaff } from '../../staff/App'
import type { StaffSession } from '../../staff/api'
import { FacilityCheckCard, ReviewBanner } from '../../staff/routes/ReviewBanner'
import { BillingBanner } from '../../staff/routes/Billing'
import { roleLabels } from '../../staff/staffAccess'
import { testFacilitySuffix } from '../../staff/testFacility'
import { BrandLogo } from '../../BrandLogo'
import { useFocusOnPageChange } from '../../pageFocus'
import { useFocusById } from '../../staff/focus'
import { otherStaffSites, ownProductPage, servedHere, siteElsewhere, siteOf, sitesThisLoginOpens, SITE_NAMES, SITE_PRODUCT_NAMES, type Site } from '../../productSites'
import { switchArrival, switchHref, switchingOn, type SwitchArrival } from '../../siteSwitch'
import { demoFacilitySiteFrom, isDemoFacility } from '../blueFacilities'
import { PRODUCTS, pageListedInProduct, pageOpensInProduct, productHere, type Product } from './product'
import { BLUE_PAGES, liveOnlyTitle, matchBluePage, movedAddress, pageAllowed, pageTabs, pageUsable } from '../routes'
import { productUsable } from './pageAccess'
import { AttentionProvider } from './attention'
import { BluePageBoundary } from './BluePageBoundary'
import { AtLocation, RouteDrawerPanel, useRouteDrawer, type RouteDrawerState } from './routeDrawer'
import { facilityRefusal } from './ChooseWorkspace'
import { ConnectionStatus } from './ConnectionStatus'
import { DeniedPage, LivePage, PageUnavailable } from './LivePages'
import { useListedChanges } from './listedChanges'
import { billingOnly, useBillingProbe } from '../departments/commerce/served'
import { pharmacyLanding } from '../departments/pharmacy/landing'
import { isAppointmentsPage, useAppointmentsProbe } from '../departments/appointments/appointmentsProbe'
import { NotFoundPage } from './NotFoundPage'
import { PageGuideButton } from './PageGuide'
import { leaveFor } from '../../browserBack'
import { PrintHeader } from './PrintHeader'
import { guideFor, SAMPLE_GUIDE } from './pageGuides'
import { BluePageProvider, BluePagesProvider, OpenPagesProvider, TodayPageProvider } from './pageContext'
import { basePath, pageHrefOf } from './pageHref'
import { TODAY_PAGES } from './pages'
import { holdsPagePermission, pageOpensForEveryRole, pageShownHere } from './pageAccess'
import { RedirectNotice } from './RedirectNotice'
import { useRoleView } from './roleView'
import { AccountSamplePanel, DemoChip, NotificationsButton, WorkspaceSearch } from './TopBarParts'
import { SupportChatDrawer, SupportHelpButton, supportChatOffered } from './support/BlueSupportChat'
import type { EhrBluePage } from './types'
import { PLAIN, plainErrorText } from '@hid/http'

/**
 * The design's Clinical group holds 17 pages: too many to scan (Hick's Law, Miller's 7 ± 2). The sidebar splits it
 * by where the work happens, in the order a patient meets it; the pages and their permissions are unchanged.
 */
const CLINICAL_SIDEBAR: Readonly<Record<string, string>> = {
  patients: 'Front desk', registration: 'Front desk', 'in-person-check': 'Front desk', 'waiting-list': 'Front desk',
  appointments: 'Front desk', journey: 'Front desk',
  triage: 'Care', clinical: 'Care', 'ordered-by-me': 'Care', nursing: 'Care', 'nursing-tasks': 'Care', requests: 'Care', emergency: 'Care',
  'emergency-department': 'Care',
  inpatient: 'Wards & units', wards: 'Wards & units', maternity: 'Wards & units',
  surgery: 'Wards & units', icu: 'Wards & units', dental: 'Wards & units',
}

/**
 * A single product keeps only Patients and Access requests of the clinical pages (product.ts): they share one plain
 * heading there, as the classic portal listed them, not the hospital's front desk and care.
 */
const PRODUCT_CLINICAL_HEADING = 'Patients'

/** A page's EHR icon (an element) as the shell's icon component: it takes the shell's size and colour. */
const iconCache = new WeakMap<object, Icon>()
function iconOf(element: ReactNode): Icon {
  if (element && typeof element === 'object' && iconCache.has(element)) return iconCache.get(element)!
  const Wrapped: Icon = ({ className }) => <span className={cx('inline-flex items-center justify-center [&_svg]:size-full', className)}>{element}</span>
  if (element && typeof element === 'object') iconCache.set(element, Wrapped)
  return Wrapped
}

/** Design tools for the team, not places staff work: reachable by address, never listed. */
const INTERNAL_GROUPS: ReadonlySet<string> = new Set(['Design review', 'Design tour'])

/** The heading a page is listed under in the sidebar, in this product's workspace. */
export function sidebarGroupOf(page: Pick<EhrBluePage, 'path' | 'group'>, product: Product = 'ehr'): string {
  if (page.group !== 'Clinical') return page.group
  return product === 'ehr' ? CLINICAL_SIDEBAR[basePath(page.path)] ?? page.group : PRODUCT_CLINICAL_HEADING
}

/** The sidebar: the pages the facility may open, by group, in order; a lone page named as its group gets no heading. */
export function navigationGroups(pages: readonly EhrBluePage[], product: Product = 'ehr'): EhrNavGroup[] {
  const groups: { id: string; label: string; items: EhrNavItem[] }[] = []
  for (const page of pages) {
    const label = sidebarGroupOf(page, product)
    let group = groups.find(candidate => candidate.label === label)
    if (!group) {
      group = { id: label || 'home', label, items: [] }
      groups.push(group)
    }
    group.items.push({ id: page.path, label: page.label, href: pageHrefOf(page), icon: page.icon })
  }
  return groups.map(group => ({
    id: group.id,
    items: group.items,
    ...(group.label && !(group.items.length === 1 && group.items[0]!.label === group.label) ? { label: group.label } : {}),
  }))
}

/**
 * The sidebar's links to the other Health ID sites that serve live pages this session may open (productSites.ts): each
 * product is on its own site, and only another product's own pages are served elsewhere. A product site keeps the
 * hospital EHR's pages and opens its own Home in their place, so it never links to the EHR site. Sample pages are the
 * hospital EHR's design, not a reason to link anywhere. `pages` are the pages this session can use (pageUsable), not
 * every address it may open: Pharmacy's own address opens for everyone and only sends on to its pages, so it is no
 * reason to link to the Pharmacy's site for a role that may open none of them. None on a host that is not a Health ID
 * site, which serves every page. With single sign-on on, each link says which site and page it leaves (siteSwitch.ts
 * switchHref: `backPath`, when it passes the check); off, it is today's siteHref. The only link from a product site to
 * the EHR site is Demo Hospital's "Open Hospital EHR" button below (FacilityOnAnotherSite): the owner's one named
 * exception, demo only (2 Nov 2026, productSites.ts). This group never adds one. Only the sites this login can open
 * are listed (`products`, Identity's actor.products, owner decision Q97): a doctor is never offered the Lab, Pharmacy
 * or Outreach sites; without it (an Identity before Q97) every site, as before.
 */
export function otherSitesGroup(pages: readonly EhrBluePage[], backPath: string | null = null, products?: unknown): NavGroup | null {
  const hostname = window.location.hostname
  const sites = sitesThisLoginOpens(otherStaffSites(pages.filter(page => page.status !== 'sample').map(pageHrefOf), hostname), products)
  return sites.length === 0 ? null : {
    title: 'Other Health ID sites',
    collapsible: true,
    defaultOpen: true,
    items: sites.map(site => ({ to: switchHref(site, hostname, backPath), label: SITE_NAMES[site.key], icon: ExternalLink, external: true })),
  }
}

/**
 * Of the other sites the sidebar links to, those whose product this session may use at its facility (pageAccess.ts
 * productUsable): a site listed only for a page that asks for nothing (the pharmacy's menu) is left out, as is a site
 * this login cannot open (Identity's actor.products, Q97).
 */
function usableSites(pages: readonly EhrBluePage[], session: StaffSession, hostname: string, backPath: string | null): UsableSite[] {
  return sitesThisLoginOpens(otherStaffSites(pages.filter(page => page.status !== 'sample').map(pageHrefOf), hostname), session.actor.products)
    .filter(site => productUsable(BLUE_PAGES, session, site.hostname))
    .map(site => ({ key: site.key, name: SITE_NAMES[site.key], href: switchHref(site, hostname, backPath) }))
}

/**
 * The page a link to another site says this one is: the blue page's own address, without anything below it (a record's
 * id stays here), else the address itself. siteSwitch.ts checks it again before any link carries it.
 */
function switchBackPath(pathname: string, page: EhrBluePage | null): string {
  return page ? pageHrefOf(page) : pathname
}

/**
 * A demo facility opened on another staff site than its own: it works on its own site, where the person signs in again
 * (each site keeps its own sign-in). Nothing opens here; Facility switches to another facility. With single sign-on on,
 * that site signs them in through the sign-in site they already used, so the page no longer warns of a second sign-in.
 * For Demo Hospital on a product site other than Migrate (where it also works) its button is "Open Hospital EHR": the
 * owner's one named cross-site exception, demo only (2 Nov 2026, productSites.ts). Real facilities never reach this page
 * (demoFacilitySiteFrom is null for them).
 */
function FacilityOnAnotherSite({ facility, site, href, choosing }: { facility: string; site: Site; href: string; choosing: boolean }) {
  const where = switchingOn() ? `${facility} is on ${SITE_PRODUCT_NAMES[site.key]}.`
    : `${facility} is on ${SITE_PRODUCT_NAMES[site.key]}, where you sign in separately.`
  return <EmptyState titleAs="h1" icon={ExternalLink} title={`${facility} works on ${SITE_NAMES[site.key]}`}
    description={`${where}${choosing ? ' To work at another facility here, choose it.' : ''}`}
    action={<div className="flex flex-wrap justify-center gap-2">
      <Button href={href} variant="primary">Open {SITE_NAMES[site.key]}</Button>
      {choosing ? <Button to="/provider/institutions">Choose workspace</Button> : null}
    </div>} />
}

/** The phone's three tabs, each place once: a later tab that leads where an earlier one does is dropped. */
function uniqueTabs(items: readonly NavItem[]): NavItem[] {
  const seen = new Set<string>()
  return items.filter(item => !seen.has(item.to) && Boolean(seen.add(item.to))).slice(0, 3)
}

/** "Back to <site>" after a switch (siteSwitch.ts): the page left, on that site's own hostname. */
function SwitchBackLink({ arrival }: { arrival: SwitchArrival }) {
  return <a href={arrival.href} className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-brand-ink no-underline hover:underline">
    <ArrowLeft className="size-4 shrink-0" aria-hidden /><span className="truncate">Back to {arrival.name}</span></a>
}

/** Another staff site this session may use, as a link to it (siteSwitch.ts switchHref). */
interface UsableSite { readonly key: Site['key']; readonly name: string; readonly href: string }

/**
 * Signed in, at a facility whose roles give this person nothing of this site's product (pageAccess.ts productUsable):
 * the page says so, and offers the way back to the site they came from, never a sign-in. Without one in memory (an
 * address typed, the sign-in hand-off's round trip, which leaves the page, or an arrival from the EHR site, which a
 * product's site never links back to), it offers the other staff sites whose product the same roles do open (a
 * product's site never links to the EHR site, #113), or none. The pages every staff site serves (staff, audit,
 * subscription) still open from the sidebar where the roles allow them.
 */
function ProductNotForAccount({ product, facility, arrival, usable, choosing }: {
  product: string; facility: string; arrival: SwitchArrival | null; usable: readonly UsableSite[]; choosing: boolean
}) {
  const onward = arrival ? [] : usable
  return <EmptyState titleAs="h1" icon={ShieldX} title={`Your account can't use ${product} at this facility.`}
    description={`You are signed in, but your role at ${facility} does not include ${product}. An administrator at ${facility} can give you access.${choosing ? ' To work at another facility, choose it.' : ''}`}
    action={arrival || onward.length > 0 || choosing ? <div className="flex flex-wrap justify-center gap-2">
      {arrival ? <Button href={arrival.href} variant="primary">Back to {arrival.name}</Button> : null}
      {onward.map((site, index) => <Button key={site.key} href={site.href} variant={index === 0 ? 'primary' : undefined}>Open {site.name}</Button>)}
      {choosing ? <Button to="/provider/institutions">Choose workspace</Button> : null}
    </div> : undefined} />
}

/**
 * Where a page's own routes start: no parent route. The blue EHR is mounted inside today's pathless Shell route, and
 * react-router warns about every <Routes> below a parent route without a trailing "*" (a page's own, or the frame's).
 */
const NO_PARENT_ROUTE = { outlet: null, matches: [], isDataRoute: false }

/**
 * Today's pages that send a request before they refuse (Access requests reads the requests; Clinical record looks up
 * the patient, consent and encounters): without the permission, the frame refuses for them instead.
 */
const READS_BEFORE_REFUSING: ReadonlySet<string> = new Set(['requests', 'clinical'])

/** Classic's sidebar footer sentence (staff/App.tsx:1102), without "and server permissions" (parity report 16a). */
export const ACCESS_LIMITED = 'Access is limited to your active facility.'

/**
 * The blue Hospital EHR's frame: EhrAppShell with the design's sidebar and top bar, and the page
 * the address opens. Session, sign-out and facility switch are today's (useStaff). A page another folder exports
 * replaces the frame's stand-in for its path. A page this session may not open says so in its place, in its own words
 * where it has a refusal, as each classic page refused where it stood (parity report 3.3-50), never a trip Home (the
 * five clinical pages classic opened for every role open, and say per card what the role can't do); an
 * address no page takes says "Page not found", as today's portal does.
 */
export function BlueFrame() {
  // A short form or a single record opened from a page sits in a drawer over it (routeDrawer.tsx): the frame then shows
  // the page under it, and the drawer the address itself.
  // One tree either way, so opening or closing a drawer never remounts the frame or the page under it.
  const { drawer, closed, location } = useRouteDrawer()
  return <AtLocation location={drawer?.background ?? location}><BlueFrameBody drawer={drawer} closed={closed} /></AtLocation>
}

/** The facility menu's question, and a facility's own button: where the focus goes as a switch is asked, left or refused. */
const FACILITY_QUESTION = 'hid-ehr-blue-facility-question'
const facilityButton = (id: string) => `hid-ehr-blue-facility-${id}`

function BlueFrameBody({ drawer, closed }: { drawer: RouteDrawerState | null; closed: number }) {
  const { state, lock, signOut, selectFacility, activePatient } = useStaff()
  const location = useLocation()
  const navigate = useNavigate()
  // Today's page for this address, which a live stand-in shows.
  const todayPage = useOutlet()
  const pageRef = useRef<HTMLDivElement>(null)
  const focus = useFocusById()
  const [samplePanel, setSamplePanel] = useState<'profile' | 'preferences' | 'help' | null>(null)
  // Today's sign-out: a refusal is said, and the session stays, as the account menu said it.
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState('')
  // Switching facility from the facility menu: the facility chosen is not switched to until the switch is confirmed in
  // place ("You are working at X. Switch to Y?", with Cancel), as classic's "Working at" asked (staff/App.tsx Shell).
  const [switchError, setSwitchError] = useState('')
  const [proposed, setProposed] = useState<{ id: string; name: string } | null>(null)
  // The facility being opened: one switch at a time, as Choose workspace's own buttons wait for theirs.
  const [switching, setSwitching] = useState<string | null>(null)
  const { viewing } = useRoleView()
  useFocusOnPageChange(pageRef, lock !== null)
  // A refused switch is said where it was tried: another page opened leaves it behind.
  // So is a switch proposed and not confirmed: moving to another page discards it, as Cancel does (classic Shell).
  useEffect(() => { setSwitchError(''); setProposed(null) }, [location.pathname])
  const session = state.status === 'ready' ? state.session : null
  const facility = session?.actor.facility
  const permissions = useMemo(() => facility?.permissions ?? [], [facility])
  // Whether patient billing answers at this facility (hid-system BILL-1): asked once per facility, again after a server
  // error when the window comes back or the address changes, and the pages are worked out again when it is learned
  // (departments/commerce/served.ts).
  const billingLearned = useBillingProbe(session, location.pathname)
  // A sample page opens to the design roles of the person, or of the demo role whose Home is being viewed.
  const allowed = useMemo(() => BLUE_PAGES.filter(page => pageAllowed(page, session, viewing)), [session, viewing, billingLearned])
  // What the sidebar and search offer: the allowed pages this session lists.
  // Only working screens are offered (the owner's decision of 2026-10-31): sample modules with fictional figures stay in
  // the code for demos but are not listed in the sidebar or search.
  // A lab, pharmacy or outreach on its own sees its own pages, the facility's, and Patients and Access requests
  // (product.ts); a hospital's EHR has them all.
  const product = productHere(session)
  const info = PRODUCTS[product]
  // Whether this session can use a single product's own page (its queue). When it cannot, Home (the Overview) is its
  // home instead, as today's portal lands there (staff/navigation.ts staffLandingPath): the product's page would only
  // refuse. Usable, not only open (pageAccess.ts pageUsable): Pharmacy's own address opens for everyone and only sends on
  // to its pages, so a role that may open none of them (no pharmacy.work-item.read) lands on Home, not on Prescriptions'
  // refusal (parity report 15a). So Home is always listed in the EHR, and on a single product's site only then, where
  // /provider lands. Owner's decision (24 November 2026, "Migrate works as before"): a product site keeps its own page as
  // its home, over parity report 3.3-53's Home on every site.
  const ownPage = product === 'ehr' ? undefined : BLUE_PAGES.find(page => basePath(page.path) === info.home)
  // A cashier or billing officer on the Pharmacy site goes on to Sales & receipts or the Till once billing answers here,
  // and stays Home until then, never on to Prescriptions' refusal (departments/pharmacy/landing.ts).
  const ownPageOpen = ownPage !== undefined && pageUsable(ownPage, BLUE_PAGES, session, viewing)
    && !(product === 'pharmacy' && billingOnly(permissions) && pharmacyLanding(facility?.id, permissions, true) === null)
  // What each page that can say so says now (EhrBluePage.listedChanges): the list below is worked out again when it changes.
  const listedNow = useListedChanges(BLUE_PAGES, session)
  const listed = useMemo(() => allowed.filter(page => (page.status !== 'sample' || page.path === '') && !INTERNAL_GROUPS.has(page.group)
    && (page.path === '' ? product === 'ehr' || !ownPageOpen : pageListedInProduct(product, page, servedHere))
    && (!session || (page.listed?.(session) ?? true))), [allowed, session, product, ownPageOpen, listedNow])
  const match = matchBluePage(BLUE_PAGES, location.pathname)
  // Appointments are listed only once Health ID says it serves them (switched off until the owner's go-live): asked
  // where this member may open them, except on Appointments itself, whose own reads say it.
  useAppointmentsProbe(facility?.id, !(match && isAppointmentsPage(match.page)) && allowed.some(isAppointmentsPage))
  // A pharmacy or lab on its own lists a product's pages in the sidebar, so it draws no tabs above them as well.
  // A tab the menu would not list for this session (a lab's own till where Finance lists the facility's) is not drawn
  // either, unless it is the page open now.
  const tabs = match && product === 'ehr' ? pageTabs(allowed.filter(page => page === match.page || !session || (page.listed?.(session) ?? true)), match.page) : []
  // What sample links (Notifications' Recent activity, role dashboards, Facility setup) may point to: a page this product
  // opens, so none of them leads to a page the frame sends to the product's Home (below).
  const openHere = useMemo(() => allowed.filter(page => pageOpensInProduct(product, page, servedHere)), [allowed, product])
  // With single sign-on on, a staff site whose product this session may not use at its facility says so on the
  // product's own pages and Home, in place of each page's refusal (siteSwitch.ts, pageAccess.ts productUsable).
  const hostname = window.location.hostname
  const here = siteOf(hostname)
  const cannotUse = switchingOn() && session !== null && here !== null
    && (/^\/provider\/?$/.test(location.pathname) || ownProductPage(location.pathname, hostname))
    && !productUsable(BLUE_PAGES, session, hostname)
  const shownTitle = cannotUse ? 'No access' : match ? match.page.label : liveOnlyTitle(location.pathname) ?? 'Page not found'
  // Today's tab title names today's pages only: the blue page names itself once the workspace is open. Named again on
  // every move, not only when the label changes: today's ProviderTitle (staff/App.tsx) renames the tab on each new
  // address ("Page not found · Health ID Provider" below a page it does not know), so a move between two addresses that
  // share one label would otherwise leave its name (parity report 3.3-51). The product's own name ("Health ID Pharmacy")
  // in place of classic's "Health ID Provider" follows the owner's per-product sites (answer to Q88; contract section 53).
  // Named again when a drawer closes (`closed` counts them): the page under a drawer keeps its address, so closing one
  // changes no address here, and the page drawn in it (Find a patient) may have named the tab after itself (parity
  // report 3.3-51).
  useEffect(() => {
    if (lock === null && session) document.title = `${shownTitle} · Health ID ${info.name}`
  }, [shownTitle, lock, session, info.name, location.pathname, closed])
  if (!session) return null
  // The access requests the bell counts stay with the frame through its own redirects below: each redirect is wrapped
  // in the same provider as the page, so it neither forgets them nor reads them again (attention.tsx).
  const redirect = (to: ReactNode) => <AttentionProvider facilityId={facility?.id} permissions={permissions} readOnOpen={false}>{to}</AttentionProvider>
  const moved = movedAddress(location.pathname)
  if (moved) return redirect(<Navigate replace to={{ pathname: moved, search: location.search, hash: location.hash }} />)
  // A single product's home is its own queue, when this session can use it; otherwise /provider stays Home. Every
  // arrival at /provider lands there: a sign-in or its return address, a reload, the brand, a facility switch, and a
  // page the product does not open (below). Owner's decision (24 November 2026, "i need migrate to work smoothly as it
  // has before"): Health ID Migrate and the other product sites work as before website release C, which beats parity
  // report 3.3-53 (classic's Overview on every site) there. The full EHR site is unchanged: /provider is its Home.
  if (product !== 'ehr' && ownPageOpen && /^\/provider\/?$/.test(location.pathname)) return redirect(<Navigate replace to={{ pathname: `/provider/${info.home}`, search: location.search }} state={location.state} />)
  // On a single product's site, a page of the hospital EHR's (Patient registration, Consultation, a sample), typed or a
  // sign-in's return address, opens the product's Home instead (review, 2026-11-01): its menu never offers one. The
  // page never mounts, so it reads nothing, and its query stays behind with it. What the product opens unlisted
  // (product.ts) still opens; an address no page takes is left to the frame below.
  if (product !== 'ehr' && match && !pageOpensInProduct(product, match.page, servedHere)) return redirect(<Navigate replace to="/provider" />)

  function leave() {
    if (signingOut) return
    setSignOutError('')
    setSigningOut(true)
    signOut()
      .catch((caught: unknown) => setSignOutError(plainErrorText(caught, PLAIN.signOutFailed)))
      .finally(() => setSigningOut(false))
  }

  function switchTo(id: string, name: string) {
    // Confirmed in place first (`proposed`), which says that an open patient record will close.
    if (switching) return
    setProposed(null)
    setSwitchError('')
    setSwitching(id)
    selectFacility(id)
      .then(switched => { if (switched) navigate('/provider') })
      .catch((caught: unknown) => {
        setSwitchError(facilityRefusal(caught, name))
        // On to the facility's button (a phone's Menu page), else to what opens the facilities.
        setSwitching(null)
        focus([facilityButton(id), 'hid-switcher'], true)
      })
      .finally(() => setSwitching(null))
  }

  const follow = (item: { href: string }, event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    navigate(item.href)
  }


  // Today's page refuses in its own words ("Laboratory unavailable"), and reads nothing without the permission.
  const shownHere = match === null || pageShownHere(match.page, session)
  const todayRefuses = match !== null && TODAY_PAGES.has(match.page) && shownHere
    && !READS_BEFORE_REFUSING.has(basePath(match.page.path))
  // Patients, Consultation, Triage & Vitals, Nursing observations and Emergency access open for every role, as classic's
  // did, and say on each card what the role can't do (pageAccess.ts pageOpensForEveryRole; parity report 3.3-50). A
  // stand-in for today's page keeps today's rule above.
  const opensInPlace = match !== null && !TODAY_PAGES.has(match.page) && pageOpensForEveryRole(match.page, session)
  // The first item: Home in the EHR, and a single product's own first page. A product site whose own page this session
  // may not open leads Home instead, where it landed, rather than to a refusal.
  const home: NavItem = product === 'ehr' || !ownPageOpen ? { to: '/provider', label: 'Home', icon: House, end: true }
    : { to: `/provider/${info.home}`, label: info.name, icon: info.icon }
  // A demo facility works on its own sites (productSites.ts, blueFacilities.ts): opened on another, the page says so,
  // points to its primary site, and opens nothing.
  const demoSite = demoFacilitySiteFrom(facility?.id, here?.key)
  const facilitySite = demoSite ? siteElsewhere(demoSite, hostname) : null
  const backPath = switchBackPath(location.pathname, match?.page ?? null)
  const arrival = switchArrival()
  const content = facilitySite
    ? <FacilityOnAnotherSite facility={facility?.name ?? 'This facility'} site={facilitySite} href={switchHref(facilitySite, hostname, backPath)}
      choosing={session.actor.facilities.length > 1} />
    : cannotUse && here
    ? <ProductNotForAccount product={SITE_NAMES[here.key]} facility={facility?.name ?? 'this facility'} arrival={arrival}
      usable={usableSites(allowed, session, hostname, backPath)} choosing={session.actor.facilities.length > 1} />
    : match
    ? pageAllowed(match.page, session, viewing) || todayRefuses || opensInPlace
      ? <BluePageProvider value={match}>{match.page.element}</BluePageProvider>
      : <Refused page={match.page} session={session} shownHere={shownHere} />
    // Today's "Page not found", not the design's silent trip Home (admin/unknown-route). Today's own route opens only
    // where today serves it (the invitation on Novu only): elsewhere it is the frame's Page not found, not today's.
    : liveOnlyTitle(location.pathname) !== undefined ? <LivePage /> : <NotFoundPage />

  const switchRefused = switchError ? <Alert intent="error" title="That facility couldn’t be opened">{switchError}</Alert> : null
  const name = session.actor.displayName ?? session.actor.email ?? 'Staff member'
  // Role names, never codes (parity report 3.1 #16): "Facility administrator, Doctor", not "org_admin, doctor". A role
  // the list does not name reads "Staff", as classic's badge said it ("Doctor, Staff": roleLabels; parity report 3.3-54).
  // Classic's sidebar footer, under the role, said "Access is limited to your active facility and server permissions."
  // (staff/App.tsx:1102). The sidebar's footer says its first half (ACCESS_LIMITED; parity report 16a): blue staff
  // screens never use the word "permission" (house rule), so "and server permissions" is left out.
  const roles = roleLabels(facility?.roles ?? []) || 'Staff'
  // In the EHR a page that joins another's tabs has no sidebar entry; in a single product (a pharmacy or lab on its own)
  // each is listed by its tab name ("To dispense", "New sale", "Stock").
  // A single product's own pages come first (its menu), then anything else it holds (settings, insight). Home, listed
  // there when the product's own page is not open to this session, leads both: it is where /provider landed.
  const own = (page: EhrBluePage) => basePath(page.path) === info.home || basePath(page.path).startsWith(`${info.home}/`)
  const isHome = (page: EhrBluePage) => page.path === ''
  const ordered = product === 'ehr' ? listed
    : [...listed.filter(isHome), ...listed.filter(own), ...listed.filter(page => !isHome(page) && !own(page))]
  const groups = navigationGroups(product === 'ehr' ? ordered.filter(page => !page.tabOf)
    : ordered.map(page => page.tabLabel ? { ...page, label: page.tabLabel } : page), product)
  // The groups a clinician opens all day stay open; the rest fold (Hick's Law), each opening while it holds the page.
  // A single product's own group is its whole job, so it stays open too, as do its Patients and Access requests.
  // (A pharmacy's home is a menu of pages below it, pharmacy/sell first: its group is theirs.)
  // On a product's site, a cashier's or billing officer's whole job is Finance, so it stays open for them too.
  const OPEN = new Set(['Front desk', 'Care', ...(product === 'ehr' ? [] : [PRODUCT_CLINICAL_HEADING, listed.find(page => basePath(page.path) === info.home
    || basePath(page.path).startsWith(`${info.home}/`))?.group ?? '']), ...(product !== 'ehr' && billingOnly(permissions) ? ['Finance'] : [])])
  const nav: NavGroup[] = groups.map(group => ({
    title: group.label,
    collapsible: Boolean(group.label),
    defaultOpen: OPEN.has(group.label ?? ''),
    items: group.items.map(item => ({ to: item.href, label: item.label, icon: iconOf(item.icon), // A single product lists pages below its home (pharmacy/new-sale): its home is current only at its own address.
      end: item.href === '/provider' || (product !== 'ehr' && item.href === `/provider/${info.home}`) })),
  }))
  // Each product on its own site: the other sites that serve the rest of what this session may open.
  const otherSites = otherSitesGroup(allowed.filter(page => pageUsable(page, BLUE_PAGES, session, viewing)), backPath, session.actor.products)
  if (otherSites) nav.push(otherSites)
  const tabsFor = (path: string) => listed.find(page => page.path === path || page.path === `${path}/*`)
  const tab = (path: string, label: string, fallback: NavItem) => { const page = tabsFor(path); return page ? { to: pageHrefOf(page), label, icon: iconOf(page.icon) } : fallback }
  const facilityTab: NavItem = { to: '/provider/institutions', label: 'Facility', icon: Hospital }
  // A single product keeps Patients and Access requests on every site (product.ts; parity report 3.1 #7): the phone's
  // tabs lead there first, then Staff and Audit in their place. A place is never shown twice (Staff and Audit both
  // fall back to Facility when neither is open).
  const phoneTabs = uniqueTabs(product === 'ehr' ? [home, tab('patients', 'Patients', home), tab('clinical', 'Consult', home)]
    : [home, ...[tabsFor('patients') ? tab('patients', 'Patients', facilityTab) : null,
      tabsFor('requests/*') || tabsFor('requests') ? tab('requests', 'Access', facilityTab) : null,
      tab('staff', 'Staff', facilityTab), tab('audit', 'Audit', facilityTab)].filter((item): item is NavItem => item !== null)])
  const findItem = { to: '/provider/patients', label: 'Find a patient', hint: 'By Health ID, with their approval', icon: Search, main: true }
  // Access requests ask the patient to share their record with this facility: nothing goes to another facility.
  // Said as the page and copy.ts say it ("Ask a patient"), not "Request record access".
  const askItem = { to: '/provider/requests', label: 'Ask a patient for access', hint: 'Ask a patient to share their record here', icon: ShieldCheck }
  const canFind = tabsFor('patients') !== undefined
  const canAsk = tabsFor('requests/*') !== undefined || tabsFor('requests') !== undefined
  // A single product's Start offers only the two ways to a record its staff have: registration and vitals stay the EHR's.
  const startItems = [
    ...(canFind ? [findItem] : []),
    ...(product === 'ehr' && tabsFor('registration') ? [{ to: '/provider/registration', label: 'Register a patient', hint: 'New Health ID at the front desk', icon: UserPlus }] : []),
    ...(product === 'ehr' && (tabsFor('triage/*') || tabsFor('triage')) ? [{ to: '/provider/triage', label: 'Record vitals', hint: 'Triage and observations', icon: Activity }] : []),
    ...(canAsk ? [askItem] : []),
  ]

  return (
    // Outermost, as around the redirects above. A screen that opens nothing (a demo facility on another site, a product
    // this account may not use here) makes no opening read of the access requests.
    <AttentionProvider facilityId={facility?.id} permissions={permissions} readOnOpen={!facilitySite && !(cannotUse && here)}>
      <BluePagesProvider value={BLUE_PAGES}><OpenPagesProvider value={openHere}>
        <EhrAppShell className="hid-ehr-host" sidebar={null} topBar={null}
          // While the session is checked, today's lock screen stands in for the page, as today's <main> hides.
          mainHidden={lock !== null}>
          <AppShell
            mainAs="div"
            wide
            brand={<a href="/provider" onClick={event => { event.preventDefault(); navigate('/provider') }} className="inline-flex items-center gap-2.5 no-underline" aria-label={`Health ID ${info.name} home`}>
              <BrandLogo className="h-7 w-auto" /><Badge tone="brand" size="sm">{info.name}</Badge></a>}
            switcher={{
              name: facility?.name ?? `Health ID ${info.name}`,
              subtitle: `${roles}${isDemoFacility(facility?.id) ? ' · Demo facility' : ''}${testFacilitySuffix(facility)}`,
              avatar: <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-fill text-white"><info.icon className="size-5" /></span>,
              menu: close => <ul className="m-0 list-none p-0">
                {/* Classic's name for the place a facility is switched from (staff/App.tsx "Working at"), which the
                    facility question tells people they can switch from later (ChooseWorkspace.tsx). */}
                <li className="px-2.5 pb-1 pt-1.5 text-overline text-ink-3">Working at</li>
                {session.actor.facilities.map(f => <li key={f.id}><button type="button" id={facilityButton(f.id)} onClick={() => { if (f.id !== facility?.id) { setSwitchError(''); setProposed({ id: f.id, name: f.name }); focus(FACILITY_QUESTION) } else close() }} disabled={switching !== null}
                  aria-pressed={proposed?.id === f.id ? true : undefined} aria-current={f.id === facility?.id ? 'true' : undefined}
                  className="flex w-full cursor-pointer disabled:cursor-wait items-center gap-2.5 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm text-ink hover:bg-hover">
                  <span className="min-w-0 flex-1 truncate">{f.name}{testFacilitySuffix(f)}</span>{f.id === switching ? <span className="text-ink-3">Switching…</span> : null}{f.id === facility?.id && <Check className="size-4 text-brand" aria-hidden />}</button></li>)}
                {/* Classic's in-place question (staff/App.tsx Shell): nothing switches until it is confirmed. */}
                {proposed ? <li role="group" aria-labelledby={FACILITY_QUESTION} className="m-1 rounded-md bg-subtle p-2.5">
                  <p id={FACILITY_QUESTION} tabIndex={-1} className="m-0 text-sm text-ink outline-none">{facility ? `You are working at ${facility.name}. Switch to ${proposed.name}?` : `Work at ${proposed.name}?`}{activePatient ? ' The open patient record will close.' : ''}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="primary" onClick={() => { close(); switchTo(proposed.id, proposed.name) }}>Switch facility</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setProposed(null); focus(facilityButton(proposed.id)) }}>Cancel</Button>
                  </div></li> : null}
                {/* My profile is a sample that saves nothing: the demo facilities' alone. */}
                {isDemoFacility(facility?.id) ? <li><button type="button" onClick={() => { close(); setSamplePanel('profile') }} className="flex w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm text-ink-2 hover:bg-hover"><UserRound className="size-4" aria-hidden />My profile</button></li> : null}
                {/* Help: the Help page, with the support assistant where this build offers it. The menu closes as the page opens:
                    a page that asks first gives the focus back to what was pressed. */}
                <li><button type="button" onClick={() => { if (supportChatOffered()) { close(); setSamplePanel('help') } else leaveFor(() => { close(); navigate('/provider/help') }) }} className="flex w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm text-ink-2 hover:bg-hover"><CircleHelp className="size-4" aria-hidden />Help</button></li>
              </ul>,
              problem: switchRefused,
            }}
            nav={nav}
            extraFooter={<p className="hid-ehr-blue-access-note m-0 px-5 pb-3 text-xs text-ink-3">{ACCESS_LIMITED}</p>}
            person={{ name, detail: session.actor.email ?? roles }}
            onSignOut={leave}
            signingOut={signingOut}
            signOutProblem={signOutError || undefined}
            headerStart={<>
              <a href="/provider" onClick={event => { event.preventDefault(); navigate('/provider') }} className="inline-flex items-center no-underline pointer-coarse:min-h-12 lg:hidden" aria-label={`Health ID ${info.name} home`}><BrandLogo className="h-7 w-auto" /></a>
              {arrival ? <SwitchBackLink arrival={arrival} /> : null}
              <span className="hidden min-w-0 items-center gap-2 text-sm text-ink-3 lg:inline-flex"><Hospital className="size-4" aria-hidden /><span className="truncate font-medium text-ink">{facility?.name}{testFacilitySuffix(facility)}</span>{isDemoFacility(facility?.id) ? <DemoChip facility={facility?.name ?? 'This facility'} /> : null}</span>
            </>}
            headerActions={<div className="hid-ehr-host-actions flex items-center gap-2"><WorkspaceSearch pages={listed} />
              {/* The Guide for the page open now, in plain sight on every page (owner, 18 Nov 2026). */}
              <PageGuideButton guide={match?.page.status === 'sample' ? SAMPLE_GUIDE : guideFor(location.pathname)} label={shownTitle}
                onAllGuides={() => leaveFor(() => navigate('/provider/help'))} onSupport={supportChatOffered() ? () => setSamplePanel('help') : undefined} />
              {/* Help in plain sight, where the build offers the support assistant (the facility menu keeps its own). */}
              {/* Help: the support assistant where the build offers it, with the guides one click inside; otherwise the
                  Help page of guides and what's new (QA P1-7). */}
              <SupportHelpButton onOpen={() => supportChatOffered() ? setSamplePanel('help') : leaveFor(() => navigate('/provider/help'))} />
              <NotificationsButton /></div>}
            tabs={phoneTabs}
            create={startItems.length > 0 ? { label: 'Start', items: startItems } : undefined}
          >
            <div ref={pageRef} className="hid-ehr-blue-page @container">
              {/* A page printed as it is (a sample's Print) carries the shared print header; off the screen. */}
              <PrintHeader facility={facility?.name} printOnly />
              {signOutError ? <Alert intent="error" title="Couldn’t sign out">{signOutError}</Alert> : null}
              {switchRefused}
              <RedirectNotice />
              {/* A page the sidebar doesn't list (a sample opened from a record's history, a page reached by its address)
                  says where it is, since no menu line lights up for it (UX review, 17 Nov 2026). */}
              {match && !listed.some(page => page.path === match.page.path || (match.page.tabOf !== undefined && basePath(page.path) === match.page.tabOf)) && match.page.group !== ''
                ? <nav aria-label="Where you are" className="mb-3 flex flex-wrap items-center gap-1.5 text-[13px] text-ink-3">
                    <span>{sidebarGroupOf(match.page, product)}</span><span aria-hidden="true">›</span>
                    <span aria-current="page" className="font-medium text-ink">{match.page.label}</span>
                  </nav> : null}
              <ReviewBanner />
              {/* A lab, pharmacy or outreach on its own lands on its own first page and may never see Home's card, which
                  classic's Overview showed on every site (ReviewBanner.tsx FacilityCheckCard; parity report 3.3-27):
                  "Pending" while Health ID support checks the facility, then "Done" once. Only above its own pages: it
                  leaves when another page opens, and its "Done" is not shown again. */}
              {product !== 'ehr' && facility && match && (basePath(match.page.path) === info.home || basePath(match.page.path).startsWith(`${info.home}/`))
                ? <FacilityCheckCard facility={facility} /> : null}
              <BillingBanner />
              {tabs.length > 0 ? (
                <EhrModuleTabs
                  label={tabs[0]!.label}
                  currentId={basePath(match!.page.path)}
                  tabs={tabs.filter((tab, index) => index > 0 || tab.ownTab !== false)
                    .map(tab => ({ id: basePath(tab.path), label: tab === tabs[0] ? tab.tabLabel ?? tab.label : tab.label, href: pageHrefOf(tab) }))}
                  onNavigate={follow}
                />
              ) : null}
              {/* A page that fails would take the frame with it: the boundary keeps the sidebar and the account menu. */}
              <BluePageBoundary key={`${match?.page.keepsState ? match.page.path : location.pathname}#${closed}`}>
                {/* A page's own <Routes> resolve from its address: index is the page, "new" is <page>/new. */}
                <UNSAFE_RouteContext.Provider value={NO_PARENT_ROUTE}>
                  <Routes>
                    <Route path={match ? `${pageHrefOf(match.page)}/*` : '/provider/*'}
                      element={<TodayPageProvider value={todayPage}>{content}</TodayPageProvider>} />
                  </Routes>
                </UNSAFE_RouteContext.Provider>
              </BluePageBoundary>
              {drawer ? <DrawnPage drawer={drawer} session={session} viewing={viewing} todayPage={todayPage} /> : null}
            </div>
            {/* Fictional figures: only where the page itself is a sample. */}
            {match?.page.status === 'sample' ? <ConnectionStatus /> : null}
            {/* Help opens the support assistant, never the sample panel: the menu offers Help only where the chat is served. */}
            <AccountSamplePanel panel={samplePanel === 'help' && supportChatOffered() ? null : samplePanel} onClose={() => setSamplePanel(null)} />
            <SupportChatDrawer open={samplePanel === 'help' && supportChatOffered()} onClose={() => setSamplePanel(null)}
              onGuides={location.pathname.startsWith('/provider/help') ? undefined : () => leaveFor(() => { setSamplePanel(null); navigate('/provider/help') })} />
          </AppShell>
        </EhrAppShell>
      </OpenPagesProvider></BluePagesProvider>
    </AttentionProvider>
  )
}

/**
 * The address a drawer holds, rendered as the frame renders a page (its own routes, its page context), inside the drawer.
 * A page this session may not open says so there, as it would as a page.
 */
function DrawnPage({ drawer, session, viewing, todayPage }: {
  drawer: RouteDrawerState; session: StaffSession | null; viewing: Parameters<typeof pageAllowed>[2]; todayPage: ReturnType<typeof useOutlet>
}) {
  const match = matchBluePage(BLUE_PAGES, drawer.drawn.pathname)
  if (!match || !session) return null
  const allowedHere = pageAllowed(match.page, session, viewing) || (!TODAY_PAGES.has(match.page) && pageOpensForEveryRole(match.page, session))
  return (
    <AtLocation location={drawer.drawn}>
      <RouteDrawerPanel drawer={drawer} fallbackTitle={match.page.label}>
        <BluePageBoundary key={drawer.drawn.pathname}>
          <UNSAFE_RouteContext.Provider value={NO_PARENT_ROUTE}>
            <Routes>
              <Route path={`${pageHrefOf(match.page)}/*`} element={<TodayPageProvider value={todayPage}>{allowedHere
                ? <BluePageProvider value={match}>{match.page.element}</BluePageProvider>
                : <Refused page={match.page} session={session} shownHere={pageShownHere(match.page, session)} />}</TodayPageProvider>} />
            </Routes>
          </UNSAFE_RouteContext.Provider>
        </BluePageBoundary>
      </RouteDrawerPanel>
    </AtLocation>
  )
}

/**
 * A page this session may not open, in its place: its own refusal where it has one (Laboratory unavailable, Billing
 * access unavailable), else the plain one (PageUnavailable). A page not shown at this facility says why where it can
 * (`whyHidden`: the billing pages, checking, can't be reached or not switched on here), but only to a session that holds
 * its permission: any other is told it is not open to its role, whatever the facility answered. Any other page not
 * shown here says it is the demo's (DeniedPage). Never a trip Home with a general notice (parity report 3.3-50).
 */
function Refused({ page, session, shownHere }: { page: EhrBluePage; session: StaffSession; shownHere: boolean }) {
  const facility = session.actor.facility
  if (page.refusal) return page.refusal
  if (shownHere || (page.whyHidden && !holdsPagePermission(page, session))) return <PageUnavailable label={page.label} facility={facility} />
  return page.whyHidden ?? <DeniedPage label={page.label} facility={facility?.name ?? 'this facility'} />
}

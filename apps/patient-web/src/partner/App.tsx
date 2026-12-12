import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import {
  Activity, Building2, Coins, FileSpreadsheet, FileText, Handshake, LayoutDashboard, Receipt, UserRound, Users, Wallet,
} from 'lucide-react'
import { BrandLogo } from '../BrandLogo'
import { AppShell, type NavGroup, type NavItem } from '../kasuwa/AppShell'
import { Badge } from '../kasuwa/ui'
import { PartnerInvitation } from './auth/PartnerInvitation'
import { PartnerRecovery } from './auth/PartnerRecovery'
import { PartnerSignIn } from './auth/PartnerSignIn'
import { ActivityPage } from './pages/Activity'
import { AgreementPage } from './pages/Agreement'
import { EarningsPage } from './pages/Earnings'
import { FacilitiesPage } from './pages/Facilities'
import { FacilityPage } from './pages/Facility'
import { CheckingPage, FailedPage, NotAvailablePage, RefusedPage } from './pages/HubStates'
import { NotFoundPage } from './pages/NotFound'
import { OverviewPage } from './pages/Overview'
import { PaymentsPage } from './pages/Payments'
import { ProfilePage } from './pages/Profile'
import { ReportsPage } from './pages/Reports'
import { TeamPage } from './pages/Team'
import { TeamMemberPage } from './pages/TeamMember'
import { TransactionsPage } from './pages/Transactions'
import { PartnerSessionProvider, usePartner, usePartnerSession } from './session'
import type { PartnerMe } from './types'
import { MEMBER_TYPE_WORDS } from './words'

/**
 * partner-web (hid-system EARN-1): the Partner Hub on earn.healthidentitydirectory.com and its staging host, a host
 * mode of this portal that is still its own app (HidApp `partner-web`, no patient data). The invitation and recovery
 * pages are open to anyone; everything else follows the session (session.tsx): sign-in, the hub's not-available state
 * on a 503, the agreement first while it is required, then the hub.
 */
export function App() {
  return <PartnerSessionProvider><PartnerRoutes /></PartnerSessionProvider>
}

function PartnerRoutes() {
  const { pathname } = useLocation()
  const { state, signedIn, signOut, signingOut, reload } = usePartnerSession()
  // Opening an invitation and resetting a password need no session, whatever the session is.
  if (pathname === '/invitation') return <PartnerInvitation />
  if (pathname === '/recover') return <PartnerRecovery />
  switch (state.kind) {
    case 'checking': return <CheckingPage />
    case 'signed-out': return <Routes>
      <Route path="/sign-in" element={<PartnerSignIn notice={state.notice} onSignedIn={signedIn} />} />
      <Route path="*" element={<Navigate to="/sign-in" replace />} />
    </Routes>
    case 'closed': return <NotAvailablePage onRetry={reload} onSignOut={() => void signOut()} signingOut={signingOut} />
    case 'refused': return <RefusedPage onSignOut={() => void signOut()} signingOut={signingOut} />
    case 'failed': return <FailedPage onRetry={reload} onSignOut={() => void signOut()} signingOut={signingOut} />
    case 'open': return state.me.agreement.required ? <AgreementFirst /> : <Hub />
  }
}

/** While the agreement is required, the hub is the agreement alone (contract section 13): no navigation to pages it refuses. */
function AgreementFirst() {
  const { pathname } = useLocation()
  if (pathname !== '/agreement') return <Navigate to="/agreement" replace />
  return <main className="min-h-dvh bg-canvas px-4 py-8 sm:py-12">
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <BrandLogo className="h-8 w-auto self-start" />
      <AgreementPage />
    </div>
  </main>
}

const OVERVIEW: NavItem = { to: '/', label: 'Overview', icon: LayoutDashboard, end: true }

/** The places this partner can open, from the codes `GET /me` gives (hints only: the routes decide). */
export function partnerNavigation(me: PartnerMe): NavGroup[] {
  const can = (code: string) => me.permissions.includes(code)
  const work: NavItem[] = [
    OVERVIEW,
    ...(me.member.memberType === 'master' && can('partner.team.read') ? [{ to: '/team', label: 'Team', icon: Users }] : []),
    ...(can('partner.lead.read') ? [{ to: '/facilities', label: 'Facilities', icon: Building2 },
      { to: '/transactions', label: 'Facility transactions', icon: Receipt }] : []),
  ]
  const money: NavItem[] = [
    ...(can('partner.earnings.read') ? [{ to: '/earnings', label: 'Earnings', icon: Coins }, { to: '/payments', label: 'Payments', icon: Wallet }] : []),
    ...(can('partner.report.read') ? [{ to: '/reports', label: 'Reports', icon: FileSpreadsheet }] : []),
  ]
  const account: NavItem[] = [
    { to: '/activity', label: 'Activity', icon: Activity },
    ...(can('partner.agreement.accept') ? [{ to: '/agreement', label: 'Agreement', icon: FileText }] : []),
    { to: '/profile', label: 'Profile', icon: UserRound },
  ]
  return [{ items: work }, ...(money.length ? [{ title: 'Money', items: money }] : []), { title: 'Account', items: account }]
}

/** Three phone tabs: Overview, then the first places of the list. */
function phoneTabs(nav: readonly NavGroup[]): readonly NavItem[] {
  const items = nav.flatMap(group => group.items)
  const preferred = ['/facilities', '/earnings', '/team', '/profile']
  const rest = preferred.flatMap(path => items.filter(item => item.to === path))
  return [OVERVIEW, ...rest].slice(0, 3)
}

function Hub() {
  const { me, can } = usePartner()
  const { signOut, signingOut } = usePartnerSession()
  const nav = partnerNavigation(me)
  const brand = <Link to="/" aria-label="Partner Hub home" className="inline-flex items-center gap-2.5 no-underline">
    <BrandLogo className="h-7 w-auto" /><Badge tone="brand" size="sm">Partners</Badge></Link>
  const isMaster = me.member.memberType === 'master'
  return <AppShell brand={brand}
    switcher={{ name: 'Partner Hub', subtitle: me.reportingMaster ? `${MEMBER_TYPE_WORDS.field} · ${me.reportingMaster.name}’s team` : MEMBER_TYPE_WORDS[me.member.memberType],
      avatar: <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-fill text-white"><Handshake className="size-5" /></span> }}
    nav={nav}
    person={{ name: me.member.fullName, detail: me.member.email, profileTo: '/profile' }}
    onSignOut={() => void signOut()} signingOut={signingOut} skipLink="Skip to content"
    headerStart={<span className="lg:hidden">{brand}</span>}
    tabs={phoneTabs(nav)}>
    <Routes>
      <Route path="/" element={<OverviewPage />} />
      <Route path="/sign-in" element={<Navigate to="/" replace />} />
      <Route path="/agreement" element={<AgreementPage />} />
      {isMaster && can('partner.team.read') && <>
        <Route path="/team" element={<TeamPage />} />
        <Route path="/team/:memberId" element={<TeamMemberPage />} />
      </>}
      {can('partner.lead.read') && <>
        <Route path="/facilities" element={<FacilitiesPage />} />
        <Route path="/facilities/:leadId" element={<FacilityPage />} />
        <Route path="/transactions" element={<TransactionsPage />} />
      </>}
      {can('partner.earnings.read') && <>
        <Route path="/earnings" element={<EarningsPage />} />
        <Route path="/payments" element={<PaymentsPage />} />
      </>}
      {can('partner.report.read') && <Route path="/reports" element={<ReportsPage />} />}
      <Route path="/activity" element={<ActivityPage />} />
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  </AppShell>
}

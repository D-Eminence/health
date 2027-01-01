import { lazy, Suspense, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Compass } from 'lucide-react'
import { PATIENT_ROUTE } from '@hid/auth'
import { RequireAccess } from './RequireAccess'
import { BrandLogo } from './BrandLogo'
import { useDocumentTitle } from './authSteps'
import { SessionProvider } from './session'
import { PatientSupport } from './PatientSupport'
import { patientChatEnabled } from './chatFeatures'
import { SelectedPatientChat as PatientChat } from './routes/SelectedPatientChat'
import { Overview } from './routes/Overview'
import { SignedInReturn, SignIn } from './routes/SignIn'
import { Enrollment } from './routes/Enrollment'
import { ParticipatingFacilitiesPage } from './routes/ParticipatingFacilities'
import { Recovery } from './routes/Recovery'
import { PrincipalRecovery } from './routes/PrincipalRecovery'
import { AccessPage, NotificationsPage, PortalShell, ProfilePage, RecordsPage, SettingsRedirect } from './routes/Portal'
import { resolveStaffProductHostname, isPlatformAdminHostname, PLATFORM_ADMIN_ROUTE, STAFF_RECOVERY_PATH, staffPageElsewhere } from './productHostname'
import { isStaffPath, OpenStaffPage } from './staffSignIn'
import {
  CLINICIAN_SIGNUP_PATH, CLINICIAN_STATUS_PATH, OUTREACH_INVITATION_PATH, OUTREACH_SIGNUP_PATH, OUTREACH_TERMS_PATH, outreachSignUpHere,
  STAFF_INVITATION_PATH,
} from './productHostname'
import { rightSiteHref, siteNameOf } from './productSites'
import { openSite } from './openSite'
import { usesNovuBackend } from './backendContract'
import { LEGACY_PATIENT_PATHS } from './legacyPaths'
import { ShareRecords } from './routes/ShareRecords'
import { MyAppointments } from './routes/MyAppointments'
import { SharedCardPage, SharedCardPreview } from './routes/SharedCard'
import { cardSharesEnabled } from './cardSharesFlag'
import { BLUE_FOR_ALL } from './ehr-blue/clinicSwitch'
import { Button, EmptyState } from './kasuwa/ui'
import { portalHandsOff, staffHandOffSite } from './sso/singleSignOn'
import { StaffSignInHandOff } from './sso/SignInHandOff'

const StaffApp = lazy(async () => ({ default: (await import('./staff/App')).App }))
// Facility sign-up: the blue registration once the clinic switch is on (clinicSwitch.ts, a one-line constant module, so
// no blue code reaches this bundle), today's page until then. Both load lazily, at the same address.
const ProviderEnrollment = lazy(async () => BLUE_FOR_ALL
  ? { default: (await import('./ehr-blue/signup/BlueProviderEnrollment')).BlueProviderEnrollment }
  : { default: (await import('./staff/routes/ProviderEnrollment')).ProviderEnrollment })
// Open sign-up on outreach. (owner decisions of 11 November 2026): the organiser sign-up, its terms, and an invitation to help.
const OutreachOrganiserSignUp = lazy(async () => ({ default: (await import('./ehr-blue/signup/OutreachOrganiserSignUp')).OutreachOrganiserSignUp }))
const OutreachTerms = lazy(async () => ({ default: (await import('./ehr-blue/signup/OutreachTerms')).OutreachTerms }))
const OutreachInvitation = lazy(async () => ({ default: (await import('./ehr-blue/signup/OutreachInvitation')).OutreachInvitation }))
const ClinicianSignUp = lazy(async () => ({ default: (await import('./staff/routes/ClinicianSignUp')).ClinicianSignUp }))
const ClinicianApplicationStatus = lazy(async () => ({
  default: (await import('./staff/routes/ClinicianApplicationStatus')).ClinicianApplicationStatus }))
const AdminApp = lazy(async () => ({ default: (await import('./admin/App')).App }))
const StaffInvitation = lazy(async () => ({ default: (await import('./staff/routes/StaffInvitation')).StaffInvitation }))
// The blue EHR's recovery and invitation, once the clinic switch is on (BLUE_FOR_ALL, as for sign-up above): today's
// steps and words. Marked pure so that, while the switch is off and nothing uses them, the build drops both calls and
// the entry bundle names no blue chunk.
const BlueRecovery = /* @__PURE__ */ lazy(async () => ({ default: (await import('./ehr-blue/frame/auth/BlueRecovery')).BlueRecovery }))
const BlueStaffInvitation = /* @__PURE__ */ lazy(async () => ({ default: (await import('./ehr-blue/frame/auth/BlueStaffInvitation')).BlueStaffInvitation }))

// Sending the Health ID card by email, and the page its link opens (BACKEND-NEEDS.md §2): off (cardSharesFlag.ts), so no
// address below leads to one of these, and none of their files is ever loaded.
const CardReceiverPage = lazy(async () => ({ default: (await import('./routes/CardReceiver')).CardReceiverPage }))
const CardStopPage = lazy(async () => ({ default: (await import('./routes/CardReceiver')).CardStopPage }))
const CardPrivacyPage = lazy(async () => ({ default: (await import('./routes/CardReceiver')).CardPrivacyPage }))
const CardLinkPreview = lazy(async () => ({ default: (await import('./routes/CardLinkPreview')).CardLinkPreview }))
const ShareCard = lazy(async () => ({ default: (await import('./routes/ShareCard')).ShareCard }))

/** An address the portal has no page for (an old or mistyped link): the designed state, with one way on, to Home. */
export function PatientNotFound() {
  useDocumentTitle('Page not found · Health ID')
  return <EmptyState titleAs="h1" icon={Compass} title="Page not found" description="We couldn’t find that page. The link may be old or mistyped."
    action={<Button to="/" variant="primary">Go to Home</Button>} />
}

function PatientRoutes() {
  return (
    <Routes>
      {/* With single sign-on on (sso/singleSignOn.ts), app.'s sign-in entrance hands off to auth. once the session check
          finds none (RequireAccess), and a signed-in patient goes Home; unset, today's sign-in page. */}
      <Route path="/sign-in" element={portalHandsOff() ? <RequireAccess requirement={PATIENT_ROUTE}><SignedInReturn /></RequireAccess> : <SignIn />} />
      <Route path="/enroll" element={<Enrollment />} />
      <Route path="/enroll/facilities" element={<ParticipatingFacilitiesPage />} />
      <Route path="/recover" element={<Recovery />} />
      {/* Sharing by card: the patient's preview of the provider's page, and the page a shared link opens (dormant until the
          one-time-code routes exist: it says it isn't available yet and reads nothing). While the card by email is on, the
          page a link opens is outside the session, in App below, and what is left here is an address with a secret in its
          path: nothing of it is read or sent. */}
      <Route path="/card/preview" element={<RequireAccess requirement={PATIENT_ROUTE}>{cardSharesEnabled()
        ? <Suspense fallback={<main><p role="status">Loading your card…</p></main>}><CardLinkPreview /></Suspense> : <SharedCardPreview />}</RequireAccess>} />
      <Route path="/card" element={<SharedCardPage />} />
      <Route path="/card/:token" element={<SharedCardPage />} />
      {/* hid-1.0's old addresses open the page that replaces each; nothing of the old address is kept. */}
      {Object.entries(LEGACY_PATIENT_PATHS).map(([from, to]) => <Route key={from} path={from} element={<Navigate to={to} replace />} />)}
      <Route path="/" element={<RequireAccess requirement={PATIENT_ROUTE}><PortalShell /></RequireAccess>}>
        <Route index element={<Overview />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="records" element={<RecordsPage />} />
        {patientChatEnabled() && <Route path="chat" element={<PatientChat />} />}
        <Route path="access" element={<AccessPage />} />
        {/* Share my records (hid-system 0095): opens Access and consent where the backend does not serve sharing (404). */}
        <Route path="access/share" element={<ShareRecords />} />
        {/* Send my card by email: no page at all while it is off. */}
        {cardSharesEnabled() && <Route path="access/share/card" element={<Suspense fallback={null}><ShareCard /></Suspense>} />}
        <Route path="notifications" element={<NotificationsPage />} />
        {/* "My appointments", read only (hid-system APPT-1, 0156; Novu only: hid-system main has no such route). */}
        {usesNovuBackend() && <Route path="appointments" element={<MyAppointments />} />}
        {/* Settings is gone: its parts are on the profile, and an old link opens it at the same #. */}
        <Route path="settings" element={<SettingsRedirect />} />
        <Route path="*" element={<PatientNotFound />} />
      </Route>
    </Routes>
  )
}

/**
 * A page another Health ID site serves (productSites.ts): it opens there, in place of this address. Until the browser
 * leaves, and if it does not, the page says where it went, by the product's plain name, and links there.
 */
function OnAnotherSite({ href }: { href: string }) {
  const name = siteNameOf(href)
  useDocumentTitle('Opening another Health ID site · Health ID')
  useEffect(() => { openSite(href) }, [href])
  return <main className="patient-page">
    <BrandLogo className="patient-state-logo" />
    <div className="patient-access-state">
      <h1>Opening another Health ID site</h1>
      <p role="status">This page is on {name}. Opening it there…</p>
      <div className="patient-state-actions"><a className="patient-primary-button" href={href}>Continue to {name}</a></div>
    </div>
  </main>
}

function ProductHostnameGate({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  const hostname = window.location.hostname
  const product = resolveStaffProductHostname(hostname)

  // The production portal serves patients only, and an admin site platform administrators only: any staff page there
  // (/provider and every page under it), however it is reached, opens the same page on the product site it belongs on
  // at once (the EHR site unless the address names another product: staffSignIn.tsx), before the staff workspace
  // loads or asks anything.
  const elsewhere = isStaffPath(location.pathname) ? staffPageElsewhere(hostname, location) : null
  if (elsewhere) return <OpenStaffPage href={elsewhere.href} site={elsewhere.product} />

  if (isPlatformAdminHostname(hostname) && location.pathname === '/') {
    return <Navigate to={PLATFORM_ADMIN_ROUTE} replace />
  }

  if (product && location.pathname === '/') {
    return <Navigate to={product.route} replace />
  }

  // Each product on its own site (owner, 2026-10-31): an address another site serves, typed or followed from a link,
  // opens there. That is only another product's own page, or the patient portal's: a product site keeps the hospital
  // EHR's pages, where the frame opens the product's Home, and the main site's staff addresses are the rule above's
  // (owner, 2026-11-02).
  const otherSiteHref = rightSiteHref(location, hostname)
  if (otherSiteHref) return <OnAnotherSite href={otherSiteHref} />

  return <>{children}</>
}

const CardPages = ({ children }: { children: React.ReactNode }) =>
  <Suspense fallback={<main><p role="status">Opening…</p></main>}>{children}</Suspense>

/**
 * One authenticated portal origin, with separate session and permission scopes.
 * A workspace still loading is a main landmark holding its status: a role on
 * the main element itself would replace the landmark.
 */
export function App() {
  const staffWorkspace = <Suspense fallback={<main><p role="status">Opening provider workspace…</p></main>}><StaffApp /></Suspense>
  const staffSite = staffHandOffSite()
  return <ProductHostnameGate><Routes>
    <Route path={STAFF_RECOVERY_PATH} element={BLUE_FOR_ALL
      ? <Suspense fallback={<main><p role="status">Opening account recovery…</p></main>}><BlueRecovery /></Suspense>
      : <PrincipalRecovery audience="staff" />} />
    {/* On outreach. the sign-up address is "Start running outreach", the organiser sign-up; elsewhere facility sign-up. */}
    <Route path="/provider/enroll" element={outreachSignUpHere(window.location.hostname)
      ? <Suspense fallback={<main><p role="status">Opening outreach sign-up…</p></main>}><OutreachOrganiserSignUp /></Suspense>
      : <Suspense fallback={<main><p role="status">Opening provider enrollment…</p></main>}><ProviderEnrollment /></Suspense>} />
    <Route path={OUTREACH_SIGNUP_PATH} element={<Suspense fallback={<main><p role="status">Opening outreach sign-up…</p></main>}><OutreachOrganiserSignUp /></Suspense>} />
    <Route path={OUTREACH_TERMS_PATH} element={<Suspense fallback={<main><p role="status">Opening the organiser terms…</p></main>}><OutreachTerms /></Suspense>} />
    <Route path={OUTREACH_INVITATION_PATH} element={<Suspense fallback={<main><p role="status">Opening your invitation…</p></main>}><OutreachInvitation /></Suspense>} />
    {/* A facility's staff invitation (Novu, P4b): public, outside the provider workspace and its session. */}
    {usesNovuBackend() && <Route path={STAFF_INVITATION_PATH} element={<Suspense fallback={<main><p role="status">Opening your invitation…</p></main>}>
      {BLUE_FOR_ALL ? <BlueStaffInvitation /> : <StaffInvitation />}</Suspense>} />}
    {/* Clinician self sign-up (hid-system ADR-066): public, outside the provider workspace and its session. */}
    <Route path={CLINICIAN_SIGNUP_PATH} element={<Suspense fallback={<main><p role="status">Opening clinician sign-up…</p></main>}><ClinicianSignUp /></Suspense>} />
    <Route path={CLINICIAN_STATUS_PATH} element={<Suspense fallback={<main><p role="status">Opening your clinician application…</p></main>}><ClinicianApplicationStatus /></Suspense>} />
    <Route path="/admin/recover" element={<PrincipalRecovery audience="admin" />} />
    {/* With single sign-on on (sso/singleSignOn.ts), on a staff product site, the workspace's sign-in hands off to auth.
        (sso/SignInHandOff.tsx); unset, today's workspace exactly. */}
    <Route path="/provider/*" element={staffSite ? <StaffSignInHandOff site={staffSite}>{staffWorkspace}</StaffSignInHandOff> : staffWorkspace} />
    <Route path="/admin/*" element={<Suspense fallback={<main><p role="status">Opening platform workspace…</p></main>}><AdminApp /></Suspense>} />
    {/* The page a card link opens, /card#<its secret>, with "Stop these emails" and the privacy notice. Outside
        SessionProvider: it never reads, refreshes or ends a patient's session in this browser. While the card by email is
        off these are not here, and the addresses lead where PatientRoutes has them. */}
    {cardSharesEnabled() && <Route path="/card" element={<CardPages><CardReceiverPage /></CardPages>} />}
    {cardSharesEnabled() && <Route path="/card/stop" element={<CardPages><CardStopPage /></CardPages>} />}
    {cardSharesEnabled() && <Route path="/card/privacy" element={<CardPages><CardPrivacyPage /></CardPages>} />}
    <Route path="/*" element={<SessionProvider><PatientRoutes /><PatientSupport /></SessionProvider>} />
  </Routes></ProductHostnameGate>
}

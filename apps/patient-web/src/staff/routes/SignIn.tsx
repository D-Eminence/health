import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { isHidApiError, plainErrorText } from '@hid/http'
import { Field, Input, PasswordInput } from '@hid/ui'
import { Alert, Button, buttonClass } from '../../kasuwa/ui'
import { getEnvironment } from '../env'
import { useStaff } from '../App'
import type { StaffLoginChallenge, StaffSession } from '../api'
import { AuthLayout } from '../../AuthLayout'
import { loadTurnstileScript, turnstileSize } from '../../Turnstile'
import {
  CLINICIAN_STATUS_PATH, patientSignInHref, PROVIDER_ENROLLMENT_PATH, providerEnrollmentHref, resolveStaffProductHostname, STAFF_JOIN_PATH,
  STAFF_RECOVERY_PATH, staffLoginAction, staffRecoveryHref, staffSignInHref,
} from '../../productHostname'
import { staffLandingPath } from '../navigation'
import { staffReturnPath } from '../session'
import { STAFF_MFA_FACTOR_UNPROVEN, STAFF_MFA_UNAVAILABLE, StaffMfaSteps, type StaffMfaLook } from './StaffMfaSteps'
import { ClinicianSignUpEntry, PageLink } from '../clinician/ClinicianSignUpEntry'
import { OpenStaffPage } from '../../staffSignIn'
import { servesClinicianApplications, usesNovuBackend } from '../../backendContract'
import { capturedStaffInvitation } from '../invitationCapture'
import { SIGN_IN_CHECK_NOT_LOADED, signInCheckProblem, type SignInCheckProblem } from '../../staffSignInCheck'
import { NO_FACILITY_YET, productNotAuthorised } from '../../staffSignInRefusals'
import { opensAccountOnly, START_OUTREACH_GROUP_PATH } from '../accountOnly'

/**
 * Said when Identity ended the sign-in for want of an authenticator
 * (403 STAFF_MFA_REQUIRED, hid-system #71): here, and on the session-ended screen.
 */
export const STAFF_MFA_NOTICE = 'Staff now need a code from an authenticator app to sign in. '
  + 'Sign in again to set one up, or to use the one you have.'

function StaffMfaButton({ primary, className, type = 'button', ...rest }: { primary?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} {...rest} className={buttonClass({ variant: primary ? 'primary' : 'ghost', block: primary, className })} />
}

/** The authenticator steps, drawn as the rest of the provider sign-in page is. */
const STAFF_MFA_LOOK: StaffMfaLook = {
  headingAs: 'h1',
  classNames: { step: 'staff-form staff-mfa', note: 'm-0 text-[0.8125rem] text-ink-3', error: 'm-0 text-[0.8125rem] font-medium text-danger-ink', status: 'm-0 text-[0.8125rem] text-success-ink' },
  Button: StaffMfaButton,
}

/** The sign-in step's own words: a refused password, and anything else that stopped it. Never Identity's text. */
const SIGN_IN_FAILED = 'We couldn’t sign you in. Check your connection and try again.'
const SIGN_IN_CODES: Readonly<Record<string, string>> = {
  NO_ACTIVE_FACILITY_MEMBERSHIP: NO_FACILITY_YET,
}
const SIGN_IN_STATUSES: Readonly<Partial<Record<number, string>>> = {
  400: 'Check your email address and password, then try again.',
  401: 'That email address or password isn’t right. Try again.',
}

/**
 * What the page says for a refused password step: the portal's words for the
 * refusals of a right password that mean something for staff sign-in with an
 * authenticator, and otherwise plain words (never Identity's own text).
 */
function passwordRefusal(caught: unknown): string {
  if (isHidApiError(caught) && caught.code === 'STAFF_MFA_FACTOR_UNPROVEN') return STAFF_MFA_FACTOR_UNPROVEN
  if (isHidApiError(caught) && caught.code === 'MFA_UNAVAILABLE') return STAFF_MFA_UNAVAILABLE
  if (isHidApiError(caught) && caught.code === 'PRODUCT_NOT_AUTHORISED') return productNotAuthorised()
  return plainErrorText(caught, SIGN_IN_FAILED, { codes: SIGN_IN_CODES, statuses: SIGN_IN_STATUSES, audience: 'facility' })
}

/**
 * Where a sign-in lands: the page to return to, else the product host's own
 * page, else the Overview. A page to return to is the one the person was on,
 * and is kept. The product host's own page is only the host's default (the
 * workspace sends a signed-out visit there too), so it gives way to the
 * Overview when the working facility cannot use it: the EHR site's Clinical
 * record for a facility administrator, say (staffLandingPath, P4).
 */
function getStaffLandingPath(search: string, session: StaffSession): string {
  // An invitation link carried through this sign-in (Novu, P4b) is accepted first, whatever the return address.
  // An account with no facility yet, on outreach.: the one page it opens (owner's answer to Q88).
  if (opensAccountOnly(session)) return START_OUTREACH_GROUP_PATH
  if (usesNovuBackend() && capturedStaffInvitation()) return STAFF_JOIN_PATH
  const product = resolveStaffProductHostname(window.location.hostname)?.route
  const returnTo = staffReturnPath(new URLSearchParams(search).get('returnTo'))
  if (returnTo && returnTo !== product) return returnTo
  return product ? staffLandingPath(product, session) : '/provider'
}

function TurnstileChallenge({ onToken, resetKey }: { onToken: (token: string) => void; resetKey: number }) {
  const siteKey = getEnvironment().turnstileSiteKey
  const host = useRef<HTMLDivElement>(null)
  const check = useRef<HTMLDivElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const [problem, setProblem] = useState<SignInCheckProblem | null>(null)
  // Try again renders a new widget in place, as the patient pages' check does (Turnstile.tsx): what was typed stays.
  const [attempt, setAttempt] = useState(0)
  const retried = useRef(false)
  const onRetry = useRef(false)
  // Read when the widget answers, so a new callback does not render the widget again.
  const tokenTo = useRef(onToken)
  useEffect(() => { tokenTo.current = onToken }, [onToken])

  useEffect(() => {
    if (!siteKey || !host.current) return
    let active = true
    let widgetId: string | null = null
    // The portal's one loader (Turnstile.tsx): this page adds no script of its own.
    void loadTurnstileScript().then(() => {
      if (!active || !host.current || !window.turnstile) return
      setProblem(null)
      widgetId = window.turnstile.render(host.current, {
        sitekey: siteKey,
        action: staffLoginAction(window.location.hostname),
        size: turnstileSize(host.current, 'normal'),
        // Cloudflare tries again by itself: a token after a failure takes the message away, and focus on Try again goes to
        // the check. A widget already replaced says nothing more.
        callback: (token: string) => {
          if (!active) return
          onRetry.current = document.activeElement !== null && document.activeElement === retryButton.current
          retried.current = false
          setProblem(null)
          tokenTo.current(token)
        },
        'expired-callback': () => { if (active) tokenTo.current('') },
        'error-callback': (code?: unknown) => { if (active) { tokenTo.current(''); setProblem(signInCheckProblem(code)) } },
      })
    }).catch(() => { if (active) setProblem(SIGN_IN_CHECK_NOT_LOADED) })
    return () => { active = false; if (widgetId && window.turnstile) window.turnstile.remove(widgetId) }
  }, [siteKey, resetKey, attempt])

  // After Try again, focus waits with the check, and goes to the new Try again if it fails again. Otherwise it stays put.
  useLayoutEffect(() => {
    if (!problem && onRetry.current) check.current?.focus()
    onRetry.current = false
    if (!problem || !retried.current) return
    retried.current = false
    const active = document.activeElement
    if (active === check.current || active === document.body || active === null) retryButton.current?.focus()
  }, [problem])

  if (!siteKey) return null
  const retry = () => {
    retried.current = true
    check.current?.focus()
    setProblem(null)
    setAttempt(value => value + 1)
  }
  return <div ref={check} role="group" aria-label="Security check" tabIndex={-1} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand">
    <div ref={host} />
    {problem && <>
      <p role="alert" className="m-0 text-[0.8125rem] font-medium text-danger-ink">{problem.words}</p>
      {problem.code && <p className="m-0 mt-1 text-[0.75rem] text-ink-3">Code {problem.code}</p>}
      <button ref={retryButton} type="button" className={buttonClass({ size: 'sm', className: 'mt-2' })} onClick={retry}>Try again</button>
    </>}
  </div>
}

export function SignIn() {
  const { state, login, verifyMfa, sendEnrollmentCode, startEnrollment, activateEnrollment, completeSignIn } = useStaff()
  const location = useLocation()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [turnstileResetKey, setTurnstileResetKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A right password for an account with no active facility: a clinician applicant not yet approved, perhaps (ADR-066).
  const [noFacility, setNoFacility] = useState(false)
  // The second step Identity asked for, while it is shown. The password form is gone meanwhile, so each is a new one.
  const [challenge, setChallenge] = useState<StaffLoginChallenge | null>(null)
  // Back at the password step from a later one, its heading takes focus in the commit that shows it: the step left is gone.
  const heading = useRef<HTMLHeadingElement & HTMLParagraphElement>(null)
  const [returned, setReturned] = useState(0)
  useLayoutEffect(() => { if (returned) heading.current?.focus() }, [returned])
  const siteKey = getEnvironment().turnstileSiteKey
  const mfaRequired = (state.status === 'signed-out' || state.status === 'ended') && state.reason === 'mfa-required'

  if (state.status === 'ready') return <Navigate to={getStaffLandingPath(location.search, state.session)} replace />
  // The production portal serves patients only, and an admin site platform administrators only: there it opens the EHR
  // site's sign-in, which hid-system accepts, at once; a form here would always be refused.
  const elsewhere = staffSignInHref(window.location.hostname)
  if (elsewhere) return <OpenStaffPage href={elsewhere} />
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setNoFacility(false)
    setBusy(true)
    try {
      const answer = await login(email.trim(), password, token || undefined)
      if (answer.kind === 'challenge') {
        // The password has done its part; a new challenge asks for it again.
        setPassword('')
        setChallenge(answer.challenge)
      }
      else finish(answer.session)
    }
    catch (caught) {
      setError(passwordRefusal(caught))
      setNoFacility(isHidApiError(caught) && caught.code === 'NO_ACTIVE_FACILITY_MEMBERSHIP')
    }
    finally {
      setToken('')
      setTurnstileResetKey(value => value + 1)
      setBusy(false)
    }
  }

  function finish(session: StaffSession) {
    try { completeSignIn(session) }
    catch (caught) { restart(plainErrorText(caught, SIGN_IN_FAILED, { audience: 'facility' })); return }
    navigate(getStaffLandingPath(location.search, session))
  }

  function restart(message: string | null) {
    setChallenge(null)
    setError(message ?? '')
    setReturned(value => value + 1)
  }

  // Each product site (ehr, lab, pharmacy, migrate, outreach) has its own facility sign-up, which hid-system accepts there.
  const enrollHref = providerEnrollmentHref(window.location.hostname)
  return <AuthLayout brandTo="/provider/sign-in" brandLabel="Health ID provider sign in"
    headerLink={enrollHref === PROVIDER_ENROLLMENT_PATH
      ? { to: enrollHref, label: 'Set up your facility' } : { href: enrollHref, label: 'Set up your facility' }}
    title="Welcome back." titleId="staff-sign-in-title" titleAs={challenge ? 'p' : 'h1'}
    titleRef={heading} titleFocusable={!challenge}
    lede="Sign in with your work account.">
    {challenge ? <StaffMfaSteps challenge={challenge} look={STAFF_MFA_LOOK}
      calls={{ verify: verifyMfa, sendEnrollmentCode, startEnrollment, activate: activateEnrollment }}
      doneLabel="Continue" onSignedIn={finish} onRestart={restart} restartLabel="Start again" /> : <>
      {mfaRequired && <Alert intent="info" size="sm">{STAFF_MFA_NOTICE}</Alert>}
      <form className="staff-form" onSubmit={event => void submit(event)}>
        <Field label="Work email" htmlFor="staff-email" required><Input id="staff-email" type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required /></Field>
        <Field label="Password" htmlFor="staff-password" required><PasswordInput id="staff-password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required /></Field>
        <TurnstileChallenge onToken={setToken} resetKey={turnstileResetKey} />
        {error && <p className="m-0 text-[0.8125rem] font-medium text-danger-ink" role="alert">{error}</p>}
        {error && noFacility && servesClinicianApplications() && <p className="m-0 text-[0.8125rem] text-ink-3">Applied as a doctor or nurse? You can sign in
          once your application is approved. <PageLink path={CLINICIAN_STATUS_PATH}>Check your application</PageLink>.</p>}
        <Button type="submit" variant="primary" block loading={busy} disabled={busy || !!siteKey && !token}>{busy ? 'Signing in…' : 'Sign in'}</Button>
      </form>
      <RecoveryLink />
      <PatientLink />
      <ClinicianSignUpEntry className="m-0 text-[0.8125rem] text-ink-3" />
    </>}
  </AuthLayout>
}

/** This site's own staff password recovery: each product site has its own, which hid-system accepts there (staff-reset). */
function RecoveryLink() {
  const href = staffRecoveryHref(window.location.hostname)
  return <p className="m-0 text-[0.8125rem] text-ink-3">
    {href === STAFF_RECOVERY_PATH ? <Link to={href}>Forgot your password?</Link> : <a href={href}>Forgot your password?</a>}
    {' '}Need a staff account? Ask your facility administrator.
  </p>
}

/** For a patient who opened the staff sign-in: the patient portal's own sign-in (app. is for patients). */
function PatientLink() {
  const href = patientSignInHref(window.location.hostname)
  return <p className="m-0 text-[0.8125rem] text-ink-3">
    Are you a patient? {/^https?:\/\//.test(href) ? <a href={href}>Sign in to Health ID</a> : <Link to={href}>Sign in to Health ID</Link>}
  </p>
}

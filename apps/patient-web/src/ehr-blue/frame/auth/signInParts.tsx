import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isHidApiError, plainErrorText } from '@hid/http'
import { getEnvironment } from '../../../staff/env'
import type { StaffSession } from '../../../staff/api'
import { loadTurnstileScript, turnstileSize } from '../../../Turnstile'
import { resolveStaffProductHostname, STAFF_JOIN_PATH, STAFF_PRODUCT_ROUTES, staffLoginAction } from '../../../productHostname'
import { staffLandingPath } from '../../../staff/navigation'
import { facilityChoiceNeeded } from '../../../staff/facilitySelection'
import { scanAccess } from '../../../scanAccess'
import { staffReturnPath } from '../../../staff/session'
import { STAFF_MFA_FACTOR_UNPROVEN, STAFF_MFA_UNAVAILABLE } from '../../../staff/routes/StaffMfaSteps'
import { usesNovuBackend } from '../../../backendContract'
import { capturedStaffInvitation } from '../../../staff/invitationCapture'
import { SIGN_IN_CHECK_NOT_LOADED, signInCheckProblem, type SignInCheckProblem } from '../../../staffSignInCheck'
import { NO_FACILITY_YET, productNotAuthorised } from '../../../staffSignInRefusals'
import { buttonClass } from '../../../kasuwa/ui'
import { opensAccountOnly, START_OUTREACH_GROUP_PATH } from '../../../staff/accountOnly'

/*
 * Today's sign-in rules, as staff/routes/SignIn.tsx keeps them inside the page. They are copied here, word for word,
 * because that file belongs to the offline work and is not edited from this lane. When the blue page replaces today's,
 * these move into one shared module both import (README.md), and the copies go.
 */

/** The sign-in step's own words: a refused password, and anything else that stopped it. Never Identity's text. */
export const SIGN_IN_FAILED = 'We couldn’t sign you in. Check your connection and try again.'
export const SIGN_IN_CODES: Readonly<Record<string, string>> = {
  NO_ACTIVE_FACILITY_MEMBERSHIP: NO_FACILITY_YET,
}
export const SIGN_IN_STATUSES: Readonly<Partial<Record<number, string>>> = {
  400: 'Check your email address and password, then try again.',
  401: 'That email address or password isn’t right. Try again.',
}

/** What the page says for a refused password step: the portal's words for the MFA refusals, otherwise plain words. */
export function passwordRefusal(caught: unknown): string {
  if (isHidApiError(caught) && caught.code === 'STAFF_MFA_FACTOR_UNPROVEN') return STAFF_MFA_FACTOR_UNPROVEN
  if (isHidApiError(caught) && caught.code === 'MFA_UNAVAILABLE') return STAFF_MFA_UNAVAILABLE
  if (isHidApiError(caught) && caught.code === 'PRODUCT_NOT_AUTHORISED') return productNotAuthorised()
  return plainErrorText(caught, SIGN_IN_FAILED, { codes: SIGN_IN_CODES, statuses: SIGN_IN_STATUSES, audience: 'facility' })
}

/** Where a sign-in lands: an invitation carried through it, the page to return to, the product host's page, else Overview. */
export function getStaffLandingPath(search: string, session: StaffSession): string {
  // An account with no facility yet, on outreach.: the one page it opens (owner's answer to Q88).
  if (opensAccountOnly(session)) return START_OUTREACH_GROUP_PATH
  if (usesNovuBackend() && capturedStaffInvitation()) return STAFF_JOIN_PATH
  const product = resolveStaffProductHostname(window.location.hostname)?.route
  const returnTo = staffReturnPath(new URLSearchParams(search).get('returnTo'))
  if (returnTo && returnTo !== product) return returnTo
  return product ? blueLandingPath(product, session) : '/provider'
}

/**
 * The product host's own page a blue sign-in lands on: classic's rule (staff/navigation.ts staffLandingPath), except
 * Scan paper records (/provider/ocr), which opens to everyone who follows readings, the front desk included
 * (ocr.job.read-own since hid-system 0136), as the page itself does (departments/migrate/page.tsx). Classic's sidebar
 * list (PROVIDER_NAVIGATION) keeps its own rule. Owner's decision (24 November 2026, "Migrate works as before"): the
 * front desk signing in on Health ID Migrate lands on Scan paper records, not on Home.
 */
function blueLandingPath(wanted: string, session: StaffSession): string {
  const facility = session.actor.facility
  if (wanted !== STAFF_PRODUCT_ROUTES.migrate || !facility || facilityChoiceNeeded(session)) return staffLandingPath(wanted, session)
  return scanAccess(facility.permissions).followsReadings ? wanted : '/provider'
}

/** The sign-in's human check (Turnstile), with the staff login action for this host. Nothing renders without a site key. */
export function TurnstileChallenge({ onToken, resetKey }: { readonly onToken: (token: string) => void; readonly resetKey: number }) {
  const siteKey = getEnvironment().turnstileSiteKey
  const host = useRef<HTMLDivElement>(null)
  const check = useRef<HTMLDivElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const [problem, setProblem] = useState<SignInCheckProblem | null>(null)
  // Try again renders a new widget in place, as the patient pages' check does (Turnstile.tsx): what was typed stays.
  const [attempt, setAttempt] = useState(0)
  const retried = useRef(false)
  const onRetry = useRef(false)
  const tokenTo = useRef(onToken)
  useEffect(() => { tokenTo.current = onToken }, [onToken])

  useEffect(() => {
    if (!siteKey || !host.current) return
    let active = true
    let widgetId: string | null = null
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
  // As on the classic page: the check's own lines under it, in the same plain words as the sign-in's refusal.
  return <div ref={check} role="group" aria-label="Security check" tabIndex={-1} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand">
    <div ref={host} />
    {problem && <>
      <p role="alert" className="m-0 text-[0.8125rem] font-medium text-danger-ink">{problem.words}</p>
      {problem.code && <p className="m-0 mt-1 text-[0.75rem] text-ink-3">Code {problem.code}</p>}
      <button ref={retryButton} type="button" className={buttonClass({ size: 'sm', className: 'mt-2' })} onClick={retry}>Try again</button>
    </>}
  </div>
}

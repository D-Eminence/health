import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { isHidApiError } from '@hid/http'
import { PasswordInput } from '@hid/ui'
import { AuthLayout } from '../../AuthLayout'
import { useDocumentTitle } from '../../authSteps'
import { getEnvironment } from '../../env'
import { Turnstile } from '../../Turnstile'
import { Alert, Button, buttonClass, Field, Input } from '../../kasuwa/ui'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { invitationLinkOf, type InvitationLink } from '../../staff/invitationCapture'
import { partnerApi } from '../api'
import type { InvitationOpened, InvitationProof } from '../types'
import { fieldProblems, partnerProblem } from '../words'

/**
 * Joining the Partner Hub by invitation (contract section 8), the page the invitation email links to:
 * `/invitation#<invitationId>.<token>`, or, without the link, the email address and the 8-digit code from the email.
 * Opening it (Turnstile action `partner-invitation`) says who invited whom, as what; then a new address sets a password
 * (at least 12 characters), and an address that already has a Health ID account links it with that account's
 * password. Nobody is signed in here: the partner signs in afterwards. The opened invitation is good for 30 minutes
 * (its cookie's life); after that the page asks for the link or the code again rather than send an expired cookie.
 */

/** How long an opened invitation can be accepted (contract 8.1: the acceptance cookie's 30 minutes). */
export const OPENED_FOR_MS = 30 * 60_000
const HISTORY_KEY = 'hidPartnerInvitation'
const CODE = /^\d{8}$/

/**
 * The link in the address, moved into this history entry's state (so a reload still has it); or the one kept there.
 * The secret leaves the address (so it is never shown, bookmarked or sent as a referrer), but the browser keeps the
 * entry's state, and may restore it with the session, until `forgetLink` clears it once the invitation is used.
 */
function takeLinkFromAddress(): InvitationLink | null {
  const fromHash = invitationLinkOf(window.location.hash)
  const state = (window.history.state ?? {}) as Record<string, unknown>
  if (window.location.hash) {
    try {
      window.history.replaceState({ ...state, ...(fromHash ? { [HISTORY_KEY]: fromHash } : {}) }, '',
        `${window.location.pathname}${window.location.search}`)
    } catch { /* the address keeps it */ }
  }
  if (fromHash) return fromHash
  const kept = state[HISTORY_KEY] as Partial<InvitationLink> | undefined
  return kept && typeof kept.invitationId === 'string' && typeof kept.token === 'string'
    ? invitationLinkOf(`${kept.invitationId}.${kept.token}`) : null
}

/** Drops the kept link from this history entry: once the invitation is accepted (or already was), nothing needs it. */
function forgetLink(): void {
  const state = window.history.state as Record<string, unknown> | null
  if (!state || !(HISTORY_KEY in state)) return
  const { [HISTORY_KEY]: _dropped, ...rest } = state
  try { window.history.replaceState(rest, '') } catch { /* nothing more to do */ }
}

const ALREADY_ACCEPTED = 'This invitation has already been accepted. Sign in with your email and password.'

/** What a refused step means, in words. 409 `INVITATION_USED` is "already accepted: sign in". */
function invitationProblem(error: unknown): string {
  return partnerProblem(error, 'We couldn’t open your invitation. Try again.', {
    INVITATION_NOT_FOUND: 'We couldn’t find this invitation. Check the link, or the email address and code, and try again.',
    INVITATION_EXPIRED: 'This invitation has expired. Ask the person who invited you to send a new one.',
    INVITATION_USED: ALREADY_ACCEPTED,
    INVITATION_LOCKED: 'This invitation is locked after too many tries. Ask the person who invited you to send a new one.',
    ACCOUNT_NOT_ELIGIBLE: 'This Health ID account can’t be linked to the Partner Hub. Contact Health ID.',
    INVITATION_EMAIL_MISMATCH: 'This invitation is for another email address. Open the invitation sent to you.',
    ACCOUNT_ALREADY_PARTNER: 'This Health ID account is already in the Partner Hub. Sign in with it.',
  })
}

function usedAlready(error: unknown): boolean {
  return isHidApiError(error) && error.code === 'INVITATION_USED'
}

function Heading({ children }: { children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [])
  return <h1 ref={heading} tabIndex={-1} className="m-0 text-title-2 text-ink outline-none">{children}</h1>
}

const ROLE_WORDS = { master: 'a master partner', field: 'a field agent' } as const

type Step =
  | { readonly kind: 'open' }
  | { readonly kind: 'opened'; readonly invitation: InvitationOpened; readonly openedAt: number; readonly linkRequired: boolean }
  | { readonly kind: 'done'; readonly email: string }

export function PartnerInvitation({ now = Date.now }: { now?: () => number }) {
  useDocumentTitle(`Join the Partner Hub · ${PARTNER_PRODUCT_NAME}`)
  const [link] = useState(takeLinkFromAddress)
  const [step, setStep] = useState<Step>({ kind: 'open' })
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [used, setUsed] = useState(false)
  const [passwordProblem, setPasswordProblem] = useState<string | null>(null)
  const [typed, setTyped] = useState(!link)
  const siteKey = getEnvironment().turnstileSiteKey
  const needsToken = !!siteKey && !token

  const fail = (caught: unknown) => {
    setError(invitationProblem(caught))
    setUsed(usedAlready(caught))
    if (usedAlready(caught)) forgetLink()
  }
  const freshCheck = () => { setToken(null); setResetKey(value => value + 1) }

  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const proof: InvitationProof | null = typed ? { email: email.trim(), code: code.trim() } : link
    if (!proof) return
    if (typed && !CODE.test(code.trim())) { setError('Enter the 8-digit code from your invitation email.'); return }
    setBusy(true); setError(null); setUsed(false)
    try {
      const invitation = await partnerApi.openInvitation(proof, token)
      setStep({ kind: 'opened', invitation, openedAt: now(), linkRequired: invitation.linkRequired })
      setPassword('')
    } catch (caught) { fail(caught) } finally { setBusy(false); freshCheck() }
  }

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || step.kind !== 'opened') return
    // The opened invitation's cookie lasts 30 minutes: past that, start again from the link or the code.
    if (now() - step.openedAt >= OPENED_FOR_MS) {
      setStep({ kind: 'open' })
      setError('More than 30 minutes have passed since you opened the invitation. Open it again to continue.')
      return
    }
    if (!step.linkRequired && password.length < 12) { setPasswordProblem('Use at least 12 characters.'); return }
    setBusy(true); setError(null); setUsed(false); setPasswordProblem(null)
    try {
      if (step.linkRequired) await partnerApi.acceptInvitationSignedIn(password, token)
      else await partnerApi.acceptInvitation(password)
      setPassword('')
      forgetLink()
      setStep({ kind: 'done', email: step.invitation.email })
    } catch (caught) {
      if (isHidApiError(caught) && caught.code === 'LINK_REQUIRED') {
        setStep({ ...step, linkRequired: true })
        setPassword('')
        setError('This email address already has a Health ID account. Enter that account’s password to join with it.')
      } else if (step.linkRequired && isHidApiError(caught) && caught.status === 401) {
        setPasswordProblem('That password isn’t right for this account. Try again, or reset it from the sign-in page.')
      } else if (fieldProblems(caught).password) {
        setPasswordProblem('Use at least 12 characters, and a password you don’t use anywhere else.')
      } else fail(caught)
    } finally { setBusy(false); if (step.linkRequired) freshCheck() }
  }

  const problem = error && <Alert intent={used ? 'info' : 'error'} size="sm">
    {error}{used && <> <Link to="/sign-in">Sign in</Link></>}
  </Alert>

  return <AuthLayout audience="partner" brandTo="/sign-in" brandLabel={PARTNER_PRODUCT_NAME} headerLink={{ to: '/sign-in', label: 'Sign in' }}
    title="Partner Hub" titleId="partner-invitation-title" titleAs="p" lede="Join Health ID’s partner network.">
    <div className="flex flex-col gap-5">
      {step.kind === 'open' && <>
        <Heading>Open your invitation</Heading>
        {problem}
        <form className="flex flex-col gap-4" onSubmit={event => void open(event)}>
          {typed ? <>
            <p className="m-0 text-sm text-ink-2">Enter the email address the invitation was sent to and the 8-digit code in the email.</p>
            <Field label="Email" htmlFor="partner-invitation-email">
              <Input id="partner-invitation-email" type="email" autoComplete="email" required maxLength={254} value={email}
                onChange={event => setEmail(event.target.value)} />
            </Field>
            <Field label="Code" htmlFor="partner-invitation-code" hint="8 digits" hintId="partner-invitation-code-hint">
              <Input id="partner-invitation-code" inputMode="numeric" autoComplete="one-time-code" required maxLength={8} value={code}
                aria-describedby="partner-invitation-code-hint" onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
            </Field>
          </> : <p className="m-0 text-sm text-ink-2">Continue to see your invitation.</p>}
          <Turnstile action="partner-invitation" onTokenChange={setToken} resetKey={resetKey} />
          <Button type="submit" variant="primary" block loading={busy} disabled={busy || needsToken}>Continue</Button>
        </form>
        {link && <Button variant="link" size="sm" onClick={() => { setTyped(value => !value); setError(null) }}>
          {typed ? 'Use the link from the email instead' : 'Use the code from the email instead'}</Button>}
      </>}

      {step.kind === 'opened' && <>
        <Heading>{step.linkRequired ? 'Join with your Health ID account' : 'Set your password'}</Heading>
        <p className="m-0 text-sm text-ink">
          {step.invitation.inviterName} invited you, {step.invitation.memberName}, to the Partner Hub as {ROLE_WORDS[step.invitation.memberType]}.
        </p>
        <p className="m-0 text-sm text-ink-2">Your sign-in email: <strong>{step.invitation.email}</strong></p>
        {problem}
        <form className="flex flex-col gap-4" onSubmit={event => void accept(event)}>
          {step.linkRequired
            ? <p className="m-0 text-sm text-ink-2">This email address already has a Health ID account. Enter its password to join with it.</p>
            : null}
          <Field label={step.linkRequired ? 'Password' : 'New password'} htmlFor="partner-invitation-password"
            hint={step.linkRequired ? undefined : 'At least 12 characters.'} hintId="partner-invitation-password-hint"
            error={passwordProblem ?? undefined} errorId="partner-invitation-password-error">
            <PasswordInput id="partner-invitation-password" required autoComplete={step.linkRequired ? 'current-password' : 'new-password'}
              value={password} onChange={event => setPassword(event.target.value)} aria-invalid={passwordProblem ? true : undefined}
              aria-describedby={passwordProblem ? 'partner-invitation-password-error' : step.linkRequired ? undefined : 'partner-invitation-password-hint'} />
          </Field>
          {step.linkRequired && <Turnstile action="partner-invitation" onTokenChange={setToken} resetKey={resetKey} />}
          <Button type="submit" variant="primary" block loading={busy} disabled={busy || (step.linkRequired && needsToken)}>
            {step.linkRequired ? 'Join with this account' : 'Set password and join'}
          </Button>
        </form>
      </>}

      {step.kind === 'done' && <>
        <Heading>You’ve joined the Partner Hub</Heading>
        <p className="m-0 text-sm text-ink">You can sign in now with {step.email}.</p>
        <Link to="/sign-in" className={buttonClass({ variant: 'primary', size: 'lg', block: true })}>Sign in</Link>
      </>}
    </div>
  </AuthLayout>
}

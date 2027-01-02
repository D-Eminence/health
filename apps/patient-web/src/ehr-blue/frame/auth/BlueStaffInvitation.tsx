import { formatDateTime } from '@hid/ui/display'
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { isHidApiError } from '@hid/http'
import { PasswordInput } from '@hid/ui'
import { Alert, Button, buttonClass } from '../../../kasuwa/ui'
import { newPasswordRefusal, passwordLength, useDocumentTitle } from '../../../authSteps'
import { Turnstile } from '../../../Turnstile'
import { STAFF_JOIN_PATH, STAFF_SIGN_IN_PATH, staffHostForInvitation, staffPagesOrigin } from '../../../productHostname'
import { OpenStaffPage, sameStaffPageOn } from '../../../staffSignIn'
import { getEnvironment } from '../../../staff/env'
import { staffApi, staffInvitationApi, type StaffInvitationOpened, type StaffInvitationProof } from '../../../staff/api'
import { invitationLinkOf, staffJoinAddress, type InvitationLink } from '../../../staff/invitationCapture'
import { licenceBodyForRole, roleNameInSentence } from '../../../staff/staffAccess'
import { isRouteMissing, joinProblemText } from '../../../staff/staffProblems'
import { authHrefs, BlueAuthLayout, NOTE, siteName } from './BlueAuthLayout'

/*
 * Joining a facility by invitation, in the redesign's auth look, working as today's page does
 * (staff/routes/StaffInvitation.tsx): the link from the email, or the email address and 6-digit code, proven with
 * Turnstile (action staff-invitation); who invited whom to what; a password for a new or dormant account; signed-in
 * acceptance on the person's own site for existing staff; and today's refusals. Each product site opens invitations
 * itself (hid-system accepts staff-invitation there, and the email links to the site of the invitee's role); a site
 * that serves no staff pages (the production patient portal, an admin site) opens the EHR site's page at once, with
 * the link. Identity opens no invitation for a browser signed in on the site: someone signed in there (staff of
 * another facility, with the link from the email) is offered the signed-in join page with the link, as before, or to
 * sign out first (a shared computer). The page's private helpers are copied
 * below, word for word, until both pages share them (README.md). App.tsx opens it at /provider/invitation in place of
 * today's page once the clinic switch is on (BLUE_FOR_ALL).
 */

/** Where the page keeps the link once it has taken it out of the address: the browser's history entry, as today's does. */
const HISTORY_KEY = 'hidStaffInvitation'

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

function supportAddress(): string | null {
  let contact: string | null = null
  try { contact = getEnvironment().supportContact } catch { /* reported where the API is used */ }
  return contact?.startsWith('mailto:') ? contact.slice('mailto:'.length) : null
}

function SupportLink() {
  const address = supportAddress()
  return address ? <> at <a href={`mailto:${address}`}>{address}</a></> : null
}

function when(value: string | null | undefined): string | null {
  return formatDateTime(value) || null
}

function FocusedHeading({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [])
  return <h2 id={id} ref={heading} tabIndex={-1}>{children}</h2>
}

function SignInOnSite({ role, children }: { readonly role: string; readonly children: ReactNode }) {
  const host = staffHostForInvitation(role, window.location.hostname)
  const className = buttonClass({ variant: 'primary', size: 'lg', block: true })
  return host ? <a className={className} href={`https://${host}${STAFF_SIGN_IN_PATH}`}>{children}</a>
    : <Link className={className} to={STAFF_SIGN_IN_PATH}>{children}</Link>
}

export function BlueStaffInvitation() {
  // The classic page's words (staff/routes/StaffInvitation.tsx, parity report 3.3-46), with the site's own name.
  useDocumentTitle(`Join your facility · ${siteName()}`)
  const location = useLocation()
  const elsewhere = staffPagesOrigin(window.location.hostname)
  return elsewhere ? <OpenStaffPage href={sameStaffPageOn(elsewhere, location)} /> : <InvitationSteps />
}

function InvitationSteps() {
  const [link] = useState(takeLinkFromAddress)
  const [mode, setMode] = useState<'link' | 'code'>(link ? 'link' : 'code')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)
  const [opened, setOpened] = useState<StaffInvitationOpened | null>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [accepted, setAccepted] = useState<{ facilityName: string; roleCode: string } | null>(null)
  const [error, setError] = useState('')
  const [fieldError, setFieldError] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const [busy, setBusy] = useState(false)
  // Identity refused to open the invitation because this browser is signed in on the site; then signed out here.
  const [signedInHere, setSignedInHere] = useState(false)
  const [signedOut, setSignedOut] = useState(false)

  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !turnstileToken) return
    setError(''); setFieldError(''); setSignedOut(false)
    let proof: StaffInvitationProof
    if (mode === 'link' && link) proof = link
    else {
      const address = email.trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || !/^\d{6}$/.test(code)) {
        setFieldError('Enter the email address the invitation was sent to, and the 6-digit code from the email.')
        return
      }
      proof = { email: address, code }
    }
    setBusy(true)
    try {
      setOpened(await staffInvitationApi.open(proof, turnstileToken))
    } catch (caught) {
      if (isRouteMissing(caught)) setUnavailable(true)
      else if (isHidApiError(caught) && caught.code === 'STAFF_INVITATION_REQUIRES_SIGN_OUT') setSignedInHere(true)
      else setError(joinProblemText(caught, null))
    } finally {
      setTurnstileToken(null)
      setResetKey(value => value + 1)
      setBusy(false)
    }
  }

  /** Ends the session this browser holds on the site, then the invitation can be opened without an account. */
  async function signOutFirst() {
    if (busy) return
    setError(''); setBusy(true)
    try {
      await staffApi.logout()
      setSignedInHere(false); setSignedOut(true)
    } catch {
      setError('We couldn’t sign you out. Try again, or open the invitation in a private window.')
    } finally { setBusy(false) }
  }

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !opened) return
    setError(''); setFieldError('')
    if (passwordLength(password) < 8) { setFieldError('Choose a password of at least 8 characters.'); return }
    if (password !== confirm) { setFieldError('The two passwords don’t match.'); return }
    setBusy(true)
    try {
      const done = await staffInvitationApi.accept(password)
      setAccepted({ facilityName: done.facilityName || opened.facilityName, roleCode: done.roleCode || opened.roleCode })
      setPassword(''); setConfirm('')
    } catch (caught) {
      // The password itself was refused: what was typed stays, to be changed.
      const refusal = newPasswordRefusal(caught, password)
      if (refusal) { setFieldError(refusal); return }
      setPassword(''); setConfirm('')
      if (isHidApiError(caught) && caught.code === 'STAFF_INVITATION_SESSION_INVALID') setOpened(null)
      if (isHidApiError(caught) && caught.code === 'VALIDATION_FAILED') setFieldError('Choose a password of 8 to 256 characters.')
      else setError(joinProblemText(caught, opened.facilityName))
    } finally { setBusy(false) }
  }

  return (
    // Classic's header link to the staff sign-in (staff/routes/StaffInvitation.tsx:172; parity report 3.3-46). The row of
    // other ways in and the boxed alerts are the redesign's auth look (README.md).
    <BlueAuthLayout title={accepted ? 'You’ve joined.' : 'Join your facility.'} titleId="blue-invitation-title"
      headerLink={{ href: authHrefs().signIn, label: 'Sign in' }}
      lede="Open the invitation your facility sent you, then set up your Health ID staff account.">
      {error ? <Alert intent="error" size="sm">{error}</Alert> : null}

      {unavailable ? (
        <section className="staff-form" aria-labelledby="blue-invitation-unavailable-title">
          {/* Classic's words (staff/routes/StaffInvitation.tsx:177-178; parity report 3.3-46). */}
          <FocusedHeading id="blue-invitation-unavailable-title">Invitations aren’t available</FocusedHeading>
          <p className={NOTE}>Joining a facility by invitation isn’t available. Contact the facility that invited you.</p>
        </section>
      ) : null}

      {!unavailable && signedInHere ? (
        <SignedInHere link={mode === 'link' ? link : null} busy={busy} onSignOut={() => void signOutFirst()} />
      ) : null}

      {!unavailable && !signedInHere && !opened && !accepted ? (
        <form className="staff-form" noValidate onSubmit={event => void open(event)}>
          {signedOut ? <Alert intent="success" size="sm">You’re signed out. Select Continue to open your invitation.</Alert> : null}
          <h2>{mode === 'link' ? 'Open your invitation' : 'Enter your invitation code'}</h2>
          {mode === 'link'
            ? <p className={NOTE}>Complete the security check, then select Continue to see who invited you.</p>
            : <>
              <p className={NOTE}>Use the email address the invitation was sent to and the 6-digit code in the email.</p>
              <div className="auth-field-label">
                <label htmlFor="blue-invitation-email">Email address</label>
                <input id="blue-invitation-email" type="email" autoComplete="email" maxLength={254} value={email}
                  onChange={event => setEmail(event.target.value)} />
              </div>
              <div className="auth-field-label">
                <label htmlFor="blue-invitation-code">Invitation code</label>
                <input id="blue-invitation-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
                  onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
              </div>
            </>}
          {fieldError ? <Alert intent="error" size="sm">{fieldError}</Alert> : null}
          <Turnstile action="staff-invitation" onTokenChange={setTurnstileToken} resetKey={resetKey} />
          <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={busy || !turnstileToken}>{busy ? 'Opening…' : 'Continue'}</Button>
          {link ? (
            <Button variant="ghost" className="self-start" onClick={() => { setError(''); setFieldError(''); setMode(mode === 'link' ? 'code' : 'link') }}>
              {mode === 'link' ? 'I have a code' : 'Use the link from the email'}
            </Button>
          ) : null}
        </form>
      ) : null}

      {!unavailable && opened && !accepted ? (
        <Opened opened={opened} link={mode === 'link' ? link : null} busy={busy} password={password} confirm={confirm}
          onPassword={setPassword} onConfirm={setConfirm} fieldError={fieldError} onAccept={event => void accept(event)} />
      ) : null}

      {accepted && opened ? (
        <section className="staff-form" aria-labelledby="blue-invitation-done-title">
          <FocusedHeading id="blue-invitation-done-title">You’ve joined {accepted.facilityName}</FocusedHeading>
          <p className={NOTE}>{doneSentence(accepted.roleCode, opened.email)}</p>
          {licenceBodyForRole(accepted.roleCode)
            ? <p className={NOTE}>Your facility administrator vouched for your licence; Health ID records it.</p> : null}
          <SignInOnSite role={accepted.roleCode}>Go to staff sign-in</SignInOnSite>
        </section>
      ) : null}
    </BlueAuthLayout>
  )
}

/**
 * This browser is signed in on the site, so Identity opens no invitation here. If it is the invited person (staff
 * elsewhere), they accept signed in on the join page, which takes the link from its address; if not, they sign out.
 */
function SignedInHere({ link, busy, onSignOut }: {
  readonly link: InvitationLink | null; readonly busy: boolean; readonly onSignOut: () => void
}) {
  return (
    <section className="staff-form" aria-labelledby="blue-invitation-signed-in-title">
      <FocusedHeading id="blue-invitation-signed-in-title">You’re already signed in</FocusedHeading>
      <p className={NOTE}>Someone is signed in to Health ID in this browser. If it’s you, accept the invitation with your
        account.{link ? '' : ' You’ll enter the code from the invitation email again.'} If it’s someone else, or you
        don’t have a Health ID staff account yet, sign out first.</p>
      <a className={buttonClass({ variant: 'primary', size: 'lg', block: true })} href={staffJoinAddress(link)}>Accept with my account</a>
      <Button size="lg" block loading={busy} disabled={busy} onClick={onSignOut}>{busy ? 'Signing out…' : 'Sign out first'}</Button>
    </section>
  )
}

function doneSentence(role: string, email: string): string {
  const host = staffHostForInvitation(role, window.location.hostname)
  return `You can now sign in ${host ? `at ${host}` : 'to the Provider Portal'} with ${email} and your new password.`
}

/** What the invitation is, and what this person does next, by who the invited email belongs to. */
function Opened({ opened, link, busy, password, confirm, onPassword, onConfirm, fieldError, onAccept }: {
  readonly opened: StaffInvitationOpened; readonly link: InvitationLink | null; readonly busy: boolean; readonly password: string
  readonly confirm: string; readonly onPassword: (value: string) => void; readonly onConfirm: (value: string) => void
  readonly fieldError: string; readonly onAccept: (event: FormEvent<HTMLFormElement>) => void
}) {
  const inviter = opened.inviterName ?? 'The facility administrator'
  const expires = when(opened.expiresAt)
  const intro = <p className={NOTE}>{inviter} invited you to join <strong>{opened.facilityName}</strong> as
    {' '}{roleNameInSentence(opened.roleCode)}.{expires ? ` The invitation expires on ${expires}.` : ''}</p>
  const host = staffHostForInvitation(opened.roleCode, window.location.hostname)
  const site = host ?? 'the Provider Portal'

  if (opened.linkRequired) {
    return (
      <section className="staff-form" aria-labelledby="blue-invitation-opened-title">
        <FocusedHeading id="blue-invitation-opened-title">Open the link in the email</FocusedHeading>{intro}
        <p className={NOTE}>Open the link in the invitation email to set your new password.</p>
      </section>
    )
  }

  if (opened.accountCase === 'new' || opened.accountCase === 'dormant_staff') {
    const dormant = opened.accountCase === 'dormant_staff'
    return (
      <form className="staff-form" noValidate onSubmit={onAccept} aria-labelledby="blue-invitation-opened-title">
        <FocusedHeading id="blue-invitation-opened-title">{dormant ? 'Set a new password' : 'Choose a password'}</FocusedHeading>
        {intro}
        <p id="blue-invitation-password-hint" className={NOTE}>{dormant
          ? `Your Health ID staff account ${opened.email} isn’t active at any facility now. Choose a new password of at least 8 `
            + `characters to use it at ${opened.facilityName}. Your old password will stop working.`
          : `Your Health ID staff account will use ${opened.email}. Choose a password of at least 8 characters.`}</p>
        {/* Lets a password manager save the new password with its email. */}
        <input type="email" hidden readOnly autoComplete="username" value={opened.email} />
        <div className="auth-field-label">
          <label htmlFor="blue-invitation-password">Password</label>
          <PasswordInput appearance="plain" id="blue-invitation-password" autoComplete="new-password" minLength={8} maxLength={256} value={password}
            aria-describedby="blue-invitation-password-hint" onChange={event => onPassword(event.target.value)} />
        </div>
        <div className="auth-field-label">
          <label htmlFor="blue-invitation-confirm">Confirm password</label>
          <PasswordInput appearance="plain" id="blue-invitation-confirm" toggleLabel="Show confirmed password" autoComplete="new-password"
            minLength={8} maxLength={256} value={confirm} onChange={event => onConfirm(event.target.value)} />
        </div>
        {fieldError ? <Alert intent="error" size="sm">{fieldError}</Alert> : null}
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={busy}>{busy ? 'Joining…' : `Join ${opened.facilityName}`}</Button>
      </form>
    )
  }

  if (opened.accountCase === 'existing_staff') {
    const join = `${host ? `https://${host}` : ''}${STAFF_JOIN_PATH}${link ? `#${link.invitationId}.${link.token}` : ''}`
    return (
      <section className="staff-form" aria-labelledby="blue-invitation-opened-title">
        <FocusedHeading id="blue-invitation-opened-title">Sign in to accept</FocusedHeading>{intro}
        <p className={NOTE}>You already have a Health ID staff account. Sign in at {site} to accept. If you can’t sign
          in, reset your password there first.{link ? '' : ' Then enter the code from the invitation email.'}</p>
        <a className={buttonClass({ variant: 'primary', size: 'lg', block: true })} href={join}>Sign in to accept</a>
      </section>
    )
  }

  if (opened.accountCase === 'already_member') {
    return (
      <section className="staff-form" aria-labelledby="blue-invitation-opened-title">
        <FocusedHeading id="blue-invitation-opened-title">You already work there</FocusedHeading>
        <p className={NOTE}>You already work at {opened.facilityName} on Health ID.</p>
        <SignInOnSite role={opened.roleCode}>Go to staff sign-in</SignInOnSite>
      </section>
    )
  }

  if (opened.accountCase === 'patient_account') {
    return (
      <section className="staff-form" aria-labelledby="blue-invitation-opened-title">
        <FocusedHeading id="blue-invitation-opened-title">Use a work email</FocusedHeading>{intro}
        <p className={NOTE}>This email belongs to a Health ID patient account. Staff accounts need their own email: ask
          {' '}{opened.facilityName} to invite your work email.</p>
      </section>
    )
  }

  return (
    <section className="staff-form" aria-labelledby="blue-invitation-opened-title">
      <FocusedHeading id="blue-invitation-opened-title">Contact Health ID support</FocusedHeading>{intro}
      <p className={NOTE}>This invitation can’t be accepted with this email’s account here. Contact Health ID
        support<SupportLink />.</p>
    </section>
  )
}

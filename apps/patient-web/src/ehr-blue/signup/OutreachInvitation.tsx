import '@hid/ui/ehr.css'
import './signup.css'
import { useRef, useState, type FormEvent } from 'react'
import { EhrButton, EhrField, EhrInput } from '@hid/ui/ehr'
import { isHidApiError } from '@hid/http'
import { NOT_IN_YET, newPasswordProblem, newPasswordRefusal, useDocumentTitle } from '../../authSteps'
import { STAFF_SIGN_IN_PATH, staffSignInHref } from '../../productHostname'
import { outreachOrganiserApi, staffApi } from '../../staff/api'
import { announceStaffSessionChange } from '../../staff/session'
import { Turnstile } from '../../Turnstile'
import { ALREADY_IN_GROUP, INVITED_PATIENT_LOGIN, isOutreachProblem, outreachProblemText } from '../../outreachProblems'
import { outreachWorkKept } from '../departments/outreach/offlineQueue'
import { clearOutreachSnapshot, forgetOfflineSignOut } from '../departments/outreach/offlineStart'
import { forgetAccessEnded, forgetEveryAccessEnded, forgetOutreachTab, halfTypedRegistrationFor, rememberTabFacility, unsavedHealthChecksFor } from '../departments/outreach/tabMemory'
import { PasswordField } from './PasswordField'
import { Required, ScreenHeading } from './parts'
import { SignupShell } from './SignupShell'

const FALLBACK = 'The invitation could not be accepted. Please try again.'
/** Without the whole link there is nothing to accept with: the email carries no code. */
export const NEEDS_LINK = 'This page needs the full link from your invitation email. Open the link again, or copy all of it into your browser.'
/** The link's fragment: `#<invitationId>.<token>` (notification-api outreachInvitationContent). */
const LINK = /^#?([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/i

/** The invitation the link carries, read once; the fragment then leaves the address. */
export function readOutreachInvitationLink(hash: string): { invitationId: string; token: string } | null {
  const match = LINK.exec(hash)
  return match ? { invitationId: match[1]!.toLowerCase(), token: match[2]! } : null
}

type Refusals = Readonly<Partial<Record<number, string>>>
/**
 * The sign-in's own words for a refused email or password (SIGN_IN_STATUSES in signInParts.tsx, which would bring
 * the whole sign-in here). Never more than that: a locked or disabled login gets the same answer.
 */
export const LOGIN_REFUSED: Refusals = {
  400: 'Check your email address and password, then try again.',
  401: 'That email address or password isn’t right. Try again.',
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SECURITY_CHECK = 'Complete the security check, then try again.'
/** A session this browser still held had ended: its cookies are gone now, so the same press works. */
const EARLIER_SIGN_IN_ENDED = 'Your earlier sign-in on this device had ended. Complete the security check, then press “Join with my login” again.'
/** The same again straight after: pressing once more won't help. What this browser keeps unsent must not be lost for it. */
const STILL_IN_THE_WAY = 'Your earlier sign-in is still in the way on this device. Open the invitation link in another browser.'
const MAY_CLEAR_DATA = `${STILL_IN_THE_WAY} Or, only if nothing is waiting to be sent on this device, clear this site’s data in your browser settings and open the link again.`
const NEVER_CLEAR_DATA = `${STILL_IN_THE_WAY} Don’t clear this site’s data: work saved here may still be waiting to be sent.`
const OTHER_LOGIN_SIGNED_IN = 'You are signed in to Health ID with a different login. Sign out first, then press “Join with my login” again.'
const SIGN_OUT_FAILED = 'We couldn’t sign you out. Check your connection and try again, or open the invitation link in another browser.'
/** What signing out deletes, in the words of the workspace's own sign-out (staff/App.tsx SignOutPrompt). */
const TYPING_LOST = 'You were typing a registration that isn’t saved. It will be deleted when you sign out.'
const CHECKS_LOST = 'You have health checks that aren’t saved. They will be deleted when you sign out.'
/** Once signed out here, the invitation is still open on the page, with what was typed. */
const SIGNED_OUT = { new: 'You are signed out. Complete the security check, then press “Join the group” again.',
  login: 'You are signed out. Complete the security check, then press “Join with my login” again.' } as const
/**
 * An Identity that can't yet take the login and the invitation together: signed in first, the same button joins. Someone whose
 * work doesn't open Outreach can't sign in there before they are in a group: they join once Identity has the route.
 */
const SIGN_IN_FIRST = 'You can’t join with your login in one step yet. Sign in first. Then open the invitation link again and press “Join with my login”. If you can’t sign in to Outreach yet, open this link again later.'
/** After these the person is in the group: the ordinary sign-in works, so it is offered beside the words. */
const IN_THE_GROUP = ['OUTREACH_INVITATION_ALREADY_ACCEPTED', 'OUTREACH_INVITEE_ALREADY_MEMBER']

/** A refusal in plain words: a patient's login is told to ask for another email, whichever code Identity names it with. */
function invitationProblemText(caught: unknown, statuses?: Refusals): string {
  if (isOutreachProblem(caught, 'OUTREACH_PATIENT_LOGIN')) return INVITED_PATIENT_LOGIN
  return isOutreachProblem(caught, 'OUTREACH_INVITEE_ALREADY_MEMBER') ? ALREADY_IN_GROUP : outreachProblemText(caught, FALLBACK, statuses)
}

/** What a form says after a refusal, and whether the ordinary sign-in, or signing out here, is offered with it. */
interface Refusal { readonly form: 'new' | 'login'; readonly text: string; readonly signIn: boolean; readonly signOut?: boolean }
function refusalOf(form: Refusal['form'], caught: unknown, statuses?: Refusals): Refusal {
  const inTheGroup = IN_THE_GROUP.some(code => isOutreachProblem(caught, code))
  // What waits here for the group can be sent once they sign in. Which group isn't said: none here is taken as ended until a session says so again.
  if (inTheGroup) forgetEveryAccessEnded()
  return { form, text: invitationProblemText(caught, statuses), signIn: inTheGroup,
    signOut: isOutreachProblem(caught, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT') }
}

/** What replaces a button that had the focus takes it, and is read. */
const takeFocus = (element: HTMLElement | null) => element?.focus()

/**
 * An outreach invitation (open sign-up on outreach.): a helper the organiser invited joins the group as an outreach
 * volunteer. Someone new sets a password and is signed in; someone with a Health ID login gives its email and password,
 * joins and is signed in, all in one request (owner decision 5: the same login can work at a hospital and help an outreach
 * group; owner, 30 December 2026: also staff whose work doesn't open outreach. until they are in a group). The link's
 * token is read from the address once and kept in memory only. The email has no code (notification-api accepts outreach
 * invitations by link only), so without a whole link the page says to open the link again and offers nothing to send.
 */
export function OutreachInvitation() {
  useDocumentTitle('Accept an invitation · Health ID Outreach')
  const [link] = useState(() => {
    const read = readOutreachInvitationLink(window.location.hash)
    if (read) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    return read
  })
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [problems, setProblems] = useState<Partial<Record<string, string>>>({})
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const [busy, setBusy] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)
  // The login's own form, with its own security check: a check works once, and one form's try must not spend the other's.
  const [email, setEmail] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [loginToken, setLoginToken] = useState<string | null>(null)
  const [loginResetKey, setLoginResetKey] = useState(0)
  // Identity's answer does not name the group, so the page says "the outreach group".
  const [done, setDone] = useState<'signed-in' | 'sign-in' | null>(null)
  const [signedOut, setSignedOut] = useState<Refusal['form'] | null>(null)
  // The last answer to the login's form was already that an earlier sign-in had ended.
  const endedBefore = useRef(false)
  const signIn = staffSignInHref(window.location.hostname) ?? STAFF_SIGN_IN_PATH

  async function acceptNew(event: FormEvent) {
    event.preventDefault()
    if (busy || !link) return
    setRefusal(null)
    setSignedOut(null)
    const found: Record<string, string> = {}
    const passwordProblem = newPasswordProblem(password)
    if (passwordProblem) found.password = passwordProblem
    if (confirm !== password) found.confirm = 'The two passwords are not the same.'
    setProblems(found)
    if (Object.keys(found).length > 0) return
    if (!turnstileToken) { setRefusal({ form: 'new', text: SECURITY_CHECK, signIn: false }); return }
    setBusy(true)
    try {
      const accepted = await outreachOrganiserApi.acceptInvitation(link, password, turnstileToken)
      forgetAccessEnded(null, [accepted.facilityId])
      setPassword('')
      setConfirm('')
      // Signed in here now: this browser's other tabs ask whose session they have.
      if (accepted.signedIn !== false) announceStaffSessionChange()
      setDone(accepted.signedIn === false ? 'sign-in' : 'signed-in')
    } catch (caught) {
      const passwordRefusal = newPasswordRefusal(caught, password)
      if (passwordRefusal) {
        setProblems({ password: passwordRefusal })
        document.getElementById('outreach-invitation-password')?.focus()
      } else setRefusal(refusalOf('new', caught))
    } finally {
      setBusy(false)
      setTurnstileToken(null)
      setResetKey(key => key + 1)
    }
  }

  /**
   * Signs this browser out, with the invitation still open. What waits to be sent here stays, for the login that saved it. What
   * was typed in this tab and not saved goes, as at any sign-out: they are asked first.
   */
  async function signOutHere(form: Refusal['form']) {
    if (busy) return
    const lost = [halfTypedRegistrationFor(null) ? TYPING_LOST : '', unsavedHealthChecksFor(null) ? CHECKS_LOST : ''].filter(Boolean)
    if (lost.length && !window.confirm([...lost, 'Sign out anyway?'].join(' '))) return
    setBusy(true)
    try {
      await staffApi.logout()
      // As at any sign-out: nothing opens "No signal" mode for that login again, and no earlier sign-out is left to end.
      clearOutreachSnapshot()
      forgetOfflineSignOut()
      forgetOutreachTab()
      announceStaffSessionChange()
      endedBefore.current = false
      setRefusal(null)
      setSignedOut(form)
    } catch {
      setRefusal({ form, text: SIGN_OUT_FAILED, signIn: false, signOut: true })
    } finally {
      setBusy(false)
    }
  }

  /**
   * The email, the password and the link go together. Signed in on this browser already (409), or an Identity without the
   * route (404), the browser's own session accepts instead, if it holds one.
   */
  async function joinWithLogin(proof: { invitationId: string; token: string }, token: string): Promise<{ facilityId: string } | Refusal> {
    const before = endedBefore.current
    endedBefore.current = false
    try {
      const accepted = await outreachOrganiserApi.acceptInvitationWithLogin(proof, email.trim(), loginPassword, token)
      // A sign-in made here: a sign-out made earlier with no signal has nothing left to end.
      forgetOfflineSignOut()
      return accepted
    } catch (caught) {
      const notServed = isHidApiError(caught) && caught.status === 404
      if (!notServed && !isOutreachProblem(caught, 'OUTREACH_INVITATION_REQUIRES_SIGN_OUT')) {
        return refusalOf('login', caught, LOGIN_REFUSED)
      }
      try {
        const accepted = await staffApi.acceptOutreachInvitationSignedIn(proof)
        // Joined with the session this browser holds: a sign-out made earlier with no signal must not end it now.
        forgetOfflineSignOut()
        return accepted
      } catch (refused) {
        if (isHidApiError(refused) && refused.status === 401) {
          if (notServed) return { form: 'login', text: SIGN_IN_FIRST, signIn: true }
          endedBefore.current = true
          const text = !before ? EARLIER_SIGN_IN_ENDED : await outreachWorkKept(null) === false ? MAY_CLEAR_DATA : NEVER_CLEAR_DATA
          return { form: 'login', text, signIn: false }
        }
        if (isOutreachProblem(refused, 'OUTREACH_INVITATION_WRONG_ACCOUNT')) {
          return { form: 'login', text: OTHER_LOGIN_SIGNED_IN, signIn: false, signOut: true }
        }
        return refusalOf('login', refused)
      }
    }
  }

  async function acceptWithLogin(event: FormEvent) {
    event.preventDefault()
    if (busy || !link) return
    setRefusal(null)
    setSignedOut(null)
    // A password someone already has is only asked for: the rules for a new one are not its own.
    const found: Record<string, string> = {}
    if (!EMAIL.test(email.trim())) found.email = 'Enter your email address, like name@example.com.'
    if (!loginPassword) found.loginPassword = 'Enter your password.'
    setProblems(found)
    if (Object.keys(found).length > 0) return
    if (!loginToken) { setRefusal({ form: 'login', text: SECURITY_CHECK, signIn: false }); return }
    setBusy(true)
    try {
      const answer = await joinWithLogin(link, loginToken)
      if ('text' in answer) { setRefusal(answer); return }
      forgetAccessEnded(null, [answer.facilityId])
      // The session of a hospital's administrator or community health worker holds the hospital too, and may open there: this
      // tab works at the group.
      try { rememberTabFacility(await staffApi.selectFacility(answer.facilityId)) }
      catch { /* They have joined all the same: the workspace asks where to work, or Switch facility opens the group. */ }
      setLoginPassword('')
      announceStaffSessionChange()
      setDone('signed-in')
    } finally {
      setBusy(false)
      setLoginToken(null)
      setLoginResetKey(key => key + 1)
    }
  }

  const story = { eyebrow: 'Health ID — Outreach', title: <>Help register people<br />at outreach events.</>,
    text: 'Join an outreach group’s team on Health ID.' }
  const footer = <p>Helpers register people at the group’s events. They can’t see any hospital’s records.</p>
  if (done) {
    return <SignupShell centered footer={footer} story={story}>
      <ScreenHeading id="outreach-invitation-done">You have joined the outreach group</ScreenHeading>
      <p className="hid-ehr-signup-intro">You can now register people at the group’s campaigns. Your hospital work, if any,
        stays as it is.</p>
      {done === 'sign-in' && <p className="hid-ehr-signup-intro">{`Sign in with the email address the invitation was sent to and the password you just chose. ${NOT_IN_YET}`}</p>}
      <a className="hid-ehr-button hid-ehr-signup-wide" href="/provider/outreach">{done === 'sign-in' ? 'Sign in to Outreach' : 'Open Outreach'}</a>
    </SignupShell>
  }
  if (!link) {
    return <SignupShell centered footer={footer} story={story}>
      <ScreenHeading id="outreach-invitation-title">Join an outreach group</ScreenHeading>
      <p className="hid-ehr-signup-intro">{NEEDS_LINK}</p>
    </SignupShell>
  }
  const alert = (form: Refusal['form']) => (refusal?.form === form ? <>
    <p role="alert" className="hid-ehr-signup-alert">{refusal.text}{refusal.signIn ? <>{' '}<a className="hid-ehr-signup-link" href={signIn}>Sign in</a></> : null}</p>
    {refusal.signOut ? <EhrButton variant="secondary" busy={busy} onClick={() => void signOutHere(form)}>Sign out</EhrButton> : null}
  </> : signedOut === form ? <p ref={takeFocus} tabIndex={-1} className="hid-ehr-signup-status">{SIGNED_OUT[form]}</p> : null)
  return (
    <SignupShell footer={footer} story={story}>
      <ScreenHeading id="outreach-invitation-title">Join an outreach group</ScreenHeading>
      <p className="hid-ehr-signup-intro">An outreach group’s organiser invited you to help register people at their events.</p>

      <form className="hid-ehr-signup-form" noValidate onSubmit={event => void acceptNew(event)} aria-labelledby="outreach-invitation-new">
        <h2 id="outreach-invitation-new" className="hid-ehr-signup-step-title">New to Health ID? Choose a password</h2>
        <PasswordField label={<Required>Password</Required>} controlId="outreach-invitation-password" error={problems.password}
          hint="At least 8 characters. Don’t use a password you use anywhere else." autoComplete="new-password"
          value={password} onChange={event => setPassword(event.target.value)} />
        <PasswordField label={<Required>Type the password again</Required>} controlId="outreach-invitation-confirm" error={problems.confirm}
          toggleLabel="Show password confirmation" autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} />
        {alert('new')}
        <div className="hid-ehr-signup-actions">
          <div className="hid-ehr-signup-turnstile">
            <Turnstile action="outreach-invitation" onTokenChange={setTurnstileToken} resetKey={resetKey} />
          </div>
          <EhrButton type="submit" busy={busy}>Join the group</EhrButton>
        </div>
      </form>

      <form className="hid-ehr-signup-form" noValidate onSubmit={event => void acceptWithLogin(event)} aria-labelledby="outreach-invitation-existing">
        <h2 id="outreach-invitation-existing" className="hid-ehr-signup-step-title">Already have a Health ID login?</h2>
        <p className="hid-ehr-signup-muted">Use the email and password you sign in with. Your hospital work, if any, stays as it is.</p>
        <EhrField label={<Required>Your email</Required>} controlId="outreach-invitation-email" error={problems.email}>
          <EhrInput type="email" required maxLength={254} autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} />
        </EhrField>
        <PasswordField label={<Required>Your password</Required>} controlId="outreach-invitation-login-password" error={problems.loginPassword}
          toggleLabel="Show your password" autoComplete="current-password" value={loginPassword} onChange={event => setLoginPassword(event.target.value)} />
        {alert('login')}
        <div className="hid-ehr-signup-actions">
          <div className="hid-ehr-signup-turnstile">
            <Turnstile action="outreach-invitation" onTokenChange={setLoginToken} resetKey={loginResetKey} />
          </div>
          <EhrButton type="submit" variant="secondary" busy={busy}>Join with my login</EhrButton>
        </div>
      </form>
    </SignupShell>
  )
}

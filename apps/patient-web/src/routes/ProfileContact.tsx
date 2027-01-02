import { useState, type FormEvent, type ReactNode } from 'react'
import { isHidApiError, plainErrorText } from '@hid/http'
import { PasswordInput } from '@hid/ui'
import type { PatientProfile } from '../api'
import { useSession } from '../session'
import { CodeBoxes, codeComplete } from '../CodeBoxes'
import { describedBy, sentFromField, useStepFocus } from '../authSteps'
import { useAnnounceProfileChange } from '../profileChange'
import { maskEmail, maskPhone, oneLine, type EmailChangeStarted } from '../profileParity'
import { DEFAULT_PHONE_COUNTRY, PHONE_COUNTRIES, internationalPhone } from './enrollment/phoneCountries'
import { useActionFocus } from './actionFocus'
import { ItemName } from '../ItemName'
import { Badge, Button, Field as KField, Select } from '../kasuwa/ui'
import { Actions, Hint, InputR, Problem, Saved } from './profileParts'
import { SAY } from '../copy'
import { needsRecentSignIn, SignInAgain } from './SignInAgain'

/** Which part of a step a refusal is about: focus goes there and its description names the error. */
type Field = 'value' | 'password' | 'code' | null

/** A code sent to a new email: Identity's answer, the address, and when the answer came (Date.now()). */
interface PendingEmail { change: EmailChangeStarted; email: string; sentAt: number }

/**
 * A step, or none open. Asking for a new code goes back to the address step (a new code needs the current password
 * again) and keeps the code already sent, which still works until a new one is sent: the patient can go back to it,
 * and does when Identity refuses a new one for now (429). After any other refusal or failure it is no longer offered:
 * Identity ends the open change as it starts a new one, which may be before it finds the address taken (409) or the
 * code undeliverable (422), or before an answer is lost. `verify`: the address step was opened to verify the account's
 * own email, which is not verified yet.
 */
type Step = { kind: 'idle' } | { kind: 'email'; pending?: PendingEmail; verify?: boolean } | { kind: 'email-code'; pending: PendingEmail }
  | { kind: 'phone' }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * What a refused change means, in our own plain words (hid-system 0094), never Identity's text. A wrong password is
 * rate limited; a contact another account holds is refused with no further detail, so nothing is learned about it.
 */
export const CONTACT_REFUSALS: Readonly<Record<string, { message: string; field: Field }>> = {
  PASSWORD_INCORRECT: { message: 'Wrong password. Enter the password you use to sign in.', field: 'password' },
  CONTACT_UNAVAILABLE: { message: 'That email address or phone number can’t be used.', field: 'value' },
  // A test patient never has a phone number, so no text message is ever sent to one (hid-system 0123).
  QA_PATIENT_PHONE_NOT_ALLOWED: { message: 'This is a test (QA) account, so it can’t have a phone number.', field: 'value' },
  PASSWORD_REQUIRED: { message: 'Set a password first, then you can change these.', field: null },
  OTP_INVALID_OR_EXPIRED: { message: 'That code is wrong or has expired. Try again, or send a new code.', field: 'code' },
  PATIENT_RECENT_AUTH_REQUIRED: { message: SAY.signInAgain, field: null },
  CONTACT_CODE_UNDELIVERABLE: { message: 'We couldn’t send a code to that address. Check it and try again.', field: 'value' },
}

function refusal(cause: unknown, step: Step['kind']): { message: string; field: Field } {
  if (!isHidApiError(cause)) return { message: 'Couldn’t save the change. Try again.', field: null }
  const known = CONTACT_REFUSALS[cause.code]
  if (known) return known
  if (cause.code === 'CONTACT_CHANGE_RATE_LIMITED' || cause.status === 429) return { message: 'Too many tries. Wait a few minutes, then try again.', field: null }
  if (cause.status === 400 || cause.status === 422) return step === 'email-code'
    ? { message: 'That code isn’t right. Check it and try again.', field: 'code' }
    : { message: 'Check the email address or phone number and try again.', field: 'value' }
  return { message: plainErrorText(cause, 'Couldn’t save the change. Try again.'), field: null }
}

function minutes(seconds: number) {
  const value = Math.max(1, Math.round(seconds / 60))
  return value === 1 ? '1 minute' : `${value} minutes`
}

/** A wait in words: seconds under two minutes, minutes above. */
function duration(seconds: number) {
  if (seconds >= 120) return minutes(seconds)
  const value = Math.max(1, Math.ceil(seconds))
  return value === 1 ? '1 second' : `${value} seconds`
}

/** The seconds left before Identity sends another code for this change (0 once it will), from its own answer. */
const secondsBeforeResend = ({ change, sentAt }: PendingEmail, now: number) =>
  Math.max(0, Math.ceil(change.resendAfterSeconds - (now - sentAt) / 1000))
/** Whether the code sent for this change still works by its expiry (a wrong code too many can end it sooner). */
const codeLive = ({ change, sentAt }: PendingEmail, now: number) => now - sentAt < change.expiresInSeconds * 1000

/**
 * The account's email and phone, in Bio-data under its other rows with no heading of its own (hid-1.0 parity B3, the
 * lead's decisions; the owner's of 2026-10-28), shown masked, each with Change. A link to /profile#contact-details
 * opens Bio-data with focus on this block (PROFILE_SECTION_PARTS in Portal.tsx). A new email needs the current password and the 6-digit code sent to it; a new phone needs
 * the current password only (production sends no SMS, so no phone is shown as "Not verified": the owner's decision of
 * 3 Nov 2026, until texts check phone numbers; one Identity says was checked still shows Verified). Either way the verified
 * email is told, and sign-in and recovery use the new contact from then on. An email not verified yet (one kept from
 * hid-1.0) has Verify too: the same steps with that address, whose code verifies it. Shown only where Identity sends them.
 * A change that goes through ends with focus on the button that started it.
 */
export function ContactDetails({ profile, onChanged }: { profile: PatientProfile; onChanged: () => Promise<unknown> }) {
  const { api } = useSession()
  const announce = useAnnounceProfileChange()
  const [step, setStep] = useState<Step>({ kind: 'idle' })
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [phoneCountry, setPhoneCountry] = useState(DEFAULT_PHONE_COUNTRY)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ message: string; field: Field; alert: boolean; signIn?: boolean } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** Said by Send a new code while Identity would not send one yet; focus stays on the button. */
  const [resendNote, setResendNote] = useState<string | null>(null)
  const stepFocus = useStepFocus()
  const focusAfter = useActionFocus()
  if (profile.email === undefined && profile.phone === undefined) return null
  // Identity tells the account's email of a phone change only while that email is verified.
  const phoneNoticeByEmail = Boolean(profile.email) && profile.emailVerified !== false
  const unverified = Boolean(profile.email) && profile.emailVerified === false
  /** Whether `address` is the account's own email, not verified yet: a code sent to it verifies it rather than changing it. */
  const ownUnverified = (address: string) => unverified && address.toLowerCase() === profile.email?.toLowerCase()
  const verifying = step.kind === 'email' ? step.verify === true : step.kind === 'email-code' && ownUnverified(step.pending.email)

  const fieldRef = (field: Exclude<Field, null>) => (error?.field ?? (step.kind === 'email-code' ? 'code' : 'value')) === field ? stepFocus.target : undefined
  const invalid = (field: Exclude<Field, null>) => error?.field === field || undefined
  const errorFor = (field: Exclude<Field, null>) => error?.field === field ? 'contact-error' : undefined

  const open = (kind: 'email' | 'phone', verify = false) => {
    setStep(kind === 'email' && verify ? { kind, verify } : { kind }); setError(null); setNotice(null); setResendNote(null); setPassword(''); setCode('')
    if (kind === 'email') setEmail(verify ? profile.email ?? '' : '')
    else { setPhone(''); setPhoneCountry(DEFAULT_PHONE_COUNTRY) }
    stepFocus.focus()
  }
  const close = (back: 'email' | 'phone') => {
    const button = back === 'email' && verifying ? 'contact-verify-email' : `contact-change-${back}`
    setStep({ kind: 'idle' }); setError(null); setResendNote(null); setPassword(''); setCode('')
    focusAfter(() => document.getElementById(button))
  }
  const refused = (cause: unknown, kind: Step['kind'], fromField: boolean, after = '') => {
    const problem = refusal(cause, kind)
    // Sent with Enter in a field, focus stays where it is: the refusal is then said as an alert.
    setError({ ...problem, message: problem.message + after, alert: problem.field === null || fromField, signIn: needsRecentSignIn(cause) })
    if (problem.field === 'password') setPassword('')
    if (problem.field === 'code') setCode('')
  }

  const startEmail = async (event: FormEvent) => {
    event.preventDefault()
    const fromField = sentFromField(event)
    const typed = email.trim()
    if (busy) return
    if (!EMAIL.test(typed)) { setError({ message: 'Enter an email address, like name@example.com.', field: 'value', alert: fromField }); stepFocus.focus(); return }
    // The account's own address is sent a code only while it is not verified, to verify it.
    if (profile.email && profile.emailVerified !== false && typed.toLowerCase() === profile.email.toLowerCase()) {
      setError({ message: 'This is already your email address.', field: 'value', alert: fromField }); stepFocus.focus(); return
    }
    if (!password) { setError({ message: 'Enter your current password.', field: 'password', alert: fromField }); stepFocus.focus(); return }
    setBusy(true); setError(null); setNotice(null)
    const pending = step.kind === 'email' ? step.pending : undefined
    const verify = step.kind === 'email' && step.verify === true
    try {
      const change = await api.startEmailChange(typed, password)
      setPassword(''); setCode('')
      setStep({ kind: 'email-code', pending: { change, email: typed, sentAt: Date.now() } })
    } catch (cause) {
      // A new code refused for now (Identity sends one a minute at most, five an hour): the one already sent still
      // works, so its step comes back with Identity's own words, rather than leaving the patient with no code to enter.
      if (pending && isHidApiError(cause) && cause.status === 429 && codeLive(pending, Date.now())) {
        setPassword(''); setCode('')
        setStep({ kind: 'email-code', pending })
        const wait = refusal(cause, 'email').message
        setError({ message: `${wait} The code we sent to ${pending.change.maskedContact} still works. Enter it here.`, field: null, alert: true })
      } else if (ownUnverified(typed) && isHidApiError(cause) && cause.code === 'CONTACT_UNCHANGED') {
        // Identity answers this for the account's own address only once it is verified (in another tab, say).
        setStep({ kind: 'idle' }); setPassword(''); setEmail(''); setResendNote(null)
        setNotice('Your email address is already verified.')
        focusAfter(() => document.getElementById('contact-change-email'))
        void onChanged()
      } else {
        // Identity may have ended the open change already (see Step): the code already sent is no longer offered.
        if (pending) setStep({ kind: 'email', verify })
        // A 409 or 422 comes after Identity ended it, so the patient is told the code in their inbox is dead.
        const ended = pending && isHidApiError(cause) && (cause.status === 409 || cause.status === 422)
        refused(cause, 'email', fromField, ended ? ` The code we sent to ${pending.change.maskedContact} no longer works.` : '')
      }
    } finally { setBusy(false); stepFocus.focus() }
  }

  /** Send a new code: before Identity would send one, says how long is left and stays; after, asks for the password again. */
  const askForNewCode = () => {
    if (step.kind !== 'email-code' || busy) return
    const wait = secondsBeforeResend(step.pending, Date.now())
    if (wait > 0) {
      setResendNote(`You can get a new code in ${duration(wait)}. The last code we sent still works.`)
      return
    }
    setStep({ kind: 'email', pending: step.pending, verify: ownUnverified(step.pending.email) }); setEmail(step.pending.email)
    setError(null); setResendNote(null); setCode(''); setPassword(''); stepFocus.focus()
  }
  const backToCode = () => {
    if (step.kind !== 'email' || !step.pending || busy) return
    if (codeLive(step.pending, Date.now())) {
      setStep({ kind: 'email-code', pending: step.pending }); setError(null); setPassword(''); setCode('')
    } else {
      setStep({ kind: 'email', verify: step.verify }); setError({ message: 'The code we sent has expired. Send a new code.', field: null, alert: true })
    }
    stepFocus.focus()
  }

  const verifyEmail = async (event: FormEvent) => {
    event.preventDefault()
    if (step.kind !== 'email-code' || busy || !codeComplete(code)) return
    const fromField = sentFromField(event)
    setBusy(true); setError(null)
    try {
      const answer = await api.verifyEmailChange(step.pending.change.changeId, code)
      const now = typeof answer?.email === 'string' && answer.email ? answer.email : step.pending.email
      setStep({ kind: 'idle' }); setCode(''); setEmail(''); setResendNote(null)
      setNotice(ownUnverified(now) ? 'Your email address is verified.'
        : `Your email is now ${maskEmail(now)}. Use it to sign in and reset your password.`
          + (profile.email ? ' We told your old address.' : ''))
      await onChanged()
      announce()
      focusAfter(() => document.getElementById('contact-change-email'))
    } catch (cause) { refused(cause, 'email-code', fromField); stepFocus.focus() } finally { setBusy(false) }
  }

  const changePhone = async (event: FormEvent) => {
    event.preventDefault()
    const fromField = sentFromField(event)
    if (busy) return
    const number = internationalPhone(phone, phoneCountry)
    if (number === null) {
      setError({ message: 'Enter a valid phone number for the country you chose, like 0801 234 5678 for Nigeria.',
        field: 'value', alert: fromField })
      stepFocus.focus(); return
    }
    if (profile.phone && number === profile.phone) { setError({ message: 'This is already your phone number.', field: 'value', alert: fromField }); stepFocus.focus(); return }
    if (!password) { setError({ message: 'Enter your current password.', field: 'password', alert: fromField }); stepFocus.focus(); return }
    setBusy(true); setError(null); setNotice(null)
    try {
      const answer = await api.changePhone(number, password)
      setStep({ kind: 'idle' }); setPassword(''); setPhone('')
      setNotice(`Your phone number is now ${maskPhone(answer.phone)}.`
        + (phoneNoticeByEmail ? ' We emailed you about the change.' : ''))
      await onChanged()
      announce()
      focusAfter(() => document.getElementById('contact-change-phone'))
    } catch (cause) { refused(cause, 'phone', fromField); stepFocus.focus() } finally { setBusy(false) }
  }

  // A problem about a field is said under it; any other above the step's buttons.
  const fieldProblem = (field: Exclude<Field, null>) => error?.field === field
    ? <span role={error.alert ? 'alert' : undefined}>{error.message}</span> : undefined
  const otherProblem = error && error.field === null && <>
    <Problem id="contact-error" alert={error.alert}>{error.message}</Problem>
    {error.signIn && <SignInAgain at="contact-details" />}
  </>
  const passwordField = <KField label="Current password" htmlFor="contact-password" hintId="contact-password-hint" hint="The password you sign in with."
    errorId={errorFor('password')} error={fieldProblem('password')}>
    <PasswordInput id="contact-password" ref={fieldRef('password')} autoComplete="current-password" value={password}
      onChange={event => { setPassword(event.target.value); if (error?.field === 'password') setError(null) }}
      aria-invalid={invalid('password')} aria-describedby={describedBy('contact-password-hint', errorFor('password'))} />
  </KField>
  const row = (label: string, value: ReactNode, actions: ReactNode) => <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
    <dt className="w-16 shrink-0 text-[0.8125rem] text-ink-3">{label}</dt>
    {/* At least 8rem beside its name, not an equal share of none: where that and the buttons do not fit on one line, as
        at 320 and 360px, the buttons go to a line of their own instead of over the value, which a long address left
        under Change. The value keeps its line beside its name, and a value longer still wraps within it. */}
    <dd className="m-0 flex min-w-0 flex-[1_1_8rem] flex-wrap items-center gap-2 text-sm font-medium text-ink">{value}</dd>
    {step.kind === 'idle' && <dd className="m-0 flex gap-2">{actions}</dd>}
  </div>

  return <div id="contact-details" aria-busy={busy || undefined} className="flex flex-col gap-3">
    <Saved>{notice}</Saved>
    <dl className="m-0 divide-y divide-line">
      {row('Email', <><span className="min-w-0 [overflow-wrap:anywhere]">{profile.email ? maskEmail(profile.email) : 'None'}</span>
        {/* Health ID sends nothing to an address that was never confirmed (one kept from hid-1.0). */}
        {profile.email && profile.emailVerified === false && <Badge size="sm" tone="warn">Not verified</Badge>}</>, <>
        {unverified && <Button id="contact-verify-email" size="sm" variant="soft" disabled={busy}
          onClick={() => open('email', true)}>Verify <ItemName>email address</ItemName></Button>}
        <Button id="contact-change-email" size="sm" disabled={busy}
          onClick={() => open('email')}>{profile.email ? 'Change' : 'Add'} <ItemName>email address</ItemName></Button></>)}
      {row('Phone', <><span className="min-w-0 [overflow-wrap:anywhere]">{profile.phone ? maskPhone(profile.phone) : 'None'}</span>
        {/* No warning for a phone not checked by text: Health ID sends no texts to check one (the owner's decision, 3 Nov 2026). */}
        {profile.phone && profile.phoneVerified && <Badge size="sm" tone="success">Verified</Badge>}</>,
        <Button id="contact-change-phone" size="sm" disabled={busy}
          onClick={() => open('phone')}>{profile.phone ? 'Change' : 'Add'} <ItemName>phone number</ItemName></Button>)}
    </dl>
    <Hint>You sign in and reset your password with these. Part is hidden for privacy.</Hint>

    {step.kind === 'email' && <form className={STEP_BOX} onSubmit={event => void startEmail(event)} noValidate>
      <h3 className="m-0 text-title-3 text-ink">{verifying ? 'Verify your email' : 'New email address'}</h3>
      <KField label={verifying ? 'Email address' : 'New email address'} htmlFor="contact-email" hintId="contact-email-hint"
        hint={`We’ll send a 6-digit code here. ${verifying ? 'Enter it to verify this email.' : 'Your email changes when you enter it.'}`}
        errorId={errorFor('value')} error={fieldProblem('value')}>
        <InputR id="contact-email" ref={fieldRef('value')} type="email" autoComplete="email" maxLength={254}
          value={email} onChange={event => { setEmail(oneLine(event.target.value)); if (error?.field === 'value') setError(null) }}
          aria-invalid={invalid('value')} aria-describedby={describedBy('contact-email-hint', errorFor('value'))} />
      </KField>
      {passwordField}
      {otherProblem}
      <Actions>
        <Button type="submit" variant="primary" loading={busy} disabled={busy}>{busy ? 'Sending…' : 'Send code'}</Button>
        {step.pending && <Button disabled={busy} onClick={backToCode}>Enter the code already sent</Button>}
        <Button variant="ghost" disabled={busy} onClick={() => close('email')}>Cancel</Button>
      </Actions>
    </form>}

    {step.kind === 'email-code' && <form className={STEP_BOX} onSubmit={event => void verifyEmail(event)}>
      <h3 className="m-0 text-title-3 text-ink">Enter the code</h3>
      <Hint id="contact-code-hint">We sent it to {step.pending.change.maskedContact}. It works for {minutes(step.pending.change.expiresInSeconds)}.</Hint>
      <CodeBoxes id="contact-code" label={verifying ? 'Code from your email' : 'Code from your new email'} value={code} busy={busy} inputRef={fieldRef('code')}
        onChange={value => { setCode(value); if (error?.field === 'code') setError(null) }}
        invalid={invalid('code')} describedBy={describedBy('contact-code-hint', errorFor('code'))} errorId={errorFor('code')} />
      {error?.field === 'code' && <Problem id="contact-error" alert={error.alert}>{error.message}</Problem>}
      {otherProblem}
      <Actions>
        <Button type="submit" variant="primary" loading={busy} disabled={busy || !codeComplete(code)}>{busy ? 'Checking…' : 'Confirm'}</Button>
        <Button disabled={busy} onClick={askForNewCode}>Send a new code</Button>
        <Button variant="ghost" disabled={busy} onClick={() => close('email')}>Cancel</Button>
      </Actions>
      <div role="status" className="empty:hidden">{resendNote && <Hint>{resendNote}</Hint>}</div>
    </form>}

    {step.kind === 'phone' && <form className={STEP_BOX} onSubmit={event => void changePhone(event)} noValidate>
      <h3 className="m-0 text-title-3 text-ink">New phone number</h3>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-3">
        <KField label="Country" htmlFor="contact-phone-country">
          <Select id="contact-phone-country" autoComplete="tel-country-code" value={phoneCountry} onChange={event => setPhoneCountry(event.target.value)}>
            {PHONE_COUNTRIES.map(country => <option key={country.iso} value={country.iso}>{country.name} (+{country.code})</option>)}
          </Select>
        </KField>
        <KField label="Phone number" htmlFor="contact-phone" hintId="contact-phone-hint" hint={`Like 0801 234 5678.${phoneNoticeByEmail ? ' We’ll email your verified address to say it changed.' : ''}`}
          errorId={errorFor('value')} error={fieldProblem('value')}>
          <InputR id="contact-phone" ref={fieldRef('value')} type="tel" inputMode="tel" autoComplete="tel-national" maxLength={24} value={phone}
            onChange={event => { setPhone(event.target.value.replace(/[^\d+\s().-]/g, '')); if (error?.field === 'value') setError(null) }}
            aria-invalid={invalid('value')} aria-describedby={describedBy('contact-phone-hint', errorFor('value'))} />
        </KField>
      </div>
      {passwordField}
      {otherProblem}
      <Actions>
        <Button type="submit" variant="primary" loading={busy} disabled={busy}>{busy ? 'Saving…' : 'Save phone number'}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => close('phone')}>Cancel</Button>
      </Actions>
    </form>}
  </div>
}

/** A step opened under the rows: a tray, so it reads as part of the row that opened it. */
const STEP_BOX = 'flex flex-col gap-4 rounded-xl bg-subtle p-4 ring-1 ring-line'

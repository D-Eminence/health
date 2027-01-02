import { useState, type FormEvent } from 'react'
import { isHidApiError, PlainError, plainErrorText } from '@hid/http'
import { PasswordInput } from '@hid/ui'
import { GoogleButton } from '../GoogleButton'
import { googleClientId } from '../googleClient'
import { Turnstile } from '../Turnstile'
import { useSession } from '../session'
import { Modal } from '../kasuwa/interactive'
import { Button, Field } from '../kasuwa/ui'


/** Whether the sheet has a way to confirm: a password for the account's email, or Google. */
export function canConfirmInPlace(email: string | null | undefined): boolean {
  // Written out where it's used, as in SignIn, so a build without a Google client ID drops Google sign-in entirely
  // (the launch build check refuses any trace of it).
  return Boolean(email) || Boolean(import.meta.env.VITE_HID_GOOGLE_CLIENT_ID && googleClientId())
}

/**
 * "Confirm it's you" (Patient ID review, 2026-11-28): a change that needs a recent sign-in, such as a new Access PIN,
 * asks for the password right where the patient is, instead of sending them away to sign in again. The patient's own
 * sign-in runs again (POST auth/patient/login, or Google), which refreshes the session's sign-in time; then the change is
 * tried once more by the caller. Nothing is changed by this sheet itself.
 */
export function ConfirmItsYou({ open, email, onClose, onConfirmed }: {
  open: boolean
  /** The account's email, which signs in. Without one, only Google is offered. */
  email: string | null | undefined
  onClose: () => void
  onConfirmed: () => void
}) {
  const { api, signIn, acceptGoogleSession } = useSession()
  const [password, setPassword] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const withGoogle = Boolean(import.meta.env.VITE_HID_GOOGLE_CLIENT_ID && googleClientId())

  const done = () => { setPassword(''); setError(null); onConfirmed() }
  const after = () => { setToken(null); setResetKey(value => value + 1); setBusy(false) }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!email || !token || busy || !password) return
    setBusy(true); setError(null)
    try { await signIn(email, password, token); done() }
    catch (reason) {
      setError(isHidApiError(reason) && reason.status === 401 ? 'That password isn’t right. Try again.' : plainErrorText(reason, 'Couldn’t confirm it’s you. Try again.'))
    } finally { after() }
  }
  const google = async (idToken: string) => {
    if (!token || busy) return
    setBusy(true); setError(null)
    try {
      const result = await api.googleExchange(idToken, token, 'sign_in')
      if (!('actor' in result)) throw new PlainError('This Google account isn’t linked to your Health ID.')
      acceptGoogleSession(result); done()
    } catch (reason) { setError(plainErrorText(reason, 'Couldn’t confirm it’s you with Google. Try again.')) }
    finally { after() }
  }

  return <Modal open={open} onClose={() => { if (!busy) { setError(null); onClose() } }} title="Confirm it’s you" size="sm"
    description="For your safety, enter your password to change your Access PIN.">
    <form id="confirm-its-you" onSubmit={event => void submit(event)} className="flex flex-col gap-4">
      {email && <Field label="Password" htmlFor="confirm-password" errorId="confirm-error"
        error={error ? <span role="alert">{error}</span> : undefined}>
        <PasswordInput id="confirm-password" autoComplete="current-password" required value={password} autoFocus
          onChange={event => setPassword(event.target.value)} aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'confirm-error' : undefined} />
      </Field>}
      {!email && error && <p role="alert" className="m-0 text-[0.8125rem] text-danger-ink">{error}</p>}
      <Turnstile action="patient-login" onTokenChange={setToken} resetKey={resetKey} />
      {email && <Button type="submit" variant="primary" block loading={busy} disabled={busy || !token || !password}>
        {busy ? 'Checking…' : 'Confirm'}</Button>}
      {withGoogle && <div className="flex flex-col gap-2">
        {email && <p className="m-0 text-center text-caption text-ink-3">Signed up with Google?</p>}
        <GoogleButton text="continue_with" disabled={busy || !token} onCredential={google}
          disabledReason={token ? undefined : 'Complete the security check first.'} />
      </div>}
    </form>
  </Modal>
}

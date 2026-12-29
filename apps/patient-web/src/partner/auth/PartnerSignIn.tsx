import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { isHidApiError } from '@hid/http'
import { PasswordInput } from '@hid/ui'
import { AuthLayout } from '../../AuthLayout'
import { useDocumentTitle } from '../../authSteps'
import { getEnvironment } from '../../env'
import { Turnstile } from '../../Turnstile'
import { Alert, Button, Field, Input } from '../../kasuwa/ui'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { NOT_ACTIVE, partnerProblem } from '../words'

/**
 * Sign-in on earn. (contract section 8, "Sign-in and recovery"): the email and password of the partner's Health ID
 * account, under Turnstile action `partner-login`. No second factor (Q-O3 A). The form never says whether the hub is
 * open: sign-in is not held back by the hub's switch, and the hub's own first read says that once signed in.
 */
export function PartnerSignIn({ notice, onSignedIn }: { notice: string | null; onSignedIn: () => Promise<void> }) {
  useDocumentTitle(`Sign in · ${PARTNER_PRODUCT_NAME}`)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const siteKey = getEnvironment().turnstileSiteKey

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setError(null)
    try {
      await partnerApi.login(email.trim(), password, token)
      setPassword('')
      await onSignedIn()
    } catch (caught) {
      setError(isHidApiError(caught) && caught.status === 401 && caught.code !== 'PARTNER_NOT_ACTIVE'
        ? 'Check your email and password, then try again.'
        : partnerProblem(caught, 'We couldn’t sign you in. Try again.', { PARTNER_NOT_ACTIVE: NOT_ACTIVE }))
    } finally {
      setBusy(false)
      setToken(null)
      setResetKey(value => value + 1)
    }
  }

  return <AuthLayout audience="partner" brandTo="/sign-in" brandLabel={PARTNER_PRODUCT_NAME}
    headerLink={{ to: '/invitation', label: 'Open an invitation' }}
    title="Partner Hub" titleId="partner-sign-in-title" titleAs="p"
    lede="Sign in to see your facilities, your team and your earnings.">
    <div className="flex flex-col gap-5">
      <h1 className="m-0 text-title-2 text-ink">Sign in</h1>
      {notice && <Alert intent="warning" size="sm">{notice}</Alert>}
      <form className="flex flex-col gap-4" onSubmit={event => void submit(event)}>
        <Field label="Email" htmlFor="partner-email">
          <Input id="partner-email" type="email" autoComplete="username" required maxLength={254} value={email}
            onChange={event => setEmail(event.target.value)} />
        </Field>
        <Field label="Password" htmlFor="partner-password">
          <PasswordInput id="partner-password" autoComplete="current-password" required value={password}
            onChange={event => setPassword(event.target.value)} />
        </Field>
        {/* Under the field it is about, looking like a link, as on app. and the staff sites: 44px to tap. */}
        <Link to="/recover" className="-my-3 inline-flex min-h-11 items-center self-end text-[13px] font-medium text-brand-ink">Forgot your password?</Link>
        <Turnstile action="partner-login" onTokenChange={setToken} resetKey={resetKey} />
        {error && <p className="m-0 text-[13px] font-medium text-danger-ink" role="alert">{error}</p>}
        <Button type="submit" variant="primary" block loading={busy} disabled={busy || (!!siteKey && !token)}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
      <p className="m-0 text-[13px] text-ink-3">New here? Your invitation email has a link and a code to set up your account.</p>
    </div>
  </AuthLayout>
}


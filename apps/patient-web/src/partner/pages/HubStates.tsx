import { useState } from 'react'
import { BrandLogo } from '../../BrandLogo'
import { useDocumentTitle } from '../../authSteps'
import { Button } from '../../kasuwa/ui'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { HUB_UNAVAILABLE } from '../words'

/**
 * A whole-page state of the signed-in hub, with its next steps: a main landmark holding its heading and words, as the
 * admin console's states are.
 */
function HubState({ title, children, onRetry, onSignOut, signingOut }: {
  title: string; children: string; onRetry?: () => Promise<void>; onSignOut: () => void; signingOut: boolean
}) {
  useDocumentTitle(`${title} · ${PARTNER_PRODUCT_NAME}`)
  const [retrying, setRetrying] = useState(false)
  return <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-canvas px-4 py-10 text-center">
    <BrandLogo className="h-8 w-auto" />
    <h1 className="m-0 text-title-1 text-ink">{title}</h1>
    <p className="m-0 max-w-md text-sm text-ink-2">{children}</p>
    <div className="flex flex-wrap justify-center gap-2">
      {onRetry && <Button variant="primary" loading={retrying} disabled={retrying}
        onClick={() => { setRetrying(true); void onRetry().finally(() => setRetrying(false)) }}>Try again</Button>}
      <Button loading={signingOut} disabled={signingOut} onClick={onSignOut}>Sign out</Button>
    </div>
  </main>
}

/**
 * The hub is not available (any 503 from it, or 423): signed in, but nothing of the hub can be shown. It never tells
 * "not open yet" from an outage (contract section 3): one sentence for both.
 */
export function NotAvailablePage(props: { onRetry: () => Promise<void>; onSignOut: () => void; signingOut: boolean }) {
  return <HubState title="Partner Hub" {...props}>{HUB_UNAVAILABLE}</HubState>
}

/** `GET /me` refused with 403: the account is signed in on earn. but is not a partner the hub can serve. */
export function RefusedPage(props: { onSignOut: () => void; signingOut: boolean }) {
  return <HubState title="Partner Hub" {...props}>This account can’t use the Partner Hub. Sign in with your partner account, or contact Health ID.</HubState>
}

/** `GET /me` failed some other way (the connection, an unexpected answer): Try again. */
export function FailedPage(props: { onRetry: () => Promise<void>; onSignOut: () => void; signingOut: boolean }) {
  return <HubState title="Partner Hub" {...props}>We couldn’t open the Partner Hub. Check your connection and try again.</HubState>
}

/** While the session is checked on opening the site. */
export function CheckingPage() {
  return <main className="flex min-h-dvh items-center justify-center bg-canvas"><p role="status" className="text-sm text-ink-2">Opening the Partner Hub…</p></main>
}

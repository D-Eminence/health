import { useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import type { CardShareScope } from '../cardShares'
import { cardRecordsOf, type CardRecords, type CardView } from '../cardView'
import { useCardSharesServed } from '../cardSharesServed'
import { useDocumentTitle } from '../authSteps'
import { ItemName } from '../ItemName'
import { useSession } from '../session'
import { CardShareView } from './CardShareView'
import { useCardShareList } from './cardShareList'
import { neverSaved } from './HealthInformation'
import { ninVerifiedOf } from './NinVerificationCard'
import { LoadProblem } from './profileParts'
import { useProfileSources } from './profileSources'
import { SharedCardPreview } from './SharedCard'
import { foundTarget, useRetryOnce } from './actionFocus'
import { usePatientResource } from './usePatientResource'

const PREVIEW_LOADING = <main className="p-6 text-sm text-ink-3"><p role="status" className="m-0">Loading your card…</p></main>
const previewHeading = foundTarget(() => document.querySelector<HTMLElement>('main h1'))

/** The preview when a read it needs failed: what failed, Try again, and the way back (as CardPreview says it). */
function PreviewProblem({ error, retry, reload }: { error: string; retry: ReturnType<typeof useRetryOnce>; reload: () => Promise<void> }) {
  return <main className="flex min-h-svh items-center justify-center bg-canvas p-4"><div className="flex w-full max-w-md flex-col gap-4">
    <h1 className="m-0 text-title-2 text-ink">Preview of your card</h1>
    <LoadProblem what="your card" error={error} buttonRef={retry.button} onRetry={() => retry.retry(reload)} name={<ItemName>loading your card</ItemName>} />
    <p className="m-0 text-[13px]"><Link to="/access" className="font-semibold text-brand-ink no-underline hover:underline">Back to Access & sharing</Link></p></div></main>
}

/**
 * /card/preview while card links are on: the patient sees what someone they send their card to sees, with their own card,
 * records and health information, as a card-and-records link shows them, or with ?show=card (the send flow's link while
 * Card only is chosen) as a card-only link does. Nothing is sent to anyone. It waits for the
 * backend to answer the patient's list, as the send flow does: where card links are not served (404) there is nothing
 * to preview, and the page does what it does while they are off (SharedCardPreview).
 */
export function CardLinkPreview() {
  useDocumentTitle('Preview of your card · Health ID')
  const links = useCardShareList()
  const served = useCardSharesServed()
  const retry = useRetryOnce(previewHeading)
  if (links.data) return <LinkPreview />
  if (links.loading) return PREVIEW_LOADING
  return links.error && served !== false ? <PreviewProblem error={links.error} retry={retry} reload={links.reload} /> : <SharedCardPreview />
}

function LinkPreview() {
  const { api } = useSession()
  const scope: CardShareScope = new URLSearchParams(useLocation().search).get('show') === 'card' ? 'card' : 'card_and_records'
  const { profile, health } = useProfileSources()
  const records = usePatientResource(api.records)
  const profileRetry = useRetryOnce(previewHeading)
  const recordsRetry = useRetryOnce(previewHeading)
  const healthRetry = useRetryOnce(previewHeading)
  const shown = profile.data && !profile.error ? profile.data : null
  // Not read yet is not "They haven't entered any": the records wait for it, and a failed read is said, as theirs is.
  const healthPending = health.data == null && health.loading
  const [now] = useState(() => Date.now())
  const saved = health.data && !health.error ? health.data : null
  // A card alone needs the records only for what their old account said, while they have saved nothing here: otherwise it
  // neither waits for them nor says they couldn't be read.
  const needsRecords = scope === 'card_and_records' || (saved !== null && neverSaved(saved))
  const cardRecords = useMemo<CardRecords | null>(() => {
    const own = !needsRecords ? {} : records.data && !records.error ? records.data : null
    return own && !healthPending ? cardRecordsOf(own, saved, Boolean(health.error)) : null
  }, [needsRecords, records.data, records.error, healthPending, saved, health.error])
  if (profile.error) return <PreviewProblem error={profile.error} retry={profileRetry} reload={profile.reload} />
  if (!shown) return PREVIEW_LOADING
  const view: CardView = {
    viewId: 'preview', scope, reference: '', recipientHint: 'the person you send it to',
    card: { fullName: shown.fullName, healthId: shown.hid, ninVerified: typeof shown.ninVerified === 'boolean' ? ninVerifiedOf(shown) : null },
    sharedBy: shown.fullName.split(' ')[0] ?? shown.fullName,
    expiresAt: new Date(now + 24 * 3600_000).toISOString(), viewExpiresAt: new Date(now + 30 * 60_000).toISOString(),
  }
  return <CardShareView view={view} records={cardRecords}
    recordsProblem={needsRecords && records.error && !records.loading ? <LoadProblem what="your records" error={records.error} buttonRef={recordsRetry.button}
      onRetry={() => recordsRetry.retry(records.reload)} name={<ItemName>loading your records</ItemName>} />
      : health.error && !health.loading ? <LoadProblem what="your health information" error={health.error} buttonRef={healthRetry.button}
        onRetry={() => healthRetry.retry(health.reload)} name={<ItemName>loading your health information</ItemName>} /> : undefined}
    banner={<div className="border-b border-brand-line bg-brand-soft"><div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[13px] text-brand-ink">
      <span><strong className="font-semibold">Preview.</strong> This is what someone you send your card to sees.</span>
      <Link to="/access/share/card" className="font-semibold text-brand-ink no-underline hover:underline">Back to Send my card</Link></div></div>} />
}

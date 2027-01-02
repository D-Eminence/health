import { isHidApiError } from '@hid/http'
import { RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Flag, LoadingRows, Value, type FlagLevel } from '../../../kasuwa/parts'
import { Alert, Badge, Button } from '../../../kasuwa/ui'
import { staffApi, type LabAbnormalFlag, type LabOrderReleasedResults, type LabResultRevision } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import { BEING_CORRECTED, LAB_CORRECTING, correctionOf, revisionValue, sameScientistCheck, skipsVersions } from '../../../staff/labRevisions'
import { VERSION_WITHDRAWN, WITHDRAWN, criticalWithdrawn, isWithdrawn, lookAgain, withdrawnByLab, withdrawnVersion } from '../../../staff/labWithdrawal'
import { formatWhen } from '../parts/format'
import { codeText, MoreDetails } from '../parts/MoreDetails'

/** Today's words for a refused released-results read (Clinical.tsx releasedResultsRefusal). */
export function releasedResultsRefusal(caught: unknown): string {
  if (!isHidApiError(caught)) return refusalText(caught, 'Please try again.')
  if (caught.status === 404) return caught.code === 'LAB_WORK_ITEM_NOT_FOUND'
    ? 'The lab hasn’t taken this test here yet, or your access doesn’t cover it.'
    : 'This lab doesn’t share results yet.'
  if (caught.status === 403) return 'You can’t see this test’s results here.'
  return refusalText(caught, 'Please try again.')
}

function when(value: string | null | undefined) {
  return formatWhen(value) || 'Not available'
}

const FLAGS: Partial<Record<LabAbnormalFlag, FlagLevel>> = { high: 'high', low: 'low', abnormal: 'abnormal', critical_candidate: 'critical' }
const RELEASE: Record<LabResultRevision['releaseStatus'], string> = { released: 'Released', verified_not_released: 'Checked, not released', not_released: 'Not released' }

/**
 * A Lab result's released revisions: the value with its unit and flag, then when it was entered and released, and whether
 * the scientist who entered it also checked it (One-person lab). Of a version that was withdrawn, only that and its times.
 */
function Revisions({ revisions }: { revisions: readonly LabResultRevision[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {revisions.map(revision => { const same = sameScientistCheck(revision); return withdrawnVersion(revision) ? (
        <li key={revision.version} className="flex flex-col gap-1 rounded-lg bg-subtle px-3 py-2.5 text-[0.8125rem] text-ink-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">Version {revision.version}</span>
            <Badge size="sm" tone="danger" solid>{WITHDRAWN}</Badge>
          </div>
          <span className="font-medium text-danger-ink">{VERSION_WITHDRAWN}</span>
          <span>Entered {when(revision.enteredAt)}{revision.releasedAt ? ` · released ${when(revision.releasedAt)}` : ''}</span>
        </li>
      ) : (
        <li key={revision.version} className="flex flex-col gap-1 rounded-lg bg-subtle px-3 py-2.5 text-[0.8125rem] text-ink-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">Version {revision.version}</span>
            <Badge size="sm" tone={revision.releaseStatus === 'released' ? 'success' : 'warn'}>{RELEASE[revision.releaseStatus] ?? revision.releaseStatus}</Badge>
          </div>
          {revision.resultType === 'numeric'
            ? <Value value={revision.numericValue} unit={revision.unit} flag={FLAGS[revision.abnormalFlag] ?? null} />
            : <span className="inline-flex flex-wrap items-baseline gap-1.5"><span className="font-semibold text-ink whitespace-pre-line">{revisionValue(revision)}</span>{FLAGS[revision.abnormalFlag] ? <Flag level={FLAGS[revision.abnormalFlag]!} /> : null}</span>}
          {revision.referenceRange ? <span>Normal range: {revision.referenceRange}</span> : null}
          <span>Entered {when(revision.enteredAt)}{revision.releasedAt ? ` · released ${when(revision.releasedAt)}` : ''}</span>
          {revision.correctionReason ? <span>Why it changed: {revision.correctionReason}</span> : null}
          {/* One-person lab: the ordering clinician sees that the scientist who entered it also checked it. */}
          {same ? <span className="font-medium text-ink">{same.text}</span> : null}
          {same?.reason ? <span>Their reason: {same.reason}</span> : null}
        </li>
      ) })}
    </ul>
  )
}

/**
 * The released Lab results of one lab request, read under the emergency purpose. Lab audits every read, so it is read
 * only when opened or refreshed, never on its own (today's ReleasedResults, Clinical.tsx). Reading only: nothing here
 * changes a record.
 */
export function ReleasedResults({ facilityId, requestId }: { facilityId: string; requestId: string }) {
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const [released, setReleased] = useState<LabOrderReleasedResults | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let active = true
    // What was shown is hidden while it is read again: a refused read leaves nothing of it.
    setReleased(null)
    setLoading(true)
    setError('')
    staffApi.labReleasedResultsForOrder(facilityId, requestId, 'emergency')
      .then(value => { if (active) setReleased(value) })
      .catch((caught: unknown) => { if (active) setError(releasedResultsRefusal(caught)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [open, revision, facilityId, requestId])

  const goneFirst = released ? lookAgain(released.results) : []
  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Hide results' : 'Show results'}</Button>
        {/* Busy, it stays focusable (aria-disabled, not disabled), so focus stays on it; a press while it reads does nothing
            (Clinical.tsx:930-931). */}
        {open ? <Button size="sm" variant="ghost" icon={RotateCcw} aria-disabled={loading || undefined}
          onClick={() => { if (!loading) setRevision(value => value + 1) }}>Refresh</Button> : null}
      </div>
      {open ? (
        <>
          <div role="status" className="empty:hidden">{loading ? <LoadingRows rows={1} label="Loading results" /> : null}</div>
          {error ? <Alert intent="error" size="sm" title="Couldn’t load results">{error}</Alert> : null}
          {released ? released.results.length === 0 ? <p className="m-0 text-[0.8125rem] text-ink-3">No released results. If the lab phoned you a result, check it with them.</p> : (
            <>
              {/* As at the top of the order's page (OrderPage.tsx): what was withdrawn first, whichever of the results below it is. */}
              {goneFirst.length > 0 ? <div role="alert" className="flex flex-col gap-1.5 rounded-lg border border-notice-line bg-notice px-3 py-2.5 text-sm leading-snug font-medium text-danger-ink">
                {goneFirst.map(words => <p key={words} className="m-0">{words}</p>)}
              </div> : null}
              {/* The test by name; its code system and code (Clinical.tsx:935) under More details (owner decision 33.4). */}
              <p className="m-0 text-[0.8125rem] text-ink-3">{released.test.name?.trim() || codeText(released.test.codeSystem, released.test.code)} · accepted by the lab {when(released.acceptedAt)}</p>
              {released.test.name?.trim() && codeText(released.test.codeSystem, released.test.code) ? (
                <MoreDetails about={released.test.name}><span>Code: {codeText(released.test.codeSystem, released.test.code)}</span></MoreDetails>
              ) : null}
              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {released.results.map((result, index) => isWithdrawn(result) ? (
                  <li key={result.id} className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-ink">Result {index + 1}</span>
                      <Badge size="sm" tone="danger" solid>{WITHDRAWN}</Badge>
                    </div>
                    {/* Beside the one it is about, where there are others. */}
                    {released.results.length > 1 && criticalWithdrawn(result) ? <Alert intent="error" size="sm" live={false} title={criticalWithdrawn(result)} /> : null}
                    <p className="m-0 text-[0.8125rem] font-medium text-danger-ink">{withdrawnByLab(result)}</p>
                  </li>
                ) : (
                  <li key={result.id} className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-ink">Result {index + 1}</span>
                      <Badge size="sm" tone="success">Released</Badge>
                      {correctionOf(result).pending ? <Badge size="sm" tone="warn">{BEING_CORRECTED}</Badge> : null}
                    </div>
                    {correctionOf(result).ask ? <Alert intent="warning" size="sm" live={false} title={LAB_CORRECTING[0]}>{LAB_CORRECTING[1]}</Alert> : null}
                    {skipsVersions(result.revisions) ? <p className="m-0 text-[0.75rem] text-ink-3">Versions that were never released are not shown.</p> : null}
                    <Revisions revisions={result.revisions} />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

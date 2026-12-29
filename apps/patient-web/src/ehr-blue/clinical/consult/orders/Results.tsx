import { formatDateTime } from '@hid/ui/display'
import { EhrBadge, EhrButton, EhrCard } from '@hid/ui/ehr'
import { useEffect, useId, useRef, useState } from 'react'
import { staffApi, type LabOrderReleasedResults, type LabResultRevision } from '../../../../staff/api'
import { revisionValue, sameScientistCheck, skipsVersions } from '../../../../staff/labRevisions'
import type { Chart } from '../../parts/chart'
import { labPaperLines, type LabPaperLine } from '../../parts/clinicalPrint'
import { codeText, MoreDetails } from '../../parts/MoreDetails'
import { ErrorBox } from '../../parts/Notices'
import { DISCUSSED_WORDS } from './discussed'
import { DiscussedWithPatient, useDiscussions } from './Discussed'
import { releasedResultsRefusal } from './words'

/** A date as classic's released results print it (staff/labRevisions.tsx dateText, Clinical.tsx:931). */
function dateText(value: string | null | undefined) {
  return formatDateTime(value, 'Not available')
}

/**
 * Today's RevisionList (staff/labRevisions.tsx) in the design's list style, line for line: the value and Lab's flag
 * in its words ("· critical candidate", "· high"), entry and release in classic's dates, the reference range and
 * correction reason, and the self-check (owner decision 33.3): "Checked by the same scientist who entered it", with the
 * scientist's reason where Lab sends one.
 */
function Revisions({ revisions }: { revisions: readonly LabResultRevision[] }) {
  return (
    <ul className="hid-ehr-clinical-orders-revisions">
      {revisions.map(revision => {
        const same = sameScientistCheck(revision)
        return (
          <li key={revision.version} className="hid-ehr-clinical-orders-revision">
            <div className="hid-ehr-clinical-orders-row">
              <strong>Version {revision.version}</strong>
              <EhrBadge tone={revision.releaseStatus === 'released' ? 'positive' : 'caution'}>{revision.releaseStatus.replaceAll('_', ' ')}</EhrBadge>
              {revision.verificationStatus === 'entered_in_error' ? <EhrBadge tone="critical">Entered in error</EhrBadge> : null}
            </div>
            <p className={revision.resultType === 'text' ? 'whitespace-pre-line' : undefined}>{revisionValue(revision)} · {revision.abnormalFlag.replaceAll('_', ' ')}</p>
            <p>Entered {dateText(revision.enteredAt)} · {revision.verificationStatus.replaceAll('_', ' ')}</p>
            {revision.releasedAt ? <p>Released {dateText(revision.releasedAt)}</p> : null}
            {revision.referenceRange ? <p>Reference range: {revision.referenceRange}</p> : null}
            {revision.correctionReason ? <p>Reason: {revision.correctionReason}</p> : null}
            {same ? <p>{same.text}{same.reason ? `. Their reason: ${same.reason}` : ''}</p> : null}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Today's ReleasedResults (Clinical.tsx) as a card under the lab request: read only when opened or refreshed, since
 * Lab audits every read; what was shown is hidden while it is read again.
 */
export function ReleasedResults({ facilityId, requestId, revision, onRefresh, onPrint, chart }: {
  facilityId: string
  requestId: string
  revision: number
  onRefresh: () => void
  /** Prints the released results shown (their latest released versions, none entered in error). */
  onPrint?: (test: string, lines: readonly LabPaperLine[]) => void
  /** The open chart, for "Discussed with the patient" (Discussed.tsx); without it that is never offered. */
  chart?: Chart
}) {
  const [released, setReleased] = useState<LabOrderReleasedResults | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const headingId = useId()
  // What a withdrawal came to, said until the results are asked for again: the read after it may fail, or show a newer version.
  const [withdrawn, setWithdrawn] = useState('')
  const refreshRef = useRef<HTMLButtonElement>(null)
  /** Reads all of it again. What was pressed goes with what was shown, so focus is kept on the button that stays. */
  const readAgain = (said = '') => {
    setWithdrawn(said)
    refreshRef.current?.focus()
    onRefresh()
  }
  // The held results and their marks, read with the results (and again with them) for a member who may mark only.
  const discussions = useDiscussions(chart, revision)
  useEffect(() => {
    let active = true
    setReleased(null)
    setLoading(true)
    setError('')
    void staffApi.labReleasedResultsForOrder(facilityId, requestId, 'direct-care')
      .then(value => { if (active) setReleased(value) })
      .catch(caught => { if (active) setError(releasedResultsRefusal(caught)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [revision, facilityId, requestId])

  const printable = released ? labPaperLines(released.results) : []
  // The test by its name, or by its code when it was released with no name; the printed result names it the same way.
  const named = released?.test.name?.trim() ?? ''
  const code = released ? codeText(released.test.codeSystem, released.test.code) : ''
  const testName = named || code
  return (
    <EhrCard title="Released results">
      <p>
        <EhrButton ref={refreshRef} variant="quiet" size="sm" busy={loading} onClick={() => { if (!loading) readAgain() }}>Refresh released results</EhrButton>
        {onPrint && released && printable.length > 0 && !loading ? (
          <EhrButton variant="secondary" size="sm" onClick={() => onPrint(testName, printable)}>Print result</EhrButton>
        ) : null}
      </p>
      <div role="status">{withdrawn ? <p>{withdrawn}</p> : null}{loading ? <p>Loading released results…</p> : null}</div>
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {released ? released.results.length === 0 ? <p>No result released yet.</p> : (
        <>
          {/* The test by name; a test released with no name shows its code (it is all there is). */}
          <p>{testName} · accepted by Lab {dateText(released.acceptedAt)}</p>
          {/* The test's code under More details, not inline (owner decision 33.4). */}
          {named && code ? <MoreDetails about={named}><span>Code: {code}</span></MoreDetails> : null}
          {discussions.failed ? <ErrorBox>{DISCUSSED_WORDS.listFailed}</ErrorBox> : null}
          {released.results.map((result, index) => (
            <div key={result.id} className="hid-ehr-clinical-orders-result">
              <div className="hid-ehr-clinical-orders-row">
                <strong id={`${headingId}-${index}`}>Result {index + 1}</strong>
                <EhrBadge tone={result.status === 'entered_in_error' ? 'critical' : 'positive'}>{result.status === 'entered_in_error' ? 'Entered in error' : 'Released'}</EhrBadge>
              </div>
              {result.status === 'entered_in_error' ? <p>The latest released version was marked entered in error: do not use it.</p> : null}
              {skipsVersions(result.revisions) ? <p className="hid-ehr-clinical-orders-muted">Version numbers skip revisions that were never released; those are not shown.</p> : null}
              <Revisions revisions={result.revisions} />
              {/* "Discussed with the patient" (owner Q24): only on a result the patient chat holds back (hid-system #404). */}
              {chart && discussions.list ? (
                <DiscussedWithPatient key={`${result.id}-${revision}`} chart={chart} result={result} item={discussions.list.results.get(result.id) ?? null}
                  onReadAgain={readAgain} onWithdrawn={version => readAgain(DISCUSSED_WORDS.withdrawnNow(index + 1, version))} describedBy={`${headingId}-${index}`} />
              ) : null}
            </div>
          ))}
        </>
      ) : null}
    </EhrCard>
  )
}

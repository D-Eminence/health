import { formatDateTime } from '@hid/ui/display'
import { isHidApiError } from '@hid/http'
import { EhrBadge, EhrButton, EhrCard } from '@hid/ui/ehr'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNotPrinted } from '../../../../print/notPrinted'
import type { PdfLost } from '../../../../print/printPaper'
import { staffApi, type LabOrderReleasedResults, type LabResultRevision } from '../../../../staff/api'
import { BEING_CORRECTED, LAB_CORRECTING, NOT_PRINTED, correctionOf, revisionValue, sameScientistCheck, skipsVersions } from '../../../../staff/labRevisions'
import { NEVER_RELEASED, VERSION_WITHDRAWN, WITHDRAWN, criticalWithdrawn, isCritical, isWithdrawn, neverReleased, withdrawnByLab, withdrawnVersion } from '../../../../staff/labWithdrawal'
import { labPaperLines, type LabPaperLine } from '../../parts/clinicalPrint'
import { codeText, MoreDetails } from '../../parts/MoreDetails'
import { Banner, ErrorBox } from '../../parts/Notices'
import { releasedResultsRefusal } from './words'

/** A date as classic's released results print it (staff/labRevisions.tsx dateText, Clinical.tsx:931). */
function dateText(value: string | null | undefined) {
  return formatDateTime(value, 'Not available')
}

/**
 * Today's RevisionList (staff/labRevisions.tsx) in the design's list style, line for line: the value and Lab's flag
 * in plain words ("· Possibly critical", "· high"), entry and release in classic's dates, the reference range and
 * correction reason, and the self-check (owner decision 33.3): "Checked by the same scientist who entered it", with the
 * scientist's reason where Lab sends one. Of a version that was withdrawn, only that and its times, never its value.
 */
function Revisions({ revisions }: { revisions: readonly LabResultRevision[] }) {
  return (
    <ul className="hid-ehr-clinical-orders-revisions">
      {revisions.map(revision => {
        const same = sameScientistCheck(revision)
        if (withdrawnVersion(revision)) return (
          <li key={revision.version} className="hid-ehr-clinical-orders-revision">
            <div className="hid-ehr-clinical-orders-row">
              <strong>Version {revision.version}</strong>
              <EhrBadge tone="critical">{WITHDRAWN}</EhrBadge>
            </div>
            <p>{VERSION_WITHDRAWN}</p>
            <p>Entered {dateText(revision.enteredAt)}{revision.releasedAt ? ` · released ${dateText(revision.releasedAt)}` : ''}</p>
          </li>
        )
        return (
          <li key={revision.version} className="hid-ehr-clinical-orders-revision">
            <div className="hid-ehr-clinical-orders-row">
              <strong>Version {revision.version}</strong>
              <EhrBadge tone={revision.releaseStatus === 'released' ? 'positive' : 'caution'}>{revision.releaseStatus.replaceAll('_', ' ')}</EhrBadge>
            </div>
            <p className={revision.resultType === 'text' ? 'whitespace-pre-line' : undefined}>{revisionValue(revision)} · {isCritical(revision) ? POSSIBLY_CRITICAL : revision.abnormalFlag.replaceAll('_', ' ')}</p>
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

/** Lab's critical_candidate, as the laboratory's pages and the printed result say it. */
const POSSIBLY_CRITICAL = 'Possibly critical'

/** What came, in a line: how many results stand, how many of them are possibly critical as last released, and how many were withdrawn. */
function cameText(released: LabOrderReleasedResults): string {
  const stand = released.results.filter(result => !isWithdrawn(result))
  const critical = stand.filter(({ revisions }) => isCritical(revisions.filter(revision => revision.releaseStatus === 'released' && !withdrawnVersion(revision)).at(-1))).length
  const withdrawn = released.results.length - stand.length
  if (stand.length === 0) return `${nameOf(released)}: ${WITHDRAWN}.`
  return [`${stand.length === 1 ? '1 released result' : `${stand.length} released results`} for ${nameOf(released)}.`,
    critical ? `${POSSIBLY_CRITICAL}${stand.length > 1 ? `: ${critical}` : ''}.` : '', withdrawn ? `${WITHDRAWN}: ${withdrawn}.` : ''].filter(Boolean).join(' ')
}

/** A result paper's print, started in the press that asked for it: printed once the paper is ready, or dropped. */
export interface ResultPrint {
  readonly print: (test: string, lines: readonly LabPaperLine[], tell: (what: PdfLost) => void) => void
  readonly cancel: () => void
}

/** The test by its name, or by its code when it was released with no name; the printed result names it the same way. */
const nameOf = ({ test }: LabOrderReleasedResults) => test.name?.trim() || codeText(test.codeSystem, test.code)

/** Whether there is a result to print: none is where each was withdrawn or is being corrected. */
const canPrint = (read: LabOrderReleasedResults) => labPaperLines(read.results).some(line => !line.withheld)

/**
 * How long "Print result" waits for its read. In Safari the paper's tab is in front meanwhile, and a read that has to be
 * sent again waits until this page is back in view, so without an end the tab would wait there for ever.
 */
const READ_AGAIN_MS = 15_000

/** Everything the paper would hold of the results as read. */
const onPaper = (read: LabOrderReleasedResults) => JSON.stringify([nameOf(read), labPaperLines(read.results)])

/**
 * Today's ReleasedResults (Clinical.tsx) as a card under the lab request: read only when opened, refreshed or printed,
 * since Lab audits every read; what was shown is hidden while it is refreshed.
 *
 * "Print result" reads the results again first, as a paper lasts longer than a page left open, and prints only what the
 * page shows: where they have changed since, the page shows them as they are now, and the next press prints them.
 */
export function ReleasedResults({ facilityId, requestId, revision, withdrew = false, onRefresh, onShown, onFailed, onPrint }: {
  facilityId: string
  requestId: string
  revision: number
  /** The request, read before the results, says that the laboratory withdrew one of it. */
  withdrew?: boolean
  onRefresh: () => void
  /** Told each time results have been read and are shown. */
  onShown?: (released: LabOrderReleasedResults) => void
  /** Told each time a read failed and none are shown. */
  onFailed?: () => void
  /**
   * Starts a print of the released results (their latest released versions, none withdrawn, none being corrected).
   * Called in the press itself, as a browser opens the paper's tab only then.
   */
  onPrint?: () => ResultPrint
}) {
  const [released, setReleased] = useState<LabOrderReleasedResults | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const { tell, notPrinted } = useNotPrinted()
  // The print whose results are being read again. A newer read, or leaving the page, drops it.
  const printing = useRef<ResultPrint | null>(null)
  const refreshButton = useRef<HTMLButtonElement>(null)
  const printButton = useRef<HTMLButtonElement>(null)
  // Whether "Print result" had the focus as its read ended.
  const focused = useRef(false)
  useEffect(() => {
    let active = true
    setReleased(null)
    setLoading(true)
    setError('')
    setChecking(false)
    void staffApi.labReleasedResultsForOrder(facilityId, requestId, 'direct-care')
      .then(value => {
        if (!active) return
        setReleased(value)
        onShown?.(value)
      })
      .catch(caught => {
        if (!active) return
        setError(releasedResultsRefusal(caught))
        onFailed?.()
      })
      .finally(() => { if (active) setLoading(false) })
    return () => {
      active = false
      printing.current?.cancel()
      printing.current = null
    }
  }, [revision, facilityId, requestId])

  // With nothing left to print the button goes, and its focus moves to the one beside it.
  useLayoutEffect(() => {
    if (checking || !focused.current) return
    focused.current = false
    if (document.activeElement === document.body) refreshButton.current?.focus()
  }, [checking])

  const printAsRead = async (shown: LabOrderReleasedResults, job: ResultPrint) => {
    printing.current = job
    const lost = tell()
    setError('')
    setChecking(true)
    let timer: number | undefined
    const read = await Promise.race([
      staffApi.labReleasedResultsForOrder(facilityId, requestId, 'direct-care').catch((caught: unknown) => ({ caught })),
      new Promise<null>(late => { timer = window.setTimeout(() => late(null), READ_AGAIN_MS) }),
    ])
    window.clearTimeout(timer)
    if (printing.current !== job) return
    printing.current = null
    focused.current = document.activeElement !== null && document.activeElement === printButton.current
    setChecking(false)
    if (read === null) {
      job.cancel()
      return setError('The results could not be read again in time. Nothing was printed. Press Print result again.')
    }
    if ('caught' in read) {
      job.cancel()
      // Refused, they are shown no longer, as after "Refresh released results".
      if (isHidApiError(read.caught) && (read.caught.status === 403 || read.caught.status === 404)) {
        setReleased(null)
        onFailed?.()
      }
      return setError(`${releasedResultsRefusal(read.caught)} Nothing was printed.`)
    }
    setReleased(read)
    onShown?.(read)
    if (onPaper(read) === onPaper(shown)) return job.print(nameOf(read), labPaperLines(read.results), lost)
    job.cancel()
    setError(`These results have changed since you opened them, so they were not printed. Check them${canPrint(read) ? ', then press Print result again' : ''}.`)
  }

  const named = released?.test.name?.trim() ?? ''
  const code = released ? codeText(released.test.codeSystem, released.test.code) : ''
  return (
    <EhrCard title="Released results">
      <p>
        <EhrButton ref={refreshButton} variant="quiet" size="sm" busy={loading} onClick={() => { if (!loading) onRefresh() }}>Refresh released results</EhrButton>
        {onPrint && released && canPrint(released) && !loading ? (
          <EhrButton ref={printButton} variant="secondary" size="sm" onClick={() => printAsRead(released, onPrint())}>Print result</EhrButton>
        ) : null}
      </p>
      <div role="status">{loading ? <p>Loading released results…</p> : checking ? <p>Reading the results again before printing…</p> : null}</div>
      {/* A line of its own, always there, so that a print's own words don't have it said again. */}
      <p role="status" className="hid-ehr-sr-only">{released && !loading && released.results.length > 0 ? cameText(released) : ''}</p>
      {released && canPrint(released) ? notPrinted : null}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {released && withdrew && neverReleased(released.results) ? (
        <Banner title={NEVER_RELEASED}>
          {released.results.length > 0 ? released.results.length === 1 ? 'The result below stands.' : 'The results below stand.' : null}
        </Banner>
      ) : null}
      <div role="status">{released?.results.length === 0 && !(withdrew && neverReleased(released.results)) ? <p>No result released yet.</p> : null}</div>
      {released && released.results.length > 0 ? (
        <>
          {/* The test by name; a test released with no name shows its code (it is all there is). */}
          <p>{nameOf(released)} · accepted by Lab {dateText(released.acceptedAt)}</p>
          {/* The test's code under More details, not inline (owner decision 33.4). */}
          {named && code ? <MoreDetails about={named}><span>Code: {code}</span></MoreDetails> : null}
          {released.results.map((result, index) => isWithdrawn(result) ? (
            <div key={result.id} className="hid-ehr-clinical-orders-result">
              <div className="hid-ehr-clinical-orders-row">
                <strong>Result {index + 1}</strong>
                <EhrBadge tone="critical">{WITHDRAWN}</EhrBadge>
              </div>
              {criticalWithdrawn(result) ? <Banner tone="critical" title={criticalWithdrawn(result)!} /> : null}
              <p>{withdrawnByLab(result)}</p>
            </div>
          ) : (
            <div key={result.id} className="hid-ehr-clinical-orders-result">
              <div className="hid-ehr-clinical-orders-row">
                <strong>Result {index + 1}</strong>
                <EhrBadge tone="positive">Released</EhrBadge>
                {correctionOf(result).pending ? <EhrBadge tone="caution">{BEING_CORRECTED}</EhrBadge> : null}
              </div>
              {correctionOf(result).ask ? <>
                <Banner tone="warning" title={LAB_CORRECTING[0]}>{LAB_CORRECTING[1]}</Banner>
                {onPrint ? <p>{NOT_PRINTED}</p> : null}
              </> : null}
              {skipsVersions(result.revisions) ? <p className="hid-ehr-clinical-orders-muted">Version numbers skip revisions that were never released; those are not shown.</p> : null}
              <Revisions revisions={result.revisions} />
            </div>
          ))}
        </>
      ) : null}
    </EhrCard>
  )
}

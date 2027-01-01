import { formatDateTime } from '@hid/ui/display'
import { isHidApiError } from '@hid/http'
import { EhrBadge, EhrButton, EhrCard } from '@hid/ui/ehr'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useNotPrinted } from '../../../../print/notPrinted'
import type { PdfLost } from '../../../../print/printPaper'
import { staffApi, type LabOrderReleasedResults, type LabResultRevision } from '../../../../staff/api'
import { BEING_CORRECTED, LAB_CORRECTING, NOT_PRINTED, correctionOf, revisionValue, sameScientistCheck, skipsVersions } from '../../../../staff/labRevisions'
import { NEVER_RELEASED, VERSION_WITHDRAWN, WITHDRAWN, criticalWithdrawn, isWithdrawn, neverReleased, savedOverWithdrawn, withdrawnByLab, withdrawnVersion } from '../../../../staff/labWithdrawal'
import type { Chart } from '../../parts/chart'
import { labPaperLines, type LabPaperLine } from '../../parts/clinicalPrint'
import { codeText, MoreDetails } from '../../parts/MoreDetails'
import { Banner, ErrorBox } from '../../parts/Notices'
import { afterNoAnswer, DISCUSSED_WORDS, type RequestEnded } from './discussed'
import { DiscussedWithPatient, useDiscussions, type DiscussedChange } from './Discussed'
import { releasedResultsRefusal } from './words'

/** A date as classic's released results print it (staff/labRevisions.tsx dateText, Clinical.tsx:931). */
function dateText(value: string | null | undefined) {
  return formatDateTime(value, 'Not available')
}

/**
 * Today's RevisionList (staff/labRevisions.tsx) in the design's list style, line for line: the value and Lab's flag
 * in its words ("· critical candidate", "· high"), entry and release in classic's dates, the reference range and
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

/** The results as read that a mark can be on, each at its version. */
const versionsOf = (read: LabOrderReleasedResults) => read.results.filter(result => !isWithdrawn(result)).map(({ id, currentReleasedVersion }) => `${id}-${currentReleasedVersion}`)

/** A mark, or its withdrawal, on a version that got no clear answer, until the marks read after it say what became of it. */
interface Unsure {
  readonly change: DiscussedChange
  readonly resultId: string
  /** N of its "Result N". */
  readonly result: number
  readonly version: number
  /** The read of the results (`revision`) after which they are read again for it. */
  readonly since: number
}

/** Everything the paper would hold of the results as read. */
const onPaper = (read: LabOrderReleasedResults) => JSON.stringify([nameOf(read), labPaperLines(read.results)])

/**
 * Today's ReleasedResults (Clinical.tsx) as a card under the lab request: read only when opened, refreshed or printed,
 * since Lab audits every read; what was shown is hidden while it is refreshed.
 *
 * "Print result" reads the results again first, as a paper lasts longer than a page left open, and prints only what the
 * page shows: where they have changed since, the page shows them as they are now, and the next press prints them.
 */
export function ReleasedResults({ facilityId, requestId, revision, withdrew = false, onRefresh, onShown, onFailed, onPrint, chart, request }: {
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
  /** The open chart, for "Discussed with the patient" (Discussed.tsx); without it that is never offered. */
  chart?: Chart
  /** The request was cancelled, or marked entered in error: "Discussed with the patient" says that the patient's chat doesn't use its results. */
  request?: RequestEnded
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
  const headingId = useId()
  // What became of a mark on a version, said until the results are asked for again: the read after it may fail, or show a newer version.
  const [said, setSaid] = useState('')
  const [unsure, setUnsure] = useState<Unsure | null>(null)
  // A result that the laboratory withdrew while it was on the page: which one, until the results read for it say so.
  const withdrawn = useRef<{ readonly resultId: string; readonly words: string } | null>(null)
  // An answer can come after the results were asked for again, to what was on the page before.
  const latest = useRef(revision)
  latest.current = revision
  /** Reads all of it again. What was pressed goes with what was shown, so the focus is kept on the button that stays. */
  const readAgain = (words = '') => {
    setSaid(words)
    refreshButton.current?.focus()
    onRefresh()
  }
  // The held results and their marks, read with the results (and again with them) for a member who may mark only.
  const discussions = useDiscussions(chart, revision)
  useEffect(() => {
    if (!unsure || revision === unsure.since || !discussions.settled) return
    setUnsure(null)
    setSaid(afterNoAnswer(unsure.change, unsure.result, unsure.version, discussions.failed ? undefined : discussions.list?.results.get(unsure.resultId)))
  }, [unsure, revision, discussions.settled])
  useEffect(() => {
    let active = true
    // What the read came to for a result withdrawn meanwhile: what to tell the patient stands under it, or is still to be read.
    const settled = (value: LabOrderReleasedResults | null) => {
      const gone = withdrawn.current
      if (!gone) return
      withdrawn.current = null
      const below = value?.results.some(result => result.id === gone.resultId && isWithdrawn(result))
      setSaid(`${gone.words} ${below ? DISCUSSED_WORDS.labWithdrewBelow : DISCUSSED_WORDS.labWithdrewUnread}`)
    }
    setReleased(null)
    setLoading(true)
    setError('')
    setChecking(false)
    void staffApi.labReleasedResultsForOrder(facilityId, requestId, 'direct-care')
      .then(value => {
        if (!active) return
        setReleased(value)
        settled(value)
        onShown?.(value)
      })
      .catch(caught => {
        if (!active) return
        setError(releasedResultsRefusal(caught))
        settled(null)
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
    // A mark is on one version of a result: another one's is read before anything is said of it.
    if (versionsOf(read).some(version => !versionsOf(shown).includes(version))) void discussions.again()
    if (onPaper(read) === onPaper(shown)) return job.print(nameOf(read), labPaperLines(read.results), lost)
    job.cancel()
    setError(`These results have changed since you opened them, so they were not printed. Check them${canPrint(read) ? ', then press Print result again' : ''}.`)
  }

  const named = released?.test.name?.trim() ?? ''
  const code = released ? codeText(released.test.codeSystem, released.test.code) : ''
  return (
    <EhrCard title="Released results">
      <p>
        <EhrButton ref={refreshButton} variant="quiet" size="sm" busy={loading} onClick={() => { if (!loading) readAgain() }}>Refresh released results</EhrButton>
        {onPrint && released && canPrint(released) && !loading ? (
          <EhrButton ref={printButton} variant="secondary" size="sm" onClick={() => printAsRead(released, onPrint())}>Print result</EhrButton>
        ) : null}
      </p>
      <div role="status">
        {unsure ? <p>{DISCUSSED_WORDS[unsure.change === 'mark' ? 'markChecking' : 'withdrawChecking']}</p> : said ? <p>{said}</p> : null}
        {loading ? <p>Loading released results…</p> : checking ? <p>Reading the results again before printing…</p> : null}
      </div>
      {released && canPrint(released) ? notPrinted : null}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {released && withdrew && neverReleased(released.results) ? (
        <Banner title={NEVER_RELEASED}>
          {released.results.length > 0 ? released.results.length === 1 ? 'The result below stands.' : 'The results below stand.' : null}
        </Banner>
      ) : released?.results.length === 0 ? <p>No result released yet.</p> : null}
      {released && released.results.length > 0 ? (
        <>
          {/* The test by name; a test released with no name shows its code (it is all there is). */}
          <p>{nameOf(released)} · accepted by Lab {dateText(released.acceptedAt)}</p>
          {/* The test's code under More details, not inline (owner decision 33.4). */}
          {named && code ? <MoreDetails about={named}><span>Code: {code}</span></MoreDetails> : null}
          {discussions.failed ? <ErrorBox>{DISCUSSED_WORDS.listFailed}</ErrorBox> : null}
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
                <strong id={`${headingId}-${index}`}>Result {index + 1}</strong>
                <EhrBadge tone="positive">Released</EhrBadge>
                {correctionOf(result).pending ? <EhrBadge tone="caution">{BEING_CORRECTED}</EhrBadge> : null}
              </div>
              {correctionOf(result).ask ? <>
                <Banner tone="warning" title={LAB_CORRECTING[0]}>{LAB_CORRECTING[1]}</Banner>
                {onPrint ? <p>{NOT_PRINTED}</p> : null}
              </> : null}
              {skipsVersions(result.revisions) ? <p className="hid-ehr-clinical-orders-muted">Version numbers skip revisions that were never released; those are not shown.</p> : null}
              <Revisions revisions={result.revisions} />
              {/* "Discussed with the patient" (owner Q24): only on a result the patient's chat holds back (hid-system #466). */}
              {chart && !discussions.settled && !savedOverWithdrawn(result) ? <p className="hid-ehr-clinical-orders-muted">{DISCUSSED_WORDS.reading}</p> : null}
              {chart && discussions.list ? (
                <DiscussedWithPatient key={`${result.id}-${result.currentReleasedVersion}-${revision}`} chart={chart} result={result} item={discussions.list.results.get(result.id) ?? null}
                  test={nameOf(released)} request={request} onMarked={discussions.marked} onReadMarks={discussions.again}
                  onUnconfirmed={(change, version) => {
                    setUnsure({ change, resultId: result.id, result: index + 1, version, since: latest.current })
                    readAgain()
                  }}
                  onWithdrawn={version => readAgain(DISCUSSED_WORDS.withdrawnNow(index + 1, version))}
                  onLabWithdrew={version => {
                    const words = DISCUSSED_WORDS.labWithdrew(index + 1, version)
                    withdrawn.current = { resultId: result.id, words }
                    readAgain(words)
                  }} describedBy={`${headingId}-${index}`} />
              ) : null}
            </div>
          ))}
        </>
      ) : null}
    </EhrCard>
  )
}

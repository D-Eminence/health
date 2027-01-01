import { EhrButton, EhrField, EhrSelect, EhrTextarea } from '@hid/ui/ehr'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { LabResult } from '../../../../staff/api'
import { correctionOf } from '../../../../staff/labRevisions'
import { savedOverWithdrawn } from '../../../../staff/labWithdrawal'
import { unanswered } from '../../../../staff/orderRoutes'
import type { Chart } from '../../parts/chart'
import { ConfirmAction } from '../../parts/Detail'
import { formatDate } from '../../parts/format'
import { patientFacts } from '../../parts/PatientHeader'
import { Announced, ErrorBox } from '../../parts/Notices'
import {
  afterMark, chatWords, DISCUSSED_WORDS as WORDS, discussedProblem, isHeld, labWithdrewIt, markQuestion, mayMarkDiscussed, reasonLength, type RequestEnded,
  WITHDRAW_REASON_MAX, WITHDRAW_REASON_MIN, withdrawQuestion, WITHDRAWAL_REASONS, type DiscussionAnswer, type DiscussionItem, type DiscussionList, type WithdrawalReasonCode,
} from './discussed'
import { discussedApi } from './discussedApi'

type Focus = 'withdraw' | 'reasonCode' | 'reason' | null

/** What each change says of itself: that it was refused, and, where no clear answer came, what is known of it. */
const CHANGES = {
  mark: { makes: 'discussed', failed: WORDS.markFailed, checking: WORDS.markChecking, unknown: WORDS.markUnknown, notThere: WORDS.markNotThere },
  withdraw: { makes: 'withdrawn', failed: WORDS.withdrawFailed, checking: WORDS.withdrawChecking, unknown: WORDS.withdrawUnknown, notThere: WORDS.withdrawNotThere },
} as const
export type DiscussedChange = keyof typeof CHANGES

/** What one read of the marks came to: `list` null where it isn't offered here, `failed` when a served list can't be read. */
interface MarksRead { readonly list: DiscussionList | null; readonly failed: boolean }

/** The held results as read, `list` null while unread too. */
interface Discussions extends MarksRead {
  /** The marks asked for with the results now on the page have been read, or can't be; true too for a member they aren't read for. */
  readonly settled: boolean
  /** Reads the marks again, with those shown kept until the answer, which it gives. */
  readonly again: () => Promise<MarksRead>
  /** A result just marked here, as the answer to the mark says it is. */
  readonly marked: (item: DiscussionItem) => void
}

/**
 * The patient's held results and their marks (hid-system #466), read for a member who may mark only, and again with
 * every read of the results (`revision`). Nothing while unread, and for good where the routes are not served (404) or the
 * member may not read them (403); a read that fails any other way says so.
 */
export function useDiscussions(chart: Chart | undefined, revision: number): Discussions {
  const may = mayMarkDiscussed(chart)
  const facilityId = chart?.facilityId
  const patientId = chart?.patientId
  const [read, setRead] = useState<(MarksRead & { key: string }) | null>(null)
  const key = `${facilityId ?? ''}-${patientId ?? ''}-${revision}`
  // What is asked for now: a change can be answered after the results were asked for again.
  const now = useRef({ key, facilityId, patientId })
  now.current = { key, facilityId, patientId }
  // The newest read, and whether it is on its way: an earlier one's answer gives way to it.
  const newest = useRef<Promise<MarksRead> | null>(null)
  const reading = useRef(false)
  // Once the list isn't offered here it isn't asked for again but with the results.
  const offered = useRef(false)

  const load = () => {
    const { key: asked, facilityId: facility = '', patientId: patient = '' } = now.current
    const mine: Promise<MarksRead> = discussedApi.list(facility, patient)
      .then(list => ({ list, failed: false }), () => ({ list: null, failed: true }))
      .then(answer => {
        if (newest.current !== mine) return newest.current ?? answer
        reading.current = false
        offered.current = answer.list !== null || answer.failed
        // One that fails takes nothing away that was read for the results still shown.
        setRead(before => answer.failed && before?.key === asked ? { ...before, failed: true } : { ...answer, key: asked })
        return answer
      })
    newest.current = mine
    reading.current = true
    offered.current = true
    return mine
  }
  useEffect(() => {
    if (!may || !facilityId || !patientId) return
    void load()
    return () => { newest.current = null; reading.current = false }
  }, [may, facilityId, patientId, key])

  const marked = (item: DiscussionItem) => {
    setRead(before => {
      const was = before?.list?.results.get(item.resultId)
      if (!before?.list || was?.resultVersion !== item.resultVersion || (was.discussion?.eventNo ?? 0) > (item.discussion?.eventNo ?? 0)) return before
      return { ...before, list: { ...before.list, results: new Map(before.list.results).set(item.resultId, item) } }
    })
    // A read on its way may have been answered before the mark was made.
    if (reading.current) void load()
  }
  const shown = may && read?.key === key ? read : { list: null, failed: false }
  return { list: shown.list, failed: shown.failed, settled: !may || read?.key === key, marked, again: () => offered.current ? load() : Promise.resolve({ list: null, failed: false }) }
}

/**
 * "Discussed with the patient" on one released result that the patient's chat holds back (owner Q24): a sensitive or
 * critical result, or a corrected one whose earlier version was held back, that the patient does not see. Offered only
 * to a member who may mark (mayMarkDiscussed), and only while the version shown is the one the server holds: where that is a
 * newer one, it says so. A marked result says when, with "Withdraw the mark", which needs a reason code and a reason. Each change is confirmed and re-checks access
 * first; a busy button keeps focus. Once a mark is withdrawn the results are read again: a colleague may have marked a
 * newer version, which the patient then still sees.
 *
 * A change with no clear answer is never said to have failed or worked: the marks are read again, which says what became
 * of it, and until then nothing is said of the mark. Asked for again as it was, it is the same request, so it can't be
 * done twice.
 *
 * While the laboratory is correcting the result it can't be marked, since the value shown is not the one to discuss; a
 * mark already made stays, with what to tell the patient. Nothing of this is shown on a result that was withdrawn, whose
 * own words say what to tell the patient, nor on a version saved over a withdrawn one, which may only be withdrawn too.
 * Withdrawn while the page was open, the mark is refused for it: the results are then read again at once (`onLabWithdrew`).
 */
export function DiscussedWithPatient({ chart, result, item, test, request = null, onMarked, onReadMarks, onUnconfirmed, onWithdrawn, onLabWithdrew, describedBy }: {
  chart: Chart
  result: LabResult
  item: DiscussionItem | null
  /** The test as the card names it, for the question before a mark. */
  test: string
  /** The request was cancelled, or marked entered in error: the patient's chat doesn't use its results. */
  request?: RequestEnded
  /** The version was marked: the item as it now is. */
  onMarked: (item: DiscussionItem) => void
  /** Reads the marks again, and gives what was read. */
  onReadMarks: () => Promise<MarksRead>
  /** It isn't known whether this version was marked, or its mark withdrawn, and it is no longer the one to say it of: the results are to be read again. */
  onUnconfirmed: (change: DiscussedChange, version: number) => void
  /** The mark on this version was withdrawn: the results are to be read again. */
  onWithdrawn: (version: number) => void
  /** The mark was refused because the laboratory has withdrawn the result: the results are to be read again. */
  onLabWithdrew: (version: number) => void
  /** The id of this result's "Result N" heading, so each button says which result it acts on. */
  describedBy?: string
}) {
  const [asking, setAsking] = useState<'mark' | 'withdraw' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A change with no clear answer, until it is known what became of it; and that one as it was sent, to be sent again.
  const [unknown, setUnknown] = useState<DiscussedChange | null>(null)
  const [checking, setChecking] = useState(false)
  const unconfirmed = useRef<{ readonly what: string; readonly key: string } | null>(null)
  // Whether this is still on the page: its parent mounts it again (a new key) for every read of the results, and for another version.
  const here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])
  const [withdrawing, setWithdrawing] = useState(false)
  const [reasonCode, setReasonCode] = useState<WithdrawalReasonCode | ''>('')
  const [reason, setReason] = useState('')
  const [codeError, setCodeError] = useState('')
  const [reasonError, setReasonError] = useState('')
  const [focus, setFocus] = useState<Focus>(null)
  const markRef = useRef<HTMLButtonElement>(null)
  const withdrawRef = useRef<HTMLButtonElement>(null)
  const reasonCodeRef = useRef<HTMLSelectElement>(null)
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const earlierId = useId()
  const otherRecordId = useId()
  const markedId = useId()

  useLayoutEffect(() => {
    if (!focus) return
    ;({ withdraw: withdrawRef, reasonCode: reasonCodeRef, reason: reasonRef })[focus].current?.focus()
    setFocus(null)
  }, [focus])

  const correcting = correctionOf(result).pending
  // A question to mark it goes with its button, and doesn't come back by itself.
  useEffect(() => { if (correcting) setAsking(open => open === 'mark' ? null : open) }, [correcting])

  if (!item || result.status !== 'released' || savedOverWithdrawn(result) || !mayMarkDiscussed(chart)) return null
  // The mark is for the version the clinician sees: a page older than the server's version says so, and a newer one nothing.
  if (result.currentReleasedVersion === null || item.resultVersion < result.currentReleasedVersion) return null
  if (item.resultVersion > result.currentReleasedVersion) return <div className="hid-ehr-clinical-orders-discussed"><p>{WORDS.newerVersion}</p></div>
  const discussed = item.discussion?.state === 'discussed'
  if (!discussed && !isHeld(item)) return null
  const current = item
  const version = item.resultVersion
  const now = { correcting, request }

  /** One change: re-checked access first, then the call; a new mark is shown, else the results are read again. */
  async function change(kind: DiscussedChange, what: string, send: (key: string) => Promise<DiscussionAnswer | null>) {
    const before = unconfirmed.current
    const key = before?.what === what ? before.key : crypto.randomUUID()
    let sent = false
    setAsking(null)
    setBusy(true)
    setError('')
    try {
      await chart.verify()
      sent = true
      const answer = await send(key)
      if (answer?.state === CHANGES[kind].makes && answer.resultId === current.resultId && answer.resultVersion === version) {
        unconfirmed.current = null
        if (kind === 'withdraw') { onWithdrawn(version); return }
        setUnknown(null)
        onMarked(afterMark(current, answer))
        setFocus('withdraw')
        return
      }
    } catch (caught) {
      if (sent && kind === 'mark' && labWithdrewIt(caught)) { onLabWithdrew(version); return }
      if (!sent || !unanswered(caught)) {
        // This one was not done; whether an earlier one was is still not known.
        setError(discussedProblem(caught, before ? CHANGES[kind].unknown : CHANGES[kind].failed))
        return
      }
    } finally {
      setBusy(false)
    }
    unconfirmed.current = { what, key }
    await findOut(kind)
  }

  /** What became of a change with no clear answer, by reading the marks again. */
  async function findOut(kind: DiscussedChange) {
    setUnknown(kind)
    setChecking(true)
    const read = here.current ? await onReadMarks() : null
    if (!read || !here.current) { onUnconfirmed(kind, version); return }
    setChecking(false)
    if (read.failed) { setError(CHANGES[kind].unknown); return }
    const held = read.list?.results.get(current.resultId)
    if (held?.resultVersion !== version) { onUnconfirmed(kind, version); return }
    setUnknown(null)
    if ((held.discussion?.state === 'discussed') !== (kind === 'mark')) { setError(CHANGES[kind].notThere); return }
    unconfirmed.current = null
    if (kind === 'withdraw') { onWithdrawn(version); return }
    // Read later than an answer comes: the focus moves on only from the button that is gone.
    if (document.activeElement === document.body || document.activeElement === markRef.current) setFocus('withdraw')
  }

  const mark = () => void change('mark', '', key => discussedApi.mark(chart.facilityId, chart.patientId, current.resultId, version, key))
  const withdraw = () => {
    setAsking(null)
    if (!reasonCode) return
    const code = reasonCode
    const given = reason.trim()
    void change('withdraw', `${code} ${given}`, key => discussedApi.withdraw(chart.facilityId, chart.patientId, current.resultId, version, code, given, key))
  }
  const askWithdraw = () => {
    if (waits) return
    const length = reasonLength(reason)
    const codeProblem = reasonCode ? '' : WORDS.reasonCodeMissing
    const reasonProblem = length < WITHDRAW_REASON_MIN ? WORDS.reasonShort : length > WITHDRAW_REASON_MAX ? WORDS.reasonLong : ''
    setCodeError(codeProblem)
    setReasonError(reasonProblem)
    if (codeProblem || reasonProblem) {
      setFocus(codeProblem ? 'reasonCode' : 'reason')
      return
    }
    setAsking('withdraw')
  }
  const closeForm = () => {
    if (waits) return
    setWithdrawing(false)
    setCodeError('')
    setReasonError('')
    setError('')
    setFocus('withdraw')
  }

  const at = formatDate(item.discussion?.at)
  const waits = busy || checking
  return (
    <div className="hid-ehr-clinical-orders-discussed">
      {discussed ? (
        <>
          {unknown ? null : (
            <>
              <p id={markedId}>{WORDS.discussedOn(at)}</p>
              {chatWords(item, now) ? <p className="hid-ehr-clinical-orders-muted">{chatWords(item, now)}</p> : null}
            </>
          )}
          {correcting ? <p>{WORDS.correctingMarked}</p> : null}
          {withdrawing ? (
            <div className="hid-ehr-clinical-orders-action-form">
              <EhrField label={WORDS.reasonCode} error={codeError || undefined}>
                <EhrSelect ref={reasonCodeRef} value={reasonCode} onChange={event => setReasonCode(event.target.value as WithdrawalReasonCode | '')}>
                  <option value="">{WORDS.choose}</option>
                  {WITHDRAWAL_REASONS.map(option => <option key={option.code} value={option.code}>{option.words}</option>)}
                </EhrSelect>
              </EhrField>
              <EhrField label={WORDS.reason} error={reasonError || undefined}>
                <EhrTextarea ref={reasonRef} value={reason} rows={2} onChange={event => setReason(event.target.value)} />
              </EhrField>
              <p>
                <EhrButton ref={withdrawRef} variant="danger" size="sm" busy={waits} aria-describedby={describedBy} onClick={askWithdraw}>{WORDS.withdraw}</EhrButton>
                {' '}
                <EhrButton variant="quiet" size="sm" aria-disabled={waits || undefined} onClick={closeForm}>Cancel</EhrButton>
              </p>
            </div>
          ) : (
            <p>
              <EhrButton ref={withdrawRef} variant="quiet" size="sm" aria-describedby={[describedBy, !unknown && markedId].filter(Boolean).join(' ') || undefined}
                onClick={() => { setWithdrawing(true); setError(''); setFocus('reasonCode') }}>{WORDS.withdraw}</EhrButton>
            </p>
          )}
        </>
      ) : (
        <>
          {item.discussion?.state === 'withdrawn' && !unknown ? <p className="hid-ehr-clinical-orders-muted">{WORDS.withdrawnOn(at, item.discussion)}</p> : null}
          {item.fromMergedRecord ? <p id={otherRecordId} className="hid-ehr-clinical-orders-muted">{WORDS.otherRecord}</p> : null}
          {correcting ? <p>{WORDS.correctingNotMarked}</p> : (
            <>
              {item.gate.earlierVersion ? <p id={earlierId}>{WORDS.earlierHeld}</p> : null}
              <p>
                <EhrButton ref={markRef} variant="secondary" size="sm" busy={waits}
                  aria-describedby={[describedBy, item.fromMergedRecord && otherRecordId, item.gate.earlierVersion && earlierId].filter(Boolean).join(' ') || undefined}
                  onClick={() => { if (!waits) setAsking('mark') }}>{WORDS.mark}</EhrButton>
              </p>
            </>
          )}
        </>
      )}
      {checking && unknown ? <Announced><p>{CHANGES[unknown].checking}</p></Announced> : null}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      <ConfirmAction open={asking === 'mark' && !correcting} label={WORDS.mark}
        description={<div className="hid-ehr-clinical-orders-discussed-question">
          <p><strong>{test}</strong> for {patientFacts(chart.patient).name}</p><p>{markQuestion(item, now)}</p>
        </div>}
        onConfirm={mark} onCancel={() => setAsking(null)} />
      <ConfirmAction open={asking === 'withdraw'} label={WORDS.withdraw} description={withdrawQuestion(item, now)} onConfirm={withdraw} onCancel={() => setAsking(null)} />
    </div>
  )
}

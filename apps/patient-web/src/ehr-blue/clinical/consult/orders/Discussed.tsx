import { EhrButton, EhrField, EhrSelect, EhrTextarea } from '@hid/ui/ehr'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { LabResult } from '../../../../staff/api'
import { correctionOf } from '../../../../staff/labRevisions'
import { savedOverWithdrawn } from '../../../../staff/labWithdrawal'
import type { Chart } from '../../parts/chart'
import { ConfirmAction } from '../../parts/Detail'
import { formatDate } from '../../parts/format'
import { ErrorBox } from '../../parts/Notices'
import {
  afterMark, chatWords, DISCUSSED_WORDS as WORDS, discussedProblem, isHeld, markQuestion, mayMarkDiscussed, reasonLength,
  WITHDRAW_REASON_MAX, WITHDRAW_REASON_MIN, withdrawQuestion, WITHDRAWAL_REASONS, type DiscussionAnswer, type DiscussionItem, type DiscussionList, type WithdrawalReasonCode,
} from './discussed'
import { discussedApi } from './discussedApi'

type Focus = 'mark' | 'withdraw' | 'reasonCode' | 'reason' | null

/** The held results as read: `list` null while unread or not offered here, `failed` when a served list can't be read. */
interface Discussions { readonly list: DiscussionList | null; readonly failed: boolean }
const NOTHING: Discussions = { list: null, failed: false }

/**
 * The patient's held results and their marks (hid-system #466), read for a member who may mark only, and again with
 * every read of the results (`revision`). Nothing while unread, and for good where the routes are not served (404) or the
 * member may not read them (403); a read that fails any other way says so.
 */
export function useDiscussions(chart: Chart | undefined, revision: number): Discussions {
  const may = mayMarkDiscussed(chart)
  const facilityId = chart?.facilityId
  const patientId = chart?.patientId
  const [read, setRead] = useState<(Discussions & { key: string }) | null>(null)
  const key = `${facilityId ?? ''}-${patientId ?? ''}-${revision}`
  useEffect(() => {
    if (!may || !facilityId || !patientId) return
    let active = true
    discussedApi.list(facilityId, patientId).then(
      list => { if (active) setRead({ key, list, failed: false }) },
      () => { if (active) setRead({ key, list: null, failed: true }) },
    )
    return () => { active = false }
  }, [may, facilityId, patientId, key])
  return may && read?.key === key ? read : NOTHING
}

/**
 * "Discussed with the patient" on one released result the patient chat holds back (owner Q24): a sensitive or
 * critical result, or a corrected one whose earlier version was held back, that the patient does not see. Offered only
 * to a member who may mark (mayMarkDiscussed), and only while the version shown is the one the server holds. A discussed
 * result says when, with Withdraw, which needs a reason
 * code and a reason. Each change is confirmed and re-checks access first; a busy button keeps focus. Once a mark is
 * withdrawn the results are read again: a colleague may have marked a newer version, which the patient then still sees.
 *
 * While the laboratory is correcting the result it can't be marked, since the value shown is not the one to discuss; a mark
 * already made stays, with what to tell the patient. Nothing of this is shown on a result that was withdrawn, whose own words
 * say what to tell the patient, nor on a version saved over a withdrawn one, which may only be withdrawn too.
 */
export function DiscussedWithPatient({ chart, result, item: given, cancelled = false, onReadAgain, onWithdrawn, describedBy }: {
  chart: Chart
  result: LabResult
  item: DiscussionItem | null
  /** The request was cancelled: the patient's chat doesn't use its results. */
  cancelled?: boolean
  onReadAgain: () => void
  /** The mark on this version was withdrawn: the results are to be read again. */
  onWithdrawn: (version: number) => void
  /** The id of this result's "Result N" heading, so each button says which result it acts on. */
  describedBy?: string
}) {
  // The list's item as read; its parent mounts this again (a new key) for every read of the results.
  const [item, setItem] = useState<DiscussionItem | null>(given)
  const [asking, setAsking] = useState<'mark' | 'withdraw' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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

  useLayoutEffect(() => {
    if (!focus) return
    ;({ mark: markRef, withdraw: withdrawRef, reasonCode: reasonCodeRef, reason: reasonRef })[focus].current?.focus()
    setFocus(null)
  }, [focus])

  const correcting = correctionOf(result).pending
  // A question to mark it goes with its button, and doesn't come back by itself.
  useEffect(() => { if (correcting) setAsking(open => open === 'mark' ? null : open) }, [correcting])

  if (!item || result.status !== 'released' || savedOverWithdrawn(result) || !mayMarkDiscussed(chart)) return null
  // The mark is for the version the clinician sees: a page older or newer than the server's version offers nothing.
  if (result.currentReleasedVersion === null || item.resultVersion !== result.currentReleasedVersion) return null
  const discussed = item.discussion?.state === 'discussed'
  if (!discussed && !isHeld(item)) return null
  const current = item
  const version = item.resultVersion
  const now = { correcting, cancelled }

  /** One change: re-checked access first, then the call; a new mark is shown, else the results are read again. */
  async function change(send: () => Promise<DiscussionAnswer | null>, failed: string) {
    setBusy(true)
    setError('')
    try {
      await chart.verify()
      const answer = await send()
      if (!answer || answer.resultId !== current.resultId || answer.resultVersion !== version) { onReadAgain(); return }
      if (answer.state === 'withdrawn') { onWithdrawn(version); return }
      setItem(afterMark(current, answer))
      setFocus('withdraw')
    } catch (caught) {
      setError(discussedProblem(caught, failed))
    } finally {
      setBusy(false)
    }
  }

  const mark = () => {
    setAsking(null)
    const key = crypto.randomUUID()
    void change(() => discussedApi.mark(chart.facilityId, chart.patientId, current.resultId, version, key), WORDS.markFailed)
  }
  const withdraw = () => {
    setAsking(null)
    if (!reasonCode) return
    const code = reasonCode
    const given = reason.trim()
    const key = crypto.randomUUID()
    void change(() => discussedApi.withdraw(chart.facilityId, chart.patientId, current.resultId, version, code, given, key),
      WORDS.withdrawFailed)
  }
  const askWithdraw = () => {
    if (busy) return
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
    if (busy) return
    setWithdrawing(false)
    setCodeError('')
    setReasonError('')
    setError('')
    setFocus('withdraw')
  }

  const at = formatDate(item.discussion?.at)
  return (
    <div className="hid-ehr-clinical-orders-discussed">
      {discussed ? (
        <>
          <p>{WORDS.discussedOn(at)}</p>
          {chatWords(item, now) ? <p className="hid-ehr-clinical-orders-muted">{chatWords(item, now)}</p> : null}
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
                <EhrButton ref={withdrawRef} variant="danger" size="sm" busy={busy} aria-describedby={describedBy} onClick={askWithdraw}>{WORDS.withdrawConfirm}</EhrButton>
                {' '}
                <EhrButton variant="quiet" size="sm" aria-disabled={busy || undefined} onClick={closeForm}>Cancel</EhrButton>
              </p>
            </div>
          ) : (
            <p>
              <EhrButton ref={withdrawRef} variant="quiet" size="sm" aria-describedby={describedBy}
                onClick={() => { setWithdrawing(true); setError(''); setFocus('reasonCode') }}>{WORDS.withdraw}</EhrButton>
            </p>
          )}
        </>
      ) : (
        <>
          {item.discussion?.state === 'withdrawn' ? <p className="hid-ehr-clinical-orders-muted">{WORDS.withdrawnOn(at, item.discussion)}</p> : null}
          {item.fromMergedRecord ? <p id={otherRecordId} className="hid-ehr-clinical-orders-muted">{WORDS.otherRecord}</p> : null}
          {correcting ? <p>{WORDS.correctingNotMarked}</p> : (
            <>
              {item.gate.earlierVersion ? <p id={earlierId}>{WORDS.earlierHeld}</p> : null}
              <p>
                <EhrButton ref={markRef} variant="secondary" size="sm" busy={busy}
                  aria-describedby={[describedBy, item.fromMergedRecord && otherRecordId, item.gate.earlierVersion && earlierId].filter(Boolean).join(' ') || undefined}
                  onClick={() => { if (!busy) setAsking('mark') }}>{WORDS.mark}</EhrButton>
              </p>
            </>
          )}
        </>
      )}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      <ConfirmAction open={asking === 'mark' && !correcting} label={WORDS.mark} description={markQuestion(item, now)}
        onConfirm={mark} onCancel={() => setAsking(null)} />
      <ConfirmAction open={asking === 'withdraw'} label={WORDS.withdrawConfirm} description={withdrawQuestion(item, now)} onConfirm={withdraw} onCancel={() => setAsking(null)} />
    </div>
  )
}

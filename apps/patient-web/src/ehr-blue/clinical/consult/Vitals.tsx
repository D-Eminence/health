import { isHidApiError } from '@hid/http'
import { EhrButton, EhrCard } from '@hid/ui/ehr'
import { Fragment, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Flag } from '../../../kasuwa/parts'
import { Badge } from '../../../kasuwa/ui'
import { staffApi, type ClinicalRecord } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import type { SubmitOutcome } from '../parts/RecordForm'
import type { Chart } from '../parts/chart'
import { formatWhen } from '../parts/format'
import { ErrorBox, Loading } from '../parts/Notices'
import { useWorkspaceHref } from '../parts/Workspace'
import { marksNote, type VitalsAge } from '../triage/ranges'
import { RELOAD_FAILED, recordKey, refusedFieldErrors, useFocusAfterChange } from '../triage/records'
import {
  CHANGED_SINCE, CLOSE_CORRECTION, CORRECTION_FAILED, CORRECTION_HINT, CORRECTION_SAVED, CORRECTION_UNREAD,
  CORRECT_LABEL, EIE_ALREADY, EIE_CHANGED, EIE_CLOSE, EIE_DONE, EIE_LABEL, LOADING_CORRECTION, RELOAD_FIRST,
  RETRACTED_SINCE, RETRACTED_TEXT, SAVE_CORRECTION, VITAL_FIELDS, WITHDRAWN_CODES, correctionNumber, currentValues,
  isRetracted, readingAge, reloadSentence, useCorrections, vitalParts, type Corrections, type VitalValues,
} from '../triage/vitals'
import { EnteredInErrorForm, canWithdraw, type Withdrawal } from '../triage/EnteredInError'
import { ActionList } from '../parts/Detail'
import { VitalsForm, type VitalsInput } from '../triage/VitalsForm'
import { rowVersion } from './encounters'
import { ListPaging } from './Notes'
import { fromHere } from '../parts/cameFrom'
import type { RecordList } from './records'

/** Classic's Vitals tab: its heading and its empty list (staff/routes/Clinical.tsx:27, :1853), word for word. */
export const VITALS_TITLE = 'Vitals'
export const NO_VITALS = 'No vitals for this encounter.'
/** The words the Patients page and the sidebar already use for the vitals form. */
export const RECORD_VITALS = 'Record vitals'
/** Classic's title for each row of its Vitals tab (staff/routes/Clinical.tsx recordTitle, :417), word for word. */
export const VITALS_RECORDED = 'Vitals recorded'

/**
 * The encounter's vitals (today's Vitals tab, Clinical.tsx:1849-1858), newest first, on today's record pages, 50 to a
 * page: each titled as classic titles it ("Vitals recorded"), with classic's one-line summary of its values
 * ("BP 120/80 mmHg · 36.6 °C · 80 bpm", Clinical.tsx:403-413, here with flags and BMI: SummaryLine) and the time it
 * was recorded. Only a vital entered in error has a badge, as in classic (Clinical.tsx:779); the others have none. A
 * corrected vital shows its current correction (read as today's VitalPanel reads it, Clinical.tsx:770-780), its reason
 * and time, and what was first recorded; one whose correction can't be read says so and shows what was first recorded.
 * Each opens its own page in Triage & Vitals. Each row also has classic's inline "Correct these vitals" / "Close
 * correction" (VitalPanel, Clinical.tsx:760-796), for a role that may write vitals under a grant that allows changes,
 * on a vital whose current values are known and that was not entered in error, and, on Novu, EHR-C8b's "Mark as
 * entered in error" for the whole reading. Nothing is read here but a vital's corrections: the list is the encounter
 * page's own (with the readings entered in error, each with classic's "Entered in error" badge and RETRACTED_TEXT,
 * never struck through), read again after either change. Each reading is marked by the patient's age when it was taken;
 * where the marks aren't an adult's as usual, one sentence above the readings says so for the whole card, and a correction
 * says it again beside its boxes (VitalsForm).
 */
export function VitalsCard({ chart, encounterId, list, canRecord }: {
  chart: Chart
  encounterId: string
  list: RecordList<ClinicalRecord>
  /** The role may add vitals (with write access to the patient): the card links to the vitals form, with this visit chosen. */
  canRecord: boolean
}) {
  const href = useWorkspaceHref()
  const corrections = useCorrections(chart, list.items?.map(vital => ({ encounterId, vital })) ?? null)
  const vitals = list.items ?? []
  const note = marksNote(vitals.map(vital => readingAge(chart.facts, vital)))
  const canCorrect = chart.canWrite && chart.can('ehr.vital.write')
  const [said, setSaid] = useState<{ readonly text: string; readonly error: boolean } | null>(null)
  const titleId = useId()
  const focusTitle = useFocusAfterChange(titleId)

  return (
    <EhrCard
      title={<span id={titleId} className="hid-ehr-clinical-consult-focus" tabIndex={-1}>{VITALS_TITLE}</span>}
      // Today's Add vitals saves to the encounter shown (Clinical.tsx:1898): the form opens with this visit chosen. Only
      // its record id goes, in router state, as Home's order link and the OCR hand-off do; never in the address.
      actions={canRecord ? <Link className="hid-ehr-clinical-link" to={href.to('triage', 'new')} state={fromHere(href(encounterId), 'Back to consultation', { visitId: encounterId })}>{RECORD_VITALS}</Link> : undefined}
    >
      {list.error ? <ErrorBox>{list.error}</ErrorBox> : null}
      {said?.error ? <ErrorBox>{said.text}</ErrorBox> : null}
      <div className="hid-ehr-clinical-status" role="status">{said && !said.error ? said.text : ''}</div>
      <ListPaging list={list} />
      {note ? <p className="hid-ehr-clinical-note">{note}</p> : null}
      {list.items === null ? (list.loading ? <Loading label="Loading records…" /> : null) : vitals.length === 0 ? <p>{NO_VITALS}</p> : (
        <ul className="hid-ehr-clinical-history-list">
          {vitals.map(vital => {
            const read = corrections(vital)
            const age = readingAge(chart.facts, vital)
            const latest = read.state === 'shown' ? read.latest : null
            const retracted = isRetracted(vital)
            const recorded = formatWhen(vital.createdAt)
            return (
              <li key={vital.id} className="hid-ehr-clinical-consult-record">
                <div className="hid-ehr-clinical-history-row">
                  <span>
                    <strong><Link className="hid-ehr-clinical-link" to={href.to('triage', recordKey(encounterId, vital.id))}>{VITALS_RECORDED}</Link></strong>
                    {retracted ? <span className="hid-ehr-clinical-cell-sub">{RETRACTED_TEXT}</span> : null}
                    {correctionNumber(vital) === 0 ? <SummaryLine values={vital} age={age} /> : null}
                    {read.state === 'loading' ? <span className="hid-ehr-clinical-cell-sub" role="status">{LOADING_CORRECTION}</span> : null}
                    {latest ? (
                      <>
                        <SummaryLine lead={`Corrected (correction ${latest.correctionNo}): `} values={latest.replacementValues} age={age} />
                        <span className="hid-ehr-clinical-cell-sub">Reason: {latest.reason}</span>
                        {formatWhen(latest.createdAt) ? <span className="hid-ehr-clinical-cell-sub">Corrected at: {formatWhen(latest.createdAt)}</span> : null}
                      </>
                    ) : null}
                    {read.state === 'failed' ? <span className="hid-ehr-clinical-cell-sub" role="alert">{`${CORRECTION_UNREAD} ${read.message}`}</span> : null}
                    {correctionNumber(vital) > 0 ? <SummaryLine lead="Originally recorded: " values={vital} age={age} /> : null}
                    {recorded ? <span className="hid-ehr-clinical-cell-sub">Recorded: {recorded}</span> : null}
                  </span>
                  {/* Today's warning badge for vitals entered in error, the only badge classic's row has (Clinical.tsx:779). */}
                  {retracted ? <Badge size="sm" tone="warn">Entered in error</Badge> : null}
                </div>
                {(canCorrect && !retracted) || canWithdraw(chart, vital) ? (
                  <VitalActions
                    key={`${vital.id}-${String(vital.rowVersion)}`}
                    chart={chart} encounterId={encounterId} vital={vital} age={age} corrections={read} list={list} canCorrect={canCorrect && !retracted}
                    onSaid={(text, error) => setSaid(text ? { text, error } : null)}
                    onClosed={focusTitle}
                  />
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </EhrCard>
  )
}


/**
 * A reading's one-line summary ("BP 150/95 mmHg High · 36.6 °C · SpO₂ 97% · 70 kg · 165 cm · BMI 25.7 kg/m²"): values
 * without padded decimals, each flagged as the vitals entry flags it (High, Low, Critical), and the BMI from its weight
 * and height (vitalParts, QA 1 Dec 2026). Both go by `age`, the patient's when the reading was taken.
 */
function SummaryLine({ lead, values, age }: { lead?: string; values: VitalValues; age: VitalsAge }) {
  return (
    <span className="hid-ehr-clinical-cell-sub">
      {lead}
      {vitalParts(values, age).map((part, index) => (
        <Fragment key={part.key}>
          {index > 0 ? ' · ' : ''}{part.text}{part.flag ? <>{' '}<Flag level={part.flag} /></> : null}
        </Fragment>
      ))}
    </span>
  )
}

/**
 * The actions under one vital, one form open at a time. Classic's inline correction (VitalPanel and correctVital,
 * staff/routes/Clinical.tsx:760-796, :1738-1760): "Correct these vitals" opens the triage vitals form with the current
 * values, "Close correction" closes it. A save re-checks access, appends the correction with one key per attempt, and
 * reads the visit's vitals again; one refused because the vital changed (412) or was entered in error (409
 * VITAL_NOT_AMENDABLE, Novu's VITAL_ENTERED_IN_ERROR) reads them again and says so in classic's words, as the vital now
 * reads (a 412 for one now entered in error says RETRACTED_SINCE). The correction is offered only once the current
 * values are known: nothing is corrected from values not seen. Beside it, on Novu, "Mark as entered in error"
 * (EHR-C8b, EnteredInErrorForm), after which the visit's vitals are read again too.
 */
function VitalActions({ chart, encounterId, vital, age, corrections, list, canCorrect, onSaid, onClosed }: {
  chart: Chart
  encounterId: string
  vital: ClinicalRecord
  age: VitalsAge
  corrections: Corrections
  list: RecordList<ClinicalRecord>
  canCorrect: boolean
  onSaid: (text: string, error: boolean) => void
  /** Its form went after a change: the focus goes to the card's title, beside what is said. */
  onClosed: () => void
}) {
  const [opened, setOpened] = useState<'correct' | 'withdraw' | null>(null)
  const open = opened === 'correct'
  const attempt = useRef<{ signature: string; key: string } | null>(null)
  const current = canCorrect ? currentValues(vital, corrections) : null
  const withdrawable = canWithdraw(chart, vital)
  if (!current && !withdrawable) return null
  // While the visit's vitals are read again a closed action does not open (classic's disabled={recordsLoading}).
  const locked = (action: 'correct' | 'withdraw') => list.loading && opened !== action
  const toggle = (action: 'correct' | 'withdraw') => { if (!locked(action)) setOpened(value => value === action ? null : action) }

  const withdrawn = async (outcome: Withdrawal) => {
    setOpened(null)
    onClosed()
    onSaid(outcome === 'changed' ? '' : outcome === 'done' ? EIE_DONE : EIE_ALREADY, false)
    const failed = await list.reload()
    if (outcome === 'changed') onSaid(`${EIE_CHANGED}${reloadSentence(failed === null ? { items: [] } : { failed }, 'vitals', true)}`, true)
    else if (failed !== null) onSaid(`${RELOAD_FAILED} ${failed}`.trim(), true)
  }

  const amend = async ({ values, reason }: VitalsInput): Promise<SubmitOutcome> => {
    const expectedRowVersion = rowVersion(vital.rowVersion)
    if (expectedRowVersion === null) return { formError: RELOAD_FIRST }
    const signature = JSON.stringify([values, reason])
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    onSaid('', false)
    try {
      await chart.verify()
      await staffApi.correctVital(chart.facilityId, chart.patientId, encounterId, vital.id, { expectedRowVersion, changeReason: reason, replacementValues: values }, attempt.current.key)
    } catch (caught) {
      if (isHidApiError(caught) && (caught.status === 412 || WITHDRAWN_CODES.has(caught.code))) {
        attempt.current = null
        const failed = await list.reload()
        const items = failed === null ? list.latest() ?? [] : []
        const reloaded = failed === null ? { items } : { failed }
        // What is said follows the vital as read again, as classic's (Clinical.tsx:1754-1756): a 412 for a vital now
        // entered in error says so, not that it changed.
        const nowRetracted = WITHDRAWN_CODES.has(caught.code) || items.some(item => item.id === vital.id && isRetracted(item))
        onSaid(`${nowRetracted ? RETRACTED_SINCE : CHANGED_SINCE}${reloadSentence(reloaded, 'vitals', true)}`, true)
        setOpened(null)
        onClosed()
        return
      }
      return {
        formError: refusalText(caught, CORRECTION_FAILED),
        fieldErrors: refusedFieldErrors(caught, name => {
          const measurement = name.replace(/^replacementValues\./, '')
          return VITAL_FIELDS.some(field => field.name === measurement) ? measurement : name === 'changeReason' ? 'reason' : undefined
        }),
      }
    }
    attempt.current = null
    setOpened(null)
    onClosed()
    onSaid(CORRECTION_SAVED, false)
    const failed = await list.reload()
    if (failed !== null) onSaid(`${RELOAD_FAILED} ${failed}`.trim(), true)
  }

  return (
    <div className="hid-ehr-clinical-consult-edit">
      <ActionList>
        {current ? (
          <EhrButton variant="secondary" size="sm" aria-expanded={open} aria-disabled={locked('correct') || undefined}
            onClick={() => toggle('correct')}>{open ? CLOSE_CORRECTION : CORRECT_LABEL}</EhrButton>
        ) : null}
        {withdrawable ? (
          <EhrButton variant="secondary" size="sm" aria-expanded={opened === 'withdraw'} aria-disabled={locked('withdraw') || undefined}
            onClick={() => toggle('withdraw')}>{opened === 'withdraw' ? EIE_CLOSE : EIE_LABEL}</EhrButton>
        ) : null}
      </ActionList>
      {open && current ? (
        <VitalsForm
          mode="correct"
          current={current}
          hint={CORRECTION_HINT}
          age={age}
          groupLabel="Corrected vital measurements"
          submitLabel={SAVE_CORRECTION}
          onSubmit={amend}
        />
      ) : null}
      {opened === 'withdraw' && withdrawable ? <EnteredInErrorForm chart={chart} encounterId={encounterId} vital={vital} onWithdrawn={withdrawn} /> : null}
    </div>
  )
}

import { EhrButton, EhrCard } from '@hid/ui/ehr'
import { useId, useRef, useState } from 'react'
import { Badge } from '../../../kasuwa/ui'
import { staffApi, type ClinicalRecord, type DiagnosisUpdate } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import { useFocusAfterChange } from '../triage/records'
import type { Chart } from '../parts/chart'
import { SubHeading } from '../parts/Detail'
import { formatWhen, statusWords } from '../parts/format'
import { codeText, MoreDetails } from '../parts/MoreDetails'
import { ErrorBox, Loading } from '../parts/Notices'
import { RecordForm, type FieldDef, type FieldErrors, type FormValues, type SubmitOutcome } from '../parts/RecordForm'
import {
  DIAGNOSIS_CLINICAL_STATUSES, DIAGNOSIS_UPDATED, DIAGNOSIS_VERIFICATION_STATUSES, NO_WRITE, REASON_SHORT, RECORD_SAVED,
  field, refusedFieldErrors, rowVersion, text, type StatusOption,
} from './encounters'
import { ListPaging } from './Notes'
import type { RecordList } from './records'
import { codeOf, DIAGNOSES, namesOf } from '../parts/vocabulary'

// Today's "Add diagnoses" fields, in its words (Clinical.tsx:562-568): "Display", and the two status selects with no
// blank choice. The diagnosis comes first, with suggestions as it is typed: picking one fills its ICD-10 code and code
// system (owner, 18 Nov 2026).
const ADD_FIELDS: readonly FieldDef[] = [
  { key: 'display', label: 'Display', required: true, maxLength: 500, suggestions: namesOf(DIAGNOSES),
    hint: 'Start typing, then pick from the list to fill its ICD-10 code.',
    fills: value => { const code = codeOf(DIAGNOSES, value); return code ? { code, codeSystem: 'ICD-10' } : null } },
  { key: 'codeSystem', label: 'Code system', required: true, placeholder: 'ICD-10', maxLength: 255, row: 'code' },
  { key: 'code', label: 'Code', required: true, maxLength: 100, row: 'code' },
  { key: 'clinicalStatus', label: 'Clinical status', choices: DIAGNOSIS_CLINICAL_STATUSES, blank: false },
  { key: 'verificationStatus', label: 'Verification', choices: DIAGNOSIS_VERIFICATION_STATUSES, blank: false },
  { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 4000 },
]
const ADD_INITIAL: FormValues = { clinicalStatus: 'active', verificationStatus: 'unconfirmed' }

// Today's change selects open on the current values and offer no blank choice, so no empty status is ever sent
// (Clinical.tsx DiagnosisUpdateForm).
const VERIFICATION_CHOICES: readonly StatusOption[] = [...DIAGNOSIS_VERIFICATION_STATUSES, { value: 'entered_in_error', label: 'Entered in error' }]
const CHANGE_FIELDS: readonly FieldDef[] = [
  { key: 'clinicalStatus', label: 'Clinical status', choices: DIAGNOSIS_CLINICAL_STATUSES, blank: false },
  { key: 'verificationStatus', label: 'Verification', choices: VERIFICATION_CHOICES, blank: false },
  { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 4000 },
  { key: 'reason', label: 'Reason for change', required: true, maxLength: 500 },
]
const NOTHING_CHANGED = 'Change the clinical status, verification or notes before saving.'

/** A status as its choice says it ("Active", "Provisional"), never the stored value. */
function choiceLabel(choices: readonly StatusOption[], value: string): string {
  return choices.find(choice => choice.value === value)?.label ?? (value ? statusWords(value) : '')
}

/** Its clinical status and verification in words: "Active · Provisional". Its code waits under More details (33.4). */
function detail(record: ClinicalRecord) {
  return [choiceLabel(DIAGNOSIS_CLINICAL_STATUSES, field(record, 'clinicalStatus')), choiceLabel(VERIFICATION_CHOICES, field(record, 'verificationStatus'))]
    .filter(Boolean).join(' · ')
}

/**
 * The encounter's diagnoses (today's Diagnoses tab), on today's record pages: each with its status and its code under
 * More details, "Change this diagnosis" while it is not entered in error, and "Add diagnoses". Every change re-checks access first and is
 * kept in the history; a new diagnosis shows the first page again, a change the page shown (today's reads).
 */
export function DiagnosesCard({ chart, encounterId, list, canWrite, onSaved, onReloadFailed }: {
  chart: Chart
  encounterId: string
  list: RecordList<ClinicalRecord>
  canWrite: boolean
  /** Clears what the page says of an earlier change; what is saved here is said in the card. */
  onSaved: (message: string) => void
  /** The list's read after a change failed (`first`: its first page): the page says the change was saved. */
  onReloadFailed: (failure: string, first: boolean) => void
}) {
  const [changing, setChanging] = useState<string | null>(null)
  const [added, setAdded] = useState(0)
  // What was saved, said in the card: the page's own line is screens above it.
  const [said, setSaid] = useState('')
  const titleId = useId()
  const focusTitle = useFocusAfterChange(titleId)
  const attempt = useRef<{ signature: string; key: string } | null>(null)
  const { facilityId, patientId } = chart

  const begin = () => { setSaid(''); onSaved('') }
  const afterChange = async (message: string, first: boolean) => {
    setSaid(message)
    // The form is gone, or drawn anew.
    focusTitle()
    const failure = await list.reload(first)
    if (failure !== null) onReloadFailed(failure, first)
  }

  const add = async (values: FormValues): Promise<SubmitOutcome> => {
    if (!chart.canWrite) return { formError: NO_WRITE }
    const notes = text(values.notes)
    const body = {
      codeSystem: text(values.codeSystem), code: text(values.code), display: text(values.display),
      clinicalStatus: text(values.clinicalStatus) || 'active', verificationStatus: text(values.verificationStatus) || 'unconfirmed',
      notes: notes || undefined,
    }
    const signature = JSON.stringify(body)
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    begin()
    try {
      await chart.verify()
      await staffApi.createRecord(facilityId, patientId, encounterId, 'diagnoses', body, attempt.current.key)
    } catch (caught) {
      return {
        formError: refusalText(caught, 'Record could not be saved.'),
        fieldErrors: refusedFieldErrors(caught, { codeSystem: 'codeSystem', code: 'code', display: 'display', clinicalStatus: 'clinicalStatus', verificationStatus: 'verificationStatus', notes: 'notes' }),
      }
    }
    attempt.current = null
    setAdded(count => count + 1)
    await afterChange(RECORD_SAVED, true)
  }

  const change = (record: ClinicalRecord) => {
    const changes = (values: FormValues): Omit<DiagnosisUpdate, 'expectedRowVersion' | 'changeReason'> => {
      const clinicalStatus = text(values.clinicalStatus)
      const verificationStatus = text(values.verificationStatus)
      const notes = text(values.notes)
      return {
        ...(clinicalStatus !== field(record, 'clinicalStatus') ? { clinicalStatus } : {}),
        ...(verificationStatus !== field(record, 'verificationStatus') ? { verificationStatus } : {}),
        ...(notes !== field(record, 'notes').trim() ? { notes } : {}),
      }
    }
    const validate = (values: FormValues): FieldErrors => ({
      ...(Object.keys(changes(values)).length === 0 ? { clinicalStatus: NOTHING_CHANGED } : {}),
      ...(text(values.reason).length < 3 ? { reason: REASON_SHORT } : {}),
    })
    const submit = async (values: FormValues): Promise<SubmitOutcome> => {
      const expectedRowVersion = rowVersion(record.rowVersion)
      if (expectedRowVersion === null) return { formError: 'Reload the diagnosis before changing it.' }
      begin()
      try {
        await chart.verify()
        await staffApi.updateDiagnosis(facilityId, patientId, encounterId, record.id, { expectedRowVersion, changeReason: text(values.reason), ...changes(values) })
      } catch (caught) {
        return {
          formError: refusalText(caught, 'The diagnosis could not be changed.'),
          fieldErrors: refusedFieldErrors(caught, { clinicalStatus: 'clinicalStatus', verificationStatus: 'verificationStatus', notes: 'notes', changeReason: 'reason' }),
        }
      }
      setChanging(null)
      await afterChange(DIAGNOSIS_UPDATED, false)
    }
    return { validate, submit }
  }

  return (
    <EhrCard title={<span id={titleId} className="hid-ehr-clinical-consult-focus" tabIndex={-1}>Diagnoses</span>}>
      {list.error ? <ErrorBox>{list.error}</ErrorBox> : null}
      <div className="hid-ehr-clinical-status" role="status">{said}</div>
      <ListPaging list={list} />
      {list.items === null ? (list.loading ? <Loading label="Loading records…" /> : null) : list.items.length === 0 ? (
        <p>No diagnoses for this consultation.</p>
      ) : (
        <ul className="hid-ehr-clinical-history-list">
          {list.items.map(record => {
            const retracted = record.verificationStatus === 'entered_in_error'
            const recorded = formatWhen(field(record, 'createdAt'))
            const open = changing === record.id
            const form = open ? change(record) : null
            return (
              <li key={record.id} className="hid-ehr-clinical-consult-record">
                <div className="hid-ehr-clinical-history-row">
                  <span>
                    {/* The plain name first; a diagnosis recorded with no name shows its code (it is all there is). */}
                    <strong>{field(record, 'display').trim() || codeText(field(record, 'codeSystem'), field(record, 'code')) || 'Diagnosis'}</strong>
                    <span className="hid-ehr-clinical-cell-sub">{detail(record)}</span>
                    {field(record, 'notes') ? <span className="hid-ehr-clinical-cell-sub">{field(record, 'notes')}</span> : null}
                    {recorded ? <span className="hid-ehr-clinical-cell-sub">Recorded: {recorded}</span> : null}
                    {field(record, 'display').trim() && codeText(field(record, 'codeSystem'), field(record, 'code')) ? (
                      <MoreDetails about={field(record, 'display')}>
                        <span>Code: {codeText(field(record, 'codeSystem'), field(record, 'code'))}</span>
                      </MoreDetails>
                    ) : null}
                  </span>
                  {/* Today's warning badge for a diagnosis entered in error, the only badge classic's row has (Clinical.tsx:1851):
                      the detail line already says every other status. */}
                  {retracted ? <Badge size="sm" tone="warn">Entered in error</Badge> : null}
                </div>
                {canWrite && !retracted ? (
                  <EhrButton variant="secondary" size="sm" aria-expanded={open} onClick={() => setChanging(open ? null : record.id)}>
                    {open ? 'Cancel editing' : 'Change this diagnosis'}
                  </EhrButton>
                ) : null}
                {form ? (
                  <RecordForm
                    key={`${record.id}-${String(record.rowVersion)}`}
                    fields={CHANGE_FIELDS}
                    initial={{ clinicalStatus: field(record, 'clinicalStatus'), verificationStatus: field(record, 'verificationStatus'), notes: field(record, 'notes') }}
                    submitLabel="Update diagnosis"
                    submitVariant="secondary"
                    busyLabel="Updating…"
                    // Not while the list is read again: the row version shown may be about to change (today's recordsLoading).
                    disabled={list.loading}
                    validate={form.validate}
                    onSubmit={form.submit}
                  >
                    <p className="hid-ehr-clinical-note">Every change is kept in the record history. A diagnosis marked entered in error accepts no further change here.</p>
                  </RecordForm>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
      {canWrite ? (
        <>
          <SubHeading>Add diagnoses</SubHeading>
          {/* Classic's submit for a diagnosis, and its required check left to the browser (Clinical.tsx RecordForm :579). */}
          <RecordForm key={added} fields={ADD_FIELDS} initial={ADD_INITIAL} submitLabel="Save record" submitVariant="secondary" nativeRequired onSubmit={add} />
        </>
      ) : null}
    </EhrCard>
  )
}

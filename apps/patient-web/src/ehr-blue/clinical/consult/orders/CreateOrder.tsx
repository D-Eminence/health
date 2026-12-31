import { codeOf, FREQUENCIES, LAB_TESTS, MEDICINES, namesOf, ROUTES } from '../../parts/vocabulary'
import { isHidApiError, PlainError } from '@hid/http'
import { EhrCard, EhrField, EhrSelect } from '@hid/ui/ehr'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { orderRoutesApi, staffApi, type SavedRecord } from '../../../../staff/api'
import type { AllergyAcknowledgement } from '../../../../staff/allergies'
import { AllergyLines, useAllergies, type AllergiesState } from '../../patients/AllergiesCard'
import { refusalSentences, refusalText, refusedFields } from '../../../../staff/fieldProblem'
import { sendRefusal, VISIT_IN_ERROR, visitInError } from '../../../../staff/orderRoutes'
import { choiceProblem, NO_DESTINATION, savedNotSent, type DestinationChoice, type RouteContext } from '../../../../staff/routes/OrderRoutes'
import {
  ALLERGY_GO_AHEAD_ERROR, NO_WARNING_NOT_SAFE, acknowledgementRefused, readAllergyRefusal, sameMedicine, useAllergyAcknowledgement,
  warningFromCheck, withAllergyAcknowledgement, type WarnedMedicine,
} from '../../parts/allergyWarning'
import { AllergyWarningPanel } from '../../parts/AllergyWarningPanel'
import { ChartBanner, type Chart } from '../../parts/chart'
import { useConfirm } from '../../parts/confirm'
import { ErrorBox, Loading, RecordHeading } from '../../parts/Notices'
import { RecordForm, type FieldDef, type FieldErrors, type FormValue, type FormValues, type SubmitOutcome } from '../../parts/RecordForm'
import { useWorkspaceHref } from '../../parts/Workspace'
import { markListChanged } from '../records'
import {
  checkDetails, detailsBody, detailsRefusal, fillsDetails, ROUTED_DETAILS_NOT_SENT, takesDispensingDetails, withDetailFields,
} from '../../../prescriptionDetails'
import { KINDS, learnFrom, leaveForOrder, orderRights, ownDepartment, patientWord, routeOf, sentFrom, type OrderKind, type OrderWarning, type Sent } from './orders'
import { onceReceived } from './progress'
import { ACK_REFUSED_ERROR, ALLERGY_CHECK_FAILED_ERROR, checkAllergies, MEDICINE_CHANGED_ERROR, warnAfterRefusal } from './prescribingAllergies'
import { DestinationFields, type RouteErrors } from './Routing'
import { foundOnSave, MedicineNotes, SameMedicineQuestion, useSameMedicine, type UnclearSave } from './SameMedicine'
import {
  DOSE_MAX, DOSE_NUMBER_TEXT, DOSE_PAIR, DOSE_TOO_LARGE, handoffNames, LAB_ACTIVE_NOTE, labDraftWarning, labHandoffOutcome, labHasIt, NO_CHANGES, PRESCRIPTION_HINT, PRESCRIPTION_ROUTING_HINT,
  reloadSentence, rowVersion, SAVED, sendItFrom, type LabOutcome, type Reload,
} from './words'

/**
 * The common dose units, picked from a list beside the dose (a unit is never typed by accident or left off); "Other"
 * opens a field for one not listed.
 */
export const DOSE_UNITS = ['mg', 'g', 'mcg', 'mL', 'units', 'tablet(s)', 'capsule(s)', 'drop(s)', 'puff(s)'] as const
const OTHER_UNIT = 'other'

/** ".5" is written "0.5" as it is typed: a decimal point is never the first thing on a dose. */
export function leadingZero(value: string): string {
  return value.replace(/^\s*\./, '0.')
}

/** A dose: a positive number with at most four decimal places, written with its leading zero. */
const DOSE_NUMBER = /^\d+(\.\d{1,4})?$/

/**
 * The prescription's fields and limits, one column; the dose and its unit side by side. As in classic, the dose and its
 * unit are optional but go together (a cream, or "as directed", has neither): `validate` asks for both or neither.
 */
// Today's labels and placeholders, word for word (Clinical.tsx:567); the unit is picked from a list.
const PRESCRIPTION_FIELDS: readonly FieldDef[] = [
  { key: 'medicationDisplay', label: 'Medication', required: true, maxLength: 500, suggestions: MEDICINES, hint: 'Start typing the generic name and pick from the list.' },
  { key: 'doseQuantity', label: 'Dose quantity', inputMode: 'decimal', placeholder: '0.5', maxLength: 12, row: 'dose', normalise: leadingZero },
  { key: 'doseUnitChoice', label: 'Dose unit', row: 'dose',
    choices: [...DOSE_UNITS.map(unit => ({ value: unit, label: unit })), { value: OTHER_UNIT, label: 'Other…' }] },
  { key: 'doseUnit', label: 'Other unit', maxLength: 80, when: values => values.doseUnitChoice === OTHER_UNIT },
  { key: 'routeCode', label: 'Route code', placeholder: 'oral', maxLength: 100, suggestions: ROUTES },
  { key: 'frequency', label: 'Frequency', required: true, placeholder: 'Twice daily', maxLength: 240, suggestions: FREQUENCIES },
  { key: 'instructions', label: 'Instructions', type: 'textarea', required: true, maxLength: 4000 },
]

/** The unit a prescription is saved with: the one picked, or the one typed for "Other". */
function doseUnitOf(values: FormValues): string {
  const choice = value(values, 'doseUnitChoice')
  return choice === OTHER_UNIT ? value(values, 'doseUnit') : choice
}

/** The lab request's fields and limits, with today's labels (Clinical.tsx:570); Priority and Request handling follow as controlled choices. */
const LAB_FIELDS: readonly FieldDef[] = [
  { key: 'testDisplay', label: 'Test display', required: true, maxLength: 500, suggestions: namesOf(LAB_TESTS),
    hint: 'Start typing and pick from the list. The commonest tests fill their LOINC code.',
    fills: value => { const code = codeOf(LAB_TESTS, value); return code ? { testCode: code, testCodeSystem: 'LOINC' } : null } },
  { key: 'testCodeSystem', label: 'Test code system', required: true, placeholder: 'LOINC', maxLength: 255, row: 'code' },
  { key: 'testCode', label: 'Test code', required: true, maxLength: 100, row: 'code' },
  { key: 'specimenTypeCode', label: 'Specimen type code', maxLength: 100 },
  { key: 'clinicalInformation', label: 'Clinical information', type: 'textarea', maxLength: 4000 },
]

const PRIORITIES = [
  { value: 'routine', label: 'Routine' }, { value: 'urgent', label: 'Urgent' },
  { value: 'asap', label: 'As soon as possible' }, { value: 'stat', label: 'Stat' },
] as const

function value(values: FormValues, key: string): string {
  const entry = values[key]
  return typeof entry === 'string' ? entry.trim() : ''
}

/** A refusal as the form shows it: the sentence, and each field the EHR refused marked where it was entered. */
function refused(caught: unknown, fields: readonly FieldDef[]): SubmitOutcome {
  const fieldErrors: Record<string, string> = {}
  for (const item of refusedFields(caught)) {
    // A refused unit is shown at the unit picked from the list (or typed, for "Other").
    const key = item.field === 'doseUnit' && fields.some(field => field.key === 'doseUnitChoice') ? 'doseUnitChoice' : item.field
    if (fields.some(field => field.key === key)) fieldErrors[key] = refusalSentences(item).join(' ')
  }
  return { formError: refusalText(caught, 'Record could not be saved.'), fieldErrors }
}

/**
 * The design's create page ("New pharmacy", "New laboratory") for a prescription or a lab request on this encounter,
 * with today's fields, limits, checks, calls and refusals. The patient (in the banner, confirmed before saving) and
 * encounter carry in; a new prescription also shows the patient's recorded allergies. Saving opens the saved order.
 */
export function CreateOrder({ kind, chart, encounterId }: { kind: OrderKind; chart: Chart; encounterId: string }) {
  const href = useWorkspaceHref()
  const info = KINDS[kind]
  const back = href(encounterId)
  // Today's form heading, "Add {tab}" (Clinical.tsx:561).
  const heading = <RecordHeading title={kind === 'pharmacy' ? 'Add prescriptions' : 'Add lab requests'} backHref={back} backLabel="Back to consultation" />

  // As in classic, an order is added only where it can be read back: the saved order opens next.
  if (!chart.can(info.write) || !chart.can(info.read)) {
    return <>{heading}<ErrorBox>Your role can’t add this order.</ErrorBox></>
  }
  if (!chart.canWrite) {
    // Read only: the chart's gate already says so, once, under the patient banner. Nothing to fill in here.
    return <>{heading}{chart.writeNotice ? null : <Loading label="Checking your access…" />}</>
  }
  return (
    <>
      {heading}
      {kind === 'pharmacy' ? <PrescriptionForm chart={chart} encounterId={encounterId} /> : <LabRequestForm chart={chart} encounterId={encounterId} />}
    </>
  )
}

/** The consultation the order belongs to (the patient is in the banner above, and confirmed before saving). */
function OrderContext() {
  return <p className="hid-ehr-clinical-note">For this consultation</p>
}

/** "Send this lab request for Adaeze Okafor?": the patient, compact, and what saving does, before anything is sent. */
function usePatientCheck(chart: Chart, live?: ReactNode) {
  const { ask, sheet } = useConfirm(live)
  const confirm = (effect: string, confirmLabel: string) => ask({ subject: <ChartBanner chart={chart} compact />, effect, confirmLabel })
  return { confirm, sheet }
}

/**
 * The patient's allergies above a new prescription (the patient is named in the banner above; a saved prescription's
 * page shows the reasons given to go ahead over a warning instead, AllergyOverrides), in the same lines as triage and a
 * new consultation (AllergyLines, Ola's W4):
 * the allergies clinicians recorded, in the EHR's order (the most serious first), and what the patient reported in their
 * Health ID portal, each labelled (hid-system 0117); on a backend before 0117, what the patient reported only. While it
 * loads, or where the read failed, was refused or is not served, it says so, never "none". Where the EHR checks the
 * medicine (0117), it says too that no warning does not mean the medicine is safe (Ola, wording #10), warning or not.
 * `allergies` is useAllergies(chart).state, read again by the form whenever it shows an allergy warning.
 */
function RecordedAllergies({ allergies }: { allergies: AllergiesState }) {
  return (
    <>
      <AllergyLines allergies={allergies} lineClassName="hid-ehr-clinical-note" />
      {allergies.status === 'shown' && allergies.recordedOffered ? <p className="hid-ehr-clinical-note">{NO_WARNING_NOT_SAFE}</p> : null}
    </>
  )
}

/** The medicine a prescription form holds, as the check and the save are sent it (the form has no code field). */
function medicineOf(values: FormValues): WarnedMedicine {
  return { display: value(values, 'medicationDisplay') }
}

/**
 * A create that failed with no clear answer (no answer, a timeout or a server failure) may have been saved even so; a
 * refusal (any other 4xx) saved nothing.
 */
function mayHaveSaved(caught: unknown): boolean {
  if (!isHidApiError(caught)) return true
  return caught.status === 0 || caught.status === 408 || caught.status >= 500
}

/** One Idempotency-Key per attempt: the same values sent again are the same create. */
function useAttempt() {
  const attempt = useRef<{ signature: string; key: string } | null>(null)
  return {
    key(signature: string) {
      if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
      return attempt.current.key
    },
    clear() { attempt.current = null },
  }
}

function PrescriptionForm({ chart, encounterId }: { chart: Chart; encounterId: string }) {
  const href = useWorkspaceHref()
  const navigate = useNavigate()
  const attempt = useAttempt()
  const [form, setForm] = useState(0)
  const [success, setSuccess] = useState('')
  const [crossFacilityOrders, setCrossFacilityOrders] = useState(false)
  const rights = orderRights(chart, crossFacilityOrders)
  // The dispensing details (hid-system 0125): asked for and sent only once the prescriptions list says the EHR takes them.
  const [details, setDetails] = useState(false)
  const fields = withDetailFields(PRESCRIPTION_FIELDS, details)
  useCrossFacility(chart, encounterId, 'pharmacy', setCrossFacilityOrders, setDetails)
  // The allergy warning (hid-system 0117): shown for one medicine, with its token; the prescriber ticks and gives a
  // reason to go ahead. Any edit of the medicine drops it at once (the warning, the tick, the reason and the token).
  const ack = useAllergyAcknowledgement()
  // The patient's allergies above the form, read again whenever a warning is shown (from the check or the EHR's 409):
  // an allergy recorded since the form opened is then in the lines too, never only in the warning.
  const allergies = useAllergies(chart)
  // The medicine in the field now: an answer (the check, or the save's 409) for one since changed is never shown.
  const medicineNow = useRef<WarnedMedicine>({ display: '' })
  const stillIn = (medicine: WarnedMedicine) => () => sameMedicine(medicineNow.current, medicine)
  /**
   * The medicine the prescriber was last told about after a check: that the check could not run, or the EHR's own
   * warning from a refused save. A failed check stops the save once per medicine, so it is never passed over in silence;
   * the same medicine saved again goes ahead, for the EHR to check.
   */
  const toldAbout = useRef<WarnedMedicine | null>(null)

  // The same medicine already prescribed (ORD-10): asked once one is picked from the list, or the field is left.
  const same = useSameMedicine(chart)
  const { confirm, sheet } = usePatientCheck(chart, <SameMedicineQuestion check={same.check} />)
  // A save with no clear answer: the prescription the check lists can then be the one just saved.
  const [unclear, setUnclear] = useState<UnclearSave>(null)

  const medicineEdited = (key: string, next: FormValue) => {
    if (key !== 'medicationDisplay') return
    const medicine = { display: typeof next === 'string' ? next : '' }
    medicineNow.current = medicine
    ack.medicineChanged(medicine)
    same.changed(medicine.display)
    if (MEDICINES.includes(medicine.display)) same.ask(medicine.display)
  }
  const fieldLeft = (key: string, left: FormValue) => {
    if (key === 'medicationDisplay' && typeof left === 'string') same.ask(left)
  }

  // The values as entered (the form keeps them; this follows each change), for the note beside the hint on sending the
  // prescription elsewhere: once a dispensing detail is filled in, that a pharmacy at another facility will not see it.
  const [entered, setEntered] = useState<FormValues>({})
  const fieldChanged = (key: string, next: FormValue) => {
    medicineEdited(key, next)
    setEntered(current => ({ ...current, [key]: next }))
  }
  const routable = rights.canRoute('pharmacy')
  const detailsNoteId = useId()
  const detailsNote = routable && fillsDetails(entered, details)

  /** What saving does, said before anything is sent; over a warning, that the reason is saved with it (Ola, wording #8). */
  const confirmSave = (values: FormValues) => {
    const medicine = medicineOf(values)
    const warned = ack.warning !== null && sameMedicine(ack.warning.medicine, medicine)
    // Enter saves without leaving the field: it is asked about now, and nothing waits for the answer.
    if (!same.check) same.ask(medicine.display)
    return confirm(`Save this prescription of ${medicine.display} for ${chart.facts.name}?${warned
      ? ' It may match an allergy. Your reason for going ahead will be saved with it.' : ''}`, 'Save prescription')
  }

  const validate = (values: FormValues): FieldErrors => {
    const quantity = value(values, 'doseQuantity')
    const wrongDose = !quantity ? '' : !DOSE_NUMBER.test(quantity) || Number(quantity) <= 0 ? DOSE_NUMBER_TEXT : Number(quantity) > DOSE_MAX ? DOSE_TOO_LARGE : ''
    if (wrongDose) return { doseQuantity: wrongDose, ...checkDetails(values, details) }
    if (!quantity === !doseUnitOf(values)) return checkDetails(values, details)
    // The missing half is marked: the dose, the unit, or the unit typed for "Other…".
    const missing = quantity ? value(values, 'doseUnitChoice') === OTHER_UNIT ? 'doseUnit' : 'doseUnitChoice' : 'doseQuantity'
    return { [missing]: DOSE_PAIR, ...checkDetails(values, details) }
  }

  const submit = async (values: FormValues): Promise<SubmitOutcome> => {
    setSuccess('')
    // This save is the last one now.
    setUnclear(kept => kept && 'earlier')
    const quantity = value(values, 'doseQuantity')
    const body = {
      medicationDisplay: value(values, 'medicationDisplay'),
      doseQuantity: quantity ? Number(quantity) : undefined,
      doseUnit: doseUnitOf(values) || undefined,
      routeCode: value(values, 'routeCode') || undefined,
      frequency: value(values, 'frequency'),
      instructions: value(values, 'instructions'),
      status: 'draft',
      ...detailsBody(values, details),
    }
    const medicine = medicineOf(values)
    const current = stillIn(medicine)
    // A warning shown for this medicine is acknowledged with the tick and a reason, and its token; nothing is sent
    // without both. One for another medicine is never sent (an edit drops it at once; this is the guard).
    const shown = ack.warning !== null && sameMedicine(ack.warning.medicine, medicine)
    if (ack.warning && !shown) ack.clear()
    let acknowledgement: AllergyAcknowledgement | null = null
    if (shown) {
      acknowledgement = ack.acknowledgement()
      if (!acknowledgement) return { formError: ALLERGY_GO_AHEAD_ERROR }
    }
    // The create's digest covers the acknowledgement: another reason or token is another create.
    const key = attempt.key(JSON.stringify(['prescriptions', values, acknowledgement, ...details ? [true] : []]))
    // The save was sent: one that fails with no clear answer may have been saved even so (a timeout after EHR saved it).
    let sent = false
    try {
      if (!chart.canWrite) throw new PlainError(NO_CHANGES)
      await chart.verify()
      if (!shown) {
        // The EHR's allergy check before saving: for this medicine each time, so a changed medicine is checked afresh.
        // A backend before 0117 answers 404 (no check: saved as before, with no acknowledgement). Any other failure is
        // said, never shown as no warning: the save stops once, and the same medicine saved again is left to the save,
        // which the EHR refuses itself (409) when the medicine matches an allergy.
        const { check, failed } = await checkAllergies(chart, medicine)
        if (!current()) return { formError: MEDICINE_CHANGED_ERROR }
        if (failed && !(toldAbout.current && sameMedicine(toldAbout.current, medicine))) {
          toldAbout.current = medicine
          return { formError: ALLERGY_CHECK_FAILED_ERROR }
        }
        // A check that ran says nothing is left untold: a later failed check of the same medicine stops the save again.
        if (!failed) toldAbout.current = null
        // Only a match is a warning: every answer has a token, kept only when there is something to acknowledge.
        const warning = check ? warningFromCheck(check, medicine) : null
        if (warning) {
          ack.show(warning)
          allergies.reload()
          return { formError: ALLERGY_GO_AHEAD_ERROR }
        }
      }
      sent = true
      const saved = await staffApi.createRecord(chart.facilityId, chart.patientId, encounterId, 'prescriptions',
        withAllergyAcknowledgement(body, acknowledgement), key)
      // The consultation's Orders list shows it as soon as the consultation opens again.
      markListChanged(chart, encounterId, 'prescriptions', saved)
      attempt.clear()
      ack.clear()
      // Saved: the next prescription in this form starts untold, so its failed check stops its save once too.
      toldAbout.current = null
      if (typeof saved?.id === 'string') {
        const said = { orderId: saved.id, success: SAVED, note: foundOnSave(saved.duplicateMedicines) }
        if (leaveForOrder(chart, { encounterId, kind: 'pharmacy' }, said)) navigate(href(encounterId, 'orders', 'pharmacy', saved.id))
        return
      }
      setSuccess(SAVED)
      medicineNow.current = { display: '' }
      same.clear()
      setUnclear(null)
      setEntered({})
      setForm(count => count + 1)
    } catch (caught) {
      // A save sent with no clear answer may have been saved even so: the consultation's Orders list is read afresh when
      // it opens again.
      if (sent && mayHaveSaved(caught)) {
        markListChanged(chart, encounterId, 'prescriptions')
        setUnclear('last')
        // It can be one of their current prescriptions by now.
        if (current()) { same.clear(); same.ask(medicine.display) }
      }
      // The EHR's own check refused the save (a draft is checked too): the warning it gives, "changed" when this save
      // carried a reason for an older one.
      const refusal = readAllergyRefusal(caught, acknowledgement !== null)
      if (refusal) {
        const formError = await warnAfterRefusal({ ack, refusal, medicine, chart, current })
        toldAbout.current = medicine
        allergies.reload()
        return { formError }
      }
      if (acknowledgement && acknowledgementRefused(caught)) {
        ack.refuseReason()
        return { formError: ACK_REFUSED_ERROR }
      }
      const detailsRefused = details ? detailsRefusal(caught) : null
      if (detailsRefused?.notTaken) setDetails(false)
      return detailsRefused ?? refused(caught, fields)
    }
  }

  return (
    <EhrCard>
      <OrderContext />
      <RecordedAllergies allergies={allergies.state} />
      <div role="status">{success ? <p className="hid-ehr-clinical-status">{success}</p> : null}</div>
      <RecordForm key={form} fields={fields} validate={validate} onSubmit={submit} submitLabel="Save draft"
        confirm={confirmSave} onFieldChange={fieldChanged} onFieldLeft={fieldLeft} describedBy={detailsNote ? detailsNoteId : undefined}>
        <p className="hid-ehr-clinical-note">{routable ? PRESCRIPTION_ROUTING_HINT : PRESCRIPTION_HINT}</p>
        {detailsNote ? <p id={detailsNoteId} className="hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-tone-caution">{ROUTED_DETAILS_NOT_SENT}</p> : null}
        {ack.warning ? <AllergyWarningPanel idPrefix="rx" headingLevel={2} allergies={allergies.state} warning={ack.warning} ticked={ack.ticked} reason={ack.reason}
          errors={ack.errors} focus={ack.focus} onTickedChange={ack.setTicked} onReasonChange={ack.setReason} /> : null}
        <MedicineNotes check={same.check} unclearSave={unclear} />
      </RecordForm>
      {sheet}
    </EhrCard>
  )
}

/**
 * Whether this encounter's orders may be sent to another facility now: today's page learns it from the records list
 * (`crossFacilityOrders`), so it is read once, only when this build and member could send one.
 */
function useCrossFacility(chart: Chart, encounterId: string, kind: OrderKind, set: (open: boolean) => void, setDetails?: (takes: boolean) => void) {
  const could = orderRights(chart, true).canRoute(kind)
  const { facilityId, patientId } = chart
  useEffect(() => {
    // The prescriptions list also says whether the EHR takes the dispensing details, so the prescribe form reads it.
    if (!could && !setDetails) return
    let active = true
    staffApi.records(facilityId, patientId, encounterId, KINDS[kind].record).then(
      answer => {
        const open = could && learnFrom(answer)
        if (active) { if (could) set(open); setDetails?.(takesDispensingDetails(answer)) }
      },
      () => { if (active) { if (could) set(false); setDetails?.(false) } },
    )
    return () => { active = false }
  }, [could, facilityId, patientId, encounterId, kind, set, setDetails])
}

function LabRequestForm({ chart, encounterId }: { chart: Chart; encounterId: string }) {
  const href = useWorkspaceHref()
  const navigate = useNavigate()
  const attempt = useAttempt()
  const warningId = useId()
  const [form, setForm] = useState(0)
  const [success, setSuccess] = useState('')
  const [pageError, setPageError] = useState('')
  // Sending to this facility's Lab is what a doctor means by a lab request: it is the first choice where the role may
  // send (QA N-7); a draft stays one choice away. The send still asks to confirm the patient.
  const firstHandling = orderRights(chart, false).canSendToLab ? 'active' : 'draft'
  const [handling, setHandling] = useState(firstHandling)
  const [handlingError, setHandlingError] = useState('')
  const [priority, setPriority] = useState('routine')
  const [choice, setChoice] = useState<DestinationChoice>(NO_DESTINATION)
  const [routeErrors, setRouteErrors] = useState<RouteErrors>({})
  const [crossFacilityOrders, setCrossFacilityOrders] = useState(false)
  const handlingRef = useRef<HTMLSelectElement>(null)
  const queryRef = useRef<HTMLInputElement>(null)
  const attestedRef = useRef<HTMLInputElement>(null)
  useCrossFacility(chart, encounterId, 'laboratory', setCrossFacilityOrders)
  const rights = orderRights(chart, crossFacilityOrders)
  const canSendToLab = rights.canSendToLab
  const routable = rights.canRoute('laboratory')
  const sendingElsewhere = routable && handling === 'route'
  const context: RouteContext = { facilityId: chart.facilityId, orderingFacility: chart.facilityName, patient: patientWord(chart) }
  // Where an active request goes, by name (QA of 1 Dec, item 5): this hospital's own laboratory.
  const laboratory = ownDepartment('laboratory', chart.facilityName)
  const { confirm, sheet } = usePatientCheck(chart)

  /** What saving does, said before it is done: send to this Lab, send to another laboratory, or keep as a draft. */
  const confirmLab = (values: FormValues) => {
    const test = value(values, 'testDisplay')
    // Sending elsewhere without a laboratory chosen or the patient's agreement ticked: nothing is asked (nor sent); the
    // save stops at the missing choice, said at its field. Never "Save … as a draft?" for a send that can't go yet.
    if (handling === 'route' && routable && choiceProblem(choice, 'lab_request')) return Promise.resolve(true)
    if (handling === 'route' && routable && choice.destination) return confirm(`Send this lab request (${test}) for ${chart.facts.name} to ${choice.destination.facilityName}?`, 'Send lab request')
    if (handling === 'active' && canSendToLab) return confirm(`Send this lab request (${test}) for ${chart.facts.name} to ${laboratory}?`, 'Send lab request')
    return confirm(`Save this lab request (${test}) for ${chart.facts.name} as a draft?`, 'Save draft')
  }

  const reset = () => {
    setForm(count => count + 1)
    setHandling(firstHandling)
    setPriority('routine')
    setChoice(NO_DESTINATION)
  }

  /** The list read again after a create, as today's page does: its rows, or 'failed'. */
  const reload = async (): Promise<Reload> => {
    try {
      const answer = await staffApi.records(chart.facilityId, chart.patientId, encounterId, 'lab-requests', { cursor: undefined, fresh: true })
      learnFrom(answer)
      return Array.isArray(answer?.items) ? answer.items : []
    } catch {
      return 'failed'
    }
  }

  /**
   * Opens the saved request with what the create said, or says it here when the request can't be named. The saved
   * request's page reads the list afresh and ends a warning with what that read came to; here, with no request to
   * open, this page reads it (or has read it, `read`). Either way the list is read once after the create and the
   * warning says once what the read came to, as today's (Clinical.tsx labWarning :1447-1448, createAndSend :1659-1667).
   */
  const open = async (requestId: string | undefined, said: { success: string; sent?: Sent | null } | { warning: OrderWarning }, read?: Reload) => {
    if (requestId) {
      if (leaveForOrder(chart, { encounterId, kind: 'laboratory' }, { orderId: requestId, ...said })) navigate(href(encounterId, 'orders', 'laboratory', requestId))
      return
    }
    if ('success' in said) setSuccess(said.success)
    else {
      const { text, what, listChanged } = said.warning
      setPageError(`${text}${reloadSentence(read ?? await reload(), what, listChanged)}`)
    }
    reset()
  }

  const create = async (body: Record<string, unknown>, key: string): Promise<void> => {
    const activeLab = body.status === 'active'
    let saved: SavedRecord
    try {
      saved = await staffApi.createRecord(chart.facilityId, chart.patientId, encounterId, 'lab-requests', body, key)
    } catch (caught) {
      const handoff = isHidApiError(caught) && (caught.code === 'LAB_HANDOFF_REFUSED' || caught.code === 'LAB_HANDOFF_UNCONFIRMED')
      if (!activeLab || visitInError(caught) || (!handoff && refusedFields(caught).length > 0)) throw caught
      // The request may have been saved even so: the consultation's Orders list is read afresh when it opens again.
      markListChanged(chart, encounterId, 'lab-requests')
      if (!handoff) {
        const items = await reload()
        const said = refusalText(caught, 'The lab request could not be created.')
        throw new PlainError(`${/[.!?]$/.test(said) ? said : `${said}.`} The lab request may have been saved and active even so: check the list before creating it again.${reloadSentence(items, 'lab requests', false)}`)
      }
      const named = handoffNames(caught.detail ?? '')
      attempt.clear()
      // Lab says that the request changed before it took it: it may hold the later version.
      const outcome = named.code === 'LAB_ORDER_NOT_CURRENT'
        ? labHandoffOutcome({ state: 'failed', status: caught.status, code: named.code }, 'created', canSendToLab, laboratory) : null
      const text = outcome?.text ?? (caught.code === 'LAB_HANDOFF_REFUSED'
        ? `Lab request saved and active in the EHR, but Lab refused it, so the Laboratory does not have it. Do not create it again: once that is resolved, ${sendItFrom(canSendToLab)}.`
        : `Lab request saved and active in the EHR, but Lab did not confirm it, so the Laboratory may not have it. Do not create it again: to send it again, ${sendItFrom(canSendToLab)}.`)
      const warning = { text, what: 'request', listChanged: outcome?.listChanged === true }
      // The answer names the request and not its version: a request just created is at its first.
      if (named.requestId) return open(named.requestId, { warning: outcome ? warning : { ...warning, instead: onceReceived(labHasIt(laboratory), 1) } })
      // A 502 names no request; the newest active one for this test heads the list read (Clinical.tsx:1480-1484). It could
      // be an older one, so the warning stays whatever its page reads.
      const items = await reload()
      const requestId = Array.isArray(items) ? (items as SavedRecord[]).find(item => item.status === 'active'
        && item.testCodeSystem === body.testCodeSystem && item.testCode === body.testCode)?.id : undefined
      return open(requestId, { warning }, items)
    }
    markListChanged(chart, encounterId, 'lab-requests', saved)
    attempt.clear()
    if (activeLab && !saved) {
      await reload()
      return open(undefined, { success: 'Active lab request created; check it in the list.' })
    }
    const outcome: LabOutcome | null = !activeLab ? null : saved.labHandoff === undefined || saved.labHandoff?.state === 'accepted'
      ? { accepted: true, text: `Lab request created and sent to ${laboratory}.` }
      : labHandoffOutcome(saved.labHandoff ?? null, 'created', canSendToLab, laboratory)
    const savedId = typeof saved?.id === 'string' ? saved.id : undefined
    // Lab took the request: its page shows it sent, and offers no Send to Lab for this version.
    const sent = activeLab && saved.labHandoff?.state === 'accepted' ? sentFrom('lab', saved.labWorkItem, rowVersion(saved.rowVersion)) : null
    if (!outcome || outcome.accepted) return open(savedId, { success: outcome?.text ?? SAVED, sent })
    return open(savedId, { warning: { text: outcome.text, what: 'request', listChanged: outcome.listChanged === true,
      instead: onceReceived(outcome.received, rowVersion(saved.rowVersion)) } })
  }

  const createAndSend = async (body: Record<string, unknown>, key: string, destination: NonNullable<DestinationChoice['destination']>, attestationTextVersion: string) => {
    const saved = await staffApi.createRecord(chart.facilityId, chart.patientId, encounterId, 'lab-requests', body, key)
    markListChanged(chart, encounterId, 'lab-requests', saved)
    attempt.clear()
    const savedId = typeof saved?.id === 'string' ? saved.id : undefined
    const savedVersion = rowVersion(saved?.rowVersion)
    let notSent: string | null = null
    let unanswered = false
    if (!savedId || !savedVersion) notSent = 'the saved request could not be read back. Find it in the list and use Send to another laboratory on it.'
    else {
      try {
        await orderRoutesApi.send(chart.facilityId, chart.patientId, encounterId, 'lab_request', savedId,
          { expectedRowVersion: savedVersion, receivingFacilityId: destination.facilityId, attestationTextVersion }, crypto.randomUUID())
      } catch (caught) {
        const refusal = sendRefusal(caught, 'lab_request', destination.facilityName, context.patient)
        if (refusal.unanswered) unanswered = true
        else notSent = refusal.text
      }
    }
    if (unanswered) {
      // Lane D's words (28 Dec 2026), until the request shows that it went after all.
      return open(savedId, { warning: { what: 'lab requests', listChanged: false,
        text: `Saved as a draft. Health ID couldn’t confirm whether it reached ${destination.facilityName}. Open this request again in a minute. If it still says Draft, send it again.`,
        instead: record => routeOf(record)?.receivingFacility.id === destination.facilityId ? `Lab request created and sent to ${destination.facilityName}.` : null } })
    }
    if (notSent) return open(savedId, { warning: { text: savedNotSent(notSent), what: 'lab requests', listChanged: false } })
    return open(savedId, { success: `Lab request created and sent to ${destination.facilityName}. It waits there until ${destination.facilityName} accepts it, and ${context.patient} is told in the Health ID app.` })
  }

  const submit = async (values: FormValues): Promise<SubmitOutcome> => {
    setSuccess('')
    setPageError('')
    setHandlingError('')
    setRouteErrors({})
    const toAnother = handling === 'route' && routable
    if (handling !== 'draft' && !(handling === 'active' && canSendToLab) && !toAnother) {
      setHandlingError(canSendToLab ? 'Choose draft or active request.' : 'Choose a draft request.')
      handlingRef.current?.focus()
      return false
    }
    const body = {
      testCodeSystem: value(values, 'testCodeSystem'), testCode: value(values, 'testCode'), testDisplay: value(values, 'testDisplay'),
      priority, status: toAnother ? 'draft' : handling,
      specimenTypeCode: value(values, 'specimenTypeCode') || undefined,
      clinicalInformation: value(values, 'clinicalInformation') || undefined,
    }
    if (toAnother) {
      const problem = choiceProblem(choice, 'lab_request')
      if (problem) {
        setRouteErrors({ [problem.field]: problem.text })
        ;(problem.field === 'destination' ? queryRef.current : attestedRef.current ?? queryRef.current)?.focus()
        return false
      }
    }
    const key = attempt.key(JSON.stringify(['lab-requests', values, priority, handling]))
    try {
      if (!chart.canWrite) throw new PlainError(NO_CHANGES)
      await chart.verify()
      if (toAnother && choice.destination && choice.attestation) await createAndSend(body, key, choice.destination, choice.attestation.version)
      else await create(body, key)
    } catch (caught) {
      if (handling !== 'draft' && visitInError(caught)) return { formError: VISIT_IN_ERROR }
      // A refused request handling ('status') is marked at its select, as today's markRefused marks the control named
      // status (staff/routes/Clinical.tsx:546-548, :570).
      const handlingRefused = refusedFields(caught).find(item => item.field === 'status')
      if (handlingRefused) setHandlingError(refusalSentences(handlingRefused).join(' '))
      return refused(caught, LAB_FIELDS)
    }
  }

  return (
    <EhrCard>
      <OrderContext />
      <div role="status">{success ? <p className="hid-ehr-clinical-status">{success}</p> : null}</div>
      {pageError ? <ErrorBox>{pageError}</ErrorBox> : null}
      {sheet}
      <RecordForm
        key={form}
        fields={LAB_FIELDS}
        onSubmit={submit}
        confirm={confirmLab}
        submitLabel={sendingElsewhere && choice.destination ? `Create and send to ${choice.destination.facilityName}` : 'Create lab request'}
        busyLabel={sendingElsewhere ? 'Sending…' : 'Saving…'}
      >
        <div className="hid-ehr-clinical-form-grid hid-ehr-clinical-orders-choices">
          <EhrField label="Priority">
            <EhrSelect value={priority} onChange={event => setPriority(event.target.value)}>
              {PRIORITIES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </EhrSelect>
          </EhrField>
          <EhrField label={<>Request handling<span aria-hidden="true"> *</span></>} error={handlingError || undefined}>
            <EhrSelect ref={handlingRef} required value={handling} aria-describedby={handling === 'draft' || sendingElsewhere ? warningId : undefined}
              onChange={event => { setHandling(event.target.value); setHandlingError(''); setRouteErrors({}) }}>
              {/* Classic's option, word for word (staff/routes/Clinical.tsx:567). */}
              <option value="draft">Save EHR draft</option>
              {canSendToLab ? <option value="active">{routable ? 'Create active request and send to this facility’s Lab' : 'Create active request and send to Lab'}</option> : null}
              {routable ? <option value="route">Create and send to another laboratory</option> : null}
            </EhrSelect>
          </EhrField>
        </div>
        {sendingElsewhere ? (
          <DestinationFields context={context} kind="lab_request" priority={priority} value={choice} onChange={setChoice}
            errors={routeErrors} queryRef={queryRef} attestedRef={attestedRef} />
        ) : null}
        {/* The draft warning only while a draft (or a send elsewhere) is chosen: once "send" is chosen it no longer applies (QA N-8). */}
        {handling === 'draft' || sendingElsewhere
          ? <div id={warningId} className="hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-danger">{labDraftWarning(sendingElsewhere, canSendToLab, routable)}</div> : null}
        {canSendToLab && !sendingElsewhere ? <p className="hid-ehr-clinical-note">{LAB_ACTIVE_NOTE}</p> : null}
      </RecordForm>
    </EhrCard>
  )
}

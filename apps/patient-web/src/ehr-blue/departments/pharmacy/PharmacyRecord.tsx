import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Check, CircleCheck, PackagePlus, PackageX, TriangleAlert, Wallet } from 'lucide-react'
import { FormActions, PatientBanner, Value } from '../../../kasuwa/parts'
import { Badge, Button, Card, CardHeader, cx } from '../../../kasuwa/ui'
import { useConfirm } from '../../clinical/parts/confirm'
import { MoreDetails } from '../../clinical/parts/MoreDetails'
import { routeLabel } from '../../../plainLabels'
import { amountProblem, typedNumber } from '../../../typedNumber'
import { isHidApiError, PlainError } from '@hid/http'
import { EhrButton, EhrInput, EhrTextarea } from '@hid/ui/ehr'
import { staffApi, type PharmacistAcceptance, type PharmacyWorkItem } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { useFieldProblems } from '../../../staff/useFieldProblems'
import { cannotCompleteOffered, handOverCheckText, priorityLabel, routeClosedForWork, wrongPatientOffered } from '../../../staff/orderRoutes'
import { OrderEndingActions, type CannotCompleteEnding, type OrderEndingMode } from '../../../staff/routes/CannotComplete'
import type { WrongPatientEnding } from '../../../staff/routes/WrongPatient'
import { useCannotCompleteServed } from '../../../cannotCompleteServed'
import { useDeptAccess } from '../parts/access'
import { DeptEmbedded } from '../parts/DeptEmbedded'
import { DeptNotice } from '../parts/DeptNotice'
import { DeptFacts, type DeptFact } from '../parts/DeptRecord'
import { errorText, MODULE_NOT_IN_SERVICE } from '../parts/errors'
import { dateText } from '../parts/format'
import { patientLabel, RoutedWorkLines, RoutedWorkPaused } from '../parts/routedWork'
import { isUrgent, PriorityBadge, statusTitle } from '../parts/WorkQueue'
import { WorkItemDocuments } from '../parts/WorkItemDocuments'
import { ImportedFromPaper, IMPORTS_PERMISSION } from '../../../staff/routes/ImportedFromPaper'
import { DrugTile } from './DrugTile'
import { drugOf, FORM_WORD } from './drugForm'
import { Breakable } from './PharmacyQueue'
import {
  ACCEPT_PERMISSION, acceptable, acceptedText, changedAfterOf, CONTACT_PATIENT, DOSE_MISSING, doseMissing, doseText, durationText, labelText,
  notDispensableText, pharmacyRefusalText, prescribedQuantity, QUANTITY_AND_UNIT, quantityProblem, queueTone, statusOf, statusWord, stepText,
  withdrawnReasonFrom, withdrawnReasonOf, withdrawnText,
} from './pharmacyText'
import { useAcceptorName, type StaffNameLookup } from './staffNames'
import { useAttemptKey } from './walkIn'
import { BILLING_WORDS, type Bill, type PaymentSettings, type WorkItemBill } from '../commerce/api'
import { BillBadge } from '../commerce/BillBadge'
import { pointOfCareOpen } from '../commerce/served'
import { TakePayment } from '../commerce/TakePayment'
import { PaidLine, PaymentStep, StockLine } from './pointOfCare'
import { billHoldsWork, billNow, billOf, billOwing, counterTakesPayment, paysFirst, stockOf, summaryOf, type TakenBill } from './pocFields'

/**
 * What a failed dispensing or reversal says, as classic's PharmacyAction says it (staff/routes/Operations.tsx): errorText
 * with "Pharmacy action could not be recorded.", so no connection, no answer in time, signed out, no access, Health ID
 * unavailable, too many tries, a prescription changed meanwhile, one already dispensed and a reversal with nothing to
 * reverse read as on classic (parity row 11b). Screens never repeat the server's words: errorText says only the page's
 * own sentences and the words every page shares.
 */
function failureOf(caught: unknown): string {
  // A dispensing refused by stock or by pay-before (hid-system BILL-1, 0167): its own words, as the screen shows them.
  if (isHidApiError(caught) && DISPENSING_REFUSALS.includes(caught.code)) return BILLING_WORDS[caught.code]!
  return errorText(caught, ACTION_FAILED)
}
const DISPENSING_REFUSALS: readonly string[] = ['OUT_OF_STOCK', 'STOCK_UNIT_MISMATCH', 'PAYMENT_REQUIRED', 'PAYMENT_PENDING_CHECK']

/** Accept's words when Pharmacy may have recorded it before the wait ran out: the list says so before anything is pressed again. */
const ACCEPT_TIMED_OUT = 'Health ID took too long to answer, so this may already be recorded. Go back to Prescriptions '
  + 'and refresh the list to check before you try again.'
/** Accept's words for a medicine already recorded as handed over, which must never look like a passing glitch. */
const ACCEPT_ALREADY_DISPENSED = 'This prescription is already recorded as dispensed. Go back to '
  + 'Prescriptions and refresh the list before you hand anything over.'

/** Today's portal's words when a dispensing or reversal fails (staff/routes/Operations.tsx PharmacyAction). */
const ACTION_FAILED = 'Pharmacy action could not be recorded.'

/** What a failed Accept says, and whether pressing the same button again can help (its retry line). */
interface Failure { readonly text: string; readonly retry: boolean }

/**
 * What a failed Accept says (ORD-4). Accept's own refusals and the HTTP client's own failures are said in the page's
 * words with what to do instead; anything else says what a failed dispensing says (failureOf). Pressing again can help
 * only where nothing can have been recorded and the order is still open.
 */
function acceptFailureOf(caught: unknown, refusedFor: (work: string) => string): Failure {
  if (!isHidApiError(caught)) return { text: ACTION_FAILED, retry: true }
  const own = acceptFailure(caught.code)
  if (own) return own
  switch (caught.code) {
    // Accept's own refusal (ORD-4): the one 5xx whose words are sent as written, and they already say to try again.
    case 'PHARMACY_ACCEPTANCE_UNAVAILABLE': return { text: 'Accepting is not available right now. Please try again.', retry: false }
    case 'NETWORK_ERROR': return { text: 'We couldn’t reach Health ID. Check your internet connection and try again.', retry: true }
    case 'AUTHENTICATION_REQUIRED': return { text: 'Your session has ended. Sign in again to continue.', retry: false }
    case 'PHARMACY_ACCESS_DENIED': return { text: refusedFor('accepting prescriptions'), retry: false }
    case 'REQUEST_TIMEOUT': return { text: ACCEPT_TIMED_OUT, retry: false }
    case 'PHARMACY_WORK_ITEM_ALREADY_DISPENSED': return { text: ACCEPT_ALREADY_DISPENSED, retry: false }
  }
  const text = failureOf(caught)
  return { text, retry: caught.code !== 'ORDER_ROUTE_CLOSED' && text !== MODULE_NOT_IN_SERVICE }
}

/**
 * Accept's own answers (ORD-4) that pressing again can't help, each said in plain words with what to do instead; null for
 * a code Accept shares with Dispense (failureOf).
 */
function acceptFailure(code: string | undefined): Failure | null {
  switch (code) {
    case 'PERMISSION_DENIED': return { text: 'Your role here can’t accept prescriptions. Ask a pharmacist to accept it.', retry: false }
    case 'PHARMACY_WORK_ITEM_NOT_FOUND': return { text: 'This prescription is no longer on your list. Go back to Prescriptions and refresh the list.', retry: false }
    case 'IDEMPOTENCY_CONFLICT': return { text: 'This may already be recorded. Go back to Prescriptions and refresh the list to check.', retry: false }
    case 'PHARMACY_WORK_ITEM_VERSION_CONFLICT': return { text: 'This prescription changed after you opened it, and it may already be accepted. '
      + 'Go back to Prescriptions, refresh the list and open it again.', retry: false }
    // A 201 or 200 whose body could not be read: it may well be recorded, so the list is read again (accept()).
    case 'INVALID_RESPONSE': return { text: 'This may already be recorded. Refresh the list to check.', retry: false }
    default: return null
  }
}

/**
 * How the medicine is taken, in plain words first ("By mouth"), with the prescriber's route code under More details
 * (owner decision 33.4). A route code with no plain words here is shown as written.
 */
function RouteValue({ code }: { readonly code: string | null | undefined }) {
  const written = code?.trim() ?? ''
  const plain = routeLabel(written)
  if (!written) return <>Not recorded</>
  if (!plain) return <>{written}</>
  return (
    <span className="flex flex-col gap-1">
      <span>{plain.charAt(0).toUpperCase() + plain.slice(1)}</span>
      {written.toLowerCase() !== plain ? <MoreDetails about="Route"><span>Route code: {written}</span></MoreDetails> : null}
    </span>
  )
}

/**
 * A prescription's saved fields. The dose is always shown with its unit, a decimal with its leading zero. Its priority,
 * how long it is for and how much to hand over are listed only when the prescription carries them (proposed hid-system
 * 0107); today's backend sends none, and the list is as it was.
 */
export function recordFacts(item: PharmacyWorkItem, status: string, withPatient = false): DeptFact[] {
  const priority = priorityLabel(item.priority)
  const duration = durationText(item)
  const prescribed = prescribedQuantity(item)
  return [
    { label: 'Medicine', value: item.medication.display },
    ...(withPatient ? [{ label: 'Patient', value: patientLabel(item) }] : []),
    ...(priority ? [{ label: 'Priority', value: priority }] : []),
    { label: 'Dose', value: item.doseQuantity == null ? 'Not recorded' : <Value value={item.doseQuantity} unit={item.doseUnit || 'unit not recorded'} /> },
    { label: 'How often', value: item.frequency || 'Not recorded' },
    ...(duration ? [{ label: 'How long', value: duration }] : []),
    { label: 'Route', value: <RouteValue code={item.routeCode} /> },
    ...(prescribed ? [{ label: 'Quantity to give', value: <Value value={prescribed.quantity} unit={prescribed.unit ?? 'unit not recorded'} /> }] : []),
    ...(item.instructions ? [{ label: 'Instructions', value: item.instructions }] : []),
    { label: 'Dispensed', value: item.dispensing ? (item.dispensing.reversed ? 'Reversed' : 'Yes') : 'No' },
    ...(withPatient ? [{ label: 'Status', value: statusTitle(status) }] : []),
    // With a step (ORD-4), `acceptedAt` is when the pharmacy got it, and "Accepted" is a pharmacist's acceptance.
    ...(item.pharmacyStep ? [{ label: 'Received', value: dateText(item.acceptedAt) },
      ...(item.pharmacistAcceptance ? [{ label: 'Accepted', value: dateText(item.pharmacistAcceptance.acceptedAt) }] : [])]
      : [{ label: 'Accepted', value: dateText(item.acceptedAt) }]),
  ]
}

/** One field of an action form: the design's label with its asterisk, a hint, and the error a refusal names. */
function ActionField({ id, label, hint, error, full, children }: {
  readonly id: string; readonly label: string; readonly hint?: string; readonly error: ReactNode; readonly full?: boolean
  readonly children: ReactNode
}) {
  return (
    <div className={['hid-ehr-field', full ? 'hid-ehr-dept-full' : ''].filter(Boolean).join(' ')}>
      <label className="hid-ehr-label" htmlFor={id}>{label}<span aria-hidden="true"> *</span></label>
      {children}
      {hint ? <p id={`${id}-hint`} className="hid-ehr-hint">{hint}</p> : null}
      {error !== undefined ? <p id={`${id}-error`} className="hid-ehr-error">{error}</p> : null}
    </div>
  )
}

/** The picking checklist: each step ticked as it is done at the shelf, before the medicine is handed over. */
type CheckStep = 'picked' | 'counted' | 'label'

export interface PharmacyRecordProps {
  readonly facilityId: string
  readonly item: PharmacyWorkItem
  readonly permissions: readonly string[]
  /** Pharmacy refused to dispense this work (409 PHARMACY_PRESCRIPTION_NOT_DISPENSABLE); kept by the page. */
  readonly undispensable: boolean
  readonly onUndispensable: () => void
  /** What a refused ending form said, once the list read again no longer offers that form (useRowSaid). */
  readonly said: string | null
  readonly holds: boolean
  readonly crossFacilityWork?: boolean
  readonly onChanged: () => Promise<void>
  /** Whether a dispensing or reversal is being sent: the page holds Back to list meanwhile, so its outcome is said here. */
  readonly onBusy: (busy: boolean) => void
  readonly onEnded: (ending: WrongPatientEnding) => void
  readonly onNotCompleted: (ending: Omit<CannotCompleteEnding, 'key'>) => void
  readonly onReread: (routeId: string, mode: OrderEndingMode, said?: string) => Promise<void>
  /** The next prescription waiting to be dispensed (its medicine), or null when none is. */
  readonly next?: string | null
  readonly onNext?: () => void
  readonly onBack?: () => void
  /**
   * The facility's payment setup (POINT_OF_CARE_SPEC §1), or null while it is read or when payments aren't switched on:
   * then nothing waits for payment and Take payment is not offered.
   */
  readonly settings?: PaymentSettings | null
  /** Who accepted it, by name (SX-9), asked once per membership id while the page is open; without it no one is named. */
  readonly staffName?: StaffNameLookup
}

/** What the record says once the medicine is handed over: the end of the flow, and the way on to the next one. */
interface Done { readonly quantity: number; readonly unit: string }

/**
 * One prescription opened from the queue, as a picking view: who it is for (the patient banner), the drug large with
 * its form, a checklist ticked at the shelf, the quantity and the label in plain words, and one big Dispense at the
 * bottom, confirmed against the patient. Then a done state with "Next prescription". Reversing stays available, set
 * apart. The checks, requests and refusals are today's PharmacyAction (staff/routes/Operations.tsx), kept line for line,
 * and its failures say what classic says (failureOf).
 */
export function PharmacyRecord({ facilityId, item, permissions, undispensable, onUndispensable, said, holds, crossFacilityWork,
  onChanged, onBusy, onEnded, onNotCompleted, onReread, next = null, onNext, onBack, settings = null, staffName }: PharmacyRecordProps) {
  // Who is signed in here: a refusal for the role names the step that is theirs (pharmacyRefusalText).
  const { facility } = useDeptAccess()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [done, setDone] = useState<Done | null>(null)
  const [ticked, setTicked] = useState<ReadonlySet<CheckStep>>(() => new Set())
  const focus = useFocusById()
  const problems = useFieldProblems()
  const title = `pharmacy-${item.id}-title`
  const doneId = `pharmacy-${item.id}-done`
  const checklistId = `pharmacy-checklist-${item.id}`
  // Who the medicine is for, confirmed before a dispensing is recorded (wrong-patient prevention).
  const name = item.patient?.fullName ?? patientLabel(item)
  // Routed work's Health ID comes from the sending facility; own work carries no patient details until the backend sends them.
  const hid = item.patient?.healthIdLast4 ? `Health ID ending ${item.patient.healthIdLast4}`
    : item.orderRoute ? 'Health ID not sent' : 'Health ID not shown'
  const banner = <PatientBanner compact name={name} hid={hid}
    dateOfBirth={item.patient?.dateOfBirth} sex={item.patient?.sex} />
  const { ask, sheet } = useConfirm()
  const asking = useRef(false)
  // Accept (ORD-4): its own press, failure and key. A retry of the same press sends the same Idempotency-Key; once a press
  // has a final outcome (recorded, or refused with nothing to retry), the next press is a new one with a new key.
  const [accepting, setAccepting] = useState(false)
  const acceptPress = useRef(0)
  const [acceptError, setAcceptError] = useState<Failure | null>(null)
  const [acceptedNow, setAcceptedNow] = useState(false)
  // The acceptance just recorded, said at once; the acceptor's name (SX-9) fills in once read, never held back for it.
  const [justAccepted, setJustAccepted] = useState<{ acceptance: PharmacistAcceptance | null; already: boolean; at: number } | null>(null)
  // Pharmacy's reason for refusing to take it on (409 withdrawnReason), said in the "Not dispensable" notice.
  const [withdrawnReason, setWithdrawnReason] = useState<string | null>(null)
  const acceptKey = useAttemptKey()
  const { form, name: drugName, strength } = drugOf(item)
  const missing = doseMissing(item)
  // How much the prescriber said to hand over, when sent: the form starts with it, and the pharmacist confirms it (D9).
  const prescribed = prescribedQuantity(item)
  const label = labelText(item, form)
  const steps: ReadonlyArray<{ key: CheckStep; text: ReactNode }> = [
    { key: 'picked', text: <>Picked <strong>{item.medication.display}</strong>: the right medicine and strength</> },
    { key: 'counted', text: 'Counted the quantity to hand over' },
    { key: 'label', text: missing ? 'Dose and how often confirmed with the prescriber' : 'Label written and checked with the patient' },
  ]

  async function submit(event: FormEvent<HTMLFormElement>, reverse = false) {
    event.preventDefault()
    // The button stays focusable while the request runs; a second press does nothing.
    if (busy || accepting || asking.current) return
    setError(''); setSuccess(''); setJustAccepted(null); problems.clear()
    if (!reverse) {
      const left = steps.find(step => !ticked.has(step.key))
      if (left) return problems.refuse(checklistId, 'Tick each step once it’s done.', `${checklistId}-${left.key}`)
    }
    const data = new FormData(event.currentTarget)
    const reason = String(data.get('reason') ?? '').trim()
    if (reason.length < 8) return problems.refuse(reverse ? `pharmacy-reversal-${item.id}` : `pharmacy-reason-${item.id}`, 'Enter a reason of at least 8 characters.')
    const typed = String(data.get('quantity') ?? '')
    const wrong = reverse ? null : amountProblem(typed)
    if (wrong) return problems.refuse(`pharmacy-quantity-${item.id}`, wrong)
    const quantity = typedNumber(typed) ?? 0
    const unit = String(data.get('unit') ?? '').trim()
    const wrongQuantity = reverse ? '' : quantityProblem(quantity)
    if (wrongQuantity) return problems.refuse(`pharmacy-quantity-${item.id}`, wrongQuantity)
    if (!reverse && !unit) return problems.refuse(`pharmacy-unit-${item.id}`, QUANTITY_AND_UNIT)
    asking.current = true
    let confirmed = false
    try {
      confirmed = await ask(reverse
        ? { subject: banner, effect: `Reverse the dispensing of ${item.medication.display} for ${name}?`, confirmLabel: 'Reverse dispensing',
          undo: 'The dispensing is marked reversed in the record. It can’t be dispensed again on this prescription. The stock count does not change: if the medicine came back to the shelf, correct the count on the Stock page.' }
        : { subject: banner, effect: `Dispense ${String(quantity).replace(/^\./, '0.')} ${unit} of ${item.medication.display} to ${name}?`, confirmLabel: 'Dispense',
          undo: 'If this was a mistake, you can reverse the dispensing afterwards.' })
    } finally { asking.current = false }
    if (!confirmed) return
    setBusy(true)
    onBusy(true)
    try {
      if (reverse) {
        if (!item.dispensing) throw new PlainError('No dispensing is available to reverse.')
        const current = await staffApi.dispensing(facilityId, item.dispensing.id)
        await staffApi.reverseDispensing(facilityId, current.id, current.version, reason)
        setDone(null)
        setSuccess('Dispensing reversal recorded.')
        focus(title, true)
        await onChanged()
        focus(title, true)
      } else {
        await staffApi.dispense(facilityId, item, quantity, unit, reason)
        setSuccess('Dispensing recorded.')
        // The pick view goes now, so focus goes to what was done in the same update, not once the list is read again.
        setDone({ quantity, unit })
        focus(doneId, true)
        await onChanged()
        focus([doneId, title], true)
      }
    } catch (caught) {
      if (!reverse && isHidApiError(caught) && caught.code === 'PHARMACY_PRESCRIPTION_NOT_DISPENSABLE') {
        // Its dispensing form goes, so the work continues at the prescription.
        onUndispensable()
        focus(title, true)
      } else setError(failureOf(caught))
    }
    finally { setBusy(false); onBusy(false) }
  }

  /**
   * Accept (INTERFACE_CONTRACT ORD-4): "Accepted by <name> 10:52", or "Already accepted by <name> 10:52" when someone
   * had, said at once and named from SX-9 when that answers (staffName; with none, "Accepted 10:52"), then the list is
   * read again; the name read never holds back the line, the focus or the reload. A 409
   * PHARMACY_PRESCRIPTION_NOT_DISPENSABLE says why by its withdrawnReason, then reloads; an answer that could not be read
   * may be recorded, so it reloads too; anything else says Accept's own sentence (acceptFailure) or what Dispense says.
   */
  async function accept() {
    if (accepting || busy) return
    setAcceptError(null); setError(''); setSuccess(''); setJustAccepted(null)
    setAccepting(true)
    onBusy(true)
    let final = true
    try {
      const answer = await staffApi.acceptPharmacyWorkItem(facilityId, item,
        acceptKey(JSON.stringify([facilityId, item.id, item.version, acceptPress.current])))
      // Recorded: said now, with the name added when SX-9 answers (justAcceptedBy), so a slow name read holds nothing back.
      setAcceptedNow(true)
      setJustAccepted({ acceptance: answer.pharmacistAcceptance ?? null, already: answer.alreadyAccepted === true, at: Date.now() })
      focus(title, true)
      await onChanged()
      focus(title, true)
    } catch (caught) {
      if (isHidApiError(caught) && caught.code === 'PHARMACY_PRESCRIPTION_NOT_DISPENSABLE') {
        setWithdrawnReason(caught.withdrawnReason)
        onUndispensable()
        focus(title, true)
        await onChanged()
      } else {
        const failure = acceptFailureOf(caught, work => pharmacyRefusalText(work, facility, permissions))
        final = !failure.retry
        setAcceptError(failure)
        if (isHidApiError(caught) && caught.code === 'INVALID_RESPONSE') await onChanged()
      }
    }
    finally {
      if (final) acceptPress.current += 1
      setAccepting(false); onBusy(false)
    }
  }

  // On work from another facility the services refuse a write once its order is closed (item 3, B3): the action goes.
  const closed = routeClosedForWork(item.orderRoute)
  const mayDispense = permissions.includes('pharmacy.dispensing.create')
  // Withdrawn by the prescribing team before it was dispensed (0133, ORD-2): Dispense answers 409, so it is never
  // offered; it is not dispensable from the start, as one Pharmacy refused is.
  const withdrawn = withdrawnReasonOf(item)
  const notWorkable = undispensable || withdrawn !== null
  const canDispense = !closed && !item.dispensing && !notWorkable && mayDispense
  const canReverse = !closed && Boolean(item.dispensing && !item.dispensing.reversed && permissions.includes('pharmacy.dispensing.reverse') && permissions.includes('pharmacy.dispensing.read'))
  const route = item.orderRoute
  const ordering = route?.orderingFacilityName ?? 'The ordering facility'
  const cannotComplete = cannotCompleteOffered(route, permissions, 'pharmacy', useCannotCompleteServed())
  const ending = wrongPatientOffered(route, permissions, 'pharmacy')
  const status = statusOf(item, notWorkable)
  // Only on a received item, to a member who may accept (ORD-4); never on a closed order.
  const canAccept = !closed && !acceptedNow && permissions.includes(ACCEPT_PERMISSION) && acceptable(item, notWorkable)
  // Who accepted it, by name, asked only when there is an acceptance to show beside the status.
  const acceptor = useAcceptorName(staffName, item.pharmacyStep === 'accepted' ? item.pharmacistAcceptance?.acceptedByMembershipId : null)
  const step = stepText(item, Date.now(), acceptor)
  const justAcceptedBy = useAcceptorName(staffName, justAccepted?.acceptance?.acceptedByMembershipId)
  const statusLine = justAccepted ? acceptedText(justAccepted.acceptance, justAccepted.already, justAccepted.at, justAcceptedBy) : success
  // Classic's reversal form (Operations.tsx PharmacyAction), shown on the record as classic shows it, with no button to
  // open it first (parity 3.3-70); set apart under Other actions, and confirmed against the patient (Q142 B).
  const reversing = canReverse
  // Point of care: the bill as the payment step last left it (paid or set to follow), else as the work item carries it.
  const [cleared, setCleared] = useState<NonNullable<WorkItemBill> | null>(null)
  // The bill as Take payment at the counter last left it, until the work item's own summary has moved on.
  const [taken, setTaken] = useState<ReadonlyMap<string, TakenBill>>(() => new Map())
  const bill = cleared ?? billNow(billOf(item), taken)
  const waitsForPayment = canDispense && !done && paysFirst(settings, 'pharmacy') && billHoldsWork(bill)
  // Take payment at the counter (2A), never in the way of dispensing: on a prescription whose bill is owing, drawn only
  // where the work item carries its bill (Pharmacy sends it on the facility's own prescriptions, not on referred ones),
  // to a role that records payments, where the payment setup the facility answered has the counter take payment (counter
  // or either). Where it says the cashier, or before it is read, nothing is offered.
  const takeHere = !waitsForPayment && !item.orderRoute && billOwing(bill) && counterTakesPayment(settings, permissions)
  const [paying, setPaying] = useState(false)
  // The bill as the payment drawer saved it, until the drawer closes on its receipt.
  const paidInDrawer = useRef<Bill | null>(null)
  const billRow = `pharmacy-${item.id}-bill`
  const stock = stockOf(item)
  const outOfStock = canDispense && !done && stock !== null && stock.onHand <= 0
  // Stock is a point-of-care page, shown only where its routes may answer (commerce/served.ts).
  const canReceiveStock = pointOfCareOpen(facilityId) && permissions.includes('pharmacy.stock.manage')
  const paymentHeading = `pharmacy-${item.id}-payment`

  function tick(step: CheckStep, on: boolean) {
    problems.clear()
    setTicked(current => {
      const nextSet = new Set(current)
      if (on) nextSet.add(step)
      else nextSet.delete(step)
      return nextSet
    })
  }

  /** A control's id, validity and descriptions while its field is refused. */
  function control(id: string, hint = false) {
    const refused = problems.error(id) !== undefined
    const describedBy = [refused ? `${id}-error` : '', hint ? `${id}-hint` : ''].filter(Boolean).join(' ')
    return { id, 'aria-invalid': refused || undefined, 'aria-describedby': describedBy || undefined }
  }

  const failure = error ? <div className="hid-ehr-dept-pharmacy-error" role="alert">{error}</div> : null

  // The drug, large, as the picking view and the done state lead with it.
  const drug = <div className="@container"><div className="flex flex-col items-start gap-4 @xs:flex-row">
    <DrugTile form={form} size="lg" />
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1.5">
        <Badge size="sm" tone={queueTone(status)}>{statusWord(status)}</Badge>
        {step ? <Badge size="sm" tone="neutral">{step}</Badge> : null}
        {isUrgent(item.priority) ? <PriorityBadge priority={item.priority} /> : null}
      </span>
      {/* The page's heading names the medicine as prescribed; this says what to look for on the shelf. */}
      <p className="m-0 text-[0.8125rem] font-medium text-ink-3">Pick</p>
      <p className="m-0 text-[1.25rem] font-semibold leading-tight text-ink break-words"><Breakable text={drugName} /></p>
      <p className="m-0 text-[1rem] font-medium text-ink-2">{[strength, FORM_WORD[form], routeLabel(item.routeCode) ?? item.routeCode?.trim()].filter(Boolean).join(' · ')}</p>
      <p className="m-0 text-[0.8125rem] text-ink-3">{item.pharmacyStep ? 'Received' : 'Accepted'} {dateText(item.acceptedAt)}</p>
      {stock || (bill !== undefined && !waitsForPayment) ? <div id={billRow} tabIndex={-1} className="mt-1 flex flex-wrap items-center gap-2 outline-none">
        {stock ? <StockLine stock={stock} /> : null}
        {bill !== undefined && !waitsForPayment ? <BillBadge bill={bill} /> : null}
        {takeHere ? <Button size="sm" icon={Wallet} onClick={() => setPaying(true)}>Take payment</Button> : null}
      </div> : null}
    </div>
  </div></div>

  const doneCard = done && <Card className="ring-success/40">
    <div className="flex flex-col items-center gap-3 px-5 py-8 text-center">
      <span className="inline-flex size-14 items-center justify-center rounded-full bg-success-soft text-success-ink"><CircleCheck className="size-8" aria-hidden /></span>
      <h2 id={doneId} tabIndex={-1} className="m-0 text-title-1 text-ink outline-none">Dispensed</h2>
      <p className="m-0 max-w-md text-body text-ink-2">
        <Value value={done.quantity} unit={done.unit} /> of <strong className="text-ink">{item.medication.display}</strong> handed to <strong className="text-ink">{name}</strong>.
      </p>
      <div className="mt-2 flex w-full max-w-sm flex-col gap-2">
        {next && onNext
          ? <Button variant="primary" size="lg" block iconRight={ArrowRight} onClick={onNext}>Next prescription</Button>
          : <p className="m-0 text-[0.8125rem] text-ink-3">Nothing else is waiting to dispense.</p>}
        {next ? <p className="m-0 text-[0.8125rem] text-ink-3">Next: {next}</p> : null}
        {onBack ? <Button variant={next ? 'secondary' : 'primary'} size={next ? 'md' : 'lg'} block onClick={onBack}>Back to list</Button> : null}
      </div>
    </div>
  </Card>

  // Nothing on the shelf: dispensing would be refused (409 OUT_OF_STOCK), so the next step is said instead.
  const empty = outOfStock && <Card className="ring-danger/40">
    <CardHeader as="h2" title="Out of stock" icon={PackageX} iconTone="danger" titleId={`pharmacy-${item.id}-stock`}
      description={`None on the shelf${stock ? ` (0 ${stock.unit})` : ''}.`} />
    <div className="flex flex-col gap-3 p-5">
      <p className="m-0 text-body text-ink">Tell the patient now. {route
        ? `If it won’t be in soon, say you can’t complete it, so ${ordering} can send it elsewhere.`
        : 'Receive stock if it has just come in, or advise them to buy it at another pharmacy.'}</p>
      <FormActions sticky={false}>
        {cannotComplete && route ? <Button onClick={() => focus(`pharmacy-${item.id}-cannot-complete-open`)}>Can’t complete this order</Button> : null}
        {canReceiveStock ? <Button variant="primary" size="lg" icon={PackagePlus} to="/provider/pharmacy/stock/receive">Receive stock</Button> : null}
      </FormActions>
    </div>
  </Card>

  // Payment first (POINT_OF_CARE_SPEC §3): the payment step stands where Dispense would, until paid or set to follow.
  const payment = waitsForPayment && !outOfStock && bill && settings && <PaymentStep facilityId={facilityId} summary={bill}
    settings={settings} permissions={permissions} subject={banner} verb="dispense" headingId={paymentHeading}
    onCleared={summary => { setCleared(summary); focus(`${checklistId}-picked`, true) }} />

  const pick = canDispense && !done && !waitsForPayment && !outOfStock && <Card>
    <CardHeader as="h2" title="Pick and hand over" description="Tick each step as you do it." />
    <form id={`pharmacy-dispense-${item.id}`} aria-label="Dispense" noValidate onSubmit={event => void submit(event)} className="@container flex flex-col gap-5 p-5">
      {cleared ? <PaidLine summary={cleared} /> : null}
      <fieldset id={checklistId} className="m-0 flex flex-col gap-2 border-0 p-0" aria-describedby={problems.error(checklistId) !== undefined ? `${checklistId}-error` : undefined}>
        <legend className="mb-2 p-0 text-[0.8125rem] font-medium text-ink-2">Checklist</legend>
        {steps.map(step => {
          const on = ticked.has(step.key)
          return <label key={step.key} htmlFor={`${checklistId}-${step.key}`}
            className={cx('flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 ring-1 ring-inset transition-colors',
              on ? 'bg-success-soft ring-success/40' : 'bg-surface ring-line-strong hover:bg-subtle')}>
            <input id={`${checklistId}-${step.key}`} type="checkbox" checked={on} onChange={event => tick(step.key, event.target.checked)}
              className="m-0 size-6 shrink-0 cursor-pointer accent-[var(--color-success)]" />
            <span className="min-w-0 text-[0.9375rem] text-ink break-words">{step.text}</span>
          </label>
        })}
        {problems.error(checklistId) !== undefined ? <p id={`${checklistId}-error`} className="hid-ehr-error m-0">{problems.error(checklistId)}</p> : null}
      </fieldset>

      <div className="rounded-lg bg-subtle px-4 py-3">
        <p className="m-0 text-[0.75rem] font-semibold tracking-[.06em] text-ink-3 uppercase">On the label</p>
        {label
          ? <p className="m-0 mt-1 text-[1.0625rem] font-medium leading-snug text-ink break-words">{label}</p>
          : <p className="m-0 mt-1 inline-flex items-start gap-1.5 text-[0.9375rem] font-medium text-warn-ink"><TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            {DOSE_MISSING}. Ask the prescriber for the dose with its unit and how often before you hand it over.</p>}
      </div>

      <div className="grid gap-3 @md:grid-cols-2">
        <ActionField id={`pharmacy-quantity-${item.id}`} label="Quantity to hand over" error={problems.error(`pharmacy-quantity-${item.id}`)}
          hint={prescribed ? 'Filled in from the prescription. Check it before you hand it over. The whole amount: part of a dispensing can’t be recorded.'
            : 'The whole amount. Part of a dispensing can’t be recorded.'}>
          <EhrInput name="quantity" type="text" inputMode="decimal" autoComplete="off" required
            defaultValue={prescribed ? String(prescribed.quantity) : undefined} {...control(`pharmacy-quantity-${item.id}`, true)} />
        </ActionField>
        <ActionField id={`pharmacy-unit-${item.id}`} label="Unit" error={problems.error(`pharmacy-unit-${item.id}`)}
          hint={doseText(item) ? `Dose: ${doseText(item)}` : undefined}>
          <EhrInput name="unit" maxLength={80} defaultValue={prescribed?.unit ?? item.doseUnit ?? ''} required {...control(`pharmacy-unit-${item.id}`, Boolean(doseText(item)))} />
        </ActionField>
      </div>
      {/* Empty, as today's portal has it: the reason kept in the record is one the pharmacist typed, never a stock phrase. */}
      <ActionField id={`pharmacy-reason-${item.id}`} label="Reason" error={problems.error(`pharmacy-reason-${item.id}`)}
        hint="In your own words, at least 8 characters. It’s kept in the record.">
        <EhrTextarea name="reason" rows={2} minLength={8} maxLength={500} required {...control(`pharmacy-reason-${item.id}`, true)} />
      </ActionField>
      {/* Whenever Pharmacy names the patient: on work from another facility, and on own work with its patient card (0106). */}
      {item.patient && <p className="hid-ehr-dept-muted m-0">{handOverCheckText(item.patient.fullName)}</p>}
      {failure}
      {/* The one main action, at the bottom where the thumb is, full width on a phone. */}
      <FormActions sticky={false}>
        <Button type="submit" variant={canAccept ? 'secondary' : 'primary'} size="lg" icon={busy ? undefined : Check} aria-busy={busy || undefined} aria-disabled={busy || undefined}
          className="hid-ehr-dept-pharmacy-busy @sm:min-w-56">{busy ? 'Saving…' : 'Dispense'}</Button>
      </FormActions>
    </form>
  </Card>

  // Accept leads, then Dispense (ORD-4 screen notes): a dispensing accepts it too, so Dispense stays offered below.
  const acceptCard = canAccept && !done && <Card>
    <CardHeader as="h2" title="Accept this prescription" titleId={`pharmacy-${item.id}-accept`}
      description="Lets the prescriber see that Pharmacy has taken it on. You can also dispense it straight away." />
    <div className="flex flex-col gap-3 p-5">
      {acceptError ? <div className="flex flex-col gap-1">
        <div className="hid-ehr-dept-pharmacy-error" role="alert">{acceptError.text}</div>
        {acceptError.retry ? <small className="hid-ehr-dept-pharmacy-footnote">Try again with the same button: it won’t be recorded twice.</small> : null}
      </div> : null}
      <FormActions sticky={false}>
        <Button variant="primary" size="lg" icon={accepting ? undefined : Check} aria-busy={accepting || undefined} aria-disabled={accepting || undefined}
          className="hid-ehr-dept-pharmacy-busy @sm:min-w-56" onClick={() => void accept()}>{accepting ? 'Saving…' : 'Accept'}</Button>
      </FormActions>
    </div>
  </Card>

  const otherActions = (canReverse || ending) && <Card>
    <CardHeader as="h2" title="Other actions" titleId={`pharmacy-${item.id}-actions`} />
    <div className="flex flex-col gap-3 p-5">
      {reversing && <form id={`pharmacy-reverse-${item.id}`} className="flex flex-col gap-3" aria-label="Reverse dispensing" noValidate
        onSubmit={event => void submit(event, true)}>
        <ActionField id={`pharmacy-reversal-${item.id}`} label="Reversal reason" error={problems.error(`pharmacy-reversal-${item.id}`)}>
          <EhrTextarea name="reason" rows={3} minLength={8} maxLength={500} required {...control(`pharmacy-reversal-${item.id}`)} />
        </ActionField>
        {failure}
        <EhrButton type="submit" variant="secondary" busy={busy}>{busy ? 'Recording…' : 'Reverse dispensing'}</EhrButton>
      </form>}
      {ending && <DeptEmbedded className="hid-ehr-dept-pharmacy-endings"><OrderEndingActions base={`pharmacy-${item.id}`}
        service="pharmacy" facilityId={facilityId} route={{ id: route.id, version: route.version, reference: route.reference }}
        title={item.medication.display} patient={item.patient?.fullName ?? null} ordering={ordering}
        dispensed={Boolean(item.dispensing && !item.dispensing.reversed)} cannotComplete={cannotComplete ? { accession: false } : null}
        onReread={(mode, text) => onReread(route.id, mode, text)}
        onWrongPatientEnded={result => onEnded({ service: 'pharmacy', title: item.medication.display, reference: route.reference,
          patient: item.patient?.fullName ?? null, ordering, result, dateOfBirthOnly: false })}
        onNotCompleted={(result, reason) => onNotCompleted({ service: 'pharmacy', title: item.medication.display,
          reference: route.reference, patient: item.patient?.fullName ?? null, ordering, reason, priority: null, result })} /></DeptEmbedded>}
    </div>
  </Card>

  // Why nothing can be dispensed here, said where the Dispense button would be.
  const blocked = !canDispense && !done && !item.dispensing && <Card>
    <div className="flex flex-col gap-3 p-5">
      {notWorkable
        ? <DeptNotice tone="critical" role="alert" title="Not dispensable">{withdrawnReason !== null ? withdrawnText(withdrawnReasonFrom(withdrawnReason))
          : withdrawn ? withdrawnText(withdrawn) : notDispensableText(item)}</DeptNotice>
        : closed ? <DeptNotice tone="caution" title="This order is closed">No more work can be recorded on it.</DeptNotice>
          : !mayDispense ? <DeptNotice title="You can’t dispense here">Your role can see prescriptions but not dispense them. Ask a pharmacist.</DeptNotice>
            : null}
      {onBack ? <Button onClick={onBack} className="self-start">Back to list</Button> : null}
    </div>
  </Card>

  // Changed by the prescribing team after it was dispensed (Q132 A, 0148): said next to the dispensing or its reversal, in
  // amber, with when and the next step. The status stays Dispensed or Reversed, and there is no Dismiss or Seen.
  const changedAfter = changedAfterOf(item)
  const handedOver = item.dispensing && !done && <Card>
    <div className="flex flex-col gap-3 p-5">
      <div className="flex items-center gap-3">
        <CircleCheck className={cx('size-6 shrink-0', item.dispensing.reversed ? 'text-ink-3' : 'text-success-ink')} aria-hidden />
        <p className="m-0 text-body text-ink">{item.dispensing.reversed
          ? 'This dispensing was reversed. A new prescription is needed to dispense it again.'
          : 'Already dispensed. Nothing more to do unless it needs reversing.'}</p>
      </div>
      {changedAfter && <DeptNotice id={`pharmacy-${item.id}-changed`} tone="caution" variant="banner" title={changedAfter.text}>
        {[changedAfter.when ? `${changedAfter.when}.` : '', CONTACT_PATIENT].filter(Boolean).join(' ')}</DeptNotice>}
    </div>
  </Card>

  return <div className="flex flex-col gap-4">
    {/* Who the medicine is for, in the same place on every record. */}
    {banner}
    {said && route && <DeptNotice id={`pharmacy-${item.id}-said`} tone="critical" role="alert" tabIndex={-1}>{said}</DeptNotice>}
    <RoutedWorkPaused items={[item]} crossFacilityWork={crossFacilityWork} receives={holds} />
    <div className="grid gap-4 @4xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] @4xl:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        {doneCard}
        {!done && <Card className="p-5">{drug}</Card>}
        {/* The medicines read from the patient's paper records, before anything is dispensed, for a role that may read them. */}
        {!done && permissions.includes(IMPORTS_PERMISSION.pharmacy)
          ? <ImportedFromPaper key={`${facilityId}:${item.patientId}`} kind="pharmacy" facilityId={facilityId} patientId={item.patientId} /> : null}
        {empty}
        {payment}
        {acceptCard}
        {pick}
        {blocked}
        {handedOver}
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <Card>
          <CardHeader as="h2" title="Prescription" />
          <div className="p-5"><DeptFacts facts={recordFacts(item, status)} />
            {route && <div className="hid-ehr-dept-pharmacy-route"><RoutedWorkLines route={route} /></div>}</div>
        </Card>
        {/* Its prescription sheets, beside the prescription, once the backend serves them (dormant until then): never
            written once its order from another facility has closed. */}
        <WorkItemDocuments kind="pharmacy" facilityId={facilityId} workItemId={item.id} patientId={item.patientId}
          permissions={permissions} writable={!closed} />
        {otherActions}
      </div>
    </div>
    {sheet}
    {/* Take payment at the counter: once the drawer closes on its receipt, the badge says what the bill now is, and focus
        stays by it when the button has gone. */}
    <TakePayment open={paying && Boolean(bill)} bill={bill ?? null} onPaid={next => { paidInDrawer.current = next }}
      onClose={() => {
        setPaying(false)
        const next = paidInDrawer.current
        paidInDrawer.current = null
        if (!next) return
        const listed = billOf(item)
        if (listed) setTaken(new Map([[listed.billId, { before: listed, after: summaryOf(next) }]]))
        focus(billRow, true)
      }} />
    {/* Mounted throughout, so what was recorded is announced. */}
    <div id={`pharmacy-status-${item.id}`} role="status">{statusLine && !done && <p className="hid-ehr-dept-pharmacy-success">{statusLine}</p>}
      {done ? <span className="sr-only">{statusLine}</span> : null}</div>
  </div>
}

import { formatDateTime, formatTime, lagosDay } from '@hid/ui/display'
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { HidApiError, isHidApiError } from '@hid/http'
import { CheckCheck, Droplet, FlaskConical, History, PackageCheck, Play, RotateCcw, Save, Square, X } from 'lucide-react'
import { Segmented } from '../../../kasuwa/interactive'
import { ConfirmSheet, FormActions, Value } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, DescriptionList, Field, Input, Select, Textarea } from '../../../kasuwa/ui'
import {
  staffApi, type LabAbnormalFlag, type LabAccession, type LabExecution, type LabResult, type LabResultRevision, type LabResultValue, type LabSpecimen,
  type LabWorkItem,
} from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { sampleCheckText } from '../../../staff/orderRoutes'
import { sameScientistCheck } from '../../../staff/labRevisions'
import { isWithdrawn, WITHDRAWN, withdrawnVersion } from '../../../staff/labWithdrawal'
import { hasComma, typedNumber } from '../../../typedNumber'
import { BILLING_WORDS } from '../commerce/api'
import { errorText, STEP_REFUSALS } from '../parts/errors'
import { dateText } from '../parts/format'
import {
  ABNORMAL_FLAGS, ACCESSION_WORDS, accessionCreatedText, changedMeanwhile, DECISION_WORDS, EXECUTION_WORDS, FLAG_WORDS, flagFromRange, flagLevel, labResultsReadDoubt,
  noFlagBecause, reasonLength, reasonProblem, RESULT_WORDS, revisionText, SPECIMEN_WORDS, typedResult,
} from './labText'

/*
 * The lab's steps on one request, each the one thing to do at its stage, in the shared parts: register the sample (the
 * accession), collect it, receive it, start and finish the test, enter the result, then check and release it. Every
 * request and permission is the Laboratory page's (staffApi); a save that names the patient is confirmed against them
 * first (wrong-patient prevention). A refusal is said where the step is, and one that leaves access in doubt, or says that
 * the request moved on, reads the record again (`onRefused`).
 */

/** Who the request is for: their name, their banner for the confirm before a save, and whether Lab sent who they are. */
export interface LabSubject { readonly name: string; readonly banner: ReactNode; readonly named: boolean }

/** What a step was pressed on, as it was shown then: a sample, a test, or nothing yet (registering). */
export type LabStepOn = LabSpecimen | LabExecution | null

interface StepBase {
  readonly facilityId: string
  readonly permissions: readonly string[]
  readonly subject: LabSubject
  /** Work from an order another facility sent: a write it refuses as not found means the order closed. */
  readonly routed: boolean
  /** A step was saved: what to say, and the record is read again. */
  readonly onDone: (message: string, on: LabStepOn) => void
  /** A step was refused or got no answer. */
  readonly onRefused: (caught: unknown, on: LabStepOn, then?: AfterRefusal) => void
}

/** What a refused check or release asks of the page, beyond what every refused step does. */
export interface AfterRefusal {
  /** Read the record again whatever the refusal was. */
  readonly readAgain?: boolean
  /** Said for as long as the record can't be read again: the step, which would say it, isn't shown then. */
  readonly unread?: string
}

function Problem({ text }: { readonly text: string }) {
  return text ? <Alert intent="error" size="sm">{text}</Alert> : null
}

// ------------------------------------------------------------- collect --
/** A sample step's button while its request runs: unavailable (aria-disabled), not disabled, so it keeps focus; its handler ignores a press. */
const busyMark = (busy: boolean) => ({ 'aria-busy': busy || undefined, 'aria-disabled': busy || undefined })

/**
 * What a refused sample step says. Screens never repeat the server's words, so only the refusals the page words by their
 * code (errorText: a closed order, paused work, a workspace not in service, a fault between services) keep their
 * sentence, given the error without the server's message or the fields it names; anything else says the words every
 * page shares for its status (@hid/http plainErrorText: Health ID unavailable, changed meanwhile, no access…), or else
 * `fallback`.
 */
function sampleProblem(caught: unknown, fallback: string, routed: boolean) {
  if (isHidApiError(caught) && caught.code === TIME_REFUSED) return TIME_NOT_ALLOWED
  // Payment first, asked by Lab itself: said as everywhere else, not as "changed somewhere else".
  if (isHidApiError(caught) && (caught.code === 'PAYMENT_REQUIRED' || caught.code === 'PAYMENT_PENDING_CHECK')) return BILLING_WORDS[caught.code]!
  return isHidApiError(caught) ? errorText(new HidApiError(caught.status, fallback, { code: caught.code }), fallback, routed) : fallback
}

/**
 * The sample's first steps, each its own as on today's Laboratory page (staff/routes/Operations.tsx AccessionForm and
 * SpecimenAction): on a request with no accession yet, register the sample (the accession, with its type and why the
 * test is done), which needs only the right to register it; then each sample waiting is collected, confirmed against
 * the patient, each with its own note and by its own permission (a sample is rejected only once taken: TestingStep).
 */
export function CollectStep({ facilityId, permissions, subject, routed, onDone, onRefused, item, accession, defaultType, onRegistered, onListChanged }: StepBase & {
  readonly item: LabWorkItem
  readonly accession: LabAccession | null
  /** The sample the price list names for the test ("Blood, EDTA tube"), as the first guess. */
  readonly defaultType?: string | null
  /** The accession this step made: the page holds it until the record is read by its new id, so it is never made twice. */
  readonly onRegistered: (accession: LabAccession) => void
  /** Registering was refused as already done or no longer possible: the work list is read again, which shows why. */
  readonly onListChanged: () => void
}) {
  const required = accession?.specimens.filter(specimen => specimen.status === 'required') ?? []
  const rejected = accession?.specimens.filter(specimen => specimen.status === 'rejected') ?? []
  const base = { facilityId, permissions, subject, routed, onDone, onRefused }
  const test = item.testName ?? 'Lab test'
  // The check guards the step that leads to taking the sample, so it is said only to a role that can take it (register
  // it, or collect it), as today's page says it only beside Prepare accession: never beside a refusal, nor to a role that
  // can only reject a sample, which takes nothing from the person. It is said whenever Lab names the patient: on work
  // from another facility, and on own work with its patient card (0106).
  const acts = permissions.includes(accession ? 'lab.specimen.collect' : 'lab.accession.create')

  // Lab takes one accession per request and has no step to take another sample (hid-system 0019:40), so a rejected
  // sample ends this request's sampling: on an order from another facility, by ending the order; else by a new request.
  if (accession && required.length === 0) return rejected.length > 0
    ? <p className="m-0 text-[15px] text-ink-2">{routed
      ? 'The sample was rejected. Use “We can’t complete this order” below, or call the ordering facility.'
      : 'The sample was rejected. Ask the doctor who asked for the test to send a new request, so a new sample can be taken.'}</p>
    : <p className="m-0 text-[15px] text-ink-2">Nothing to collect.</p>
  return <div className="flex flex-col gap-4">
    {item.patient && acts ? <Alert intent="warning" size="sm">{sampleCheckText(item.patient.fullName)}</Alert> : null}
    {accession ? required.map(specimen => <SpecimenForm key={`${specimen.id}-${specimen.version}`} {...base} specimen={specimen}
      accessionId={accession.id} test={test} />)
      : <RegisterForm {...base} item={item} defaultType={defaultType} onRegistered={onRegistered}
        onListChanged={onListChanged} />}
  </div>
}

/** The longest reason Lab takes when a sample is registered (lab-api CreateAccessionDto). */
const ACCESSION_REASON_MAX = 500

/**
 * Classic's accession form (Operations.tsx AccessionForm): the specimen type, typed into one field with classic's
 * placeholder and no quick picks, and the clinical reason typed by the scientist. Both start empty, as on classic (parity
 * row 12); only at the demo facilities, where the price list is served, the type starts with the price list's guess.
 */
function RegisterForm({ facilityId, permissions, routed, onDone, onRefused, item, defaultType, onRegistered, onListChanged }: StepBase & {
  readonly item: LabWorkItem; readonly defaultType?: string | null
  readonly onRegistered: (accession: LabAccession) => void; readonly onListChanged: () => void
}) {
  const [type, setType] = useState(defaultType ?? '')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<{ type?: string; reason?: string }>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  if (!permissions.includes('lab.accession.create')) return <p className="m-0 text-[15px] text-ink-2">Your role can’t register samples. Ask a colleague who can.</p>

  async function register(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    // Classic's one message, said at the first field left empty.
    const unexplained = reasonProblem(reason, ACCESSION_WORDS.missing)
    const found: typeof errors = !type.trim() ? { type: ACCESSION_WORDS.missing } : unexplained ? { reason: unexplained } : {}
    setErrors(found); setProblem('')
    const first = found.type ? 'lab-collect-type' : found.reason ? 'lab-collect-reason' : null
    if (first) { document.getElementById(first)?.focus(); return }
    // Registering takes nothing from the person: the patient is checked when each sample is collected.
    setBusy(true)
    try {
      const accession = await staffApi.createLabAccession(facilityId, item.id, type.trim(), reason.trim())
      onRegistered(accession)
      onDone(accessionCreatedText(accession.accessionNumber), null)
    } catch (caught) {
      setProblem(sampleProblem(caught, ACCESSION_WORDS.failed, routed))
      onRefused(caught, null)
      // A conflict: a colleague registered it, an earlier press's answer was lost, or the order closed. Trying again
      // fails the same way, so the list is read again: a sample registered elsewhere then opens here.
      if (isHidApiError(caught) && caught.status === 409) onListChanged()
    } finally { setBusy(false) }
  }

  return <form className="@container flex flex-col gap-4" noValidate onSubmit={event => void register(event)}>
    <Field label={ACCESSION_WORDS.type} htmlFor="lab-collect-type" error={errors.type} errorId="lab-collect-type-error">
      <Input id="lab-collect-type" value={type} maxLength={240} autoComplete="off" className="h-11" placeholder="Blood, urine, swab…"
        aria-invalid={errors.type ? true : undefined} aria-describedby={errors.type ? 'lab-collect-type-error' : undefined}
        onChange={event => { setType(event.target.value); setErrors({}) }} />
    </Field>
    <Field label={ACCESSION_WORDS.reason} htmlFor="lab-collect-reason" error={errors.reason} errorId="lab-collect-reason-error">
      <Textarea id="lab-collect-reason" rows={2} maxLength={ACCESSION_REASON_MAX} value={reason}
        aria-invalid={errors.reason ? true : undefined} aria-describedby={errors.reason ? 'lab-collect-reason-error' : undefined}
        onChange={event => { setReason(event.target.value); setErrors({}) }} />
    </Field>
    <Problem text={problem} />
    {/* Marked busy, not disabled, as on today's page: focus stays on it while it runs, a second press does nothing, and a
        refusal is read beside it. */}
    <FormActions sticky={false}><Button type="submit" variant="primary" size="lg" icon={Droplet} {...busyMark(busy)}>{busy ? ACCESSION_WORDS.creating : ACCESSION_WORDS.button}</Button></FormActions>
  </form>
}

// ------------------------------------------------------------- testing --
/**
 * One sample in testing: receive it (or reject it), start its test, or finish the test running on it. A sample still
 * waiting beside one already taken (an accession of several) keeps its own collect step here.
 */
export function TestingStep({ facilityId, permissions, subject, routed, onDone, onRefused, specimen, accessionId, executions, executionsRead, test }: StepBase & {
  readonly specimen: LabSpecimen; readonly accessionId: string
  readonly executions: readonly LabExecution[]; readonly executionsRead: boolean
  readonly test?: string
}) {
  const running = executions.find(execution => execution.status === 'in_progress')
  const header = <SpecimenLine specimen={specimen} status={specimen.status === 'collected' ? 'Collected' : running ? 'Testing' : 'Received'} />
  const base = { facilityId, permissions, subject, routed, onDone, onRefused }
  if (specimen.status === 'required' || specimen.status === 'collected') return <SpecimenForm {...base} specimen={specimen} accessionId={accessionId} test={test} />
  if (running) return <div className="flex flex-col gap-3">{header}<FinishForm {...base} execution={running} /></div>
  if (specimen.status === 'received' && (executions.length === 0 || !executionsRead)) return <div className="flex flex-col gap-3">{header}<StartForm {...base} specimen={specimen} /></div>
  return header
}

/** A sample's type, number and where it is. `labelId`: its type and number name the sample's own step (`${labelId}-type`, `-number`). */
function SpecimenLine({ specimen, status, labelId }: { readonly specimen: LabSpecimen; readonly status: string; readonly labelId?: string }) {
  return <p className="m-0 flex flex-wrap items-center gap-2 text-[15px] text-ink">
    <FlaskConical className="size-4 text-ink-3" aria-hidden />
    <span id={labelId && `${labelId}-type`} className="font-medium">{specimen.specimenType}{labelId ? <span className="sr-only">,</span> : null}</span>
    <span className="text-ink-3 tabular">Tube <span id={labelId && `${labelId}-number`}>{specimen.specimenIdentifier}</span></span>
    <Badge size="sm">{status}</Badge>
  </p>
}

/**
 * Each sample's custody step, by its status, as on today's Laboratory page (SpecimenAction): one waiting is collected,
 * confirmed against the patient, and one collected is received, or rejected instead, with why. Lab rejects only a sample
 * already taken (required to collected, then collected to received or rejected: hid-system 0019:184-185), so one not yet
 * taken offers no Reject. Each action has its own permission and its own note, so one sample's note is never sent for
 * another.
 */
const CUSTODY_STEP = {
  required: {
    action: 'collect', permission: 'lab.specimen.collect', badge: 'To collect', field: SPECIMEN_WORDS.notes, fieldId: 'lab-collect-notes', placeholder: undefined,
    maxLength: 1000, button: SPECIMEN_WORDS.collect, icon: Droplet, done: SPECIMEN_WORDS.collected,
    cant: 'Your role can’t collect samples. Ask a colleague who can.',
  },
  collected: {
    action: 'receive', permission: 'lab.specimen.receive', badge: 'Collected', field: SPECIMEN_WORDS.notes, fieldId: 'lab-receive', placeholder: 'Good',
    maxLength: 500, button: SPECIMEN_WORDS.receive, icon: PackageCheck, done: SPECIMEN_WORDS.received,
    cant: 'Your role can’t receive samples. Ask a colleague who can.',
  },
} as const

/** Older than this, a sample isn't used again: the year was mistyped (a date field keeps "26" as the year 26). */
const TAKEN_DAYS_MAX = 365
const oldestTaken = () => Date.now() - TAKEN_DAYS_MAX * 24 * 60 * 60 * 1000

/** The moment of a time typed into TakenField, which is Nigeria's; '' where none was. */
export const takenMoment = (taken: string) => taken && `${taken}:00+01:00`

/** What is wrong with the time typed into the TakenField `id`, or ''. */
export function takenProblem(id: string, taken: string): string {
  const at = Date.parse(takenMoment(taken))
  // A field filled in by half reads as empty, which would send the time of this press.
  if ((document.getElementById(id) as HTMLInputElement | null)?.validity.badInput) return 'Enter the date and the time, or clear both.'
  if (!taken) return ''
  if (!(at <= Date.now())) return 'This time is still to come. Enter when the sample was taken. If it is right, check the date and time of this computer.'
  return at < oldestTaken() ? 'This is more than a year ago. Check the year.' : ''
}

/** Lab refuses a time typed that can't be true by its own clock: met where this device's date is wrong, as takenProblem goes by that. */
export const TIME_REFUSED = 'SAMPLE_TIME_NOT_ALLOWED'
const CHECK_THE_TIME = 'Check the date you typed, and the date and time of this computer.'
export const TIME_NOT_ALLOWED = `The time of this sample can’t be right, so nothing was saved. ${CHECK_THE_TIME}`
/** The same for a new request: the sample is registered by then, and others may be saved. */
export const timeNotAllowedFor = (test: string) => `The time of the sample for ${test} can’t be right, so it wasn’t saved. ${CHECK_THE_TIME}`

/** From this many days back the date is asked about, and nobody is stopped: a late entry from paper is true. */
const TAKEN_DAYS_ASKED = 7
function takenDaysAgo(taken: string): number | null {
  const at = Date.parse(takenMoment(taken))
  const days = Math.floor((Date.now() - at) / (24 * 60 * 60 * 1000))
  return days >= TAKEN_DAYS_ASKED && at >= oldestTaken() ? days : null
}

/** When a sample taken before now was taken: one used again for a new request. */
export function TakenField({ id, label = 'When it was taken', value, error, onChange }: {
  readonly id: string; readonly label?: string; readonly value: string; readonly error?: string; readonly onChange: (taken: string) => void
}) {
  const days = takenDaysAgo(value)
  return <Field label={label} htmlFor={id} optional error={error} errorId={`${id}-note`} hint={days ? <strong className="font-medium text-ink">That is {days} days ago. Is the date right?</strong>
    : 'Only for a sample taken earlier. Leave it empty if you take it now.'} hintId={`${id}-note`}>
    <Input id={id} type="datetime-local" value={value} min={`${lagosDay(oldestTaken())}T00:00`} max={`${lagosDay()}T${formatTime(Date.now())}`} className="h-11"
      aria-invalid={error ? true : undefined} aria-describedby={`${id}-note`} onChange={event => onChange(event.target.value)} />
  </Field>
}

function SpecimenForm({ facilityId, permissions, subject, routed, onDone, onRefused, specimen, accessionId, test = 'Lab test' }: StepBase & {
  readonly specimen: LabSpecimen; readonly accessionId: string; readonly test?: string
}) {
  const next = specimen.status === 'required' ? CUSTODY_STEP.required : CUSTODY_STEP.collected
  const [detail, setDetail] = useState('')
  const [taken, setTaken] = useState('')
  const [takenError, setTakenError] = useState('')
  const takenAt = takenMoment(taken)
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState('')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const focus = useFocusById()
  const canStep = permissions.includes(next.permission)
  const canReject = permissions.includes('lab.specimen.reject') && specimen.status === 'collected'
  const id = specimen.id
  async function step(action: typeof next.action | 'reject') {
    if (busy) return
    const unexplained = action === 'reject' ? reasonProblem(reason, SPECIMEN_WORDS.rejectMissing) : ''
    if (unexplained) { setReasonError(unexplained); document.getElementById(`lab-reject-${id}`)?.focus(); return }
    setBusy(true); setProblem('')
    try {
      await staffApi.transitionSpecimen(facilityId, accessionId, specimen, action, action === 'reject' ? reason.trim() : detail.trim(),
        ...(action === 'collect' && takenAt ? [new Date(takenAt).toISOString()] : []))
      setAsking(false)
      onDone(action === 'reject' ? SPECIMEN_WORDS.rejected : next.done, specimen)
    } catch (caught) {
      setAsking(false)
      setProblem(sampleProblem(caught, SPECIMEN_WORDS.failed, routed))
      onRefused(caught, specimen)
    } finally { setBusy(false) }
  }
  // A form, as on today's page, so Enter in its note or reason does what its main button does.
  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setProblem('')
    if (rejecting) void step('reject')
    else if (canStep && next.action === 'collect') {
      const wrong = takenProblem(`lab-taken-${id}`, taken)
      if (wrong) { setTakenError(wrong); document.getElementById(`lab-taken-${id}`)?.focus(); return }
      setAsking(true)
    }
    else if (canStep) void step(next.action)
  }
  // The button pressed goes as the form changes, so focus is put where the work goes on: the reason, or Reject sample again.
  function reject(start: boolean) {
    setRejecting(start); setProblem(''); setReasonError('')
    focus(start ? `lab-reject-${id}` : `lab-reject-open-${id}`)
  }
  // Grouped and named by its sample, so two samples' notes and buttons are told apart.
  return <div role="group" aria-labelledby={`lab-specimen-${id}-type lab-specimen-${id}-number`} className="flex flex-col gap-3">
    <SpecimenLine specimen={specimen} status={next.badge} labelId={`lab-specimen-${id}`} />
    {/* Without the step's own permission it is said plainly; rejecting, a permission of its own, may still be offered. */}
    {!canStep ? <p className="m-0 text-[15px] text-ink-2">{next.cant}</p> : null}
    {canStep || canReject ? <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      {canStep && !rejecting ? <Field label={next.field} htmlFor={`${next.fieldId}-${id}`} optional>
        <Input id={`${next.fieldId}-${id}`} value={detail} maxLength={next.maxLength} autoComplete="off" className="h-11" placeholder={next.placeholder}
          onChange={event => setDetail(event.target.value)} />
      </Field> : null}
      {canStep && next.action === 'collect' ? <TakenField id={`lab-taken-${id}`} value={taken} error={takenError} onChange={value => { setTaken(value); setTakenError('') }} /> : null}
      {rejecting ? <Field label={SPECIMEN_WORDS.rejectReason} htmlFor={`lab-reject-${id}`} error={reasonError} errorId={`lab-reject-${id}-error`}>
        <Input id={`lab-reject-${id}`} value={reason} maxLength={500} autoComplete="off" className="h-11" aria-invalid={reasonError ? true : undefined}
          aria-describedby={reasonError ? `lab-reject-${id}-error` : undefined} onChange={event => { setReason(event.target.value); setReasonError('') }} />
      </Field> : null}
      <Problem text={problem} />
      <FormActions sticky={false}>
        {canReject && !rejecting ? <Button id={`lab-reject-open-${id}`} variant="danger" icon={X} onClick={() => reject(true)}>{SPECIMEN_WORDS.reject}</Button> : null}
        {rejecting ? <Button onClick={() => reject(false)}>Cancel</Button> : null}
        {rejecting ? <Button type="submit" variant="destructive" size="lg" {...busyMark(busy)}>{busy ? SPECIMEN_WORDS.saving : SPECIMEN_WORDS.reject}</Button>
          : canStep ? <Button type="submit" variant="primary" size="lg" icon={next.icon} {...busyMark(busy)}>{busy ? SPECIMEN_WORDS.saving : next.button}</Button> : null}
      </FormActions>
    </form> : null}
    {next.action === 'collect' ? <ConfirmSheet open={asking} onClose={() => setAsking(false)} title="Collect the sample" subject={subject.banner} busy={busy}
      effect={takenAt ? <>Use the <strong>{test}</strong> sample ({specimen.specimenType}) taken {formatDateTime(takenAt)} for <strong>{subject.name}</strong>?</>
        : <>Collect the <strong>{test}</strong> sample ({specimen.specimenType}) from <strong>{subject.name}</strong>?</>}
      undo={[!subject.named && `Health ID didn’t send this person’s name. Before you ${takenAt ? 'use' : 'take'} the sample, confirm who they are with the doctor or nurse who asked for the test.`,
        takenAt ? 'Use it only if you are sure that it is this person’s.' : subject.named && 'Check the name with the person before you take it.'].filter(Boolean).join(' ')}
      confirmLabel={SPECIMEN_WORDS.collect} onConfirm={() => void step('collect')} /> : null}
  </div>
}

function StartForm({ facilityId, permissions, routed, onDone, onRefused, specimen }: StepBase & { readonly specimen: LabSpecimen }) {
  const [method, setMethod] = useState('')
  const [details, setDetails] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const id = specimen.id
  if (!permissions.includes('lab.execution.start')) return <p className="m-0 text-[15px] text-ink-2">Your role can’t start tests.</p>
  async function start(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const unexplained = reasonProblem(details, 'Enter a reason to begin execution.')
    if (unexplained) { setError(unexplained); document.getElementById(`lab-start-${id}`)?.focus(); return }
    setBusy(true); setProblem('')
    try { await staffApi.startLabExecution(facilityId, specimen, details.trim(), method); onDone(EXECUTION_WORDS.started, specimen) }
    catch (caught) { setProblem(errorText(caught, EXECUTION_WORDS.startFailed, routed)); onRefused(caught, specimen) }
    finally { setBusy(false) }
  }
  return <form className="@container flex flex-col gap-4" noValidate onSubmit={event => void start(event)}>
    <p className="m-0 text-[15px] text-ink-2">Begin analysis for this received specimen. Health ID checks the exact specimen version and patient authorization.</p>
    <div className="grid gap-4 @md:grid-cols-2">
      <Field label="Method" htmlFor={`lab-method-${id}`} optional>
        <Input id={`lab-method-${id}`} value={method} maxLength={240} autoComplete="off" className="h-11" onChange={event => setMethod(event.target.value)} />
      </Field>
      <Field label="Reason" htmlFor={`lab-start-${id}`} error={error} errorId={`lab-start-${id}-error`}>
        <Input id={`lab-start-${id}`} value={details} maxLength={500} autoComplete="off" className="h-11" aria-invalid={error ? true : undefined}
          aria-describedby={error ? `lab-start-${id}-error` : undefined} onChange={event => { setDetails(event.target.value); setError('') }} />
      </Field>
    </div>
    <Problem text={problem} />
    <FormActions sticky={false}><Button type="submit" variant="primary" size="lg" icon={Play} {...busyMark(busy)}>{busy ? 'Starting…' : 'Start execution'}</Button></FormActions>
  </form>
}

function FinishForm({ facilityId, permissions, routed, onDone, onRefused, execution }: StepBase & { readonly execution: LabExecution }) {
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  if (!permissions.includes('lab.execution.complete')) return <p className="m-0 text-[15px] text-ink-2">{execution.test.name} is running.</p>
  async function finish(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setProblem('')
    try { await staffApi.completeLabExecution(facilityId, execution, notes); onDone(EXECUTION_WORDS.completed, execution) }
    catch (caught) { setProblem(errorText(caught, EXECUTION_WORDS.completeFailed, routed)); onRefused(caught, execution) }
    finally { setBusy(false) }
  }
  return <form className="flex flex-col gap-4" noValidate onSubmit={event => void finish(event)}>
    <p className="m-0 text-[15px] text-ink">{execution.test.name}{execution.method ? <span className="text-ink-3"> · {execution.method}</span> : null}</p>
    <Field label="Completion notes" htmlFor={`lab-finish-${execution.id}`} optional>
      <Input id={`lab-finish-${execution.id}`} value={notes} maxLength={1000} autoComplete="off" className="h-11" onChange={event => setNotes(event.target.value)} />
    </Field>
    <Problem text={problem} />
    <FormActions sticky={false}><Button type="submit" variant="primary" size="lg" icon={Square} {...busyMark(busy)}>{busy ? 'Completing…' : 'Complete execution'}</Button></FormActions>
  </form>
}

// --------------------------------------------------------------- results --
/**
 * One-person lab (owner decision 33.3, hid-system 0187). Lab's result reads say whether the facility works as a
 * one-person lab (onePersonLab) and, per version, whether the reader entered it (enteredByYou). At a two-person lab the
 * one who entered a result is told before they try that someone else checks it; at a one-person lab they may check it
 * themselves with a typed reason of 10 to 500 characters. A version they checked themselves is theirs to release only while
 * the facility works as a one-person lab; after that, anyone else at the lab who can release results does it. Lab decides
 * every check and release; with neither key, today's screen.
 */
const SECOND_PERSON = 'A second person must check this result.'
const SECOND_PERSON_AFTER_SAVE = 'A second person must check this result after it is saved.'
const SELF_CHECK_HINT = 'You entered this result. Your lab works as a one-person lab, so you can check it yourself. Say why.'
const SECOND_PERSON_RELEASES = STEP_REFUSALS.LAB_RESULT_SECOND_PERSON_RELEASE_REQUIRED!
/** Beside it where the result waits: nobody else may work there, and the switch may be off by mistake. */
const WORKS_ALONE = 'If you work alone, ask your administrator to turn One-person lab on again.'
const READING_AGAIN = 'Reading the result again…'
/** A self-check or a release with no clear answer: said neither to have worked nor to have failed until the result is read again. */
const UNCONFIRMED = {
  selfCheck: {
    said: 'Health ID did not confirm the check.', still: 'Health ID did not confirm the check, and this result is still not checked. Check it again.',
    unread: (test: string) => `Health ID did not confirm the check of ${test}, so it isn’t known whether it was recorded.`,
  },
  release: {
    said: 'Health ID did not confirm the release.', still: 'Health ID did not confirm the release, and this result is still not released. Release it again.',
    unread: (test: string) => `Health ID did not confirm the release of ${test}, so it isn’t known whether it was released.`,
  },
} as const
const SELF_CHECK_MIN = 10
const SELF_CHECK_MAX = 500

const RESULT_COMMA = 'Use a point for decimals, like 4.1, and no comma for thousands, like 150000.'
const RESULT_ONLY_NUMBER = 'Type only the number, without spaces or the unit, like 4.1 or 150000.'
const RESULT_IN_WORDS = 'This isn’t a number. To write words, or a result like <0.1 or 1:80, choose “Text” above.'
/** Said once the range is typed: it names no flag, and one that is missing looks like a normal result. */
const RANGE_UNREAD = 'This reference range can’t be read as numbers, so no flag was set. Choose one.'
const COUNTED_OTHERWISE = 'This number and its range look counted differently, like 250000 and 150-400 x10^3, so no flag was set. Check both, then choose one.'
/** A saved flag that the number and its range don't give stays, but never without a word. */
const FLAG_UNCHECKED = 'This reference range can’t be read as numbers. Check that this flag is right.'
const FLAG_COUNTED = 'This number and its range look counted differently, like 250000 and 150-400 x10^3. Check that this flag is right.'
const FLAG_EARLIER = 'This flag was saved with the earlier result. Check that it is still right.'
const FLAG_GONE = 'The earlier flag was taken off. Choose one if the result is abnormal.'

/** The flags a range gives; the others are always somebody's own. */
const RANGE_FLAGS: ReadonlySet<LabAbnormalFlag> = new Set(['normal', 'high', 'low'])

/** The flag a saved number and its range give. */
const flagOf = (revision: LabResultRevision): LabAbnormalFlag =>
  (revision.resultType === 'numeric' ? flagFromRange(revisionText(revision), revision.referenceRange ?? '', revision.unit ?? '') : null) ?? 'unknown'

/** What is wrong with a number as typed. */
function numberProblem(typed: string): string {
  if (!typed.trim()) return 'Enter a valid numeric result.'
  if (hasComma(typed) && /^[\s\d.,+-]+$/.test(typed)) return RESULT_COMMA
  // Figures, then at most a unit. Not a titre, a grade ("2+"), "5-10" or "less than 5": they aren't a number.
  return /^\s*[+-]?\d[\d\s'’]*(?:[.,]\d+)?\s*(?:(?:[a-zµμ%°]|\/\s*[a-zµμ]).*)?$/i.test(typed) ? RESULT_ONLY_NUMBER : RESULT_IN_WORDS
}

type ResultErrors = Partial<Record<'value' | 'unit' | 'reason', string>>

/**
 * Enter a result, or correct one (a new, unverified version; earlier and released versions are kept). A number needs
 * its unit; the flag follows the reference range until it is chosen by hand. Confirmed against the patient.
 */
export function ResultForm({ facilityId, subject, routed, onDone, onRefused, onLeft, execution, result, onCancel, facilityOnePerson }: Omit<StepBase, 'permissions'> & {
  readonly execution: LabExecution; readonly result: LabResult | null; readonly onCancel?: () => void
  /** Called as the form goes with something typed in it that was neither saved nor given up: what was typed, in words. */
  readonly onLeft: (typed: string) => void
  /** The facility's switch as another result in the same record carries it (Lab sends it on results, not executions). */
  readonly facilityOnePerson?: boolean
}) {
  const current = result?.revisions.find(revision => revision.version === result.currentVersion)
  const id = execution.id
  const [kind, setKind] = useState<'numeric' | 'text'>(current?.resultType ?? 'numeric')
  const [value, setValue] = useState(current ? revisionText(current) : '')
  const [unit, setUnit] = useState(current?.unit ?? '')
  const [range, setRange] = useState(current?.referenceRange ?? '')
  // Chosen by hand here; null while the flag follows the number and its range.
  const [chosen, setChosen] = useState<LabAbnormalFlag | null>(null)
  const [typingRange, setTypingRange] = useState(false) // or the unit or the number: together they say how it is counted
  const [revisionKind, setRevisionKind] = useState<'correction' | 'amendment'>('correction')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<ResultErrors>({})
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const number = typedNumber(value)
  const fromRange = kind === 'numeric' ? flagFromRange(value, range, unit) : null
  const noFlag = kind === 'numeric' && number !== null && range.trim() ? noFlagBecause(number, range, unit) : null
  // A saved flag that its number and range give follows them still: the number put right (71 to 7.1), it is worked out
  // again. One they don't give was chosen by hand and stays, unless its number and range give none: then it may come from a
  // wrong reading of them ("150,000" as 150), and goes once the number or the range is changed. The unit alone put right: it stays, to check.
  const reread = Boolean(current) && (kind !== current!.resultType || value !== revisionText(current!) || range !== (current!.referenceRange ?? ''))
  const changed = Boolean(current) && (reread || unit !== (current!.unit ?? ''))
  const misread = Boolean(current?.resultType === 'numeric' && current.referenceRange?.trim() && noFlagBecause(Number(current.numericValue), current.referenceRange, current.unit ?? '') && RANGE_FLAGS.has(current.abnormalFlag))
  const kept = current && current.abnormalFlag !== flagOf(current) && !(reread && misread) ? current.abnormalFlag : null
  const flag = chosen ?? kept ?? fromRange ?? 'unknown'
  const against = fromRange && RANGE_FLAGS.has(flag) && flag !== fromRange ? `The reference range gives ${FLAG_WORDS[fromRange]}. Check this flag.` : undefined
  const flagHint = chosen ? against
    : kept ? (noFlag ? (noFlag === 'unread' ? FLAG_UNCHECKED : FLAG_COUNTED) : against ?? (changed ? FLAG_EARLIER : undefined))
      : fromRange ? 'Set from the reference range. You can change it.'
        // Its place is kept while the range is typed, so that the button under it doesn't move away from the finger.
        : noFlag ? <span className={typingRange ? 'invisible' : undefined}>{noFlag === 'unread' ? RANGE_UNREAD : COUNTED_OTHERWISE}</span>
          : current && current.abnormalFlag !== 'unknown' && (kind === 'text' || number !== null) ? FLAG_GONE : undefined
  // Told before the result is entered (audit rank 22), only when Lab says the facility is two-person; else today's form.
  // A first entry has no result of its own yet, so the switch comes from a sibling result in the same record.
  const twoPerson = (result?.onePersonLab ?? execution.onePersonLab ?? facilityOnePerson) === false

  // Whatever takes the form away (a colleague's step, an order that ended, a read that failed, another test's correction),
  // it hands over what was typed. A correction starts with the saved result, so only what differs from it is said.
  const saved = current && value === revisionText(current) && unit === (current.unit ?? '')
  const typed = !current && !value.trim() ? ''
    : typedResult({ value: saved ? '' : value, unit, reason, range: range.trim() === (current?.referenceRange ?? '') ? '' : range,
      flag: chosen === current?.abnormalFlag ? null : chosen })
  const settled = useRef('')
  const leaving = useRef({ typed, onLeft })
  useLayoutEffect(() => { leaving.current = { typed, onLeft } })
  useLayoutEffect(() => () => { if (leaving.current.typed !== settled.current) leaving.current.onLeft(leaving.current.typed) }, [])

  function check(event: FormEvent) {
    event.preventDefault()
    const found: ResultErrors = {}
    if (kind === 'numeric' && number === null) found.value = numberProblem(value)
    if (kind === 'text' && !value.trim()) found.value = 'Enter the text result.'
    // A number without its unit can't be read safely (mg/dL or mmol/L?): the unit is required.
    if (kind === 'numeric' && !unit.trim()) found.unit = 'Enter the unit, like g/dL or mmol/L.'
    const unexplained = result ? reasonProblem(reason, 'Explain the correction or amendment.') : ''
    if (unexplained) found.reason = unexplained
    setErrors(found); setProblem('')
    const first = (['value', 'unit', 'reason'] as const).find(field => found[field])
    if (first) { document.getElementById(`lab-${first}-${id}`)?.focus(); return }
    setAsking(true)
  }
  async function save() {
    if (busy) return
    const shared = { ...(unit.trim() ? { unit: unit.trim() } : {}), ...(range.trim() ? { referenceRange: range.trim() } : {}), abnormalFlag: flag }
    const entry: LabResultValue = kind === 'numeric' ? { resultType: 'numeric', numericValue: number!, ...shared } : { resultType: 'text', textValue: value.trim(), ...shared }
    setBusy(true); setProblem('')
    try {
      if (result) await staffApi.correctLabResult(facilityId, execution, result, entry, reason.trim(), revisionKind)
      else await staffApi.enterLabResult(facilityId, execution, entry)
      settled.current = typed
      setAsking(false)
      onDone(result ? RESULT_WORDS.corrected : RESULT_WORDS.entered, execution)
    } catch (caught) {
      setAsking(false)
      setProblem(errorText(caught, RESULT_WORDS.failed, routed))
      onRefused(caught, execution)
    } finally { setBusy(false) }
  }
  // Classic's button (Operations.tsx ResultEntry), saying "not yet verified" where classic says "unverified" (parity 3.3-68).
  const saveLabel = result ? RESULT_WORDS.correct : RESULT_WORDS.record
  const control = (field: keyof ResultErrors) => ({
    id: `lab-${field}-${id}`, 'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `lab-${field}-${id}-error` : undefined,
  })
  return <form className="@container flex flex-col gap-4" noValidate onSubmit={check} aria-label={`${result ? 'Correct' : 'Enter'} result: ${execution.test.name}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="m-0 min-w-0 text-title-3 text-ink break-words">{execution.test.name}</p>
      <Segmented ariaLabel="Result type" value={kind} onChange={next => { setKind(next); setErrors({}) }}
        options={[{ value: 'numeric', label: 'Numeric' }, { value: 'text', label: 'Text' }]} />
    </div>
    {kind === 'numeric' ? <div className="grid gap-4 @md:grid-cols-2 @xl:grid-cols-3">
      <Field label="Numeric value" htmlFor={`lab-value-${id}`} error={errors.value} errorId={`lab-value-${id}-error`}>
        <Input {...control('value')} type="text" inputMode="decimal" autoComplete="off" value={value.replace(/\s*[\r\n]\s*/g, ' ')} className="h-12 text-[17px] font-semibold tabular"
          onFocus={() => setTypingRange(true)} onBlur={() => setTypingRange(false)} onChange={event => { setValue(event.target.value); setErrors({}) }} />
      </Field>
      <Field label="Unit" htmlFor={`lab-unit-${id}`} error={errors.unit} errorId={`lab-unit-${id}-error`}>
        <Input {...control('unit')} value={unit} maxLength={80} autoComplete="off" placeholder="g/dL" className="h-12"
          onFocus={() => setTypingRange(true)} onBlur={() => setTypingRange(false)} onChange={event => { setUnit(event.target.value); setErrors({}) }} />
      </Field>
      <Field label="Reference range" htmlFor={`lab-range-${id}`} optional>
        <Input id={`lab-range-${id}`} value={range} maxLength={240} autoComplete="off" placeholder="12-16" className="h-12"
          onFocus={() => setTypingRange(true)} onBlur={() => setTypingRange(false)} onChange={event => setRange(event.target.value)} />
      </Field>
    </div> : <>
      <Field label="Text value" htmlFor={`lab-value-${id}`} error={errors.value} errorId={`lab-value-${id}-error`}>
        <Textarea {...control('value')} rows={3} maxLength={4000} value={value} onChange={event => { setValue(event.target.value); setErrors({}) }} />
      </Field>
      <div className="grid gap-4 @md:grid-cols-2">
        <Field label="Unit" htmlFor={`lab-unit-${id}`} optional>
          <Input id={`lab-unit-${id}`} value={unit} maxLength={80} autoComplete="off" className="h-11" onChange={event => setUnit(event.target.value)} />
        </Field>
        <Field label="Reference range" htmlFor={`lab-range-${id}`} optional>
          <Input id={`lab-range-${id}`} value={range} maxLength={240} autoComplete="off" className="h-11" onChange={event => setRange(event.target.value)} />
        </Field>
      </div>
    </>}
    <Field label="Abnormal flag" htmlFor={`lab-flag-${id}`} hint={flagHint} hintId={`lab-flag-${id}-hint`}>
      <Select id={`lab-flag-${id}`} value={flag} aria-describedby={flagHint ? `lab-flag-${id}-hint` : undefined} className="[&>select]:h-11"
        onChange={event => setChosen(event.target.value as LabAbnormalFlag)}>
        {ABNORMAL_FLAGS.map(option => <option key={option} value={option}>{FLAG_WORDS[option]}</option>)}
      </Select>
    </Field>
    {result ? <>
      <Segmented ariaLabel="Revision type" value={revisionKind} onChange={setRevisionKind} className="self-start"
        options={[{ value: 'correction', label: 'Correction' }, { value: 'amendment', label: 'Amendment' }]} />
      <Field label="Reason" htmlFor={`lab-reason-${id}`} error={errors.reason} errorId={`lab-reason-${id}-error`}>
        <Textarea {...control('reason')} rows={2} maxLength={500} value={reason} onChange={event => { setReason(event.target.value); setErrors({}) }} />
      </Field>
    </> : null}
    {twoPerson ? <p className="m-0 text-[14px] text-ink-2">{SECOND_PERSON_AFTER_SAVE}</p> : null}
    <Problem text={problem} />
    <FormActions sticky={false}>
      {onCancel ? <Button onClick={() => { settled.current = typed; onCancel() }}>Cancel</Button> : null}
      <Button type="submit" variant="primary" size="lg" icon={Save}>{saveLabel}</Button>
    </FormActions>
    <ConfirmSheet open={asking} onClose={() => setAsking(false)} title={saveLabel} subject={subject.banner} busy={busy}
      effect={<>Save <strong className={kind === 'text' ? 'tabular whitespace-pre-line' : 'tabular'}>{kind === 'numeric' ? number : value.trim()}{unit.trim() ? ` ${unit.trim()}` : ''}</strong> as the {execution.test.name} result for <strong>{subject.name}</strong>? Flag: <strong>{FLAG_WORDS[flag]}</strong>.{noFlag && flag === 'unknown' ? ` ${noFlag === 'unread' ? RANGE_UNREAD : COUNTED_OTHERWISE}` : ''}</>}
      undo="It is checked and released in the next step; until then only the lab sees it." confirmLabel={saveLabel} onConfirm={() => void save()} />
  </form>
}

/** A result's current value with its unit and flag, and the range under it; or that of another of its versions. */
export function ResultValue({ result, version, range = true }: { readonly result: LabResult; readonly version?: number; readonly range?: boolean }) {
  const current = result.revisions.find(revision => revision.version === (version ?? result.currentVersion)) ?? (version === undefined ? result.revisions.at(-1) : undefined)
  if (!current) return <span className="text-ink-3">Not recorded</span>
  return <span className="flex flex-col gap-0.5">
    <span className="text-[17px]"><Value value={revisionText(current)} unit={current.unit} flag={flagLevel(current.abnormalFlag)} lines={current.resultType === 'text'} /></span>
    {range && current.referenceRange ? <span className="text-caption text-ink-3">Reference range {current.referenceRange}</span> : null}
  </span>
}

/**
 * The one-person lab's refusals of a verify (owner decision 33.3, hid-system 0187), which classic has no screen for: said
 * in plain words by their code, which is never shown.
 */
const SELF_CHECK_REFUSED: Readonly<Record<string, string>> = {
  LAB_RESULT_SECOND_CHECK_REQUIRED: SECOND_PERSON,
  LAB_RESULT_SELF_CHECK_REASON_REQUIRED: 'You entered this result. Type why you are checking it yourself.',
  LAB_RESULT_SELF_CHECK_REASON_INVALID: 'The reason must be 10 to 500 characters.',
  LAB_RESULT_SELF_CHECK_NOT_YOURS: 'Someone else entered this result; check it normally.',
}

/** The self-check refusals about the reason itself: said at the reason, with the sheet still open to fix it. */
const REASON_REFUSED: ReadonlySet<string> = new Set(['LAB_RESULT_SELF_CHECK_REASON_REQUIRED', 'LAB_RESULT_SELF_CHECK_REASON_INVALID'])

/**
 * A refused verify or release in classic's words (Operations.tsx ResultGovernance): errorText with classic's sentence,
 * which says no connection, signed out, Health ID unavailable and the rest in the words every page shares (parity row
 * 10). Only the one-person lab's refusals, which classic never meets, have their own sentences.
 */
function decisionProblem(caught: unknown, routed: boolean): string {
  if (isHidApiError(caught) && Object.hasOwn(SELF_CHECK_REFUSED, caught.code)) return SELF_CHECK_REFUSED[caught.code]!
  return errorText(caught, DECISION_WORDS.failed, routed)
}

/** Each decision's permission and words, as on today's Laboratory page (Operations.tsx, ResultGovernance). */
const DECISIONS = {
  verify: {
    permission: 'lab.result.verify', action: 'Verify result version', reason: 'Verification reason',
    done: DECISION_WORDS.verified,
  },
  selfCheck: {
    permission: 'lab.result.verify', action: 'Check it yourself', reason: 'Why you are checking it yourself',
    done: 'You checked this result yourself. Your reason is recorded with it. Release it in the next step.',
  },
  release: {
    permission: 'lab.result.release', action: 'Release result version', reason: 'Release reason',
    // Classic's words: released "to authorized readers" (parity row 10).
    done: DECISION_WORDS.released,
  },
} as const

/**
 * Check & release, as two separate actions, as on today's Laboratory page: verify an unverified result (Lab refuses a
 * verify by the person who entered it: someone else checks), then release the verified one to authorized readers, as
 * classic says it. Each is its own request with its own permission and its own typed reason, so the
 * audit says why each was done; one press never does both. Confirmed against the patient first.
 *
 * Where Lab says how the facility works (hid-system 0187), a step it refused or didn't answer is offered again only once the
 * result has been read again (`reads`, how many reads of the record have settled): the switch may have changed since, or
 * somebody else may have done the step.
 */
export function CheckStep({ facilityId, permissions, subject, routed, onDone, onRefused, execution, reads }: StepBase & {
  readonly execution: LabExecution; readonly reads: number
}) {
  const result = execution.result!
  const needsVerify = result.status === 'entered_unverified'
  const current = result.revisions.find(revision => revision.version === result.currentVersion)
  const enteredByYou = current?.enteredByYou === true
  // One-person lab: only when Lab says so. A key it does not send (an older image) leaves today's step as it is.
  const selfCheck = needsVerify && enteredByYou && result.onePersonLab === true
  const secondPerson = needsVerify && enteredByYou && result.onePersonLab === false
  const checkedBySame = !needsVerify && current ? sameScientistCheck(current) : null
  const secondRelease = !needsVerify && enteredByYou && current?.checkedBySamePerson === true && result.onePersonLab === false
  const served = typeof result.onePersonLab === 'boolean'
  const decision = selfCheck ? 'selfCheck' : needsVerify ? 'verify' : 'release'
  const words = DECISIONS[decision]
  const can = permissions.includes(words.permission)
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  // The self-check or release that got no clear answer, and the read of the record that the next press waits for.
  const [unconfirmed, setUnconfirmed] = useState<keyof typeof UNCONFIRMED | null>(null)
  const [waitingFor, setWaitingFor] = useState<number | null>(null)
  const settled = useRef(reads)
  useLayoutEffect(() => { settled.current = reads }, [reads])
  const rereading = waitingFor !== null && reads <= waitingFor
  const reasonId = `lab-${decision === 'selfCheck' ? 'self-check' : decision}-reason-${execution.id}`
  const typed = reasonLength(reason)
  // The long reason of a self-check that got no clear answer is still there for the next press.
  function openStep() { if (!(unconfirmed && selfCheck)) setReason(''); setReasonError(''); setAsking(true) }
  async function run() {
    if (busy) return
    // A self-check needs a longer one, said below.
    const unexplained = selfCheck && reason.trim() ? '' : reasonProblem(reason, 'Enter a reason for this decision.')
    if (unexplained) { setReasonError(unexplained); document.getElementById(reasonId)?.focus(); return }
    if (selfCheck && (typed < SELF_CHECK_MIN || typed > SELF_CHECK_MAX)) {
      setReasonError('Enter a reason of 10 to 500 characters.'); document.getElementById(reasonId)?.focus(); return
    }
    setBusy(true); setProblem(''); setUnconfirmed(null)
    try {
      // A self-check sends the reason exactly as typed (Lab counts it after trimming); the other two as today.
      if (decision === 'selfCheck') await staffApi.verifyLabResult(facilityId, result, reason, { selfCheck: true })
      else if (decision === 'verify') await staffApi.verifyLabResult(facilityId, result, reason.trim())
      else await staffApi.releaseLabResult(facilityId, result, reason.trim())
      setAsking(false); onDone(words.done, execution)
    } catch (caught) {
      const said = decisionProblem(caught, routed)
      const doubt = labResultsReadDoubt(caught)
      const unanswered = served && decision !== 'verify' && doubt === 'unverified' ? decision : null
      if (selfCheck && isHidApiError(caught) && REASON_REFUSED.has(caught.code)) {
        setReasonError(said); document.getElementById(reasonId)?.focus()
      } else { setAsking(false); setProblem(unanswered ? '' : said); setUnconfirmed(unanswered) }
      const readAgain = served && decision === 'release'
      if (served && (readAgain || doubt || changedMeanwhile(caught))) setWaitingFor(settled.current)
      onRefused(caught, execution, { readAgain, unread: unanswered ? UNCONFIRMED[unanswered].unread(execution.test.name) : undefined })
    } finally { setBusy(false) }
  }
  // Somebody else's step now, as Lab says it: said once, and nothing beside it says that a press failed.
  const others = secondPerson ? `${SECOND_PERSON} You entered it, so a colleague who can verify results checks it.` : secondRelease ? `${SECOND_PERSON_RELEASES} ${WORKS_ALONE}` : ''
  const failed = problem || (unconfirmed && !rereading ? UNCONFIRMED[unconfirmed].still : '')
  return <div className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-inset ring-line">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="m-0 text-title-3 text-ink">{execution.test.name}</p>
        <ResultValue result={result} />
      </div>
      <Badge size="sm" tone={needsVerify ? 'warn' : 'info'}>{needsVerify ? 'Entered, not verified' : 'Verified, not released'}</Badge>
    </div>
    {checkedBySame ? <p className="m-0 text-[14px] text-ink-2">{checkedBySame.text}.</p> : null}
    {selfCheck && can ? <p className="m-0 text-[14px] text-ink-2">{SELF_CHECK_HINT}</p> : null}
    <Problem text={others ? '' : failed} />
    {others ? <Alert intent="info" size="sm">{others}</Alert>
      : rereading ? <p role="status" className="m-0 text-[14px] text-ink-2">{unconfirmed ? `${UNCONFIRMED[unconfirmed].said} ` : ''}{READING_AGAIN}</p>
      : can ? <FormActions sticky={false}><Button variant="primary" size="lg" icon={CheckCheck} onClick={openStep}>{words.action}</Button></FormActions>
        : <p className="m-0 text-[14px] text-ink-2">{needsVerify ? 'Waiting for someone who can verify results.' : 'Waiting for someone who can release results.'}</p>}
    <ConfirmSheet open={asking} onClose={() => setAsking(false)} title={words.action} subject={subject.banner} busy={busy}
      effect={selfCheck
        ? <>Check version {result.currentVersion} of the {execution.test.name} result for <strong>{subject.name}</strong> yourself?</>
        : needsVerify
          ? <>Verify version {result.currentVersion} after independent review.</>
          : <>Release verified version {result.currentVersion} to authorized readers.</>}
      undo={selfCheck
        ? 'Your reason is kept with the check, and the result’s history shows it was checked by the same scientist who entered it.'
        : needsVerify && result.onePersonLab !== true ? 'The person who entered it cannot verify it.' : undefined}
      confirmLabel={words.action} onConfirm={() => void run()}>
      <Field label={words.reason} htmlFor={reasonId} error={reasonError} errorId={`${reasonId}-error`}
        hint={selfCheck ? `${SELF_CHECK_HINT} ${typed} of ${SELF_CHECK_MAX} characters; at least ${SELF_CHECK_MIN}.` : undefined}
        hintId={selfCheck ? `${reasonId}-hint` : undefined}>
        <Textarea id={reasonId} rows={selfCheck ? 3 : 2} maxLength={500} value={reason} aria-invalid={reasonError ? true : undefined}
          aria-describedby={reasonError ? `${reasonId}-error` : selfCheck ? `${reasonId}-hint` : undefined}
          onChange={event => { setReason(event.target.value); setReasonError('') }} />
      </Field>
    </ConfirmSheet>
  </div>
}

/** One-person lab: a version checked by the scientist who entered it says so, with their reason where Lab sends it. */
function sameScientist(entry: LabResultRevision) {
  const same = sameScientistCheck(entry)
  if (!same) return null
  return <div className="mt-2 flex flex-col gap-0.5 text-[14px]">
    <p className="m-0 font-medium text-ink">{same.text}</p>
    {same.reason ? <p className="m-0 text-ink-2">Their reason: {same.reason}</p> : null}
  </div>
}

const RELEASE_WORDS: Readonly<Record<LabResultRevision['releaseStatus'], string>> = {
  not_released: 'not released', verified_not_released: 'verified, not released', released: 'released',
}
const CHECK_WORDS: Readonly<Record<LabResultRevision['verificationStatus'], string>> = {
  unverified: 'Not verified', verified: 'Verified', entered_in_error: WITHDRAWN,
}

/**
 * "Preserved versions & amendments": every version of a result, kept by Lab, read only when asked (today's Laboratory
 * page's history). A version that was withdrawn, and every version once the result is, is marked so. Its value shows here
 * alone and to the laboratory's own staff (`showWithdrawn`), so that they can tell the doctor what it was; anyone else sees
 * only its times. A refusal of the read says something about access, so the record is read again (`onRefused`); a
 * result never released answers 404 to someone who reads only released results, which is not a refusal.
 */
export function ResultHistory({ facilityId, execution, showWithdrawn = false, onRefused }: {
  readonly facilityId: string; readonly execution: LabExecution; readonly showWithdrawn?: boolean; readonly onRefused: (caught: unknown) => void
}) {
  const result = execution.result!
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<LabResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // The read in flight: an answer to one replaced (closed, or read again) is dropped.
  const reading = useRef(0)
  const unreleased = result.currentReleasedVersion == null
  const panel = `lab-history-${execution.id}`
  // Withdrawn while this was open too: what was read before says nothing of its values any more.
  const gone = isWithdrawn(result) || (history !== null && isWithdrawn(history))
  async function load() {
    const mine = ++reading.current
    setLoading(true); setError('')
    try {
      const value = await staffApi.labResultHistory(facilityId, result.id)
      if (reading.current === mine) setHistory(value)
    } catch (caught) {
      if (reading.current === mine) setError(errorText(caught, 'The result history could not be loaded.'))
      // Even after the history was closed, a refusal says something about read access.
      if (!(unreleased && isHidApiError(caught) && caught.status === 404)) onRefused(caught)
    } finally { if (reading.current === mine) setLoading(false) }
  }
  function toggle() {
    if (open) { reading.current += 1; setOpen(false); setLoading(false); return }
    setOpen(true)
    void load()
  }
  return <Card>
    <CardHeader as="h2" icon={History} title={<>Preserved versions & amendments<span className="sr-only">: {execution.test.name}</span></>}
      actions={<>
        {open ? <Button size="sm" icon={RotateCcw} aria-busy={loading || undefined} aria-disabled={loading || undefined}
          onClick={() => { if (!loading) void load() }}>Refresh history</Button> : null}
        <Button size="sm" aria-expanded={open} aria-controls={open ? panel : undefined} onClick={toggle}>{open ? 'Hide result history' : 'View result history'}</Button>
      </>} />
    <div id={panel} className="flex flex-col gap-3 p-5">
      {!open ? <p className="m-0 text-[14px] text-ink-2">{!gone ? 'Every version of this result is kept. View the history to read them.'
        : showWithdrawn ? 'Only the lab can still read what this result was. View the history if the doctor asks for the number.'
          : 'Every version of this result is kept. The lab can still read them.'}</p> : null}
      {open && loading ? <p role="status" className="m-0 text-[14px] text-ink-3">Loading result history…</p> : null}
      {open && error ? <Alert intent="error" size="sm">{error}</Alert> : null}
      {open && !loading && !error && history ? <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {history.revisions.map(entry => {
          const withdrawn = gone || withdrawnVersion(entry)
          if (withdrawn && !showWithdrawn) return <li key={entry.version} className="flex flex-col gap-0.5 rounded-lg px-4 py-3 text-[14px] ring-1 ring-inset ring-line">
            <span className="font-medium text-ink">Version {entry.version} · {WITHDRAWN}</span>
            <span className="text-ink-2">Entered {dateText(entry.enteredAt)}{entry.releasedAt ? ` · released ${dateText(entry.releasedAt)}` : ''}</span>
          </li>
          return <li key={entry.version}><details className="rounded-lg ring-1 ring-inset ring-line">
            <summary className="cursor-pointer px-4 py-3 text-[14px] font-medium text-ink">Version {entry.version} · {withdrawn ? WITHDRAWN : RELEASE_WORDS[entry.releaseStatus]}
              {entry.correctionReason ? ` · ${entry.correctionReason}` : ''}</summary>
            <div className="px-4 pb-3">
              {withdrawn ? <p className="m-0 pb-2 text-[14px] font-medium text-danger-ink">{WITHDRAWN}: do not use this value.</p> : null}
              <DescriptionList items={[
                ['Value', <span className={entry.resultType === 'text' ? 'whitespace-pre-line' : undefined}>{`${revisionText(entry)}${entry.unit ? ` ${entry.unit}` : ''} · ${FLAG_WORDS[entry.abnormalFlag]}`}</span>],
                ['Entered', dateText(entry.enteredAt)],
                withdrawn ? null : ['Verification', CHECK_WORDS[entry.verificationStatus]],
                entry.releasedAt ? ['Released', dateText(entry.releasedAt)] : null,
                entry.referenceRange ? ['Reference range', entry.referenceRange] : null,
                entry.correctionReason ? ['Reason', entry.correctionReason] : null,
              ]} />{sameScientist(entry)}</div>
          </details></li>
        })}
      </ul> : null}
    </div>
  </Card>
}

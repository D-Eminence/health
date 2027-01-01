import { isHidApiError, PlainError, plainErrorText } from '@hid/http'
import { EhrBackButton, EhrButton, EhrCard, EhrPageHeading } from '@hid/ui/ehr'
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  orderRoutesApi, staffApi, type ClinicalRecord, type LabHandoff, type LabOrderReleasedResults, type LabResult, type OrderDestination, type OrderRouteSummary,
  type OrderRouteWithdrawReason, type PharmacyHandoff,
} from '../../../../staff/api'
import { parsePrescriptionAllergyAcknowledgements, type AllergyAcknowledgement } from '../../../../staff/allergies'
import { refusalText } from '../../../../staff/fieldProblem'
import {
  ASK_AGAIN, ASK_ONE_AGAIN, isWithdrawn, LAB_WITHDREW, LAB_WITHDREW_ONE, lookAgain, neverReleased, repeatNow, THAT_NEVER_RELEASED, WHY_NOT_READ, WHY_NOT_SHOWN,
} from '../../../../staff/labWithdrawal'
import { routedChangeWarning, routedElsewhere, sendRefusal, unanswered, VISIT_IN_ERROR, visitInError, withdrawRefusal } from '../../../../staff/orderRoutes'
import { sendLabel, type RouteContext } from '../../../../staff/routes/OrderRoutes'
import { useLateCorrectionServed } from '../../../../lateCorrectionServed'
import { routeLabel } from '../../../../plainLabels'
import { useWrongPatientServed } from '../../../../wrongPatientServed'
import {
  ALLERGY_GO_AHEAD_ERROR, acknowledgementRefused, readAllergyRefusal, useAllergyAcknowledgement, withAllergyAcknowledgement,
  type AllergyAcknowledgementState, type AllergyRefusal,
} from '../../parts/allergyWarning'
import type { Chart } from '../../parts/chart'
import { LabResultPaper, PrescriptionPaper, drugLine, isPrintable, paperPatient, prescriberName } from '../../parts/clinicalPrint'
import { ActionList, ConfirmAction, DetailGrid, DetailMeta, SavedRecord } from '../../parts/Detail'
import { decimalText, formatWhen } from '../../parts/format'
import { NOT_PRINTED_OVER, NOT_PRINTED_UNREAD, medicineMayHaveChanged, onMedicineChanged, usePapers, type PaperNow } from '../../parts/usePapers'
import type { KeyValue } from '../../parts/KeyValueList'
import { codeText, MoreDetails } from '../../parts/MoreDetails'
import { Value } from '../../../../kasuwa/parts'
import { ErrorBox, Loading, NoActions, RecordNotFound } from '../../parts/Notices'
import { RecordForm, type FieldErrors, type FormValues, type SubmitOutcome } from '../../parts/RecordForm'
import { useClinical, useWorkspaceHref } from '../../parts/Workspace'
import { RELOAD_FAILED } from '../encounters'
import { heldRecordRead, markListChanged } from '../records'
import {
  KINDS, leaveForOrder, leftForOrder, mayBeSent, orderRights, orderStatusLabel, orderTitle, ownDepartment, patientWord, priorityText, readOrder, routeOf, saidOnce,
  sentFrom, text, type OrderKind, type OrderRead, type OrderWarning, type Sent,
} from './orders'
import { AllergyOverrides, OVERRIDES_NOT_SHOWN, membershipAt } from './AllergyOverrides'
import { OrderAllergyWarning } from './OrderAllergyWarning'
import { ACK_REFUSED_ERROR, storedMedicine, warnAfterRefusal } from './prescribingAllergies'
import {
  handoffRetryable, handoffText, OWN_SEND_FAILED, OWN_SEND_NOT_FOUND, OWN_SEND_UNAVAILABLE, ownSendConsentEnded, ownSendOffered,
  readPharmacyHandoff,
} from './ownPharmacySend'
import {
  askedBeside, askPatientFirst, asksAgain, besideProgress, canBeCancelled, cancelEndText, cancelsHere, canGoToLab, cancelNotTold, labHasCopy, labHasNoCopy, labHoldsThisVersion, labNeedsNewRequest,
  labProgressRead, labResultsReady, labResultWithdrawn, labSampleRejected, labSomeReady, labWithdrewAny, notCancelledText, notReceivedText, onceReceived, ownProgressText, type CancelEnd,
} from './progress'
import { requestEnded } from './discussed'
import { ReleasedResults, type ResultPrint } from './Results'
import { RouteCard, SendElsewhere } from './Routing'
import {
  CANCEL_NOT_CHECKED, CANCEL_NOT_THROUGH, CANCEL_REQUEST, CANCEL_WHEN_TOLD, IS_CANCELLED, LAB_ACCEPTED_AS_SENT, LAB_ACCEPTED_EARLIER, LAB_HAS_NO_COPY, LAB_NOT_TOLD, LAB_SEND_CHANGED,
  LAB_SEND_CHANGED_OVER, LAB_SEND_CHANGED_REJECTED, LAB_SEND_HINT, LAB_SENT_BY_OTHERS, LAB_STOPPED, labHandoffOutcome, labHasIt, labRequestChoices, labSendRefusal, mayHaveGone, PHARMACY_ALREADY_HOLDS,
  PHARMACY_NOT_TOLD, prescriptionChanged, PRESCRIPTION_TRANSITIONS, reloadSentence, ROUTED_LAB_CHOICES, rowVersion, SAMPLE_REJECTED, STILL_STANDS, type Reload, type StatusOption,
} from './words'
import { detailLines } from '../../../prescriptionDetails'

const TITLE_ID = 'order-title'
const ERROR_ID = 'order-error'
const ACTIONS_ID = 'order-actions-title'
const STATUS_NOT_CHANGED = 'Status could not be changed.'
/** Above both cards, where a phone shows it first: the released results, with when and why, can be two screens below. */
const READ_BELOW = 'Read when and why below, under “Released results”.'
const VIEW_WHY = 'Press “View released results” to see why.'
const cancelForm = `status-${CANCEL_REQUEST.value}`
/**
 * The test by its name, with its code under More details (owner decision 33.4): "Haemoglobin", then "Code: LOINC 718-7"
 * behind the disclosure. No code, the name alone; no name, the code alone (it is all that says which test).
 */
function TestValue({ name: written, code }: { readonly name: string; readonly code: string }) {
  const name = written.trim()
  if (!code || !name) return <>{name || code || 'Not recorded'}</>
  return (
    <span className="flex flex-col gap-1">
      <span>{name}</span>
      <MoreDetails about={name}><span>Code: {code}</span></MoreDetails>
    </span>
  )
}

/**
 * How the medicine is taken, in plain words first ("By mouth"), with the route code as written under More details
 * (owner decision 33.4). A route code with no plain words is shown as written, so nothing is lost.
 */
function RouteValue({ code: written }: { readonly code: string }) {
  const code = written.trim()
  const plain = routeLabel(code)
  if (!code) return <>Not recorded</>
  if (!plain) return <>{code}</>
  return (
    <span className="flex flex-col gap-1">
      <span>{plain.charAt(0).toUpperCase() + plain.slice(1)}</span>
      {code.toLowerCase() !== plain ? <MoreDetails about="Route"><span>Route code: {code}</span></MoreDetails> : null}
    </span>
  )
}

const ROUTE_TITLE_ID = 'order-route-title'
const actionId = (id: string) => `order-action-${id}`

/** Today's Send to Lab refusal, whether pressing again is the same send (the key is kept), and whether Lab `held` an earlier version. */
class LabSendError extends PlainError {
  constructor(message: string, readonly retry: boolean, readonly held = false) { super(message) }
}

/** What a form says, told to the page (`shown`) for as long as it is there: the page says it above the actions where the form doesn't. */
function SaidInForm({ words, shown }: { readonly words: string; readonly shown: (here: boolean) => void }) {
  useLayoutEffect(() => { shown(true); return () => shown(false) }, [shown])
  return <>{words}</>
}

type Loaded =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly text: string }
  | { readonly status: 'missing' }
  | { readonly status: 'ready'; readonly record: ClinicalRecord; readonly crossFacilityOrders: boolean }

interface Action {
  readonly id: string
  readonly label: string
  readonly toggle?: boolean
  /** Prints the order: no form opens, and it is never locked while the order is read again. */
  readonly print?: boolean
  /** Goes to a page of its own, which changes nothing here. */
  readonly to?: string
}

/**
 * The page's error: its own words, or a warning said with what the order read since shows. Where the read of the order
 * after a change failed it has "Try again" beside it (`again`), and counts how many times it has been said, so a failure
 * said again in the same words is announced again.
 */
type PageError = { readonly text: string; readonly again: boolean; readonly said?: number; readonly warning?: OrderWarning }
const NO_ERROR: PageError = { text: '', again: false }

/** A warning, with what the read after it came to (null where a later read overtook it, which says nothing). */
const warned = (warning: OrderWarning, read: Reload): PageError =>
  ({ text: '', again: read === 'failed', warning: read === null ? { ...warning, listChanged: false } : warning })

/** The page's error beside the order as last read: the two never contradict each other. `words`: a warning's own, as said now. */
function asRead(error: PageError, record: ClinicalRecord | undefined): { readonly success: string; readonly error: string; readonly words?: string } {
  if (!error.warning) return { success: '', error: error.text }
  const { what, listChanged, instead, reworded, cancelEnd, maybeSent } = error.warning
  const said = record ? instead?.(record) : null
  if (said) return { success: said, error: '' }
  // Where the read after the change failed (`again`), the record is from before it.
  const words = reworded?.(record, error.again) ?? error.warning.text
  const text = record && !error.again ? askedBeside(words, record) : words
  // An order's own page has no list. These two say themselves what to do, with "Try again" beside them where that read failed.
  const reloaded = cancelEnd || maybeSent ? '' : reloadSentence(error.again ? 'failed' : [], what, listChanged)
  return { success: '', error: `${record ? besideProgress(text, record) : text}${reloaded}`, words }
}

/**
 * What a send to Lab (or a resumed request's) that left open what Lab holds said. `held`: Lab holds an earlier version, by
 * its answer that it already does, or as the request changed before Lab accepted this send.
 * `first`: the version sent, where the laboratory had no copy of the request before, so that a copy at that version can
 * only be this one.
 */
interface LabSaid { readonly text: string; readonly held: boolean; readonly first: number | null }

/** Whether the request as read settles it. What Lab itself has answered, that it holds an earlier version, no read does. */
const settles = (record: ClinicalRecord, said: LabSaid) => !said.held
  && (labHasNoCopy(record) || labHoldsThisVersion(record) || (labHasCopy(record) && said.first !== null && rowVersion(record.rowVersion) === said.first))

/** Today's sentence after a change whose read of the order failed (Clinical.tsx loadRecords), with "Try again" beside it. */
function reloadFailed(caught: unknown): PageError {
  return { text: `${RELOAD_FAILED} ${refusalText(caught, '')}`.trim(), again: true }
}

function reason(values: FormValues): string {
  const value = values.reason
  return typeof value === 'string' ? value.trim() : ''
}

/** Today's reason check: "Give a reason of at least {n} characters." */
function minimum(values: FormValues, length: number): FieldErrors {
  return reason(values).length < length ? { reason: `Give a reason of at least ${length} characters.` } : {}
}

/** "Cancel" alone would sit beside the dialog's own Cancel: the design's label for the same change is used. */
function statusLabel(option: StatusOption) {
  return option.label === 'Cancel' ? 'Cancel order' : option.label
}

/**
 * The design's record page for one prescription or lab request of this encounter: meta line, "Saved record",
 * "Available actions" (today's status changes, Send to Pharmacy, Send to Lab, sending to another facility, released
 * results), then what became of an order sent elsewhere, as today's receiving facility reported it.
 */
export function OrderPage({ kind, chart, encounterId, orderId }: { kind: OrderKind; chart: Chart; encounterId: string; orderId: string }) {
  const href = useWorkspaceHref()
  const navigate = useNavigate()
  const info = KINDS[kind]
  const lab = kind === 'laboratory'
  const back = href(encounterId)
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  // Arrived from the create page: what it said is shown here whatever the read below finds, as today's page says it
  // beside the list after a create (Clinical.tsx createRecord), so a save or a "Do not create it again" is never lost.
  const [created] = useState(() => leftForOrder(chart, { encounterId, kind, orderId }))
  const afterCreate = created !== null
  const [success, setSuccess] = useState(() => created?.success ?? '')
  // What the save's own check found stays until something here has changed: an attempt that is refused leaves it.
  const [note, setNote] = useState(() => created?.note ?? '')
  // What this facility's Lab or Pharmacy took, from the answer to a send (or to the create before this page): no send is
  // offered again, at that version or a later one, since Lab and Pharmacy each hold one work item per order, ever, and
  // refuse any other version. A send that failed leaves none.
  const [sent, setSent] = useState<Sent | null>(() => created?.sent ?? null)
  // The last answer about this hospital's own pharmacy (0133 pharmacyHandoff), from Activate, an edit, a resume or Send
  // to pharmacy on this page: kept until the page is opened again, so an answer that trying again cannot change is not
  // offered again meanwhile.
  const [handoff, setHandoff] = useState<PharmacyHandoff | null>(null)
  const [pageError, showPageError] = useState<PageError>(NO_ERROR)
  const setPageError = (text: string) => showPageError(text ? { text, again: false } : NO_ERROR)
  // The order is being read again after a change: no change may start from the version shown (today's recordsLoading).
  const [reloading, setReloading] = useState(false)
  // Only the latest read of the order is kept, and only it lifts the lock: today's recordLoad sequence, shared by the
  // first read and the reads after a change (Clinical.tsx:1319-1334, :1417, :1426, :1435, :1440).
  const readSeq = useRef(0)
  // The latest read behind an open form (see `reload`).
  const readBehind = useRef(0)
  // The order shown may no longer be as the EHR holds it: a send went or may have gone, or a read after a change failed.
  // Until it is read again the page doesn't say that the laboratory has no copy. Nor while a send to Lab is out
  // (`sending`), nor after one that left open what Lab holds (`labSaid`), which the page says once the form is closed.
  const [outdated, setOutdated] = useState(false)
  /** The prescription's status changes on their way: its paper waits for them all. */
  const [changing, setChanging] = useState(0)
  const [sending, setSending] = useState(0)
  const [labSaid, setLabSaid] = useState<LabSaid | null>(null)
  // The sends to Lab pressed here, and how many of them are over: once Lab has accepted one, or the request as read shows
  // that it has it, whatever another one pressed by then comes to is not said.
  const labSends = useRef({ pressed: 0, over: 0 })
  const labHasOne = () => { labSends.current.over = labSends.current.pressed }
  // Whether the open Send to Lab form says itself that Lab holds an earlier version.
  const [heldInForm, setHeldInForm] = useState(false)
  // "Cancel request" is on its way, from its read of the request before it to its answer: nothing else starts meanwhile.
  const [cancelling, setCancelling] = useState(false)
  // The EHR has said that the consultation was marked entered in error: no send of the order is offered or asked for.
  const [visitOver, setVisitOver] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [resultsOpen, setResultsOpen] = useState(false)
  const [withdrawals, setWithdrawals] = useState(0)
  const [resultsRevision, setResultsRevision] = useState(0)
  // The released results as the open card last showed them, which card that was (`withdrawals`), how many were withdrawn, how many stand, and the
  // request they contradict.
  const [inCard, setInCard] = useState<{ results: readonly LabResult[]; card: number; withdrawn: number; standing: number; ahead: ClinicalRecord | null } | null>(null)
  // The card whose last read failed: it shows an error, and none of the results.
  const [failedCard, setFailedCard] = useState<number | null>(null)
  const [asking, setAsking] = useState<{ label: string; description?: string; answer: (yes: boolean) => void } | null>(null)
  const [focusIds, setFocusIds] = useState<readonly string[] | null>(null)
  const showWarning = useRef(false)
  const pharmacyAttempt = useRef<{ reason: string; key: string } | null>(null)
  const labAttempt = useRef<string | null>(null)
  const chartRef = useRef(chart)
  chartRef.current = chart
  // The page as it is now, for an answer that comes after it has changed.
  const now = useRef({ selected, record: undefined as ClinicalRecord | undefined, version: null as number | null, reloading, taken: false, held: false,
    maybeSent: false, visitOver, inCard })
  const shownRecord = loaded.status === 'ready' ? loaded.record : undefined
  now.current = { selected, record: shownRecord, version: shownRecord ? rowVersion(shownRecord.rowVersion) : null, reloading, taken: sent !== null,
    held: labSaid?.held === true, maybeSent: pageError.warning?.maybeSent === true, visitOver, inCard: resultsOpen ? inCard : null }
  // Whether the page is still open, for "Cancel request", which goes on without it, and whether that has been sent.
  const open = useRef(true)
  const cancelSent = useRef(false)
  useEffect(() => { open.current = true; return () => { open.current = false } }, [])
  const wrongPatientServed = useWrongPatientServed() === true
  const lateCorrectionServed = useLateCorrectionServed() === true
  const { state: staffState } = useClinical()
  const actor = staffState.status === 'ready' ? staffState.session.actor : null
  const printedAt = () => formatWhen(new Date().toISOString())
  // The prescription's paper, with the patient's allergies: as the page holds it once they are read. No longer active by
  // then, or no longer known to be, it isn't printed.
  const prescriptionPaper = ((): PaperNow => {
    if (loaded.status === 'loading' || reloading || changing > 0) return { state: 'reading' }
    if (!shownRecord) return { state: 'not' }
    if (outdated) return { state: 'not', why: NOT_PRINTED_UNREAD }
    if (!isPrintable(shownRecord)) return { state: 'not', why: NOT_PRINTED_OVER }
    return { state: 'ready', medicines: [orderId], paper: allergies => (
      <PrescriptionPaper facility={chart.facilityName} patient={paperPatient(chart.facts)} allergies={allergies} drugs={[drugLine(shownRecord)]}
        prescriber={prescriberName([shownRecord], actor, chart.facilityId)} printedAt={printedAt()} />
    ) }
  })()
  const { press: printPaper, waits: paperWaits, status: paperStatus, print, start: startPaper, area: printArea } = usePapers(chart, orderId, lab ? {} : { prescription: prescriptionPaper })

  // The visit was cancelled, or marked entered in error, on its own page after this one was read: the prescription went with it.
  useEffect(() => onMedicineChanged((_, on) => { if (on === encounterId) setOutdated(true) }), [encounterId])

  // What the create page said is said here once. While the page is still loading nobody has read it: the order opened
  // again then says it still.
  const loading = loaded.status === 'loading'
  useEffect(() => { if (created && !loading) saidOnce(chartRef.current, { encounterId, kind, orderId }) }, [created, loading, encounterId, kind, orderId])

  useLayoutEffect(() => {
    if (!focusIds) return
    // In the side drawer the page's title isn't drawn, so it can't take the focus: "Actions" does.
    for (const id of focusIds.length ? [...focusIds, ACTIONS_ID] : []) {
      const element = document.getElementById(id)
      element?.focus()
      if (element && document.activeElement === element) break
    }
    // On a phone the button that has the focus can be a screen below the warning about it.
    if (showWarning.current) document.getElementById(ERROR_ID)?.scrollIntoView?.({ block: 'center' })
    showWarning.current = false
    setFocusIds(null)
  }, [focusIds])

  /**
   * Where the laboratory withdrew a result, the released results open by themselves, whatever the request's status and its other results: whoever
   * acted on it reads that first. They are another card from then on (`withdrawals`), so what an open one showed goes at once, unless that is what
   * had the request read again (`ahead`) and it shows nothing that is gone. Nothing but a press closes it.
   */
  const withdrawalRead = (record: ClinicalRecord) => {
    const { record: before, inCard: shown } = now.current
    if (!lab || !labWithdrewAny(record) || (before && labProgressRead(before) === labProgressRead(record))) return
    const none = labResultWithdrawn(record)
    if (!shown?.ahead || shown.ahead !== before || (none && shown.standing > 0)) setWithdrawals(count => count + 1)
    if (!before || !labWithdrewAny(before) || (none && !labResultWithdrawn(before))) setResultsOpen(true)
  }

  const { facilityId, patientId } = chart
  useEffect(() => {
    const seq = ++readSeq.current
    const latest = () => seq === readSeq.current
    // After a create the list is read afresh, as today's page reads it after a change (Clinical.tsx loadRecords). This
    // is the create's one read: a warning it left ends with what the read came to (reloadSentence), and a failed read
    // is said there, not again ("The change was saved, …"), as today's labWarning and createAndSend replace it
    // (Clinical.tsx:1437, :1447-1448, :1659-1667).
    const warning = created?.warning
    const warn = (read: Reload) => { if (warning) showPageError(warned(warning, read)) }
    // The open patient's access is checked on the server again before the order is read, as the encounter and record
    // pages do: this page may be reached by its address alone (a link, the browser's Back, a return after signing in).
    chartRef.current.verify().then(() => readOrder(chartRef.current, encounterId, kind, orderId, afterCreate)).then(
      read => {
        if (!latest()) return
        warn(read.record ? [read.record] : [])
        if (read.record) withdrawalRead(read.record)
        setLoaded(read.record ? { status: 'ready', record: read.record, crossFacilityOrders: read.crossFacilityOrders } : { status: 'missing' })
        setReloading(false)
      },
      caught => {
        if (!latest()) return
        warn('failed')
        // After a create with nothing left to say, the page says the change was saved, with "Try again" beside it.
        if (afterCreate && !warning) showPageError(reloadFailed(caught))
        setLoaded({ status: 'error', text: afterCreate ? '' : plainErrorText(caught, 'Records could not be loaded.', { audience: 'facility' }) })
        setReloading(false)
      },
    )
    return () => { readSeq.current += 1 }
  }, [facilityId, patientId, encounterId, kind, orderId, afterCreate, created])

  /**
   * A change that went through: what it came to, in place of what the save that led here said and of any warning from
   * before it. The consultation's Orders list is read afresh when it opens again.
   */
  const sayChanged = (words: string) => {
    markListChanged(chartRef.current, encounterId, KINDS[kind].record)
    setSuccess(words)
    setNote('')
    showPageError(current => current.warning ? NO_ERROR : current)
  }

  /** A read after a change that failed: the page says it, with "Try again" beside it. */
  const sayUnread = (error: PageError) => { setOutdated(true); showPageError(error) }

  /** Shows the order as just read. */
  const showRead = ({ record, crossFacilityOrders }: OrderRead): readonly ClinicalRecord[] => {
    // A saved order the consultation's list still holds (no read of it has listed it yet) is shown there as read here.
    if (record) {
      heldRecordRead(chartRef.current, encounterId, KINDS[kind].record, record)
      withdrawalRead(record)
    }
    setLoaded(record ? { status: 'ready', record, crossFacilityOrders } : { status: 'missing' })
    setOutdated(false)
    setLabSaid(said => said && record && settles(record, said) ? null : said)
    return record ? [record] : []
  }

  /**
   * The order read again after a change, as today's page re-reads its list: the rows, or 'failed' once `failed` is
   * given the sentence. `behind` an open form, which waits for it itself or stays usable meanwhile, it locks nothing, and
   * a change started meanwhile overtakes it (`overtakeRead`). An order that `tells` nothing new leaves the page as it is.
   */
  const reload = async (failed: (error: PageError) => void = sayUnread, behind = false,
    tells: (record: ClinicalRecord) => boolean = () => true): Promise<Reload> => {
    // Two reads can overlap (a withdrawal while a status change's read is out): an older answer is dropped (null, as
    // today's), and the lock stays until the latest read lands.
    const seq = ++readSeq.current
    if (behind) readBehind.current = seq
    else setReloading(true)
    // A change (or an attempt at one) here changes the consultation's Orders list too: read afresh when it opens again.
    markListChanged(chartRef.current, encounterId, KINDS[kind].record)
    try {
      const read = await readOrder(chartRef.current, encounterId, kind, orderId, true)
      if (seq !== readSeq.current) return null
      return read.record && !tells(read.record) ? [read.record] : showRead(read)
    } catch (caught) {
      if (seq !== readSeq.current) return null
      failed(reloadFailed(caught))
      return 'failed'
    } finally {
      if (seq === readSeq.current) setReloading(false)
    }
  }

  /** Drops a read whose answer would be of before the change that starts now, or of before the answer that has just come. */
  const dropRead = () => { readSeq.current += 1; setReloading(false) }
  /** A change starting while the order is read again behind a form: that read is overtaken, never waited for. */
  const overtakeRead = () => { if (readBehind.current === readSeq.current) dropRead() }

  /**
   * "Try again": the order read again, fresh, as the change read it, with no access re-check (reads need none). While
   * it reads, the actions are locked, as after any change (a withdrawal is not, as today's is not). The sentence that
   * the order could not be read stays until it is, then goes, focus moving from Try again to "Actions"; a change made
   * meanwhile says its own outcome, which this never replaces. A warning's own words stay either way. A try that fails
   * says it again, so it is announced even in the same words.
   */
  const tryAgain = async (event: { readonly currentTarget: HTMLButtonElement }) => {
    const button = event.currentTarget
    const shown = pageError
    const outcome = (next: PageError) => showPageError(current => current !== shown ? current : next)
    const read = await reload(failed => outcome({ ...(shown.warning ? shown : failed), said: (shown.said ?? 0) + 1 }))
    if (read === 'failed' || read === null) return
    outcome(shown.warning ? { ...shown, again: false } : NO_ERROR)
    // Try again goes with the sentence: focus on it, or on nothing, moves to "Actions", never from elsewhere.
    const active = document.activeElement
    if (active === button || active === null || active === document.body) setFocusIds([ACTIONS_ID, TITLE_ID])
  }

  const shown = asRead(pageError, loaded.status === 'ready' ? loaded.record : undefined)
  // What the create page or a change said, under one key on every state of the page: the live region is there, empty,
  // while the order loads, and is filled in where it stands. One that arrives with its words may not be announced.
  const said = (
    <Fragment key="said">
      <div role="status">
        {success && !loading ? <p className="hid-ehr-clinical-status">{success}</p> : null}
        {shown.success ? <p className="hid-ehr-clinical-status">{shown.success}</p> : null}
        {note && !loading ? <div className="hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-tone-caution"><p>{note}</p></div> : null}
      </div>
      {shown.error ? (
        <ErrorBox>
          <p key={pageError.said ?? 0} id={ERROR_ID}>{shown.error}</p>
          {/* Busy, it stays focusable (aria-disabled, aria-busy), so focus stays on it, and a second press does nothing. */}
          {pageError.again ? <p><EhrButton variant="secondary" size="sm" onClick={tryAgain}>Try again</EhrButton></p> : null}
        </ErrorBox>
      ) : null}
    </Fragment>
  )

  if (loaded.status === 'loading') return <><Loading label="Loading records…" />{said}{printArea}</>
  if (loaded.status === 'error') return <><RecordHeadingOnly title={info.title} back={back} />{said}{loaded.text ? <ErrorBox>{loaded.text}</ErrorBox> : null}{printArea}</>
  // The page's heading first, then what the create said, as on the other states.
  if (loaded.status === 'missing') return <><RecordNotFound backHref={back} />{said}{printArea}</>

  const record = loaded.record
  const status = text(record.status)
  const version = String(record.rowVersion)
  const route = routeOf(record)
  const routed = routedElsewhere(route)
  const rights = orderRights(chart, loaded.crossFacilityOrders)
  const canWrite = chart.canWrite && chart.can(info.write)
  const patient = patientWord(chart)
  const context: RouteContext = { facilityId: chart.facilityId, orderingFacility: chart.facilityName, patient }
  const title = orderTitle(kind, record)

  const warning = routed ? routedChangeWarning(route, patient, wrongPatientServed, lateCorrectionServed)
    : !lab && (status === 'active' || status === 'on_hold') ? PHARMACY_NOT_TOLD : undefined
  const taken = sent !== null && sent.to === (lab ? 'lab' : 'pharmacy') ? sent : null
  // Send to pharmacy for the prescriber (0133): this hospital's own pharmacy, at the version shown.
  const sendOwnPharmacy = !lab && ownSendOffered({ record, actor, facilityId: chart.facilityId, canWrite: chart.canWrite && chart.can('ehr.prescription.write'),
    routed, handoff }) && !taken && !visitOver
  // Today's pharmacist hand-off (staff/routes/Clinical.tsx:1865), offered on every active prescription not sent elsewhere
  // to a role that may accept pharmacy work, beside the prescriber's Send to pharmacy where that is offered too, as
  // classic offers it, also once this hospital's pharmacy holds the prescription: Pharmacy then refuses it (409
  // IDEMPOTENCY_CONFLICT), and the page says so in classic's words (PHARMACY_ALREADY_HOLDS). Parity "Live, Send to Pharmacy".
  const sendPharmacy = !lab && status === 'active' && chart.canWrite && chart.can('pharmacy.work-item.accept') && !routed && !taken && !visitOver
  /**
   * Whether a lab request, as read, can be sent to Lab from this page. Never one with a withdrawn result, which the
   * laboratory has already and wouldn't repeat, nor one whose sample it rejected: it takes no other on this request. Not one
   * this hospital's laboratory holds as it is now: sending it again would change nothing. One that changed since, or where
   * that isn't known, still can be, and Lab then says what it holds; so does one that Lab has answered it holds an earlier
   * version of.
   */
  const labCanBeSent = (read: ClinicalRecord | undefined) => read !== undefined && lab && canGoToLab(read) && !labWithdrewAny(read) && !labNeedsNewRequest(read)
    && canWrite && rights.canSendToLab && !now.current.visitOver && (now.current.held || !labHoldsThisVersion(read))
  const rejected = lab && labNeedsNewRequest(record)
  // No result comes from a request whose sample was rejected, unless one was withdrawn before.
  const results = lab && status !== 'draft' && chart.can('lab.result.released.read') && !routed && (!labSampleRejected(record) || labWithdrewAny(record))
  // The reasons given on this prescription to go ahead over an allergy warning (7fbb04aa), whatever its status: null
  // from an EHR before 7fbb04aa, which does not say (the page says plainly it can't show them, never that there are none).
  const overrides = lab ? null : parsePrescriptionAllergyAcknowledgements(record.allergyAcknowledgements)
  // An active request this hospital's own laboratory has no copy of says so for as long as that is true, whatever the
  // save said and when (progress.ts labHasNoCopy); once Lab has answered that it took it, no more.
  const laboratory = ownDepartment('laboratory', chart.facilityName)
  const noCopy = lab && labHasNoCopy(record)
  // The laboratory withdrew the result and has nothing left to do: the test is asked for again, on a request of its own.
  const askAgain = lab && asksAgain(record)
  // It withdrew one of its results, by the request as read or by the released results read since, which then know better than its progress.
  const oneWithdrawn = lab && !labResultWithdrawn(record) && (labWithdrewAny(record) || Boolean(inCard?.withdrawn))
  const sendLab = labCanBeSent(record) && !taken && !oneWithdrawn
  // The EHR sends no request elsewhere that this hospital's own laboratory has: not offered where that laboratory rejected the sample or withdrew a result.
  const sendElsewhere = rights.canRoute(kind) && mayBeSent(record) && !visitOver && !rejected && !oneWithdrawn && !(lab && labResultWithdrawn(record))
  const resultsAhead = inCard?.ahead === record
  const noneLeft = lab && labResultWithdrawn(record) && !routed
  // Whether the card has been read since the request said so: only then is one that it doesn't show known to have never been released.
  const cardRead = inCard?.card === withdrawals
  const readFailed = failedCard === withdrawals
  const neverSeen = cardRead && labWithdrewAny(record) && neverReleased(inCard.results)
  // What was withdrawn comes before to ask for the test again, and before anything else on the page. One that says to repeat it now asks for it itself.
  const toLookAgain = lab && inCard ? lookAgain(inCard.results) : []
  // Until the card has been read, nothing says whether it has to be repeated now.
  const askToRepeat = cardRead ? repeatNow(inCard.results) ? null : oneWithdrawn ? ASK_ONE_AGAIN : ASK_AGAIN
    : [oneWithdrawn ? LAB_WITHDREW_ONE : LAB_WITHDREW, !results ? WHY_NOT_SHOWN : readFailed ? WHY_NOT_READ : resultsOpen ? '' : VIEW_WHY].filter(Boolean).join(' ')
  const withdrawn = oneWithdrawn || noneLeft ? [...toLookAgain, askToRepeat, neverSeen ? THAT_NEVER_RELEASED : results && resultsOpen && !readFailed ? READ_BELOW : null]
    .filter((words): words is string => words !== null) : []
  // The test is asked for again on a request of its own, also where this one is closed or its other results stand, or its sample was rejected.
  const newRequest = (oneWithdrawn || noneLeft || (lab && labSampleRejected(record))) && !routed && canWrite && !visitOver
  // Where the patient stopped it going to another laboratory, whether they want the test here is theirs to say.
  const askPatient = !visitOver && route?.effectiveState === 'withdrawn' && route.endedKind === 'patient'
  // While the page says that it may have gone to another facility, and to open it again first, nothing here asks for a send.
  const { maybeSent } = now.current
  const notReceived = noCopy && !taken && !outdated && !sending && !labSaid
    ? `${notReceivedText(laboratory)}.${maybeSent ? '' : ` ${askPatient ? askPatientFirst(sendLab)
      : sendLab ? 'Press Send to Lab, or contact the laboratory.' : 'Contact the laboratory.'}`}` : null
  // Said once: not where a warning says it in the same words, nor while its form does. "Send again" is said only where that
  // is offered, and not beside the form that does it; that Lab holds an earlier version stands, whatever the form says since.
  const leftOpen = labSaid && (labSaid.held ? !heldInForm : sendLab && selected !== 'lab') && labSaid.text !== shown.words
    ? besideProgress(labSaid.text, record) : null
  // From the request as read, so it stands each time a cancelled request is opened, not only just after the cancellation.
  const notTold = lab && status === 'cancelled' && !resultsAhead ? cancelNotTold(record, laboratory) : null
  // What stands above the actions, once: not beside a warning in the same words.
  // What was withdrawn speaks first (`withdrawn`), and asks for the test again itself.
  const standing = [visitOver ? VISIT_IN_ERROR : null, askAgain ? null : notReceived ?? notTold ?? (rejected ? oneWithdrawn ? null : SAMPLE_REJECTED : leftOpen)]
    .filter((words): words is string => words !== null && words !== shown.words)
  const changes: readonly StatusOption[] = !canWrite ? []
    : lab ? routed ? ROUTED_LAB_CHOICES[status] ?? [] : notReceived || askAgain || rejected ? [CANCEL_REQUEST] : labRequestChoices(status, rights.canSendToLab)
      : PRESCRIPTION_TRANSITIONS[status] ?? []
  // Activate and Resume send it too, and the EHR completes none there either.
  const choices = changes.filter(option => !visitOver || (option.value !== 'active' && option.value !== 'completed'))
  // Whoever reads that the laboratory has no copy and can't send it from here is told whom to ask, also when they can't
  // change the request; not where the patient is to be asked first, which says it too, nor where it may have gone elsewhere.
  // Nor where the sample was rejected: the laboratory isn't working on it, and no one is to send it again.
  const labNotes = askAgain ? canWrite ? [CANCEL_WHEN_TOLD] : [] : rejected ? canWrite ? [LAB_STOPPED] : [] : lab && !routed
    ? [canWrite ? notReceived ? LAB_HAS_NO_COPY : LAB_NOT_TOLD[status] : undefined,
      !visitOver && !(maybeSent && status === 'active') && (notReceived ? !sendLab && !askPatient : canWrite && !rights.canSendToLab && !(oneWithdrawn && status === 'active')) ? LAB_SENT_BY_OTHERS[status]
        : undefined].filter((note): note is string => Boolean(note)) : []

  const actions: Action[] = [
    ...(newRequest ? [{ id: 'ask-again', label: 'New lab request', to: href(encounterId, 'orders', 'new', 'laboratory') }] : []),
    ...choices.map(option => ({ id: `status-${option.value}`, label: statusLabel(option) })),
    ...(sendOwnPharmacy ? [{ id: 'own-pharmacy', label: 'Send to pharmacy' }] : []),
    ...(sendPharmacy ? [{ id: 'pharmacy', label: 'Send to Pharmacy' }] : []),
    ...(sendLab ? [{ id: 'lab', label: 'Send to Lab' }] : []),
    ...(sendElsewhere ? [{ id: 'route', label: sendLabel(info.route) }] : []),
    ...(results ? [{ id: 'results', label: resultsOpen ? 'Hide released results' : 'View released results', toggle: true }] : []),
    ...(!lab && isPrintable(record) ? [{ id: 'print', label: 'Print prescription', print: true }] : []),
  ]
  const printResult = (): ResultPrint => {
    const job = startPaper('lab-result')
    return {
      print: (test, lines, tell) => print('lab-result', (
        <LabResultPaper facility={chart.facilityName} patient={paperPatient(chart.facts)} test={test} lines={lines} printedAt={printedAt()} />
      ), job, tell),
      cancel: job.cancel,
    }
  }

  const confirm = (label: string, description?: string) => new Promise<boolean>(answer => setAsking({ label, description, answer }))

  /**
   * A saved lab request Lab does not hold, or holds at another version: the change stands, so it is said as a warning.
   * Another form opened meanwhile (`formOpen`) keeps the focus.
   */
  const labWarning = (warning: Omit<OrderWarning, 'what'>, reloaded: Reload, { sendable = false, formOpen = false } = {}) => {
    const next = warned({ ...warning, what: 'request' }, reloaded)
    showPageError(next)
    const settled = Array.isArray(reloaded) && asRead(next, reloaded[0] as ClinicalRecord | undefined).success !== ''
    showWarning.current = !settled
    setFocusIds(formOpen ? [] : settled ? [ACTIONS_ID] : sendable ? [actionId('lab'), TITLE_ID] : [TITLE_ID])
  }

  /** The visit was marked entered in error: nothing more can be sent from it, so the form closes and the page says so. */
  const sayVisitInError = () => {
    setVisitOver(true)
    setSelected(null)
    showPageError(warned({ text: VISIT_IN_ERROR, what: info.what, listChanged: false }, null))
    showWarning.current = true
    setFocusIds([TITLE_ID])
  }

  /**
   * After the EHR's 409 ALLERGY_ACKNOWLEDGEMENT_REQUIRED on Activate, Resume, a send to another facility (0117; a
   * draft's send or an active prescription's alike) or Send to Pharmacy (hid-system#218): the warning for the medicine
   * the prescription holds, shown in the form that was sent, which answers what to say.
   */
  const warnAboutAllergies = (ack: AllergyAcknowledgementState, refusal: AllergyRefusal) =>
    warnAfterRefusal({ ack, refusal, medicine: storedMedicine(record), chart })

  /**
   * A status change. A prescription's Activate or Resume carries `allergyAcknowledgement` only when sent again after
   * the EHR's allergy warning, with the same version and reason for the change (nothing was written on the 409).
   */
  async function changeStatus(next: string, why: string, allergyAcknowledgement: AllergyAcknowledgement | null = null) {
    const expectedRowVersion = rowVersion(record.rowVersion)
    if (!expectedRowVersion) throw new PlainError('Reload the record before changing its status.')
    const toLab = lab && next === 'active'
    // "Cancel request" (CANCEL_REQUEST), offered only while the laboratory has no copy, rejected the sample, or has withdrawn its result.
    const cancelsRequest = lab && cancelsHere(record) && next === 'cancelled'
    setSuccess('')
    // How an earlier cancellation ended is over: this one says its own end.
    showPageError(current => toLab || (cancelsRequest && current.warning?.cancelEnd) ? NO_ERROR : current)
    await chart.verify()
    if (cancelsRequest) {
      // A cancellation isn't passed to the laboratory: read again just before, so it goes only where there is no test to stop. Not
      // by `reload`, whose read ends with the page: once confirmed, it is carried out also where the page is left.
      dropRead()
      const read = await readOrder(chart, encounterId, kind, orderId, true).catch(() => { throw new PlainError(`${CANCEL_NOT_CHECKED} Try again.`) })
      const rows = showRead(read)
      if (!read.record || !canBeCancelled(read.record, expectedRowVersion)) return sayNotCancelled(rows)
    }
    let saved: Awaited<ReturnType<typeof staffApi.updateRecord>>
    try {
      cancelSent.current = cancelsRequest
      if (!lab) {
        setChanging(count => count + 1)
        medicineMayHaveChanged(record.id)
      }
      saved = await staffApi.updateRecord(chart.facilityId, chart.patientId, encounterId, info.record, record.id,
        withAllergyAcknowledgement({ expectedRowVersion, changeReason: why, status: next }, lab ? null : allergyAcknowledgement))
      if (!lab) medicineMayHaveChanged(record.id, { answered: true })
    } catch (caught) {
      // With no answer it may have been saved all the same; refused for its version or status, it was changed elsewhere.
      // No paper names it as it was. The allergy warning changes nothing.
      const changedElsewhere = isHidApiError(caught) && (caught.status === 412 || (caught.status === 409 && !caught.code.startsWith('ALLERGY_')))
      if (!lab && (unanswered(caught) || changedElsewhere)) {
        medicineMayHaveChanged(record.id, { answered: true })
        setOutdated(true)
      }
      if (visitInError(caught)) return sayVisitInError()
      if (!cancelsRequest || !isHidApiError(caught) || (caught.status !== 409 && caught.status !== 412)) throw caught
      return sayNotCancelled(await reload())
    } finally {
      if (!lab) setChanging(count => count - 1)
    }
    // Lab keeps one work item per request: once it has accepted a send from here, or answered that it holds an earlier version,
    // it holds that one, whatever it makes of this.
    const answered = saved?.labHandoff ?? null
    const holdsEarlier = (taken || now.current.held) && answered?.state !== 'accepted'
    const labHandoff: LabHandoff | null = holdsEarlier ? { state: 'already_accepted', code: 'LAB_ORDER_ALREADY_ACCEPTED' } : answered
    const outcome = toLab ? labHandoffOutcome(labHandoff, record.status === 'on_hold' ? 'resumed' : 'activated', rights.canSendToLab,
      ownDepartment('laboratory', chart.facilityName)) : null
    if (toLab && saved && answered?.state === 'accepted') {
      setSent(sentFrom('lab', saved.labWorkItem, rowVersion(saved.rowVersion)))
      setLabSaid(null)
    }
    if (outcome && labHandoff?.state === 'already_accepted') setLabSaid({ text: outcome.text, held: true, first: null })
    // Activate or Resume of a prescription says what became of its send to this hospital's pharmacy (0133), when it says.
    const pharmacy = lab ? null : readPharmacyHandoff(saved?.pharmacyHandoff)
    if (pharmacy) setHandoff(pharmacy)
    if (!outcome || outcome.accepted) {
      sayChanged(outcome?.text ?? (lab ? 'Lab request status updated.' : `Prescription status updated.${pharmacy ? ` ${handoffText(pharmacy)}` : ''}`))
    }
    setSelected(null)
    const reloaded = await reload()
    if (outcome && !outcome.accepted) {
      return labWarning({ text: outcome.text, listChanged: outcome.listChanged === true, instead: onceReceived(outcome.received, rowVersion(saved?.rowVersion)) },
        reloaded, outcome)
    }
    if (cancelsRequest) return afterCancelled(reloaded)
    setFocusIds([ACTIONS_ID])
  }

  /** The request is cancelled, as read since: the laboratory may have taken it between the read before and the change. */
  const afterCancelled = (rows: Reload) => {
    const notTold = Array.isArray(rows) && rows[0] ? cancelNotTold(rows[0] as ClinicalRecord, laboratory) : null
    if (notTold) labWarning({ text: notTold, listChanged: false, reworded: read => read ? cancelNotTold(read, laboratory) : null }, rows)
    else setFocusIds([ACTIONS_ID])
  }

  /**
   * Released results are on the page. Where they show a withdrawal that the request as read doesn't, it is read again behind it, and until then
   * its progress isn't said (`ahead`). What the page says of a cancelled request goes by them too, so that is read again, unless they were all
   * ready, or withdrawn, by the last read. Nothing is read while a read is out already. A read that fails changes nothing, nor
   * does one of the cancelled request that shows nothing of the laboratory, as where it couldn't be asked.
   */
  const resultsShown = ({ results: released }: LabOrderReleasedResults) => {
    const { record: read, reloading: reading, inCard: before } = now.current
    const withdrawn = released.filter(isWithdrawn).length
    const standing = released.length - withdrawn
    const ahead = read !== undefined && withdrawn > 0 && (!labWithdrewAny(read) || withdrawn > (before?.withdrawn ?? withdrawn) || (standing === 0 && labSomeReady(read)))
    setInCard({ results: released, card: withdrawals, withdrawn, standing, ahead: ahead ? read : null })
    setFailedCard(null)
    if (!read || reading || released.length === 0) return
    if (!ahead && (read.status !== 'cancelled' || labResultsReady(read) || labResultWithdrawn(read))) return
    void reload(() => {}, true, again => again.status !== 'cancelled' || labHasCopy(again))
  }

  /** "Cancel request", which never ends without a word: what its form would say is said on the page once the form is closed. */
  const cancelRequest: typeof changeStatus = async (...change) => {
    setCancelling(true)
    cancelSent.current = false
    try {
      await changeStatus(...change)
    } catch (caught) {
      const end = !cancelSent.current ? 'unchecked' : unanswered(caught) ? 'unanswered' : 'refused'
      // The page was left: the request says it when it is opened again.
      if (!open.current) return leaveCancelEnd(read => cancelEnded(end, read))
      if (end === 'unanswered') return await sayUnanswered()
      const { selected: form, record: shownNow, version: versionNow } = now.current
      if (form === cancelForm && versionNow === rowVersion(record.rowVersion)) throw caught
      const words = end === 'refused' ? cancelEnded(end, shownNow) || notCancelledText(shownNow, laboratory) : refusalText(caught, STATUS_NOT_CHANGED)
      labWarning({ text: words, listChanged: false, cancelEnd: true }, null, { formOpen: form !== null })
    } finally {
      setCancelling(false)
    }
  }

  /** What a cancellation that ended so says beside the request as read since (progress.ts cancelEndText). */
  const cancelEnded = (end: CancelEnd, read: ClinicalRecord | undefined) => cancelEndText(end, read, laboratory, rowVersion(record.rowVersion))

  /**
   * "Cancel request" had no answer: it may have gone through, so the request is read again first, behind the form. Where it
   * is as it was, the form says so and keeps the reason; otherwise the page says what the request shows. Where it can't be
   * read, "Try again" beside that reads it, and the page then says what it shows.
   */
  const sayUnanswered = async () => {
    const rows = await reload(() => setOutdated(true), true)
    if (!open.current) return leaveCancelEnd(read => cancelEnded('unanswered', read))
    const read = Array.isArray(rows) ? rows[0] as ClinicalRecord | undefined : undefined
    const words = cancelEnded('unanswered', read)
    const { selected: form } = now.current
    if (read?.status === 'cancelled') {
      sayChanged(IS_CANCELLED)
      setSelected(null)
      return afterCancelled(rows)
    }
    if (read && form === cancelForm && canBeCancelled(read, rowVersion(record.rowVersion))) throw new PlainError(words)
    if (form === cancelForm) setSelected(null)
    labWarning({ text: words, listChanged: false, cancelEnd: true, ...(rows === 'failed' ? {
      instead: current => current.status === 'cancelled' ? IS_CANCELLED : null,
      reworded: (current, stale) => cancelEnded('unanswered', stale ? undefined : current),
    } : {}) }, rows, { formOpen: form !== null && form !== cancelForm })
  }

  /** "Cancel request" didn't cancel it: the page says why, by the request as read since, or once it is opened again. */
  const sayNotCancelled = (rows: Reload) => {
    const last = Array.isArray(rows) ? rows[0] as ClinicalRecord | undefined : undefined
    const words = notCancelledText(last, laboratory)
    if (!open.current) {
      // Where it can't be read then, nothing that this read showed need hold any more, but that a cancelled request stays so.
      const unread = last?.status === 'cancelled' ? words : cancelEnded('refused', undefined)
      return leaveCancelEnd(read => !read ? unread : cancelsHere(read) ? words : read.status === 'cancelled' ? '' : notCancelledText(read, laboratory))
    }
    setSelected(null)
    // Where it couldn't be read, "Try again" beside that reads it, and the page then says what it shows.
    labWarning({ text: words, listChanged: false, cancelEnd: true,
      ...(rows === 'failed' ? { reworded: (read, stale) => stale ? null : notCancelledText(read, laboratory) } : {}) }, rows)
  }
  /** Left for the request opened again, in the words for what it shows then (`undefined`: it can't be read). */
  const leaveCancelEnd = (words: (read: ClinicalRecord | undefined) => string) => {
    leaveForOrder(chart, { encounterId, kind }, { orderId, warning: { text: words(undefined), what: 'request', listChanged: false, cancelEnd: true,
      reworded: (read, stale) => words(stale ? undefined : read) } })
  }

  /**
   * Send to Pharmacy: the active prescription handed to this facility's Pharmacy at the version shown. Checked against
   * the patient's allergies by the EHR (hid-system#218), as Activate is: it carries `allergyAcknowledgement` only when
   * sent again after the EHR's warning, under the same key (nothing was written on the 409).
   */
  async function handoffPrescription(why: string, key: string, allergyAcknowledgement: AllergyAcknowledgement | null = null) {
    const expectedRowVersion = rowVersion(record.rowVersion)
    if (!expectedRowVersion) throw new PlainError('Reload the prescription before sending it to Pharmacy.')
    setSuccess('')
    await chart.verify()
    let answer: unknown
    try {
      // The acknowledgement goes only when there is one: the first hand-off is sent exactly as before.
      const handoff = [chart.facilityId, chart.patientId, encounterId, record.id, expectedRowVersion, why, key] as const
      answer = await (allergyAcknowledgement ? staffApi.acceptPrescription(...handoff, allergyAcknowledgement) : staffApi.acceptPrescription(...handoff))
    } catch (caught) {
      if (!isHidApiError(caught)) throw caught
      // The allergy warning, and a reason the EHR did not accept, are the form's to show: the order is as it was.
      if (readAllergyRefusal(caught, false) || (allergyAcknowledgement && acknowledgementRefused(caught))) throw caught
      if (caught.code === 'IDEMPOTENCY_CONFLICT') throw new PlainError(PHARMACY_ALREADY_HOLDS)
      if (visitInError(caught)) return sayVisitInError()
      const changed = prescriptionChanged(caught)
      if (!changed) throw caught
      setSelected(null)
      showPageError(warned({ text: changed, what: 'prescription', listChanged: true }, await reload()))
      setFocusIds([TITLE_ID])
      return
    }
    sayChanged('Pharmacy accepted this exact prescription version.')
    setSent(sentFrom('pharmacy', answer, expectedRowVersion))
    setSelected(null)
    // The send is no longer offered (taken), so focus goes to the actions.
    setFocusIds([ACTIONS_ID])
  }

  /**
   * Send to pharmacy (0133): the prescriber's active prescription to this hospital's own pharmacy at the version shown.
   * Checked against the patient's allergies by the EHR, as the hand-off is: it carries `allergyAcknowledgement` only
   * when sent again after the EHR's warning. Answers the form's error while trying again can help (pending, the pharmacy
   * not reached); any other answer closes the form and is said on the page.
   */
  async function sendToOwnPharmacy(allergyAcknowledgement: AllergyAcknowledgement | null): Promise<string | undefined> {
    const expectedRowVersion = rowVersion(record.rowVersion)
    if (!expectedRowVersion) throw new PlainError('Reload the prescription before sending it to the pharmacy.')
    setSuccess('')
    setPageError('')
    await chart.verify()
    let answer: { pharmacyHandoff?: unknown }
    try {
      answer = await staffApi.ownPharmacySend(chart.facilityId, chart.patientId, encounterId, record.id, expectedRowVersion, allergyAcknowledgement)
    } catch (caught) {
      if (!isHidApiError(caught)) throw caught
      if (readAllergyRefusal(caught, false) || (allergyAcknowledgement && acknowledgementRefused(caught))) throw caught
      if (caught.code === 'OWN_PHARMACY_SEND_UNAVAILABLE') throw new PlainError(OWN_SEND_UNAVAILABLE)
      // The patient's approval for changes ended after the check above: said in the form, in the chart's words.
      if (caught.code === 'CONSENT_REQUIRED') throw new PlainError(ownSendConsentEnded(patient))
      if (visitInError(caught)) {
        sayVisitInError()
        return undefined
      }
      // Not found (404), or changed meanwhile: the prescription is read again, which says what it holds now.
      const changed = caught.status === 404 ? OWN_SEND_NOT_FOUND : prescriptionChanged(caught)
      if (!changed) throw caught
      setSelected(null)
      showPageError(warned({ text: changed, what: 'prescription', listChanged: true }, await reload()))
      setFocusIds([TITLE_ID])
      return undefined
    }
    const pharmacy = readPharmacyHandoff(answer?.pharmacyHandoff)
    if (!pharmacy) throw new PlainError(OWN_SEND_FAILED)
    setHandoff(pharmacy)
    if (handoffRetryable(pharmacy)) return handoffText(pharmacy)
    setSelected(null)
    // Read again, so the pharmacy's progress shows what it holds now (it is no longer offered).
    if (pharmacy.status === 'sent') {
      sayChanged(handoffText(pharmacy))
      await reload()
    } else {
      const notSent: OrderWarning = { text: handoffText(pharmacy), what: 'prescription', listChanged: false }
      showPageError(warned(notSent, null))
      await reload(() => showPageError(warned(notSent, 'failed')))
    }
    setFocusIds([ACTIONS_ID])
    return undefined
  }

  /** Closes the Send to Lab form, and only it. Answers whether another form is open, which stays, with what was typed. */
  const closeLabForm = () => {
    setSelected(open => open === 'lab' ? null : open)
    return now.current.selected !== null && now.current.selected !== 'lab'
  }

  /**
   * The order read again behind the Send to Lab form, after a send with no clear answer. Where the request changed
   * meanwhile (the form stood on the version before), the page says so in its place, and the form goes. It goes too
   * where the laboratory has a copy that wasn't known of when the send was pressed (`hadCopy`): the page then says that
   * it has the request, or keeps what the send said where that copy could be an earlier version. Otherwise the form
   * stands with its own words. Once Lab has answered another send that it holds an earlier version, that says it all.
   */
  function afterLabRead(rows: Reload, said: LabSaid, sentVersion: number, hadCopy: boolean) {
    if (!Array.isArray(rows) || now.current.held) return
    const read = rows[0] as ClinicalRecord | undefined
    if (!read || rowVersion(read.rowVersion) !== sentVersion || routedElsewhere(routeOf(read))) {
      labAttempt.current = null
      setLabSaid(null)
      labWarning({ text: LAB_SEND_CHANGED, listChanged: true, reworded: current => labCanBeSent(current) ? null
        : current && labNeedsNewRequest(current) ? LAB_SEND_CHANGED_REJECTED : LAB_SEND_CHANGED_OVER }, rows,
        { formOpen: closeLabForm(), sendable: labCanBeSent(read) })
      return
    }
    if (hadCopy || !labHasCopy(read)) return
    const settled = settles(read, said)
    if (settled) {
      labHasOne()
      labAttempt.current = null
      setSuccess(labHasIt(laboratory))
    }
    if (!closeLabForm()) setFocusIds([settled ? ACTIONS_ID : actionId('lab')])
  }

  async function sendLabRequest(key: string) {
    const expectedRowVersion = rowVersion(record.rowVersion)
    if (!expectedRowVersion) throw new LabSendError('Reload the lab request before sending it to Lab.', false)
    const press = ++labSends.current.pressed
    const over = () => press <= labSends.current.over
    overtakeRead()
    setSuccess('')
    setPageError('')
    await chart.verify()
    let answer: unknown
    try {
      answer = await staffApi.sendLabRequestToLab(chart.facilityId, chart.patientId, encounterId, record.id, expectedRowVersion, key)
    } catch (caught) {
      // Pressed twice, and Lab accepted the other: whatever this one came to is over. Where a read said that the
      // laboratory has it, and this one was refused as the request has changed since, it is shown as it is now.
      if (over()) {
        if (!now.current.taken && !visitInError(caught) && labSendRefusal(caught).reload) void reload(() => {}, true)
        return
      }
      if (visitInError(caught)) return sayVisitInError()
      // Lab's answer that it holds an earlier version stands, whatever a later send, or one pressed before it, comes to.
      const { held, maybeSent: elsewhere } = now.current
      const refusal = labSendRefusal(caught, !held && !elsewhere)
      if (refusal.reload) {
        const formOpen = closeLabForm()
        setLabSaid(said => said?.held ? said : null)
        const reloaded = await reload()
        if (over()) return
        const { text: words, otherwise } = refusal
        labWarning({ text: words, listChanged: true, reworded: read => otherwise && (now.current.held || !labCanBeSent(read)) ? otherwise : null }, reloaded,
          { formOpen, sendable: otherwise !== undefined })
        return
      }
      if (!held && (refusal.retry || refusal.held)) {
        // No clear answer, or Lab holds a version of it: what the page read before may no longer be so.
        const said: LabSaid = { text: refusal.text, held: refusal.held === true,
          first: noCopy || labSaid?.first === expectedRowVersion ? expectedRowVersion : null }
        setLabSaid(said)
        // The form says it at once, and the order is read again behind it, which can settle it. A read that fails adds
        // nothing. What Lab itself answered it holds isn't read again: a read could say otherwise for a moment.
        if (refusal.retry) void reload(() => {}, true).then(rows => afterLabRead(rows, said, expectedRowVersion, labHasCopy(record)))
      }
      throw new LabSendError(besideProgress(refusal.text, record), refusal.retry === true, refusal.held)
    }
    labHasOne()
    // A read still running is of before this.
    dropRead()
    const { version: shownNow } = now.current
    // The request has changed since: a warning, which stands until the request is opened again, as Lab's own answer that it
    // holds an earlier version does. Where the request isn't found any more, the page can't tell.
    const earlier = shownNow !== null && shownNow !== expectedRowVersion
    setLabSaid(earlier ? { text: LAB_ACCEPTED_EARLIER, held: true, first: null } : null)
    sayChanged(earlier ? '' : shownNow === null ? LAB_ACCEPTED_AS_SENT : 'Lab accepted this lab request at its current version.')
    setSent(sentFrom('lab', answer, expectedRowVersion))
    setSelected(null)
    if (earlier) labWarning({ text: LAB_ACCEPTED_EARLIER, listChanged: false }, null)
    // The send is no longer offered (taken), so focus goes to the actions.
    else setFocusIds([ACTIONS_ID])
  }

  /**
   * Sends the order to another facility. A prescription's send, a draft's or an active one's, is checked against the
   * patient's allergies (0117): it carries `allergyAcknowledgement` only when sent again after the EHR's warning, under
   * the same key (nothing was written on the 409, and the send's digest leaves the acknowledgement out). A lab request
   * never carries one.
   */
  async function sendOrder(destination: OrderDestination, attestationTextVersion: string, key: string,
    allergyAcknowledgement: AllergyAcknowledgement | null = null) {
    const expectedRowVersion = rowVersion(record.rowVersion)
    if (!expectedRowVersion) throw new PlainError('Reload the list before sending it.')
    const went = `${lab ? 'Lab request' : 'Prescription'} sent to ${destination.facilityName}.`
    overtakeRead()
    setSuccess('')
    setPageError('')
    // A check that fails sent nothing: its own words, never that the order may have gone.
    await chart.verify().catch(caught => { throw new PlainError(refusalText(caught, 'The order could not be sent. Try again.')) })
    try {
      await orderRoutesApi.send(chart.facilityId, chart.patientId, encounterId, info.route, record.id,
        withAllergyAcknowledgement({ expectedRowVersion, receivingFacilityId: destination.facilityId, attestationTextVersion },
          lab ? null : allergyAcknowledgement), key)
    } catch (caught) {
      // The allergy warning, and a reason the EHR did not accept, are the send form's to show: the order is as it was.
      if (!lab && (readAllergyRefusal(caught, false) || (allergyAcknowledgement && acknowledgementRefused(caught)))) throw caught
      if (visitInError(caught)) return sayVisitInError()
      const refusal = sendRefusal(caught, info.route, destination.facilityName, patient)
      if (!refusal.reload) throw caught
      setSelected(null)
      setOutdated(true)
      setLabSaid(said => said?.held ? said : null)
      const rows = await reload()
      // With no answer it may have gone: the order read since says so where it holds another route than before, to the same facility.
      const arrived = (read: ClinicalRecord) => {
        const latest = routeOf(read)
        return refusal.unanswered && latest && latest.id !== route?.id && latest.receivingFacility.id === destination.facilityId ? went : null
      }
      // This page has no list to check: with no answer it says to open the order again, in Lane D's words.
      const words = refusal.unanswered ? { text: mayHaveGone(kind, destination.facilityName), listChanged: false, maybeSent: true as const }
        : { text: refusal.text, listChanged: true }
      showPageError(warned({ ...words, what: info.what, instead: arrived }, rows))
      setFocusIds(Array.isArray(rows) && rows[0] && arrived(rows[0] as ClinicalRecord) ? [ROUTE_TITLE_ID, TITLE_ID] : [TITLE_ID])
      return
    }
    setOutdated(true)
    setLabSaid(said => said?.held ? said : null)
    sayChanged(`${went} It waits there until ${destination.facilityName} accepts it, and ${patient} is told in the Health ID app.`)
    setSelected(null)
    await reload()
    setFocusIds([ROUTE_TITLE_ID, TITLE_ID])
  }

  async function withdrawRoute(sent: OrderRouteSummary, why: OrderRouteWithdrawReason) {
    setSuccess('')
    setPageError('')
    try {
      await orderRoutesApi.withdraw(chart.facilityId, chart.patientId, encounterId, info.route, record.id, sent, why)
    } catch (caught) {
      const refusal = withdrawRefusal(caught)
      if (!refusal.reload) throw caught
      // Whether the list was reloaded is said with what the read came to.
      const words = refusal.text.replace(' The list has been reloaded.', '')
      showPageError(warned({ text: words, what: info.what, listChanged: words !== refusal.text }, await reload()))
      setFocusIds([ROUTE_TITLE_ID, TITLE_ID])
      return
    }
    sayChanged(`Withdrawn from ${sent.receivingFacility.name ?? 'the other facility'}. ${patient} is told in the Health ID app.`)
    await reload()
    setFocusIds([actionId('route'), TITLE_ID])
  }

  const statusForm = (option: StatusOption) => (
    <StatusChange key={`status-${option.value}-${version}`} option={option} lab={lab} notice={warning} disabled={reloading}
      // "Cancel order?" says the form's warning (Pharmacy not told, or the other facility's change), when it has one.
      confirmCancel={() => confirm(statusLabel(option), option === CANCEL_REQUEST ? askAgain ? CANCEL_WHEN_TOLD : rejected ? LAB_STOPPED : LAB_HAS_NO_COPY : warning)}
      onChange={option === CANCEL_REQUEST ? cancelRequest : changeStatus}
      // A prescription's Activate and Resume are checked against the patient's allergies by the EHR (0117).
      warnAboutAllergies={!lab && option.value === 'active' ? warnAboutAllergies : undefined} />
  )

  const pharmacyForm = (
    <PharmacyHandoff key={`pharmacy-${version}`} disabled={reloading} warnAboutAllergies={warnAboutAllergies}
      onSend={async (why, allergyAcknowledgement) => {
        // One key per reason: sent again after no answer, or with the reason to go ahead after the allergy warning, it is
        // the same hand-off.
        if (pharmacyAttempt.current?.reason !== why) pharmacyAttempt.current = { reason: why, key: crypto.randomUUID() }
        await handoffPrescription(why, pharmacyAttempt.current.key, allergyAcknowledgement)
        pharmacyAttempt.current = null
      }} />
  )

  const ownPharmacyForm = (
    <OwnPharmacySend key={`own-pharmacy-${version}`} disabled={reloading} warnAboutAllergies={warnAboutAllergies} onSend={sendToOwnPharmacy} />
  )

  const labForm = (
    <div className="hid-ehr-clinical-orders-action-form">
      <RecordForm
        key={`lab-${version}`}
        fields={[]}
        submitLabel="Send to Lab"
        busyLabel="Sending…"
        disabled={reloading}
        onSubmit={async () => {
          labAttempt.current ??= crypto.randomUUID()
          setSending(count => count + 1)
          try {
            await sendLabRequest(labAttempt.current)
            labAttempt.current = null
          } catch (caught) {
            const retry = caught instanceof LabSendError ? caught.retry : true
            if (!retry) labAttempt.current = null
            const words = plainErrorText(caught, 'The lab request could not be sent to Lab.', { audience: 'facility' })
            return { formError: caught instanceof LabSendError && caught.held ? <SaidInForm words={words} shown={setHeldInForm} /> : words }
          } finally {
            setSending(count => count - 1)
          }
        }}
      >
        <p className="hid-ehr-clinical-orders-muted">{LAB_SEND_HINT}</p>
      </RecordForm>
    </div>
  )

  // The dispensing details (hid-system 0125) a prescription carries, each only where the EHR answered it. A pharmacy at
  // another facility sees none of them, so its send says so.
  const details = lab ? [] : detailLines(record)

  const form: ReactNode = (() => {
    if (!selected) return null
    const option = choices.find(item => `status-${item.value}` === selected)
    if (option) return statusForm(option)
    if (selected === 'own-pharmacy' && sendOwnPharmacy) return ownPharmacyForm
    if (selected === 'pharmacy' && sendPharmacy) return pharmacyForm
    if (selected === 'lab' && sendLab) return labForm
    if (selected === 'route' && sendElsewhere) {
      // A lab request's stays as it was filled in when a late read brings another version: nothing in it is about one.
      return <SendElsewhere key={lab ? 'route' : `route-${version}`} kind={info.route} context={context} priority={lab ? text(record.priority) || undefined : undefined}
        detailsNotSent={details.length > 0} onSend={sendOrder} onCancel={() => { setSelected(null); setFocusIds([actionId('route')]) }}
        warnAboutAllergies={lab ? undefined : warnAboutAllergies} />
    }
    return null
  })()

  const dose = decimalText(record.doseQuantity)
  // Where it is in this facility's own pharmacy or laboratory (ORD-3), only when there is something to say: no line
  // for a draft never sent, or for a backend that sends no progress (today's page).
  // A request the laboratory has no copy of says so above its actions instead (`notReceived`), with what to do.
  // So does one whose result was withdrawn, above both cards, and one whose results show a withdrawal that this read of it doesn't have.
  const progress = noCopy || noneLeft || resultsAhead ? null
    : lab && labResultWithdrawn(record) ? `${LAB_WITHDREW} ${WHY_NOT_SHOWN}` : ownProgressText(kind, record, undefined, laboratory)
  const progressLine: KeyValue[] = progress ? [{ label: lab ? 'Laboratory progress' : 'Pharmacy progress', value: progress }] : []
  const items: KeyValue[] = lab ? [
    { label: 'Test', value: <TestValue name={text(record.testDisplay)} code={codeText(text(record.testCodeSystem), text(record.testCode))} /> },
    { label: 'Priority', value: priorityText(record.priority) },
    { label: 'Specimen type', value: text(record.specimenTypeCode) },
    { label: 'Clinical information', value: text(record.clinicalInformation) },
    ...progressLine,
    { label: 'Recorded', value: formatWhen(record.createdAt) },
  ] : [
    { label: 'Medicine', value: text(record.medicationDisplay) },
    // The dose always with its unit, as entered (decimalText: no trailing zeros, a leading zero).
    { label: 'Dose', value: dose ? <Value value={dose} unit={text(record.doseUnit) || null} /> : '' },
    { label: 'Route', value: <RouteValue code={text(record.routeCode)} /> },
    { label: 'How often', value: text(record.frequency) },
    // The dispensing details, each only where the EHR answered it.
    ...details,
    { label: 'Instructions', value: text(record.instructions) },
    ...progressLine,
    { label: 'Recorded', value: formatWhen(record.createdAt) },
  ]

  return (
    <>
      <EhrPageHeading
        title={<span id={TITLE_ID} tabIndex={-1}>{title}</span>}
        back={<EhrBackButton label="Back to consultation" onClick={() => navigate(back)} />}
      />
      <DetailMeta status={status || 'unknown'} statusLabel={orderStatusLabel(kind, status)} saved={text(record.updatedAt) || record.createdAt} />
      {said}
      {withdrawn.length > 0 ? (
        <div role="note" aria-label="Withdrawn by the lab" className={`hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-${toLookAgain.length > 0 ? 'danger' : 'tone-caution'}`}>
          {withdrawn.map(words => <p key={words}>{toLookAgain.includes(words) ? <strong>{words}</strong> : words}</p>)}
        </div>
      ) : null}
      <DetailGrid>
        <SavedRecord items={items} />
        <EhrCard title={<span id={ACTIONS_ID} tabIndex={-1}>Actions</span>}>
          {lab || record.allergyAcknowledgements === undefined ? null
            : !overrides ? <p className="hid-ehr-clinical-orders-muted hid-ehr-clinical-allergy-override-unknown">{OVERRIDES_NOT_SHOWN}</p>
            : overrides.items.length > 0 || overrides.unread > 0
              ? <AllergyOverrides chart={chart} overrides={overrides} membershipId={membershipAt(actor, chart.facilityId)} /> : null}
          {standing.map(words => <div key={words} className="hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-tone-caution"><p>{words}</p></div>)}
          {actions.length > 0 ? (
            <div className="hid-ehr-clinical-orders-actions">
              <ActionList>
                {actions.map(action => {
                  // While the order is read again, a change can't be opened on the version shown (today's
                  // disabled={recordsLoading}): the button stays focusable and says so, and a press does nothing.
                  const shut = (reloading || cancelling) && !action.toggle && !action.print && !action.to && selected !== action.id
                  return (
                    <EhrButton key={action.id} id={actionId(action.id)} variant="secondary"
                      aria-expanded={action.print || action.to ? undefined : action.toggle ? resultsOpen : selected === action.id}
                      aria-disabled={shut || (action.print && paperWaits('prescription')) || undefined}
                      onClick={() => {
                        if (action.print) { printPaper('prescription'); return }
                        if (action.to) { navigate(action.to); return }
                        if (action.toggle) { setResultsOpen(!resultsOpen); return }
                        if (shut) return
                        setSelected(open => open === action.id ? null : action.id)
                      }}>
                      {action.label}
                    </EhrButton>
                  )
                })}
              </ActionList>
            </div>
          ) : askAgain || notReceived || notTold || rejected ? null : <NoActions />}
          <div role="status">{paperStatus ? <p className="hid-ehr-clinical-orders-muted">{paperStatus}</p> : null}</div>
          {taken ? <p className="hid-ehr-clinical-orders-route-status hid-ehr-clinical-orders-tone-positive">{sentText(taken, rowVersion(record.rowVersion), chart.facilityName)}</p> : null}
          {form}
          {labNotes.map(note => <p key={note} className="hid-ehr-clinical-orders-muted hid-ehr-clinical-orders-gap">{note}</p>)}
        </EhrCard>
      </DetailGrid>
      {results && resultsOpen ? (
        <ReleasedResults key={`results-${withdrawals}`} facilityId={chart.facilityId} requestId={record.id} revision={resultsRevision} withdrew={labWithdrewAny(record)} onRefresh={() => setResultsRevision(count => count + 1)}
          onShown={resultsShown} onFailed={() => setFailedCard(withdrawals)} onPrint={printResult} chart={chart} request={requestEnded(status)} />
      ) : null}
      {rights.novu && route ? (
        <RouteCard
          key={`route-${route.id}-${route.version}`}
          titleId={ROUTE_TITLE_ID}
          kind={info.route}
          route={route}
          orderStatus={record.status}
          context={context}
          canWithdraw={rights.canWithdraw}
          onWithdraw={withdrawRoute}
          loadViews={() => orderRoutesApi.routes(chart.facilityId, chart.patientId, encounterId, info.route, record.id).then(answer => answer.items)}
        />
      ) : null}
      <ConfirmAction
        open={asking !== null}
        label={asking?.label ?? 'Cancel order'}
        description={asking?.description}
        onConfirm={() => { asking?.answer(true); setAsking(null) }}
        onCancel={() => { asking?.answer(false); setAsking(null) }}
      />
      {printArea}
    </>
  )
}

/**
 * One status change: today's status form (Clinical.tsx:1819, :1830, :612-618), its title, reason and button. The
 * change is the action pressed above, so the form's button says it in the same plain verb ("Activate", "Cancel
 * order", "Put on hold"), never "New status: Activate" (QA of 1 Dec, item 5), rather than asking for it again.
 *
 * A prescription's Activate or Resume (`warnAboutAllergies`) is checked against the patient's allergies by the EHR
 * (0117), which knows the reasons already given for this prescription: it is sent first with no acknowledgement (never
 * one without a warning shown), and on the EHR's 409 the allergy warning appears here, with the tick and "Why is it
 * safe to go ahead?", apart from the reason for the change. Sent again with both, it carries the same reason for the
 * change and version. Closing the form leaves the order as it was, and drops the warning.
 */
function StatusChange({ option, lab, notice, disabled, confirmCancel, onChange, warnAboutAllergies }: {
  option: StatusOption
  lab: boolean
  /** What the change does that the prescriber must know (Pharmacy not told, or the other facility's change). */
  notice: string | undefined
  disabled: boolean
  confirmCancel: () => Promise<boolean>
  onChange: (next: string, why: string, allergyAcknowledgement: AllergyAcknowledgement | null) => Promise<void>
  warnAboutAllergies?: (ack: AllergyAcknowledgementState, refusal: AllergyRefusal) => Promise<string>
}) {
  const ack = useAllergyAcknowledgement()
  const noticeId = `order-status-${option.value}-warning`

  const submit = async (values: FormValues): Promise<SubmitOutcome> => {
    if (option.value === 'cancelled' && !(await confirmCancel())) return false
    // A warning shown: the tick and the reason first, each with its own error; nothing is sent without both.
    const shown = ack.warning !== null
    const acknowledgement = shown ? ack.acknowledgement() : null
    if (shown && !acknowledgement) return { formError: ALLERGY_GO_AHEAD_ERROR }
    try {
      await onChange(option.value, reason(values), acknowledgement)
    } catch (caught) {
      const refusal = warnAboutAllergies ? readAllergyRefusal(caught, acknowledgement !== null) : null
      if (refusal && warnAboutAllergies) return { formError: await warnAboutAllergies(ack, refusal) }
      if (acknowledgement && acknowledgementRefused(caught)) {
        ack.refuseReason()
        return { formError: ACK_REFUSED_ERROR }
      }
      return { formError: refusalText(caught, option === CANCEL_REQUEST ? `${CANCEL_NOT_THROUGH} ${STILL_STANDS}` : STATUS_NOT_CHANGED) }
    }
  }

  return (
    <div className="hid-ehr-clinical-orders-action-form">
      <p className="hid-ehr-clinical-orders-lead"><strong>{lab ? 'Lab request status' : 'Prescription status'}</strong></p>
      <RecordForm
        fields={[{ key: 'reason', label: 'Reason for change', required: true, maxLength: 500 }]}
        validate={values => minimum(values, 3)}
        submitLabel={statusLabel(option)}
        busyLabel="Updating…"
        disabled={disabled}
        // Today's status form ties its submit to the warning (staff/routes/Clinical.tsx:617-620).
        describedBy={notice ? noticeId : undefined}
        onSubmit={submit}
      >
        {notice ? <div id={noticeId} className="hid-ehr-clinical-orders-notice hid-ehr-clinical-orders-danger">{notice}</div> : null}
        {ack.warning ? <OrderAllergyWarning idPrefix="rx-status" headingLevel={3} warning={ack.warning} ticked={ack.ticked} reason={ack.reason}
          errors={ack.errors} focus={ack.focus} onTickedChange={ack.setTicked} onReasonChange={ack.setReason} /> : null}
      </RecordForm>
    </div>
  )
}

/**
 * Send to Pharmacy: today's form (a reason of at least 8 characters, "Send to Pharmacy"), handing the active
 * prescription to this facility's Pharmacy.
 *
 * The EHR checks the hand-off against the patient's allergies (hid-system#218), as it checks Activate and Resume: it is
 * sent first with no acknowledgement (never one without a warning shown), and on the EHR's 409 the allergy warning
 * appears here, with the tick and "Why is it safe to go ahead?", apart from the reason for the hand-off. Sent again with
 * both, it carries the same reason and version under the same key. Closing the form leaves the order as it was, and
 * drops the warning.
 */
function PharmacyHandoff({ disabled, onSend, warnAboutAllergies }: {
  disabled: boolean
  onSend: (why: string, allergyAcknowledgement: AllergyAcknowledgement | null) => Promise<void>
  warnAboutAllergies: (ack: AllergyAcknowledgementState, refusal: AllergyRefusal) => Promise<string>
}) {
  const ack = useAllergyAcknowledgement()

  const submit = async (values: FormValues): Promise<SubmitOutcome> => {
    // A warning shown: the tick and the reason first, each with its own error; nothing is sent without both.
    const shown = ack.warning !== null
    const acknowledgement = shown ? ack.acknowledgement() : null
    if (shown && !acknowledgement) return { formError: ALLERGY_GO_AHEAD_ERROR }
    try {
      await onSend(reason(values), acknowledgement)
    } catch (caught) {
      const refusal = readAllergyRefusal(caught, acknowledgement !== null)
      if (refusal) return { formError: await warnAboutAllergies(ack, refusal) }
      if (acknowledgement && acknowledgementRefused(caught)) {
        ack.refuseReason()
        return { formError: ACK_REFUSED_ERROR }
      }
      return { formError: refusalText(caught, 'Send to Pharmacy could not be completed.') }
    }
  }

  return (
    <div className="hid-ehr-clinical-orders-action-form">
      <p className="hid-ehr-clinical-orders-lead"><strong>Send active prescription to Pharmacy</strong></p>
      <RecordForm
        fields={[{ key: 'reason', label: 'Reason', required: true, maxLength: 500 }]}
        validate={values => minimum(values, 8)}
        submitLabel="Send to Pharmacy"
        busyLabel="Working…"
        disabled={disabled}
        onSubmit={submit}
      >
        {ack.warning ? <OrderAllergyWarning idPrefix="rx-pharmacy" headingLevel={3} warning={ack.warning} ticked={ack.ticked} reason={ack.reason}
          errors={ack.errors} focus={ack.focus} onTickedChange={ack.setTicked} onReasonChange={ack.setReason} /> : null}
      </RecordForm>
    </div>
  )
}

/**
 * Send to pharmacy (0133): no reason to give, the prescription as shown goes to this hospital's own pharmacy. The EHR
 * checks it against the patient's allergies: on its 409 the allergy warning appears here, with the tick and "Why is it
 * safe to go ahead?", and it is sent again with both. A pending send, or one that could not reach the pharmacy, stays
 * open with what the EHR said, so it can be sent again.
 */
function OwnPharmacySend({ disabled, onSend, warnAboutAllergies }: {
  disabled: boolean
  onSend: (allergyAcknowledgement: AllergyAcknowledgement | null) => Promise<string | undefined>
  warnAboutAllergies: (ack: AllergyAcknowledgementState, refusal: AllergyRefusal) => Promise<string>
}) {
  const ack = useAllergyAcknowledgement()

  const submit = async (): Promise<SubmitOutcome> => {
    const shown = ack.warning !== null
    const acknowledgement = shown ? ack.acknowledgement() : null
    if (shown && !acknowledgement) return { formError: ALLERGY_GO_AHEAD_ERROR }
    try {
      const again = await onSend(acknowledgement)
      if (again) return { formError: again }
    } catch (caught) {
      const refusal = readAllergyRefusal(caught, acknowledgement !== null)
      if (refusal) return { formError: await warnAboutAllergies(ack, refusal) }
      if (acknowledgement && acknowledgementRefused(caught)) {
        ack.refuseReason()
        return { formError: ACK_REFUSED_ERROR }
      }
      return { formError: refusalText(caught, OWN_SEND_FAILED) }
    }
  }

  return (
    <div className="hid-ehr-clinical-orders-action-form">
      <RecordForm fields={[]} submitLabel="Send to pharmacy" busyLabel="Sending…" disabled={disabled} onSubmit={submit}>
        <p className="hid-ehr-clinical-orders-muted">Sends this prescription, as shown, to this hospital’s pharmacy.</p>
        {ack.warning ? <OrderAllergyWarning idPrefix="rx-own-pharmacy" headingLevel={3} warning={ack.warning} ticked={ack.ticked} reason={ack.reason}
          errors={ack.errors} focus={ack.focus} onTickedChange={ack.setTicked} onReasonChange={ack.setReason} /> : null}
      </RecordForm>
    </div>
  )
}

/**
 * The sent state, from what Lab or Pharmacy answered, naming where it went (QA of 1 Dec, item 5): "Sent to Demo
 * Hospital pharmacy. Accepted by the pharmacy on 11 Nov 2026, 02:40." Once the order has a later version, the version
 * held is named, and that the change did not reach it.
 */
function sentText(sent: Sent, current: number | null, facilityName: string): string {
  const where = ownDepartment(sent.to === 'lab' ? 'laboratory' : 'pharmacy', facilityName)
  const who = sent.to === 'lab' ? 'the laboratory' : 'the pharmacy'
  const when = formatWhen(sent.acceptedAt)
  const held = current !== null && sent.version !== current
  const accepted = when ? `Accepted by ${who} on ${when}.` : `Accepted by ${who}.`
  return held ? `Sent to ${where} at version ${sent.version}. ${accepted} Later changes are not passed on.` : `Sent to ${where}. ${accepted}`
}

function RecordHeadingOnly({ title, back }: { title: string; back: string }) {
  const navigate = useNavigate()
  return <EhrPageHeading title={title} back={<EhrBackButton label="Back to consultation" onClick={() => navigate(back)} />} />
}

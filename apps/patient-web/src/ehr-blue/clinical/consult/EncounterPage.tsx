import { isHidApiError } from '@hid/http'
import { EhrButton, EhrCard } from '@hid/ui/ehr'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { staffApi, type ClinicalRecord, type DocumentRecord, type Encounter, type NoteRevision } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import { unanswered } from '../../../staff/orderRoutes'
import { isDemoFacility } from '../../blueFacilities'
import { ChartGate, EMERGENCY_NO_NOTES, useChart, type Chart } from '../parts/chart'
import {
  ActionList, ConfirmAction, DetailGrid, DetailMeta, HistoryCard, SavedRecord, VersionsCard, type HistoryItem, type VersionItem,
} from '../parts/Detail'
import { formatWhen, statusLabel, statusWords } from '../parts/format'
import type { KeyValue } from '../parts/KeyValueList'
import { MoreActions } from '../parts/MoreActions'
import { ErrorBox, Loading, NoActions, RecordHeading, RecordNotFound } from '../parts/Notices'
import { COMPLETE_FIELD, RecordForm, type FieldDef, type FieldErrors, type FormValues, type SubmitOutcome } from '../parts/RecordForm'
import { useClinical, useWorkspaceHref } from '../parts/Workspace'
import {
  DischargeSummaryPaper, PrescriptionPaper, clinicianName, heldDrugs, isListedTest, isPrintable, paperPatient, prescriberName, printableDrugs, shown,
  type DischargeSummary, type Section,
} from '../parts/clinicalPrint'
import { NOT_PRINTED_OVER, NOT_PRINTED_VISIT_UNREAD, NOT_PRINTED_VISIT_UNSURE, medicineMayHaveChanged, onMedicineChanged, usePapers, type PaperNow } from '../parts/usePapers'
import { NOTE_TRANSITIONS, isObservation, noteStatus as observationStatus } from '../nursing/observations'
import { NO_RECORD_ACCESS, recordKey } from '../triage/records'
import { vitalStatus } from '../triage/vitals'
import { DiagnosesCard } from './Diagnoses'
import { DocumentsCard } from './Documents'
import {
  AMEND_LABEL, CLOSING_STATUSES, COMPLETED_ERROR_WARNING, ENCOUNTER_CHANGED, ENCOUNTER_CREATED, ENCOUNTER_NOT_FOUND, ENCOUNTER_STATUS_UPDATED,
  ENCOUNTERS_FAILED, GO_TO_NOTES, NOTES_ANCHOR, GO_TO_ORDERS, IMPORTED_VISIT, NO_CONSENT, OPEN_ORDERS, OPEN_PATIENT_AGAIN, REASON_SHORT, SIGNED_NOTES, encounterTransitions,
  NEW_DIAGNOSIS_FIELDS, NEW_DIAGNOSIS_INITIAL, NEW_DIAGNOSIS_REFUSED, NOTES_ARE_DRAFTS, NOTE_EIE_LABEL, NOTE_ON_LATER_PAGE, NOTE_STATUS_ON_LATER_PAGE, NOTE_STATUS_UPDATED, NO_COMPLAINT, NO_WRITE, REASON_FIELD, RECORD_NOT_SAVED, RECORD_SAVED, RELOAD_FAILED, RELOAD_NOTE,
  RELOAD_RECORD, REVISION_FAILED, REVISION_REASON_FIELD, REVISION_RECORDED, SAVE_DRAFT, SIGN_LABEL, STATUS_FAILED, TITLE, UPDATING,
  WRITE_NOTE_LABEL, ADDED_NOTE_TYPES, ADDED_NOTES_LABEL, CHOOSE_NOTE_TYPE, CHOOSE_NOTE_TYPE_ERROR, CONSULTATION_NOTE_TYPE, MORE_ADDED_NOTES,
  addedNotes, consultationNote, contentCheck, draftNoteReminder, editDraftLabel, noteTypeLabel, encounterClosesRecords, encounterTitle, encounterTypeLabel, field,
  isoNow, newDiagnosisBody, newDiagnosisCheck, reasonCheck, recordStatus, refusedFieldErrors, retractionNotPermitted, rowVersion, text, useLatest,
} from './encounters'
import { useShareConsultations } from './chartConsultations'
import { NotesCard } from './Notes'
import { EncounterOrders, orderPath } from './orders'
import { KINDS, learnFrom, orderStatusLabel, ownDepartment } from './orders/orders'
import { labNeedsAttention, progressDetail } from './orders/progress'
import { useDocumentList, useRecordList, useRevisions, type RecordList } from './records'
import { VitalsCard } from './Vitals'

/** One encounter's page, or the chart's own state. */
export function EncounterPage() {
  const href = useWorkspaceHref()
  const chart = useChart()
  if (chart && chart.purpose === 'direct-care') return <ChartGate>{open => <EncounterLoader chart={open} />}</ChartGate>
  return (
    <>
      <RecordHeading title={TITLE} backHref={href()} />
      <ChartGate emergencyNotice={EMERGENCY_NO_NOTES}>{open => <EncounterLoader chart={open} />}</ChartGate>
    </>
  )
}

type Loaded =
  | { readonly phase: 'loading' }
  | { readonly phase: 'missing' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly encounter: Encounter; readonly others: readonly Encounter[] }

/**
 * Reads the encounter, with the first page of the patient's other encounters, after the chart's access check: the
 * visit list's own check when the visit was opened from it (its pass, in router state, used once: classic re-checks on
 * loading the encounters, not on choosing one, staff/routes/Clinical.tsx:1316, :1838), else a fresh check, as
 * classic's every Clinical load makes (Clinical.tsx:1316), so a visit reached by its address, or again later, says
 * ACCESS_ENDED and closes the patient once access has ended. Every save still re-checks first (chart.verify). A role
 * that can't read visits sees the record pages' sentence, and nothing is read (parity 3.3-50).
 */
function EncounterLoader({ chart }: { chart: Chart }) {
  const href = useWorkspaceHref()
  if (!chart.can('ehr.encounter.read')) {
    return (
      <>
        <RecordHeading title={TITLE} backHref={href()} />
        <ErrorBox>{NO_RECORD_ACCESS}</ErrorBox>
      </>
    )
  }
  return <EncounterReader chart={chart} />
}

function EncounterReader({ chart }: { chart: Chart }) {
  const href = useWorkspaceHref()
  const { recordId = '' } = useParams()
  const location = useLocation()
  const { facilityId, patientId } = chart
  const checked = useLatest(chart.checked)
  // The visit list's pass, as the visit was opened (it is used once, by the first read).
  const pass = useRef<unknown>((location.state as { checked?: unknown } | null)?.checked)
  const [loaded, setLoaded] = useState<Loaded>({ phase: 'loading' })
  // The first page of consultations read here is shared with the chart's sections (chartConsultations), whatever
  // becomes of the consultation's own read; so is which consultation is open, from the start, and whether it failed.
  const share = useShareConsultations()

  useEffect(() => {
    let current = true
    setLoaded({ phase: 'loading' })
    share.opened(recordId)
    void (async () => {
      let listing = false
      try {
        const handed = pass.current
        pass.current = undefined
        await checked.current(handed)
        listing = true
        const list = staffApi.encounters(facilityId, patientId).catch(() => null).then(page => {
          const items = (page?.items ?? []).filter(item => item.patientId === patientId && item.facilityId === facilityId)
          if (current) share.consultations(page ? { items, more: !!page.nextCursor } : null)
          return items
        })
        const [encounter, items] = await Promise.all([staffApi.encounter(facilityId, patientId, recordId), list])
        if (!current) return
        if (encounter.patientId !== patientId || encounter.facilityId !== facilityId) {
          share.left(recordId)
          return setLoaded({ phase: 'missing' })
        }
        const others = items.filter(item => item.id !== encounter.id)
        setLoaded({ phase: 'ready', encounter, others })
      } catch (caught) {
        if (!current) return
        // The check failed, so the consultations were not read: the sections are told so.
        if (!listing) share.consultations(null)
        if (isHidApiError(caught) && caught.status === 404) {
          share.left(recordId)
          return setLoaded({ phase: 'missing' })
        }
        share.failed(recordId)
        setLoaded({ phase: 'failed', message: refusalText(caught, 'This consultation could not be loaded.') })
      }
    })()
    return () => {
      current = false
      share.left(recordId)
    }
  }, [facilityId, patientId, recordId, checked, share])

  if (loaded.phase === 'loading') return <Loading label="Loading consultation…" />
  if (loaded.phase === 'missing') return <RecordNotFound backHref={href()} />
  if (loaded.phase === 'failed') {
    return (
      <>
        <RecordHeading title={TITLE} backHref={href()} />
        <ErrorBox>{loaded.message}</ErrorBox>
      </>
    )
  }
  return <EncounterRecord key={loaded.encounter.id} chart={chart} initial={loaded.encounter} others={loaded.others} />
}

interface ActionDef {
  readonly id: string
  readonly label: string
  readonly fields: readonly FieldDef[]
  /**
   * The design's decision dialog, only for the actions the design confirms (sign and cancel, CONFIRMED_ACTIONS in
   * sample/definitions.ts): `word` asks for it typed (SIGN); `description` is what it says, when the change does more
   * than change this record (a cancel: today's warning, which today's submit is described by).
   */
  readonly confirm?: { readonly word?: string; readonly description?: string }
  readonly warning?: string
  /** A reminder that never blocks the change (a draft note when completing the consultation), with a link to the Notes card. */
  readonly reminder?: string
  /** A plain line under the fields (today's "Notes are saved as drafts…"). */
  readonly hint?: string
  /** The submit button, when it is not the action's label (today's "Save draft"), and its busy label. */
  readonly submit?: string
  readonly busy?: string
  /** A required field left empty says the browser's own message, as classic's form (RecordForm nativeRequired). */
  readonly nativeRequired?: boolean
  readonly initial?: FormValues
  readonly validate?: (values: FormValues) => FieldErrors
  readonly run: (values: FormValues) => Promise<SubmitOutcome>
}

const AMEND_CONTENT: FieldDef = { key: 'content', label: 'Amendment', type: 'textarea', required: true, maxLength: 100_000 }
const AMEND_REASON: FieldDef = { key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }
/** The draft's content, then today's revision reason: an edit is a revision, recorded under the clinician's reason. */
const EDIT_CONTENT: FieldDef = { key: 'content', label: 'Clinical note', type: 'textarea', required: true, maxLength: 100_000 }
/**
 * Today's "Add notes" fields and limits (Clinical.tsx RecordForm, clinical-notes). The note type is chosen from a list,
 * starting empty: "Consultation" while the consultation has no note of its own yet, then the notes added to it.
 */
function writeFields(offersConsultation: boolean): readonly FieldDef[] {
  return [
    { key: 'noteType', label: 'Note type', required: true, blankLabel: CHOOSE_NOTE_TYPE,
      options: offersConsultation ? [CONSULTATION_NOTE_TYPE, ...ADDED_NOTE_TYPES] : ADDED_NOTE_TYPES },
    { key: 'title', label: 'Title', required: true, maxLength: 240 },
    { key: 'content', label: 'Clinical note', type: 'textarea', required: true, maxLength: 100_000 },
  ]
}
const writeCheck = (values: FormValues): FieldErrors => {
  const errors: Record<string, string> = {}
  for (const key of ['title', 'content']) if (!text(values[key])) errors[key] = COMPLETE_FIELD
  if (!text(values.noteType)) errors.noteType = CHOOSE_NOTE_TYPE_ERROR
  return errors
}
/** How many added notes the Note panel lists under the consultation note; the Notes card lists them all. */
const ADDED_NOTES_SHOWN = 5

type Asking = { readonly label: string; readonly word?: string; readonly description?: string; readonly answer: (yes: boolean) => void }
/** One step of a save: it keeps its idempotency key while its input is unchanged, and is never sent again once done. */
type SaveStep = { readonly signature: string; readonly key: string; done: boolean }

function step(previous: SaveStep | null, signature: string): SaveStep {
  return previous?.signature === signature ? previous : { signature, key: crypto.randomUUID(), done: false }
}

/** The visit's lists a change reads again. */
type PageLists = Lists & { readonly documents: RecordList<DocumentRecord>; readonly revisions: RecordList<NoteRevision> }
/** One list read again after a change, as that change reads it; it answers why it failed, or null. */
type Reread = (lists: PageLists) => Promise<string | null>
/** The reads still to make again, one per list (the latest change's read of it). */
type Again = Readonly<Partial<Record<keyof PageLists, Reread>>>
/**
 * The page's error; after a failed re-read, the reads its "Try again" makes again, and how many times the sentence has
 * been said, so a failure said again in the same words is a new line in the alert, and is announced again.
 */
type PageError = { readonly text: string; readonly again: Again; readonly said?: number }
const NO_ERROR: PageError = { text: '', again: {} }
/** Beside "Print discharge summary", after a press, while a part of the visit it prints is still loading or could not be loaded. */
const DISCHARGE_WAIT = 'The discharge summary can be printed once the visit’s diagnoses, note, tests and medicines have loaded. If one could not be loaded, try again.'
/** The lists a cancel or entered in error changes, each read again after it. */
const CLOSED_LISTS = ['notes', 'diagnoses', 'vitals', 'prescriptions', 'labs', 'documents'] as const
/** Where a refusal that names the Orders or Notes card takes the user (focus, never the address). */
const ORDERS_ANCHOR = 'consult-orders'

/** Scrolls to a card further down this page and moves focus to it. */
function jumpTo(id: string) {
  const target = document.getElementById(id)
  target?.scrollIntoView?.({ block: 'start' })
  target?.focus()
}

/** A link to a card further down this page: it scrolls there and moves focus to it, and the address stays as it is. */
function JumpLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a className="hid-ehr-clinical-link" href={`#${to}`} onClick={event => {
      event.preventDefault()
      jumpTo(to)
    }}>{children}</a>
  )
}

/**
 * A list whose read after a change failed keeps what was last read, and the page says the change was saved, once
 * (today's page, staff/routes/Clinical.tsx:1448-1450, :1477), with "Try again" beside it for the reads that failed.
 */
function reloadFailed(failure: string, again: Again): PageError {
  return { text: `${RELOAD_FAILED} ${failure}`.trim(), again }
}

/** Makes each read against these lists: null once all are read, else what the page says, with the reads that failed. */
async function reread(reads: Again, lists: PageLists): Promise<PageError | null> {
  const entries = Object.entries(reads) as [keyof PageLists, Reread][]
  const answers = await Promise.all(entries.map(([, read]) => read(lists)))
  const failure = answers.find((answer): answer is string => answer !== null)
  return failure === undefined ? null : reloadFailed(failure, Object.fromEntries(entries.filter((_, index) => answers[index] !== null)))
}

function EncounterRecord({ chart, initial, others }: { chart: Chart; initial: Encounter; others: readonly Encounter[] }) {
  const href = useWorkspaceHref()
  const location = useLocation()
  const { facilityId, patientId } = chart
  const [encounter, setEncounter] = useState(initial)
  // New consultation's own line when it saved on the open visit today (EHR-C5), else today's.
  const [success, setSuccess] = useState(() => {
    const state = location.state as { created?: unknown; notice?: unknown } | null
    if (state?.created !== true) return ''
    return typeof state.notice === 'string' && state.notice ? state.notice : ENCOUNTER_CREATED
  })
  const [pageError, showPageError] = useState<PageError>(NO_ERROR)
  const setPageError = (text: string) => showPageError(text ? { text, again: {} } : NO_ERROR)
  // A failed re-read joins the reads not yet made again, so "Try again" reads every list still unread, each once.
  const addFailed = (failed: PageError) =>
    showPageError(current => ({ text: failed.text, again: { ...current.again, ...failed.again }, said: (current.said ?? 0) + 1 }))
  // For the papers: the visit is being changed; it may have changed, and wasn't read since; and the lists a change left
  // unread, which another change's start doesn't forget as it does the sentence.
  const [changing, setChanging] = useState(0)
  const [visitUnread, setVisitUnread] = useState(false)
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [focusRequest, setFocusRequest] = useState(0)
  // Where focus goes on that request when the control that had it is gone: the More actions button once a form it
  // opened is closed, else "Actions".
  const focusTarget = useRef<string | null>(null)
  const attempt = useRef<{ signature: string; key: string } | null>(null)
  // A note change with a new diagnosis is two saves: the revision, then the diagnosis.
  const revisionAttempt = useRef<SaveStep | null>(null)
  const diagnosisAttempt = useRef<SaveStep | null>(null)
  // A revision saved while its form stays open (its diagnosis was refused): the note has a new version not yet read.
  const unreadRevision = useRef(false)
  // Each read of the encounter after a status change takes the next number; only the latest read's answer is shown, as
  // today's loadSequence drops an older load's answer (staff/routes/Clinical.tsx:1272, :1283).
  const encounterReads = useRef(0)
  const encounterId = encounter.id
  const actionsId = `encounter-${encounterId}-actions`
  const moreId = `encounter-${encounterId}-more`
  const warningId = `encounter-${encounterId}-warning`
  const reminderId = `encounter-${encounterId}-reminder`

  const reads = {
    notes: chart.can('ehr.note.read'), diagnoses: chart.can('ehr.diagnosis.read'), vitals: chart.can('ehr.vital.read'),
    prescriptions: chart.can('ehr.prescription.read'), labs: chart.can('ehr.lab-request.read'),
    // The front desk reads only the documents it uploaded (ehr.document.read-own, hid-system 0136), and adds them.
    documents: chart.can('ehr.document.read') || chart.can('ehr.document.read-own'),
  }
  const writes = {
    notes: chart.canWrite && chart.can('ehr.note.write'), encounter: chart.canWrite && chart.can('ehr.encounter.write'),
    diagnoses: chart.canWrite && chart.can('ehr.diagnosis.write'), documents: chart.canWrite && chart.can('ehr.document.write'),
  }
  // The Orders card shows only where it has something to show: this visit's orders, or the demo facilities' samples.
  const showsOrders = chart.can(KINDS.pharmacy.read) || chart.can(KINDS.laboratory.read) || (chart.canWrite && isDemoFacility(chart.facilityId))
  // A diagnosis typed with a note change is added as today's Diagnoses tab adds one: that tab needs the read as well as
  // the write (Clinical.tsx:28, 1853), so a role that can't see the diagnoses doesn't add one unseen.
  const addsDiagnosis = writes.diagnoses && reads.diagnoses
  // Classic reads only the open tab's records (staff/routes/Clinical.tsx:1316, :1350-1371, tabs :25-32), its first tab,
  // Notes, as the page opens. Here the notes are read as the visit opens, as classic's first tab is; every other list
  // waits until a part of the page that shows it comes into view (or near it), as the lab requests and documents
  // always have: the vitals with their card (or History's), the diagnoses with the Note and Actions cards (the Saved
  // record names them) or their own card, the prescriptions with the Note and Actions cards ("Print prescription"
  // prints them), the Orders card or History's, the consultation note's revisions with the Note and Actions cards
  // (the note's content, and what Sign and Amend need read first), and the lab requests with the Orders card or
  // History's. "Print discharge summary" asks for every list it prints.
  const [vitalsRef, vitalsSeen] = useSeen()
  const [summaryRef, summarySeen] = useSeen()
  const [diagnosesRef, diagnosesSeen] = useSeen()
  const [ordersRef, ordersSeen] = useSeen()
  const [documentsRef, documentsSeen] = useSeen()
  const [historyRef, historySeen] = useSeen()
  // "Print discharge summary" was pressed: the wait line shows from then on while a part is not ready.
  const [printPressed, setPrintPressed] = useState(false)
  const labsWanted = ordersSeen || historySeen || printPressed
  const notes = useRecordList(chart, encounterId, 'clinical-notes', reads.notes)
  // Opened at the Notes card (the chart's link to a paper-record note waiting for signature, PaperNotesWaiting): after
  // the frame and the heading have taken focus, it goes to the card where the note is signed.
  const { hash } = location
  useEffect(() => {
    if (hash === `#${NOTES_ANCHOR}`) jumpTo(NOTES_ANCHOR)
  }, [hash])
  const diagnoses = useRecordList(chart, encounterId, 'diagnoses', reads.diagnoses && (summarySeen || diagnosesSeen || printPressed))
  const vitals = useRecordList(chart, encounterId, 'vitals', reads.vitals && (vitalsSeen || historySeen))
  // Today's page learns from its orders answers what the order pages need (receiving-side reports, late corrections).
  const prescriptions = useRecordList(chart, encounterId, 'prescriptions', reads.prescriptions && (summarySeen || ordersSeen || historySeen || printPressed), learnFrom)
  const labs = useRecordList(chart, encounterId, 'lab-requests', reads.labs && labsWanted, learnFrom)
  const documents = useDocumentList(chart, encounterId, reads.documents && documentsSeen)
  // The Saved record summarises the encounter: its consultation note is read from the first page, whichever page the
  // Notes card shows.
  const note = consultationNote(notes.first)
  // The notes' first page has a later one (whichever page the Notes card shows).
  const notesHaveLaterPage = notes.cursors.length >= 2 || notes.next !== null
  // The notes' first page, as this page last read it (after a sign too), is shared with the chart's sections: the
  // paper-record notes line counts from it (chartConsultations, PaperNotesWaiting), and holds back until it is read, or
  // says it could not be checked when this page could not read it.
  const share = useShareConsultations()
  const notesFailed = notes.first === null && !notes.loading && notes.error !== ''
  useEffect(() => {
    if (!reads.notes) share.left(encounterId)
    else if (notes.first !== null) share.notes({ encounter, notes: notes.first, more: notesHaveLaterPage })
    else if (notesFailed) share.failed(encounterId)
  }, [encounter, encounterId, notes.first, notesFailed, notesHaveLaterPage, reads.notes, share])
  const revisions = useRevisions(chart, encounterId, summarySeen || printPressed ? note?.id ?? null : null, note?.rowVersion)
  const latest = revisions.items?.at(-1) ?? null
  // Nothing is signed or amended unseen: its content must have been read (today's rule).
  const seen = !!note && !revisions.loading && !revisions.error && (revisions.items?.length ?? 0) > 0
  const lists: PageLists = { notes, diagnoses, vitals, prescriptions, labs, documents, revisions }
  const latestLists = useLatest(lists)
  const { state: staffState } = useClinical()
  const actor = staffState.status === 'ready' ? staffState.session.actor : null

  // After a change removes the control that had focus, focus goes to "Actions", or back to the More actions button when
  // its form was closed (never from a deferred effect).
  useLayoutEffect(() => {
    if (!focusRequest) return
    const target = focusTarget.current
    focusTarget.current = null
    const active = document.activeElement
    if (active && active !== document.body && active.isConnected) return
    const element = (target ? document.getElementById(target) : null) ?? document.getElementById(actionsId)
    element?.focus()
  }, [actionsId, focusRequest])

  const finish = (message: string) => {
    setSelected(null)
    setEditing(false)
    setSuccess(message)
    setFocusRequest(count => count + 1)
  }
  const readAgain = async (reads: Again, from: PageLists) => {
    const failed = await reread(reads, from)
    setUnread(current => new Set([...[...current].filter(name => !(name in reads)), ...Object.keys(failed?.again ?? {})]))
    return failed
  }
  const reloaded = async (reads: Again) => {
    const failed = await readAgain(reads, lists)
    if (failed) addFailed(failed)
  }
  /**
   * "Try again": the reads that failed, made again fresh, as the change made them (the page shown, and the first page
   * with a later one). Reads need no access re-check. The sentence stays until they are read, then goes, focus moving
   * to "Actions"; a change made meanwhile says its own outcome, which this never replaces. A try that fails says the
   * sentence again, so it is announced even in the same words.
   */
  const tryAgain = async () => {
    const shown = pageError
    const failed = await readAgain(shown.again, latestLists.current)
    showPageError(current => current !== shown ? current : failed ? { ...failed, said: (shown.said ?? 0) + 1 } : NO_ERROR)
    if (!failed) setFocusRequest(count => count + 1)
  }
  // One of its prescriptions was changed on that one's own page, or may have been, and this page may hold it as it was
  // before: read again, so that the next paper doesn't name it so.
  const onOwnPage = useRef<(ids: readonly string[]) => void>(() => {})
  useEffect(() => {
    onOwnPage.current = ids => {
      if ((prescriptions.first ?? []).some(item => ids.includes(item.id))) void reloaded({ prescriptions: on => on.prescriptions.reload(true) })
    }
  })
  useEffect(() => onMedicineChanged((ids, on, answered) => { if (answered && on === '') onOwnPage.current(ids) }), [])
  const begin = () => { setSuccess(''); setPageError('') }
  const ask = (label: string, word?: string, description?: string) => new Promise<boolean>(answer => setAsking({ label, word, description, answer }))
  /**
   * A form left after its note change was saved but its diagnosis was not: the note is read again (its new version),
   * and the next change starts afresh.
   */
  const settle = () => {
    if (!unreadRevision.current) return
    unreadRevision.current = false
    revisionAttempt.current = null
    diagnosisAttempt.current = null
    void reloaded({ notes: on => on.notes.reload(true) })
  }

  /**
   * A revision of the consultation note (the design's amendment, or an edit of the draft), under the typed reason,
   * then the diagnosis typed with it, if any (New consultation's fields), each after the access re-check. A retry
   * reuses each step's key, and a saved revision is not sent again: a retry after a refused diagnosis sends only it.
   */
  const noteRevision = async (values: FormValues): Promise<SubmitOutcome> => {
    if (!note) return
    const expectedRowVersion = rowVersion(note.rowVersion)
    if (expectedRowVersion === null) return { formError: RELOAD_NOTE }
    const content = text(values.content)
    const changeReason = text(values.reason)
    const diagnosis = addsDiagnosis ? newDiagnosisBody(values) : null
    const revision = step(revisionAttempt.current, JSON.stringify([note.id, expectedRowVersion, content, changeReason]))
    revisionAttempt.current = revision
    begin()
    if (!revision.done) {
      try {
        await chart.verify()
        await staffApi.addNoteRevision(facilityId, patientId, encounterId, note.id, { expectedRowVersion, changeReason, content }, revision.key)
      } catch (caught) {
        return { formError: refusalText(caught, REVISION_FAILED), fieldErrors: refusedFieldErrors(caught, { content: 'content', changeReason: 'reason' }) }
      }
      revision.done = true
      unreadRevision.current = true
    }
    if (diagnosis) {
      const added = step(diagnosisAttempt.current, JSON.stringify(diagnosis))
      diagnosisAttempt.current = added
      try {
        await chart.verify()
        await staffApi.createRecord(facilityId, patientId, encounterId, 'diagnoses', diagnosis, added.key)
      } catch (caught) {
        // The revision is saved, and the page says so; the form keeps the diagnosis for a retry.
        setSuccess(REVISION_RECORDED)
        return { formError: refusalText(caught, RECORD_NOT_SAVED), fieldErrors: refusedFieldErrors(caught, NEW_DIAGNOSIS_REFUSED) }
      }
    }
    revisionAttempt.current = null
    diagnosisAttempt.current = null
    unreadRevision.current = false
    finish(diagnosis ? `${REVISION_RECORDED} ${RECORD_SAVED}` : REVISION_RECORDED)
    // The consultation note is on the first page: the list shows it again, with its revisions read afresh (a failed
    // re-read hides the old content and its actions), and a new diagnosis, today's create read: the first page.
    await reloaded({
      notes: on => on.notes.reload(true), revisions: on => on.revisions.refresh(),
      ...(diagnosis ? { diagnoses: (on: PageLists) => on.diagnoses.reload(true) } : {}),
    })
  }

  /** Today's note status change on the consultation note, under the clinician's typed reason. */
  const noteStatus = (status: string) => async (values: FormValues): Promise<SubmitOutcome> => {
    if (!note) return
    const expectedRowVersion = rowVersion(note.rowVersion)
    if (expectedRowVersion === null) return { formError: RELOAD_RECORD }
    begin()
    try {
      await chart.verify()
      await staffApi.updateRecord(facilityId, patientId, encounterId, 'clinical-notes', note.id, { expectedRowVersion, changeReason: text(values.reason), status })
    } catch (caught) {
      return { formError: refusalText(caught, STATUS_FAILED), fieldErrors: refusedFieldErrors(caught, { changeReason: 'reason' }) }
    }
    finish(NOTE_STATUS_UPDATED)
    await reloaded({ notes: on => on.notes.reload(true) })
  }

  /** Today's "Add notes": a draft of the type and title typed; the list shows its first page again. */
  const writeNote = async (values: FormValues): Promise<SubmitOutcome> => {
    if (!chart.canWrite) return { formError: NO_WRITE }
    const body = { noteType: text(values.noteType), title: text(values.title), status: 'draft', content: text(values.content) }
    const signature = JSON.stringify(['clinical-notes', body])
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    begin()
    try {
      await chart.verify()
      await staffApi.createRecord(facilityId, patientId, encounterId, 'clinical-notes', body, attempt.current.key)
    } catch (caught) {
      return { formError: refusalText(caught, RECORD_NOT_SAVED), fieldErrors: refusedFieldErrors(caught, { noteType: 'noteType', title: 'title', content: 'content' }) }
    }
    attempt.current = null
    finish(RECORD_SAVED)
    await reloaded({ notes: on => on.notes.reload(true) })
  }

  /** The plain words for EHR-C8a refused for a reason the user can act on, or null for the other refusals. */
  const statusRefusal = (code: string): ReactNode => {
    if (code === 'VISIT_HAS_OPEN_ORDERS') return <>{OPEN_ORDERS}{showsOrders ? <> <JumpLink to={ORDERS_ANCHOR}>{GO_TO_ORDERS}</JumpLink></> : null}</>
    if (code === 'VISIT_HAS_SIGNED_NOTES') return <>{SIGNED_NOTES}{reads.notes ? <> <JumpLink to={NOTES_ANCHOR}>{GO_TO_NOTES}</JumpLink></> : null}</>
    if (code === 'IMPORTED_VISIT_NOT_ENTERED_IN_ERROR') return IMPORTED_VISIT
    // EHR answers a visit it cannot find for this patient and facility with its general 404; ENCOUNTER_NOT_FOUND only
    // when the visit goes while it is being changed. Both are this visit, so both say the same.
    if (code === 'ENCOUNTER_NOT_FOUND' || code === 'CLINICAL_RESOURCE_NOT_FOUND') return ENCOUNTER_NOT_FOUND
    if (code === 'CONSENT_REQUIRED') return NO_CONSENT
    if (code === 'PURPOSE_OF_USE_REQUIRED') return OPEN_PATIENT_AGAIN
    return null
  }

  /** The visit's own change, while which nothing of it is printed. */
  const encounterStatus = (status: string) => async (values: FormValues): Promise<SubmitOutcome> => {
    setChanging(count => count + 1)
    try { return await changeStatus(status, values) } finally { setChanging(count => count - 1) }
  }
  async function changeStatus(status: string, values: FormValues): Promise<SubmitOutcome> {
    const expectedRowVersion = rowVersion(encounter.rowVersion)
    if (expectedRowVersion === null) return { formError: 'Reload the consultation before changing it.' }
    // EHR-C8a: a completed consultation's only change.
    const completedError = encounter.status === 'completed' && status === 'entered_in_error'
    begin()
    // A cancel or entered in error changes the visit's prescriptions too: no paper left waiting names one as it was.
    const medicinesChange = () => {
      if (CLOSING_STATUSES.has(status)) medicineMayHaveChanged([...(prescriptions.first ?? []), ...(prescriptions.items ?? [])].map(item => item.id), { on: encounterId })
    }
    let updated: Encounter
    let sent = false
    try {
      await chart.verify()
      medicinesChange()
      sent = true
      updated = await staffApi.updateEncounter(facilityId, patientId, encounterId, {
        expectedRowVersion, changeReason: text(values.reason), status, ...(status === 'completed' ? { endedAt: isoNow() } : {}),
      })
      medicinesChange()
    } catch (caught) {
      // With no answer it may have been saved all the same.
      if (sent && unanswered(caught)) {
        medicinesChange()
        setVisitUnread(true)
      }
      if (isHidApiError(caught) && caught.status === 403 && caught.code === 'ENCOUNTER_RETRACTION_NOT_PERMITTED') {
        return { formError: retractionNotPermitted(status) }
      }
      // A completed visit marked entered in error (EHR-C8a) is refused while something on it is still open: nothing
      // changed, so the form stays with its reason, and the refusal says what to do first, with the way to it. Only
      // C8a's: release D's other status changes keep their own words for every refusal.
      if (completedError && isHidApiError(caught)) {
        const refused = statusRefusal(caught.code)
        if (refused) return { formError: refused }
        if (caught.code === 'CHANGE_REASON_REQUIRED') return { fieldErrors: { reason: REASON_SHORT } }
      }
      // A stale version (412), or a move the status no longer allows (409 INVALID_ENCOUNTER_TRANSITION): read it again.
      if (isHidApiError(caught) && (caught.status === 409 || caught.status === 412)) {
        const read = ++encounterReads.current
        let fresh: Encounter
        try { fresh = await staffApi.encounter(facilityId, patientId, encounterId) }
        catch {
          setVisitUnread(true)
          return { formError: refusalText(caught, 'Status could not be changed.') }
        }
        if (read === encounterReads.current) {
          setEncounter(fresh)
          // Cancelled meanwhile, its prescriptions went with it, and they aren't read again here.
          setVisitUnread(CLOSING_STATUSES.has(fresh.status))
        }
        setSelected(null)
        setPageError(ENCOUNTER_CHANGED)
        setFocusRequest(count => count + 1)
        return
      }
      return { formError: refusalText(caught, 'Status could not be changed.'), fieldErrors: refusedFieldErrors(caught, { changeReason: 'reason' }) }
    }
    // Today's fresh re-read after the change (staff/routes/Clinical.tsx:1536, and :1296-1301 for the encounter itself),
    // after the access re-check, and only then is the change reported (:1544-1545): the form stays busy meanwhile, as
    // today's status form awaits the change (:607), and the status and row version shown, and the next change sent
    // against, are EHR's own, even when the change's answer carried no encounter. The answer's encounter is shown if the
    // re-read fails; an older read's answer never replaces a newer one's.
    const read = ++encounterReads.current
    let shown: Encounter | null = updated?.id === encounterId ? updated : null
    try {
      await chart.verify()
      const current = await staffApi.encounter(facilityId, patientId, encounterId)
      if (current?.id === encounterId && current.patientId === patientId && current.facilityId === facilityId) shown = current
    } catch (caught) {
      if (read === encounterReads.current) setPageError(refusalText(caught, ENCOUNTERS_FAILED))
    }
    if (read === encounterReads.current) {
      if (shown) setEncounter(shown)
      setVisitUnread(!shown)
    }
    // A cancel or entered in error changes the visit's records too: today's page says the change only once they are read
    // again (Clinical.tsx:1576-1584), so no card still shows a record as it was when the page says it is done.
    if (CLOSING_STATUSES.has(status)) await reloaded(Object.fromEntries(CLOSED_LISTS.map(name => [name, (on: PageLists) => on[name].reload()])))
    finish(ENCOUNTER_STATUS_UPDATED)
  }

  // A new diagnosis may be typed with a note change (New consultation's fields, optional).
  const diagnosisFields = addsDiagnosis ? NEW_DIAGNOSIS_FIELDS : []
  const diagnosisInitial = addsDiagnosis ? NEW_DIAGNOSIS_INITIAL : {}
  const revisionCheck = (values: FormValues): FieldErrors => ({
    ...contentCheck(values), ...reasonCheck(values), ...(addsDiagnosis ? newDiagnosisCheck(values) : {}),
  })

  // The note actions, once its content was read (today's rule): "Sign note" for a draft (the typed SIGN dialog) and
  // "Amend signed note"; and "Add notes", today's note form, offered to a role that may read notes too. The
  // other live actions sit behind "More actions": today's consultation status changes, and "Mark note entered in error"
  // on this note (the Notes card keeps every note's own actions too), each with today's form, reason, call and messages.
  const actions: ActionDef[] = []
  const more: ActionDef[] = []
  if (writes.notes && note && seen) {
    if (note.status === 'draft') {
      actions.push({ id: 'sign', label: SIGN_LABEL, fields: [REASON_FIELD], confirm: { word: 'SIGN' }, validate: reasonCheck, busy: UPDATING, run: noteStatus('signed') })
    }
    if (note.status === 'signed' || note.status === 'amended') {
      actions.push({
        id: 'amend', label: AMEND_LABEL, fields: [AMEND_CONTENT, ...diagnosisFields, AMEND_REASON], initial: diagnosisInitial,
        validate: revisionCheck, run: noteRevision,
      })
    }
  }
  if (writes.notes && reads.notes) {
    // "Consultation" only once the notes' first page is read, holds no live consultation note and is the only page: a
    // failed or unfinished read, or one whose consultation note may be on a later page, offers the added notes only.
    const fields = writeFields(notes.first !== null && !notes.error && !notesHaveLaterPage && (!note || recordStatus(note, 'unknown') === 'entered_in_error'))
    actions.push({ id: 'write-note', label: WRITE_NOTE_LABEL, fields, hint: NOTES_ARE_DRAFTS, submit: SAVE_DRAFT, nativeRequired: true, validate: writeCheck, run: writeNote })
  }
  if (writes.encounter) {
    // A completed visit's only change is EHR-C8a's entered in error, which changes none of its records itself: it says
    // its own warning, not the one about closing a visit's records.
    const warning = encounter.status === 'completed' ? COMPLETED_ERROR_WARNING : encounterClosesRecords()
    for (const transition of encounterTransitions(encounter)) {
      more.push({
        id: `encounter-${transition.value}`, label: transition.label, fields: [REASON_FIELD], validate: reasonCheck, busy: UPDATING,
        // Only a cancel asks first: the design's decision dialog confirms a cancel (CONFIRMED_ACTIONS,
        // sample/definitions.ts:323; frame/sample/SampleWorkspace.tsx), and its button, which sends it, says the warning
        // too. Entered in error is not among the design's confirmed actions, so it is sent from its reasoned form in one
        // press, with the warning beside it, as classic's status form sends it (Clinical.tsx StatusActionForm).
        confirm: transition.value === 'cancelled' ? { description: warning } : undefined, warning, run: encounterStatus(transition.value),
        // The owner's decision of 4 Dec (F3): completing with a draft note open reminds, and never blocks or asks first.
        reminder: transition.value === 'completed' ? draftNoteReminder(notes.first, notesHaveLaterPage) ?? undefined : undefined,
      })
    }
  }
  if (writes.notes && note && seen && (NOTE_TRANSITIONS[recordStatus(note, 'unknown')] ?? []).some(change => change.status === 'entered_in_error')) {
    // Sent from its reasoned form in one press, as classic's (Clinical.tsx:122-126): the design confirms no entered in error.
    more.push({ id: 'note-error', label: NOTE_EIE_LABEL, fields: [REASON_FIELD], validate: reasonCheck, busy: UPDATING, run: noteStatus('entered_in_error') })
  }
  const action = [...actions, ...more].find(item => item.id === selected) ?? null
  const choose = (id: string | null) => { settle(); setSelected(id) }
  /** Closes a form More actions opened ("Cancel"), focus going back to the menu button. */
  const close = () => {
    choose(null)
    focusTarget.current = moreId
    setFocusRequest(count => count + 1)
  }

  const submitAction = (chosen: ActionDef) => async (values: FormValues): Promise<SubmitOutcome> => {
    if (chosen.confirm && !(await ask(chosen.label, chosen.confirm.word, chosen.confirm.description))) return false
    return chosen.run(values)
  }

  // A diagnosis entered in error or refuted (ruled out) is not the encounter's diagnosis; the Diagnoses card still lists it.
  const currentDiagnoses = (diagnoses.first ?? [])
    .filter(item => item.verificationStatus !== 'entered_in_error' && item.verificationStatus !== 'refuted')
    .map(item => field(item, 'display')).filter(Boolean)
  const readsNone = !Object.values(reads).some(Boolean)
  const saved: KeyValue[] = [
    { label: 'Type of visit', value: encounterTypeLabel(encounter.encounterType) },
    { label: 'Complaint', value: encounter.chiefComplaint || NO_COMPLAINT },
    { label: 'Started', value: formatWhen(encounter.startedAt) },
  ]
  if (reads.diagnoses) saved.push({ label: 'Diagnosis', value: currentDiagnoses.join(', ') })
  if (reads.notes) {
    // Nursing notes share the visit's notes, as in today's one Notes tab: when they fill the first page and there are
    // more pages, the consultation note may be on a later one, so the Saved record says so instead of "Not recorded".
    const onLaterPage = !note && (notes.first?.length ?? 0) > 0 && notesHaveLaterPage
    saved.push({ label: 'Note status', value: note ? statusLabel(recordStatus(note, 'unknown')) : onLaterPage ? NOTE_STATUS_ON_LATER_PAGE : '' })
    saved.push({ label: 'Note', value: onLaterPage ? NOTE_ON_LATER_PAGE : noteValue(notes, note, revisions, latest) })
    // The notes added to the consultation since (a progress note), listed under its own note, never in its place.
    const added = addedNotes(notes.first)
    if (added.length > 0) {
      saved.push({ label: ADDED_NOTES_LABEL, value: (
        <>
          <ul className="hid-ehr-clinical-history-list" aria-label={ADDED_NOTES_LABEL}>
            {added.slice(0, ADDED_NOTES_SHOWN).map(item => {
              const type = noteTypeLabel(item)
              const title = field(item, 'title')
              const by = clinicianName(item, actor, chart.facilityId)
              return (
                <li key={item.id}>
                  <strong>{type}</strong>
                  {title && title.toLowerCase() !== type.toLowerCase() ? `: ${title}` : null}
                  <span className="hid-ehr-clinical-cell-sub">
                    {[statusLabel(recordStatus(item, 'unknown')), item.createdAt ? `Recorded ${formatWhen(item.createdAt)}` : '', by ? `by ${by}` : ''].filter(Boolean).join(' · ')}
                  </span>
                </li>
              )
            })}
          </ul>
          {added.length > ADDED_NOTES_SHOWN ? <p>{MORE_ADDED_NOTES} <JumpLink to={NOTES_ANCHOR}>{GO_TO_NOTES}</JumpLink></p> : null}
        </>
      ) })
    }
  }

  // Paper from what this page has read: the visit's active prescriptions (first page), and a discharge summary of the
  // visit. Only the patient's allergies are read to print (usePapers). Each part of the summary the page could not
  // read (no right to it, its read failed, still loading) says so on the paper rather than "none".
  const toPrint = (prescriptions.first ?? []).filter(isPrintable)
  const printedAt = () => formatWhen(new Date().toISOString())
  // What is on the paper is as the page holds it once the allergies are read; none left to print by then, nothing prints.
  // Nor does anything while the visit is changed, nor once that change's own reads failed: the page then shows it as it was.
  const visitOutdated = visitUnread || unread.has('prescriptions')
  const prescriptionPaper = ((): PaperNow => {
    if (changing > 0 || prescriptions.loading) return { state: 'reading' }
    if (visitOutdated) return { state: 'not', why: NOT_PRINTED_VISIT_UNREAD }
    if (toPrint.length === 0) return { state: 'not', why: NOT_PRINTED_OVER }
    return { state: 'ready', unsure: prescriptions.error !== '', medicines: toPrint.map(item => item.id), paper: allergies => (
      <PrescriptionPaper facility={chart.facilityName} patient={paperPatient(chart.facts)} allergies={allergies} drugs={printableDrugs(toPrint)}
        prescriber={prescriberName(toPrint, actor, chart.facilityId)} printedAt={printedAt()} more={prescriptions.more} />
    ) }
  })()
  const section = <T,>(allowed: boolean, list: { readonly first: unknown; readonly loading: boolean; readonly error: string; readonly more: boolean }, value: () => T): Section<T> => {
    if (!allowed) return { state: 'no-right' }
    if (list.error) return { state: 'failed' }
    if (list.loading || list.first === null) return { state: 'loading' }
    return shown(value(), list.more)
  }
  const noteLive = !!note && recordStatus(note, 'unknown') !== 'entered_in_error'
  const noteOnLaterPage = !note && (notes.first?.length ?? 0) > 0 && notesHaveLaterPage
  const noteSection = ((): DischargeSummary['note'] => {
    const listed = section(reads.notes, { ...notes, more: false }, () => null)
    if (listed.state !== 'shown') return listed
    if (noteOnLaterPage) return { state: 'later-page' }
    if (!note || !noteLive) return shown(null)
    if (revisions.error) return { state: 'failed' }
    if (revisions.loading || revisions.items === null) return { state: 'loading' }
    const status = recordStatus(note, 'unknown')
    return shown(latest?.content ? { content: latest.content, signed: status === 'signed' || status === 'amended' } : null)
  })()
  const summary: Omit<DischargeSummary, 'printedAt' | 'allergies'> = {
    facility: chart.facilityName,
    patient: paperPatient(chart.facts),
    visitType: encounterTypeLabel(encounter.encounterType),
    startedAt: encounter.startedAt,
    status: statusWords(encounter.status),
    complaint: encounter.chiefComplaint ?? '',
    diagnoses: section(reads.diagnoses, diagnoses, () => currentDiagnoses),
    note: noteSection,
    tests: section(reads.labs, labs, () => (labs.first ?? []).filter(isListedTest).map(record => field(record, 'testDisplay') || 'Lab request')),
    drugs: section(reads.prescriptions, prescriptions, () => printableDrugs(prescriptions.first)),
    held: reads.prescriptions ? heldDrugs(prescriptions.first) : [],
    clinician: noteLive ? clinicianName(note, actor, chart.facilityId) : null,
  }
  // The summary prints once every part the user may read has been read without error, so the paper never stands in
  // for a part still loading or that failed.
  const summaryParts = [summary.diagnoses, summary.note, summary.tests, summary.drugs]
  const summaryReady = summaryParts.every(part => part.state === 'shown' || part.state === 'no-right' || part.state === 'later-page')
  const summaryFailed = summaryParts.some(part => part.state === 'failed')
  // A press before every part was read (the lab requests are read only now) prints once they are; DISCHARGE_WAIT says so. A
  // part that could not be read drops it (the wait line says to try again), so no print starts later on its own.
  const { press: printPaper, waits: paperWaits, status: paperStatus, area: printArea } = usePapers(chart, encounterId, {
    prescription: prescriptionPaper,
    // Changed, and the read after it failed ("Try again" beside it): signed meanwhile, it would still say that it is a draft.
    discharge: changing > 0 ? { state: 'reading' } : visitOutdated ? { state: 'not', why: NOT_PRINTED_VISIT_UNREAD }
      : summaryReady ? { state: 'ready', unsure: unread.size > 0 || Object.keys(pageError.again).length > 0, unsureWhy: NOT_PRINTED_VISIT_UNSURE,
      medicines: reads.prescriptions ? (prescriptions.first ?? []).map(item => item.id) : [], paper: allergies => <DischargeSummaryPaper summary={{ ...summary, allergies, printedAt: printedAt() }} /> }
      : { state: summaryFailed ? 'not' : 'reading' },
  })
  const printWaiting = printPressed && !summaryReady

  // The page's one primary is "Sign note"; other note actions are secondary, and changes to the consultation itself sit
  // quietly behind More actions.
  // With no note to sign yet, the next step (Add notes) is the primary: the page always shows one way forward.
  const lead = actions.find(item => item.id === 'sign') ?? actions[0]
  const variantOf = (item: ActionDef) => item === lead ? 'primary' : 'secondary'

  // In the order a clinician works: the note, every note, vitals, diagnoses, orders, documents, then history and earlier versions.
  return (
    <>
      <RecordHeading title={encounterTitle(encounter)} backHref={href()} />
      {pageError.text ? (
        <ErrorBox>
          <p key={pageError.said ?? 0}>{pageError.text}</p>
          {/* Busy, it stays focusable (aria-disabled, aria-busy), so focus stays on it, and a second press does nothing. */}
          {Object.keys(pageError.again).length > 0 ? <p><EhrButton variant="secondary" size="sm" onClick={tryAgain}>Try again</EhrButton></p> : null}
        </ErrorBox>
      ) : null}
      <div className="hid-ehr-clinical-status" role="status">{success}</div>
      <DetailMeta status={encounter.status}>
        <span className="hid-ehr-clinical-meta-saved">Started {formatWhen(encounter.startedAt)}</span>
      </DetailMeta>
      {readsNone ? <ErrorBox>{NO_RECORD_ACCESS}</ErrorBox> : null}
      {/* The visit's vitals first, once (owner, 18 Nov 2026): the doctor sees them before writing, and Record vitals is
          beside them. Not repeated further down or under History. */}
      {reads.vitals ? (
        <div ref={vitalsRef}>
          <VitalsCard chart={chart} encounterId={encounterId} list={vitals} canRecord={chart.canWrite && chart.can('ehr.vital.write')} />
        </div>
      ) : null}
      <div ref={summaryRef}>
        <DetailGrid>
          <SavedRecord title="Note" items={saved}>
            {writes.notes && note?.status === 'draft' && seen ? (
              <div className="hid-ehr-clinical-consult-edit">
                <EhrButton variant="secondary" aria-expanded={editing} onClick={() => { settle(); setEditing(open => !open) }}>
                  {editing ? 'Cancel editing' : editDraftLabel(note)}
                </EhrButton>
                {editing ? (
                  <RecordForm
                    key={`${note.id}-${String(note.rowVersion)}`}
                    fields={[EDIT_CONTENT, ...diagnosisFields, REVISION_REASON_FIELD]}
                    initial={{ content: latest?.content ?? '', ...diagnosisInitial }}
                    submitLabel="Save draft"
                    validate={revisionCheck}
                    disabled={revisions.loading}
                    onSubmit={noteRevision}
                  />
                ) : null}
              </div>
            ) : null}
          </SavedRecord>
          <EhrCard title={<span id={actionsId} className="hid-ehr-clinical-consult-focus" tabIndex={-1}>Actions</span>}>
            {actions.length > 0 ? (
              <ActionList>
                {actions.map(item => (
                  <EhrButton key={item.id} variant={variantOf(item)} aria-expanded={selected === item.id} onClick={() => choose(selected === item.id ? null : item.id)}>
                    {item.label}
                  </EhrButton>
                ))}
              </ActionList>
            ) : more.length === 0 ? <NoActions /> : null}
            {/* Printing is an action on this consultation: it sits with the others, not in a card of its own. */}
            {!readsNone ? (
              <>
                <ActionList>
                  {reads.prescriptions && toPrint.length > 0 ? <EhrButton variant="secondary" onClick={() => { printPaper('prescription') }} aria-disabled={paperWaits('prescription') || undefined}>Print prescription</EhrButton> : null}
                  <EhrButton variant="secondary" onClick={() => { setPrintPressed(true); printPaper('discharge') }} aria-disabled={printWaiting || paperWaits('discharge') || undefined}
                    aria-describedby={printWaiting ? `${actionsId}-print-wait` : undefined}>Print discharge summary</EhrButton>
                </ActionList>
                {printWaiting ? <p id={`${actionsId}-print-wait`} className="hid-ehr-clinical-note">{DISCHARGE_WAIT}</p> : null}
                <div role="status">{paperStatus ? <p className="hid-ehr-clinical-note">{paperStatus}</p> : null}</div>
              </>
            ) : null}
            <MoreActions id={moreId} items={more.map(({ id, label }) => ({ id, label }))} selected={selected} onSelect={choose} />
            {action ? (
              <RecordForm
                key={`${action.id}-${String(encounter.rowVersion)}-${String(note?.rowVersion)}`}
                fields={action.fields}
                initial={action.initial}
                submitLabel={action.submit ?? action.label}
                busyLabel={action.busy}
                validate={action.validate}
                nativeRequired={action.nativeRequired}
                disabled={(action.id === 'sign' || action.id === 'note-error') && revisions.loading}
                // Today's status form ties its submit to the warning (staff/routes/Clinical.tsx:615-618); a reminder is
                // tied to it too, read first, so a screen reader says it on the button.
                describedBy={[action.reminder ? reminderId : '', action.warning ? warningId : ''].filter(Boolean).join(' ') || undefined}
                onSubmit={submitAction(action)}
                // A form More actions opened closes with "Cancel"; the note actions toggle with their button.
                footer={more.includes(action) ? <EhrButton variant="secondary" onClick={close}>Cancel</EhrButton> : undefined}
              >
                {action.hint ? <p className="hid-ehr-clinical-note">{action.hint}</p> : null}
                {action.reminder ? (
                  <p id={reminderId} className="hid-ehr-clinical-note">
                    {action.reminder}{reads.notes ? <> <JumpLink to={NOTES_ANCHOR}>{GO_TO_NOTES}</JumpLink></> : null}
                  </p>
                ) : null}
                {action.warning ? <p id={warningId} className="hid-ehr-clinical-consult-warning">{action.warning}</p> : null}
              </RecordForm>
            ) : null}
          </EhrCard>
        </DetailGrid>
      </div>
      {reads.notes ? (
        <div id={NOTES_ANCHOR} className="hid-ehr-clinical-consult-focus" tabIndex={-1}><NotesCard
          chart={chart} encounterId={encounterId} list={notes} canWrite={writes.notes} onSaved={setSuccess} onError={setPageError}
          onReloadFailed={(failure, first) => addFailed(reloadFailed(failure, { notes: on => on.notes.reload(first) }))}
        /></div>
      ) : null}
      {reads.diagnoses ? (
        <div ref={diagnosesRef}>
          <DiagnosesCard
            chart={chart} encounterId={encounterId} list={diagnoses} canWrite={writes.diagnoses} onSaved={setSuccess}
            onReloadFailed={(failure, first) => addFailed(reloadFailed(failure, { diagnoses: on => on.diagnoses.reload(first) }))}
          />
        </div>
      ) : null}
      {/* Only where it has something to show: this visit's orders (each create sits with its list, as in classic), or
          the demo facilities' sample radiology and referral steps. A role that may add orders but read none sees no
          empty card. */}
      {showsOrders ? (
        <div ref={ordersRef}>
          <EhrCard title={<span id={ORDERS_ANCHOR} className="hid-ehr-clinical-consult-focus" tabIndex={-1}>Orders</span>}><EncounterOrders chart={chart} encounter={encounter} lists={{ pharmacy: prescriptions, laboratory: labs }} /></EhrCard>
        </div>
      ) : null}
      {reads.documents ? (
        <div ref={documentsRef}>
          <DocumentsCard chart={chart} encounterId={encounterId} list={documents} canWrite={writes.documents} />
        </div>
      ) : null}
      {/* Every record of the visit that opens on its own page, and the patient's other consultations here. Notes,
          diagnoses and documents are read in full in their own sections above, so they are not listed again (owner,
          18 Nov 2026: nothing said twice). */}
      <div ref={historyRef}>
        <HistoryCard items={historyItems(href, encounterId, others, { notes, diagnoses, vitals, prescriptions, labs }, ownDepartment('laboratory', chart.facilityName))}>
          <HistoryErrors lists={[notes, diagnoses, vitals, prescriptions, labs, documents]} />
        </HistoryCard>
      </div>
      <VersionsCard versions={versionItems(note, revisions.items)} />
      <ConfirmAction
        open={asking !== null}
        label={asking?.label ?? ''}
        word={asking?.word}
        description={asking?.description}
        onConfirm={() => { asking?.answer(true); setAsking(null) }}
        onCancel={() => { asking?.answer(false); setAsking(null) }}
      />
      {printArea}
    </>
  )
}

/**
 * Whether the element given to the callback ref has come into view (or near it), once: from then on it stays true.
 * Where the browser has no IntersectionObserver it is true at once, so nothing is left unread.
 */
function useSeen(): [(element: Element | null) => void, boolean] {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined')
  const watching = useRef<IntersectionObserver | null>(null)
  const ref = useCallback((element: Element | null) => {
    watching.current?.disconnect()
    watching.current = null
    if (!element || seen) return
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      setSeen(true)
    }, { rootMargin: '200px 0px' })
    observer.observe(element)
    watching.current = observer
  }, [seen])
  useEffect(() => () => watching.current?.disconnect(), [])
  return [ref, seen]
}

function noteValue(notes: RecordList<ClinicalRecord>, note: ClinicalRecord | null, revisions: RecordList<NoteRevision>, latest: NoteRevision | null): ReactNode {
  if (notes.first === null) {
    if (notes.loading) return <span role="status">Loading records…</span>
    return notes.error ? <span role="alert">{notes.error}</span> : ''
  }
  if (!note) return ''
  if (revisions.error) return <span role="alert">{revisions.error}</span>
  if (revisions.items === null) return <span role="status">Loading note revisions…</span>
  return latest?.content || 'No note content is available.'
}

/** Each history list's failure (one the lists share, once), so a refused read is not hidden by another. */
function HistoryErrors({ lists }: { lists: readonly RecordList<unknown>[] }) {
  const failures = [...new Set(lists.map(list => list.error).filter(Boolean))]
  return <>{failures.map(failure => <ErrorBox key={failure}>{failure}</ErrorBox>)}</>
}

type Lists = { readonly [K in 'notes' | 'diagnoses' | 'vitals' | 'prescriptions' | 'labs']: RecordList<ClinicalRecord> }

/**
 * "Connected hospital history": the patient's other encounters here, then this encounter's records, each with its status.
 * A record with its own page links to it (nursing observations, vitals, orders), by record ids only. Nursing
 * observations come from the notes page the Notes card shows, as the other notes do: today's Notes tab lists every
 * note of each "Record pages" page, whatever its type (Clinical.tsx), so paging the card reaches every observation.
 */
function historyItems(href: ReturnType<typeof useWorkspaceHref>, encounterId: string, others: readonly Encounter[], lists: Lists, laboratory: string): HistoryItem[] {
  const rows = (records: readonly ClinicalRecord[], kind: string, title: (record: ClinicalRecord) => string, status: (record: ClinicalRecord) => string, link: (record: ClinicalRecord) => string,
    detail?: (record: ClinicalRecord) => readonly string[] | undefined, statusLabel?: (status: string) => string | undefined,
    caution?: (record: ClinicalRecord) => boolean) =>
    records.map(record => ({
      key: `${kind}-${record.id}`, label: `${kind} · ${title(record)}`, status: status(record), statusLabel: statusLabel?.(status(record)), href: link(record),
      detail: detail?.(record), caution: caution?.(record),
    }))
  const notes = lists.notes.items ?? []
  return [
    ...others.map(item => ({ key: `encounter-${item.id}`, label: encounterTitle(item), href: href(item.id), status: item.status })),
    ...rows(notes.filter(isObservation), 'Nursing observations', record => formatWhen(record.createdAt) || 'Observation', observationStatus, record => href.to('nursing', recordKey(encounterId, record.id))),
    ...rows(lists.vitals.items ?? [], 'Vitals', record => formatWhen(record.createdAt) || 'Vitals', vitalStatus, record => href.to('triage', recordKey(encounterId, record.id))),
    // Each order with its own pharmacy or laboratory progress (ORD-3) under it, in the Orders card's words: an active lab
    // request is "Ordered", and one this hospital's laboratory received names it (QA of 1 Dec, item 5).
    ...rows(lists.prescriptions.items ?? [], 'Pharmacy', record => field(record, 'medicationDisplay') || 'Prescription', record => recordStatus(record), record => href(orderPath(encounterId, 'pharmacy', record.id)),
      record => progressDetail('pharmacy', record), status => orderStatusLabel('pharmacy', status)),
    ...rows(lists.labs.items ?? [], 'Laboratory', record => field(record, 'testDisplay') || 'Lab request', record => recordStatus(record), record => href(orderPath(encounterId, 'laboratory', record.id)),
      record => progressDetail('laboratory', record, laboratory), status => orderStatusLabel('laboratory', status), labNeedsAttention),
  ]
}

/** An ISO time for ordering; one that is not a date goes last. */
function timeOf(value: string): number {
  const time = Date.parse(value)
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time
}

/**
 * "Preserved versions & amendments", oldest first: every revision of the consultation note once it has more than one
 * ("{time} · Version n · {status} · {reason}", the status it was saved under), and, for a signed note, the version it
 * was signed as, so a signed note shows the card even with one revision ("{time} · Version n · Signed": the status the
 * note has after signing). The signer's reason is kept in the EHR's record versions, which no read sends, so it is not
 * shown; the action's label ("Sign note") is not a reason and is not shown in its place.
 */
function versionItems(note: ClinicalRecord | null, revisions: readonly NoteRevision[] | null): VersionItem[] {
  if (!note || !revisions || revisions.length === 0) return []
  const signedAt = field(note, 'signedAt')
  const signed = timeOf(signedAt)
  // A revision saved before signing was a draft's; one after it amends the signed note (EHR then marks it amended). A
  // note never signed was a draft at every revision, whatever it is now: EHR takes no revision of a note entered in
  // error, so marking it so later does not change what its versions were saved as.
  const savedAs = (revision: NoteRevision) => signedAt && timeOf(revision.createdAt) > signed ? 'amended' : 'draft'
  const entries: { at: string; item: VersionItem }[] = revisions.length < 2 ? [] : revisions.map(revision => ({
    at: revision.createdAt,
    item: {
      key: revision.id,
      summary: `${formatWhen(revision.createdAt)} · Version ${revision.revisionNo} · ${statusWords(savedAs(revision))} · ${revision.changeReason}`,
      items: [{ label: 'Content', value: revision.content }, { label: 'Recorded', value: formatWhen(revision.createdAt) }],
    },
  }))
  if (signedAt) {
    // What was signed: the newest revision recorded by then (the first, should none be).
    const current = [...revisions].reverse().find(revision => timeOf(revision.createdAt) <= signed) ?? revisions[0]!
    entries.push({
      at: signedAt,
      item: {
        key: `signed-${note.id}`,
        summary: `${formatWhen(signedAt)} · Version ${current.revisionNo} · ${statusWords('signed')}`,
        items: [{ label: 'Content', value: current.content }, { label: 'Recorded', value: formatWhen(current.createdAt) }],
      },
    })
  }
  return entries
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => timeOf(a.at) === timeOf(b.at) ? a.index - b.index : timeOf(a.at) < timeOf(b.at) ? -1 : 1)
    .map(entry => entry.item)
}

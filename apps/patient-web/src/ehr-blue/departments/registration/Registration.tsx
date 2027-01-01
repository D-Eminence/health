import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import {
  staffApi, type RegistrationCapabilities, type RegistrationCase, type RegistrationCaseListItem, type RegistrationEnrollment,
  type ResolveNinInput,
} from '../../../staff/api'
import { useStaff } from '../../../staff/App'
import { refusedWorkText } from '../../../staff/refusedWork'
import { afterRefusedDecision, isNinTaken, REGISTRATION_UNDECIDED } from '../../../staff/registrationFlow'
import { closedText } from '../../../staff/CloseRegistration'
import { focusLost } from '../../../pageFocus'
import { birthDateProblem } from '../../../typedDate'
import { useDeptAccess } from '../parts/access'
import { DeptUnavailable } from '../parts/DeptPage'
import { listRowId, RegistrationList, visitRowId } from './RegistrationList'
import { useRegistrationCases } from './registrationCases'
import { RegistrationNew } from './RegistrationNew'
import { NEW_TITLE, REGISTERED_WITHOUT_NIN, SENT_FOR_REVIEW, WITHOUT_NIN_PHONE_REQUIRED, WITHOUT_NIN_RELOAD, withoutNinErrorText } from './registrationText'
import { offersWithoutNin, withoutNinInput, withoutNinProblems, type WithoutNinField, type WithoutNinForm } from './withoutNin'
import { HidApiError } from '@hid/http'
import { Drawer } from '../../../kasuwa/interactive'
import { RegistrationRecord } from './RegistrationRecord'
import { LINK_NIN_OFF_HERE, LINK_PROVIDER_DOWN, NIN_ALREADY_LINKED, NIN_LINKED, ninForLink, verifyNinRefusal } from './verifyNinLater'
import {
  DESK_PREFIX, FIELD, START_HEADING, type Availability, type CaseLoading, type ListedFacts, type ReviewAction, type ShownError, type VisitCase,
} from './registrationModel'
import { useCommandKey, useFormProblems } from './registrationParts'
import { deskFormFrom, deskProblems, deskValues } from '../../collected/deskFields'
import { deskControlId } from '../../collected/DeskFields'
import { ninCheckProblem, useNinHold, useStillChecking } from '../../../ninCheck'
import {
  APPROVE_PERMISSION, APPROVED, CAPABILITY_FAILED, CANDIDATE_REFUSED, CASE_CREATED, CASE_CREATED_RELOAD, CASE_ID_REFUSED,
  CASE_LOAD_FAILED, COMPLETED, ENROLL_REFUSED, ENROLLED, enrollErrorText, LINKED, NAME_DATE_REFUSED, NIN_DETAILS_FIELD, NIN_NUMBER_FIELD, NIN_REFUSED,
  NOT_CREATED, NOT_LINKED, REFRESH_TO_SEE_THEM, REGISTRATION_WORK, REVIEW_REASON_REFUSED, reviewErrorText, safeError, UNAVAILABLE_TITLE, UUID, VERIFY_FAILED, WRITE_PERMISSION,
} from './registrationText'
import './registration.css'

/*
 * Patient registration in the blue Hospital EHR: the design's patients workspace (list, "New patients" form, the saved
 * record with its Available actions) on today's page, staff/routes/Registration.tsx, which is not exported in reusable
 * pieces and is ported here: the same requests, the same Idempotency-Keys, the same checks before sending and the same
 * words. Where this file names a line, it is a line of that page.
 */

/** The control id of a field of "Register without a NIN": its own fields, or the desk's (DESK_PREFIX). */
function withoutControlId(field: WithoutNinField): string {
  switch (field) {
    case 'firstName': return FIELD.withoutFirst
    case 'lastName': return FIELD.withoutLast
    case 'dateOfBirth': return FIELD.withoutDob
    case 'noNinReason': return FIELD.reason
    default: return deskControlId(DESK_PREFIX, field)
  }
}

/** Where the page is. In memory only: nothing about a case goes in the address or the history. */
type View = { kind: 'list' } | { kind: 'new' } | { kind: 'case'; caseId: string }

/**
 * The refusal without a facility or the write permission (Registration.tsx 214): also the frame's at the address. Its
 * sentence follows who reads it, as the Laboratory's and Pharmacy's do: a self-signed-up facility's administrator is
 * never told to ask themselves.
 */
export function RegistrationUnavailable() {
  const { facility, permissions } = useDeptAccess()
  return <DeptUnavailable title={UNAVAILABLE_TITLE} message={refusedWorkText(facility, permissions, REGISTRATION_WORK)} />
}

export function PatientRegistration() {
  const { facilityId, permissions } = useDeptAccess()
  // Registration.tsx 42-44, 88, 215: nothing is read without a facility and the write permission.
  if (!facilityId || !permissions.includes(WRITE_PERMISSION)) return <RegistrationUnavailable />
  // Registration.tsx 79-96: another facility starts the page afresh (its answers, its case, its keys), so the page is
  // keyed by it; an answer for the facility left behind arrives at a page no longer shown, and changes nothing.
  return <RegistrationAt key={facilityId} facilityId={facilityId} canApprove={permissions.includes(APPROVE_PERMISSION)} />
}

function RegistrationAt({ facilityId, canApprove }: { readonly facilityId: string; readonly canApprove: boolean }) {
  const { lock } = useStaff()
  // Registration.tsx 45-46 (currentFacility): an answer is taken only while this facility's page is still shown.
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  const [capabilities, setCapabilities] = useState<RegistrationCapabilities | null>(null)
  const [capabilityError, setCapabilityError] = useState('')
  const [capabilityLoading, setCapabilityLoading] = useState(false)
  // Whether any capability read has answered (a value or a refusal): only the first read is drawn as a bare skeleton.
  const [capabilityAnswered, setCapabilityAnswered] = useState(false)
  const [caseIdInput, setCaseIdInput] = useState('')
  const [visits, setVisits] = useState<readonly VisitCase[]>([])
  const nextSeq = useRef(0)
  // Registration.tsx 55: one case read at a time, and which control asked for it.
  const [caseLoading, setCaseLoading] = useState<CaseLoading>(null)
  const [busy, setBusy] = useState(false)
  // The NIN check under way: it can take up to half a minute, so the form says it is still checking (ninCheck.ts).
  const [resolving, setResolving] = useState(false)
  const stillChecking = useStillChecking(resolving)
  // A NIN Identity holds after a check that could not finish: Verify stays off until the time it named.
  const ninHold = useNinHold()
  const [message, setMessage] = useState('')
  const [error, setError] = useState<ShownError | null>(null)
  // A value refused before sending is reported at its field (PEHR-04). Each form keeps its own refusals: submitting
  // one leaves another's in place (Registration.tsx 61-66).
  const ninProblems = useFormProblems()
  const caseProblems = useFormProblems()
  const reviewProblems = useFormProblems()
  const enrollProblems = useFormProblems()
  const withoutProblems = useFormProblems()
  const { clear: clearReview } = reviewProblems
  const { clear: clearEnroll } = enrollProblems
  // Registration.tsx 72, 230: the resolve key is renewed by any change to the form, so an unchanged retry reuses it.
  const resolveKey = useRef(crypto.randomUUID())
  // The name typed for a case started here whose details could not be read yet, kept until Load case opens it, so it
  // still shows as that person's registration, started on this visit.
  const pendingNames = useRef(new Map<string, string>())
  const reviewKey = useCommandKey()
  // The registrations whose NIN a patient has already, as a refused decision said: Close is all that is left for them.
  const [ninTaken, setNinTaken] = useState<ReadonlySet<string>>(() => new Set())
  const enrollmentKey = useCommandKey()
  // Register without a NIN (hid-system 0130): one key per set of details, so an unchanged retry replays its answer.
  const withoutKey = useCommandKey()
  // Verify NIN later (hid-system 0138, ID-6): one key per patient and NIN, kept for a retry of the same NIN and new for
  // another; its own hold and its own "still checking", apart from the new registration's NIN check.
  const verifyProblems = useFormProblems()
  const { clear: clearVerify } = verifyProblems
  const verifyKey = useCommandKey()
  const verifyHold = useNinHold()
  const { hold: holdVerify } = verifyHold
  // Identity holds a NIN, not the page: each time it named is kept for that patient and NIN only, so another NIN or
  // another patient is never held by it, and the same NIN typed again is held again, with the words that said why.
  const verifyHolds = useRef(new Map<string, { readonly until: number; readonly text: string }>())
  const [verifying, setVerifying] = useState(false)
  const verifyStillChecking = useStillChecking(verifying)
  // The patients a NIN was added to on this visit. Identity reads a case's NIN status from the case's own check, so a
  // refresh of the case would read Not Verified again; the page keeps what it was told until it is left.
  const [ninAdded, setNinAdded] = useState<ReadonlySet<string>>(() => new Set())
  const addNin = useCallback((patientId: string) => {
    setNinAdded(previous => (previous.has(patientId) ? previous : new Set([...previous, patientId])))
  }, [])

  const [view, setView] = useState<View>({ kind: 'list' })
  const shown = view.kind === 'case' ? visits.find(visit => visit.item.caseId === view.caseId) ?? null : null
  // Each view shown, counted, and the kind shown last: a read answers the view that asked for it only if it is still
  // the one shown (a case found while the user went on to "Create record" is listed, not opened over the form).
  const viewSeq = useRef(0)
  const viewKind = useRef<View['kind']>('list')

  // Focus moves with the view, in the commit that shows it: to the new view's heading, or to a control named. After a
  // step that removes its own form (a decision, an enrollment), to the case's heading only if focus was lost
  // (Registration.tsx 185, 209). A request made while the workspace is locked waits until it opens.
  const root = useRef<HTMLDivElement>(null)
  // The new registration drawer's own title: another drawer (a route drawer under it) has a title of its own.
  const drawerTitle = useRef<HTMLHeadingElement>(null)
  const [focusRequest, setFocusRequest] = useState<{ readonly id?: string; readonly ifLost: boolean } | null>(null)
  useLayoutEffect(() => {
    if (!focusRequest || lock != null) return
    setFocusRequest(null)
    if (focusRequest.ifLost && !focusLost()) return
    // The new form sits in a drawer over the list: its heading is the drawer's own title.
    const heading = viewKind.current === 'new' ? drawerTitle.current : root.current?.querySelector<HTMLElement>('h1')
    const target = (focusRequest.id ? document.getElementById(focusRequest.id) : null) ?? heading ?? null
    if (!target) return
    if (target.tagName === 'H1' && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
    target.focus()
  }, [focusRequest, lock])

  const show = useCallback((next: View, focusId?: string) => {
    viewSeq.current += 1
    viewKind.current = next.kind
    setView(next)
    setFocusRequest({ id: focusId, ifLost: false })
  }, [])
  const { clear: clearNin } = ninProblems
  const { clear: clearWithout } = withoutProblems
  /**
   * A view the user chose: what the last step said belongs to the view it was said on, and a case's review and
   * enrollment forms start afresh (Registration.tsx 69-71, where the case shown changes, not in an effect after it).
   * So does the NIN form: its values go with the view, so its refusals go too (a new form is not shown refused).
   */
  const go = useCallback((next: View, focusId?: string) => {
    setMessage('')
    setError(null)
    clearNin()
    clearWithout()
    clearReview()
    clearEnroll()
    clearVerify()
    holdVerify(null)
    show(next, focusId)
  }, [clearNin, clearWithout, clearReview, clearEnroll, clearVerify, holdVerify, show])

  // The registration list (SX-10): "My registrations", and "All registrations" for approvers.
  const cases = useRegistrationCases(facilityId, canApprove)
  const { patch: patchListed, reload: reloadListed, filter: listFilter } = cases
  // A row that could not be opened is no longer said once another list or filter is chosen.
  useEffect(() => { setError(previous => (previous?.at === 'list' ? null : previous)) }, [listFilter])

  /**
   * Keeps a case as Identity last answered it, first in the list when it is new to this visit, and its row in the
   * registration list says the same. `name` is the patient's name as typed to start it here, or as the list gives it
   * (a case reopened by its reference has the one it says itself, if any); a known case keeps the name it has. `listed`: what the list said of a
   * case opened from it, which is then not one started on this visit.
   */
  const remember = useCallback((item: RegistrationCase, name: string | null = null, listed?: ListedFacts) => {
    nextSeq.current += 1
    const seq = nextSeq.current
    const at = new Date().toISOString()
    setVisits(previous => previous.some(visit => visit.item.caseId === item.caseId)
      ? previous.map(visit => (visit.item.caseId === item.caseId
        ? { ...visit, item, name: visit.name ?? name ?? item.fullName ?? null, ...(listed && !visit.listed ? { listed } : {}) }
        : visit))
      : [{ seq, item, enrollment: null, name: name ?? item.fullName ?? null, started: name !== null && !listed, at, ...(listed ? { listed } : {}) }, ...previous])
    patchListed(item)
  }, [patchListed])
  const rememberEnrollment = useCallback((caseId: string, enrollment: RegistrationEnrollment) => {
    setVisits(previous => previous.map(visit => (visit.item.caseId === caseId ? { ...visit, enrollment } : visit)))
  }, [])

  // Registration.tsx 79-96: the capability is read as the page opens.
  useEffect(() => {
    let active = true
    setCapabilityLoading(true)
    void staffApi.registrationCapabilities(facilityId)
      .then(value => { if (active) setCapabilities(value) })
      .catch(caught => { if (active) setCapabilityError(safeError(caught, CAPABILITY_FAILED)) })
      .finally(() => { if (active) { setCapabilityLoading(false); setCapabilityAnswered(true) } })
    return () => { active = false }
  }, [facilityId])

  // Registration.tsx 98-108: Check again.
  async function refreshCapabilities(): Promise<RegistrationCapabilities | null> {
    setCapabilityError('')
    setCapabilityLoading(true)
    try {
      const value = await staffApi.registrationCapabilities(facilityId)
      if (!live.current) return null
      setCapabilities(value)
      // On the new form, Check again stands in for the form until a read answers: the form takes its place, so focus
      // goes to the form's heading if it was on the button.
      if (viewKind.current === 'new') setFocusRequest({ id: START_HEADING, ifLost: true })
      return value
    } catch (caught) {
      if (live.current) setCapabilityError(safeError(caught, CAPABILITY_FAILED))
      return null
    } finally { if (live.current) { setCapabilityLoading(false); setCapabilityAnswered(true) } }
  }

  // Registration.tsx 110-127: a case by its ID, from "Continue a registration" (which opens it, as the design opens a
  // saved record) or the case's own "Refresh current case" (which keeps focus where it is).
  async function loadCase(caseId: string, from: 'find' | 'refresh') {
    const normalized = caseId.trim()
    setMessage('')
    setError(null); caseProblems.clear()
    if (!UUID.test(normalized)) { caseProblems.refuse([[FIELD.caseId, CASE_ID_REFUSED]]); return }
    if (shown?.item.caseId !== normalized) { clearReview(); clearEnroll(); clearVerify(); holdVerify(null) }
    const asked = viewSeq.current
    setCaseLoading(from)
    try {
      const value = await staffApi.registrationCase(facilityId, normalized)
      if (!live.current) return
      remember(value, pendingNames.current.get(value.caseId) ?? null)
      pendingNames.current.delete(value.caseId)
      setCaseIdInput(value.caseId)
      // Opened only over the list it was asked from: a user who has gone on (a new form, another case) stays there.
      if (from === 'find' && viewSeq.current === asked) show({ kind: 'case', caseId: value.caseId })
    } catch (caught) {
      if (live.current && viewSeq.current === asked) setError({ text: safeError(caught, CASE_LOAD_FAILED), at: from })
    } finally { if (live.current) setCaseLoading(null) }
  }

  // SX-10: a row of the registration list opens its registration as GET :caseId reads it (with its possible matches),
  // by the name the list gives. Its ID never goes in "Continue a registration", the address or the history.
  async function openListed(item: RegistrationCaseListItem) {
    setMessage('')
    setError(null); caseProblems.clear()
    const asked = viewSeq.current
    setCaseLoading({ caseId: item.caseId })
    try {
      const value = await staffApi.registrationCase(facilityId, item.caseId)
      if (!live.current) return
      remember(value, item.fullName, { createdAt: item.createdAt, createdByMe: item.createdByMe, dateOfBirth: item.dateOfBirth })
      if (viewSeq.current === asked) { clearReview(); clearEnroll(); show({ kind: 'case', caseId: value.caseId }) }
    } catch (caught) {
      if (live.current && viewSeq.current === asked) setError({ text: safeError(caught, CASE_LOAD_FAILED), at: 'list' })
    } finally { if (live.current) setCaseLoading(null) }
  }

  // A registration opened on this visit, opened again: read again too, as a match may have been found since, or a decision
  // made (hid-system 0177). Nothing is offered on what it said before.
  async function openVisit(visit: VisitCase) {
    setMessage('')
    setError(null); caseProblems.clear()
    const asked = viewSeq.current
    setCaseLoading({ caseId: visit.item.caseId })
    try {
      const value = await staffApi.registrationCase(facilityId, visit.item.caseId)
      if (!live.current) return
      remember(value)
      if (viewSeq.current === asked) go({ kind: 'case', caseId: value.caseId })
    } catch (caught) {
      if (live.current && viewSeq.current === asked) setError({ text: safeError(caught, CASE_LOAD_FAILED), at: 'find' })
    } finally { if (live.current) setCaseLoading(null) }
  }

  // Registration.tsx 129-161: NIN verification.
  async function resolve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!capabilities?.nin.enabled || busy || ninHold.held) return
    const form = event.currentTarget
    const data = new FormData(form)
    const nin = String(data.get('nin') ?? '').trim()
    const firstName = String(data.get('firstName') ?? '').trim()
    const lastName = String(data.get('lastName') ?? '').trim()
    const dateOfBirth = String(data.get('dateOfBirth') ?? '')
    const gender = String(data.get('gender') ?? '') as ResolveNinInput['gender'] | ''
    setError(null); setMessage(''); ninProblems.clear()
    // Registration.tsx 140-143: today's two refusals, each at its field, drawn as the design draws its validation
    // (every refused field at once, focus on the first). Listed in this form's order (NIN | Date of birth, then First |
    // Last name), so focus goes to the first refused field the user meets, not one after another refused field.
    const refused: Array<readonly [string, string]> = []
    if (!/^\d{11}$/.test(nin)) refused.push([FIELD.nin, NIN_REFUSED])
    const birthProblem = birthDateProblem(FIELD.dob, dateOfBirth) || (dateOfBirth ? '' : NAME_DATE_REFUSED)
    if (birthProblem) refused.push([FIELD.dob, birthProblem])
    if (!firstName) refused.push([FIELD.first, NAME_DATE_REFUSED])
    if (!lastName) refused.push([FIELD.last, NAME_DATE_REFUSED])
    // hid-system 0114: the desk's contact and the stated Health ID, each refused at its field, after today's.
    const desk = deskFormFrom(data)
    for (const [field, problem] of deskProblems(desk)) refused.push([deskControlId(DESK_PREFIX, field), problem])
    if (refused.length) { ninProblems.refuse(refused); return }
    setBusy(true); setResolving(true)
    try {
      const result = await staffApi.resolveNin(facilityId,
        { nin, firstName, lastName, dateOfBirth, ...(gender ? { gender } : {}), ...deskValues(desk) }, resolveKey.current)
      if (!live.current) return
      // The NIN is cleared from the form after a successful response, and the next verification gets a new key.
      form.reset()
      resolveKey.current = crypto.randomUUID()
      setCaseIdInput(result.caseId)
      clearReview(); clearEnroll()
      setMessage(CASE_CREATED)
      // The new registration is the newest in the list: its first page is read again while the case opens.
      reloadListed()
      try {
        const detail = await staffApi.registrationCase(facilityId, result.caseId)
        if (!live.current) return
        remember(detail, `${firstName} ${lastName}`)
        // The design opens the saved record.
        show({ kind: 'case', caseId: detail.caseId })
      } catch {
        if (!live.current) return
        pendingNames.current.set(result.caseId, `${firstName} ${lastName}`)
        setMessage(CASE_CREATED_RELOAD)
        // Its ID is in "Continue a registration", ready to load.
        show({ kind: 'list' }, FIELD.caseId)
      }
    } catch (caught) {
      if (!live.current) return
      // The NIN check's own answers (ninCheck.ts). A retry of the unchanged form sends the same key; a change renews it.
      const problem = ninCheckProblem(caught)
      setError({ text: problem?.text ?? safeError(caught, VERIFY_FAILED), at: 'resolve' })
      if (problem?.outcome === 'held') ninHold.hold(problem.heldUntil)
      if (problem?.outcome === 'details') {
        resolveKey.current = crypto.randomUUID()
        ninProblems.refuse([[FIELD.dob, NIN_DETAILS_FIELD], [FIELD.first, NIN_DETAILS_FIELD], [FIELD.last, NIN_DETAILS_FIELD]])
      }
      // A NIN QoreID has no record of (owner Q117): the number is marked, and is changed before a new request.
      if (problem?.outcome === 'not_verified') {
        resolveKey.current = crypto.randomUUID()
        ninProblems.refuse([[FIELD.nin, NIN_NUMBER_FIELD]])
      }
    } finally { if (live.current) { setBusy(false); setResolving(false) } }
  }

  /**
   * hid-system 0130 (owner Q106): register the patient without a NIN, whenever Identity takes one. Registered at once when
   * nobody already registered could be the same person, otherwise sent for an approver's review; either way the case
   * opens, as after a NIN check.
   */
  async function registerWithoutNin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!offersWithoutNin(capabilities) || busy) return
    const formElement = event.currentTarget
    const data = new FormData(formElement)
    const text = (name: string) => String(data.get(name) ?? '')
    const form: WithoutNinForm = {
      firstName: text('firstName'), lastName: text('lastName'), dateOfBirth: text('dateOfBirth'), gender: text('gender'),
      noNinReason: text('noNinReason'), desk: deskFormFrom(data),
    }
    setError(null); setMessage(''); withoutProblems.clear()
    const problems = withoutNinProblems(form)
    if (problems.length) { withoutProblems.refuse(problems.map(([field, problem]) => [withoutControlId(field), problem])); return }
    const input = withoutNinInput(form)
    const key = withoutKey.forInput(JSON.stringify([facilityId, input]))
    const name = `${input.firstName} ${input.lastName}`
    setBusy(true)
    try {
      const result = await staffApi.registerWithoutNin(facilityId, input, key)
      if (!live.current) return
      formElement.reset()
      withoutKey.clear()
      setCaseIdInput(result.caseId)
      clearReview(); clearEnroll()
      const said = result.outcome === 'registered' ? REGISTERED_WITHOUT_NIN : SENT_FOR_REVIEW
      setMessage(said)
      reloadListed()
      try {
        const detail = await staffApi.registrationCase(facilityId, result.caseId)
        if (!live.current) return
        remember(detail, name)
        show({ kind: 'case', caseId: detail.caseId })
      } catch {
        if (!live.current) return
        pendingNames.current.set(result.caseId, name)
        setMessage(`${said} ${WITHOUT_NIN_RELOAD}`)
        show({ kind: 'list' }, FIELD.caseId)
      }
    } catch (caught) {
      if (!live.current) return
      setError({ text: withoutNinErrorText(caught), at: 'without' })
      const code = caught instanceof HidApiError ? caught.code : ''
      // Identity's refusals that belong to one field are marked there too.
      if (code === 'PHONE_REQUIRED') withoutProblems.refuse([[deskControlId(DESK_PREFIX, 'phone'), WITHOUT_NIN_PHONE_REQUIRED]])
      if (code === 'NOT_A_CHILD') withoutProblems.refuse([[FIELD.reason, withoutNinErrorText(caught)]])
      // The same key was used for other details: the next request gets a new one.
      if (code === 'IDEMPOTENCY_KEY_REUSED') withoutKey.clear()
    } finally { if (live.current) setBusy(false) }
  }

  // Registration.tsx 163-190: link a listed candidate, or approve a new Health ID.
  async function review(event: FormEvent<HTMLFormElement>, action: ReviewAction) {
    event.preventDefault()
    const registration = shown?.item
    if (!registration || !canApprove || busy) return
    const data = new FormData(event.currentTarget)
    const reason = String(data.get('reason') ?? '').trim()
    const patientId = String(data.get('patientId') ?? '')
    setError(null); setMessage(''); reviewProblems.clear()
    const refused: Array<readonly [string, string]> = []
    if (action === 'link' && !registration.candidates?.some(candidate => candidate.patientId === patientId)) {
      refused.push([FIELD.candidate, CANDIDATE_REFUSED])
    }
    if (reason.length < 8 || reason.length > 500) {
      refused.push([action === 'link' ? FIELD.linkReason : FIELD.approveReason, REVIEW_REASON_REFUSED])
    }
    if (refused.length) { reviewProblems.refuse(refused); return }
    const key = reviewKey.forInput(JSON.stringify([action, facilityId, registration.caseId, registration.version, patientId, reason]))
    setBusy(true)
    try {
      const result = action === 'approve'
        ? await staffApi.approveNewRegistration(facilityId, registration, reason, key)
        : await staffApi.linkExistingRegistration(facilityId, registration, patientId, reason, key)
      if (!live.current) return
      // The answer is laid over the case as it was read: a decision on a registration without a NIN answers without its
      // possible matches (identity-api ReviewedWithoutNin), which the record still shows.
      remember({ ...registration, ...result })
      setMessage(action === 'approve' ? APPROVED : LINKED)
      setFocusRequest({ ifLost: true })
      reviewKey.clear()
    } catch (caught) {
      // Someone else may have decided it since it was read, or may match it now (hid-system 0177): it is read again, and
      // shows that. The form that sent the decision goes with the version it was opened on, so nothing is decided before
      // it is looked at.
      const { found, text } = await afterRefusedDecision(facilityId, registration, action === 'link' ? patientId : null, caught, REFRESH_TO_SEE_THEM)
      if (!live.current) return
      if (found) { remember(found); setFocusRequest({ ifLost: true }) }
      if (isNinTaken(caught) && REGISTRATION_UNDECIDED.has((found ?? registration).status)) {
        setNinTaken(previous => new Set([...previous, registration.caseId]))
        setFocusRequest({ ifLost: true })
        setError({ text: action === 'link' ? NOT_LINKED : NOT_CREATED, at: action })
        return
      }
      setError({ text: text ?? reviewErrorText(caught), at: action })
    } finally { if (live.current) setBusy(false) }
  }

  /** hid-system #472: closed by an approver (CloseRegistration), or refused, with what the registration says now. */
  function closed(item: RegistrationCase) {
    remember(item)
    setError(null); setMessage(closedText(ninTaken.has(item.caseId)))
    setFocusRequest({ ifLost: true })
  }
  function notClosed(text: string, found: RegistrationCase | null) {
    if (found) remember(found)
    setMessage(''); setError({ text, at: 'close' })
    // Said at the top of the record: their button, further down, can still be there.
    setFocusRequest({ ifLost: false })
  }

  // Registration.tsx 192-213: a pending patient account for the case's Health ID.
  async function enroll(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const registration = shown?.item
    if (!registration || !canApprove || busy || !COMPLETED.has(registration.status)) return
    const form = event.currentTarget
    const data = new FormData(form)
    const email = String(data.get('email') ?? '').trim().toLowerCase()
    const reason = String(data.get('reason') ?? '').trim()
    setError(null); setMessage(''); enrollProblems.clear()
    // Registration.tsx 199-201, with the browser's own email check its form left on (type="email"): this form, drawn
    // in the design's look, checks itself, so an email the browser would not take is refused in the same words.
    const control = form.elements.namedItem('email')
    const malformed = control instanceof HTMLInputElement && control.validity.typeMismatch
    const refused: Array<readonly [string, string]> = []
    if (!email || malformed) refused.push([FIELD.email, ENROLL_REFUSED])
    if (reason.length < 8 || reason.length > 500) refused.push([FIELD.enrollReason, ENROLL_REFUSED])
    if (refused.length) { enrollProblems.refuse(refused); return }
    const key = enrollmentKey.forInput(JSON.stringify([facilityId, registration.caseId, registration.version, email, reason]))
    setBusy(true)
    try {
      const result = await staffApi.enrollRegistration(facilityId, registration, email, reason, key)
      if (!live.current) return
      rememberEnrollment(registration.caseId, result)
      setMessage(ENROLLED)
      setFocusRequest({ ifLost: true })
    } catch (caught) {
      if (live.current) setError({ text: enrollErrorText(caught), at: 'enroll' })
    } finally { if (live.current) setBusy(false) }
  }

  /** The hold Identity named for this patient and NIN, while it lasts; null for any other. */
  function verifyHeld(patientId: string, nin: string | null) {
    if (nin === null) return null
    const signature = JSON.stringify([facilityId, patientId, nin])
    const held = verifyHolds.current.get(signature)
    if (held && held.until > Date.now()) return held
    verifyHolds.current.delete(signature)
    return null
  }

  /** As the NIN is typed: a NIN on hold keeps the button off, and says why; any other turns it on again. */
  function verifyInput(event: FormEvent<HTMLFormElement>) {
    const patientId = shown?.item.patient?.patientId
    if (!patientId || busy) return
    const held = verifyHeld(patientId, ninForLink(String(new FormData(event.currentTarget).get('nin') ?? '')))
    if (held) { holdVerify(held.until); setError({ text: held.text, at: 'verifyNin' }); return }
    // Another NIN: the button is on again, and the words about the held one go with its hold.
    if (verifyHold.held) { holdVerify(null); setError(null) }
  }

  /**
   * hid-system 0138 (ID-6, "Verify NIN later"): the NIN on the patient's slip, checked with QoreID and added to the
   * registered patient's record. The number is cleared from the form as it is sent and never shown again. A retry is
   * the user's own: a time Identity names only keeps the button off until then.
   */
  async function verifyNin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const patientId = shown?.item.patient?.patientId
    if (!patientId || busy || verifyHold.held) return
    const form = event.currentTarget
    const nin = ninForLink(String(new FormData(form).get('nin') ?? ''))
    setError(null); setMessage(''); clearVerify()
    if (nin === null) { verifyProblems.refuse([[FIELD.verifyNin, NIN_REFUSED]]); return }
    const signature = JSON.stringify([facilityId, patientId, nin])
    form.reset()
    // Still on hold (typed before the hold, or pasted): nothing is sent, and the words say why again.
    const held = verifyHeld(patientId, nin)
    if (held) { setError({ text: held.text, at: 'verifyNin' }); holdVerify(held.until); return }
    const key = verifyKey.forInput(signature)
    setBusy(true); setVerifying(true)
    try {
      const result = await staffApi.linkPatientNin(facilityId, patientId, nin, key)
      if (!live.current) return
      verifyKey.clear()
      addNin(patientId)
      // Identity's own message is never shown: the page says it in its own words, by outcome.
      setMessage(result.outcome === 'already_linked' ? NIN_ALREADY_LINKED : NIN_LINKED)
      // The form goes with the button that opened it: focus goes to the record's heading if it was in the form.
      setFocusRequest({ ifLost: true })
    } catch (caught) {
      if (!live.current) return
      const refused = verifyNinRefusal(caught)
      setError({ text: refused.text, at: 'verifyNin' })
      if (refused.field) verifyProblems.refuse([[FIELD.verifyNin, refused.field]])
      if (refused.holdUntil !== null) {
        verifyHolds.current.set(signature, { until: refused.holdUntil, text: refused.text })
        holdVerify(refused.holdUntil)
      }
      if (refused.newKey) verifyKey.clear()
      if (refused.verified) { addNin(patientId); setFocusRequest({ ifLost: true }) }
      // NIN checks may have been switched off: whether to offer the form at all is read again.
      if (refused.recheck && !capabilityLoading) {
        void refreshCapabilities().then(value => {
          // The gateway's 503 turned out to be NIN checks switched off at this facility: the refusal says so too, not
          // "try again in a minute" over a line that says they are off.
          if (value?.nin.enabled !== false) return
          setError(shown => shown?.at === 'verifyNin' && shown.text === LINK_PROVIDER_DOWN ? { text: LINK_NIN_OFF_HERE, at: 'verifyNin' } : shown)
        })
      }
    } finally { if (live.current) { setBusy(false); setVerifying(false) } }
  }

  const availability: Availability = {
    capabilities, error: capabilityError, loading: capabilityLoading, answered: capabilityAnswered,
    refresh: () => { if (!capabilityLoading) void refreshCapabilities() },
  }

  // Back to the list, focus goes to the case's row: in the registration list where it shows the case, else under "Find
  // registration case".
  const backTo = (visit: VisitCase) => {
    const row = cases.list.kind === 'ready' ? cases.list.items.findIndex(item => item.caseId === visit.item.caseId) : -1
    return row >= 0 ? listRowId(row) : visitRowId(visit.seq)
  }

  const list = (
    <RegistrationList availability={availability} cases={cases} caseIdInput={caseIdInput} onCaseIdInput={setCaseIdInput} caseLoading={caseLoading}
      busy={busy} problems={caseProblems} error={error?.at === 'find' ? error.text : ''} listError={error?.at === 'list' ? error.text : ''}
      message={message} visits={visits}
      onFind={() => { if (!caseLoading && !busy) void loadCase(caseIdInput, 'find') }}
      onNew={() => go({ kind: 'new' })}
      onOpen={visit => { if (!caseLoading && !busy) void openVisit(visit) }}
      onOpenListed={item => void openListed(item)} />
  )
  let content
  if (view.kind === 'new') {
    // The new registration opens in a side drawer over the list (owner, 18 Nov 2026); the case it makes opens as a page.
    content = (
      <>
        {list}
        <Drawer open size="lg" title={NEW_TITLE} titleRef={drawerTitle} onClose={() => { if (!busy) go({ kind: 'list' }) }}>
          <div className="hid-route-drawer">
            <RegistrationNew inDrawer availability={availability} busy={busy} problems={ninProblems} error={error?.at === 'resolve' ? error.text : ''}
              stillChecking={stillChecking} held={ninHold.held}
              onInput={() => { resolveKey.current = crypto.randomUUID(); ninHold.hold(null) }} onSubmit={event => void resolve(event)} onBack={() => go({ kind: 'list' })}
              without={{ problems: withoutProblems, error: error?.at === 'without' ? error.text : '', onInput: () => {},
                onSubmit: event => void registerWithoutNin(event) }} />
          </div>
        </Drawer>
      </>
    )
  } else if (view.kind === 'case' && shown) {
    content = (
      <RegistrationRecord key={shown.item.caseId} visit={shown} canApprove={canApprove} busy={busy} caseLoading={caseLoading}
        message={message} error={error} reviewProblems={reviewProblems} enrollProblems={enrollProblems}
        verify={{ availability, added: shown.item.patient ? ninAdded.has(shown.item.patient.patientId) : false, problems: verifyProblems,
          held: verifyHold.held, stillChecking: verifyStillChecking, onInput: verifyInput, onSubmit: event => void verifyNin(event) }}
        onBack={() => go({ kind: 'list' }, backTo(shown))}
        onNew={() => go({ kind: 'new' })}
        onRefresh={() => { if (!caseLoading && !busy) void loadCase(shown.item.caseId, 'refresh') }}
        ninTaken={ninTaken.has(shown.item.caseId)} facilityId={facilityId} onClosed={closed} onNotClosed={notClosed}
        onReview={(event, action) => void review(event, action)} onEnroll={event => void enroll(event)} />
    )
  } else {
    content = list
  }

  return (
    <div ref={root}>
      {content}
      {/* Mounted throughout, so what a step says is announced whichever view shows next (Registration.tsx 260-261). */}
      <div id="registration-status" role="status" className="hid-ehr-sr-only">{message}</div>
    </div>
  )
}

import { lagosDay } from '@hid/ui/display'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { HEALTH_ID_PREFIX, isBlankHealthIdInput, isCompleteHealthId, normalizeHealthIdInput } from '@hid/contracts'
import { isHidApiError } from '@hid/http'
import { Badge, Button, Card, Field, Input, Select, Textarea } from '@hid/ui'
import {
  orderRoutesApi, type IncomingOrderRoute, type IncomingOrderRoutes, type OrderRouteAccepted, type OrderRouteDeclineReason,
  type ReceivingService,
} from '../api'
import {
  acceptedCheckText, acceptRefusal, calendarDate, CONTROLLED_MEDICINE_CHECK, DECLINE_REASONS, declineRefusal, incomingProblem,
  licenceLine, priorityLabel, receivingAnswer, REFERENCE_PATTERN, REFERENCE_PROBLEM, rememberReceiving, routeMoment,
} from '../orderRoutes'
import { BUSY, UNAVAILABLE, useFocusById } from '../focus'
import { WrongPatientEnded, WrongPatientForm, type CannotCompleteBeside, type WrongPatientEnding } from './WrongPatient'
import { useWrongPatientServed } from '../../wrongPatientServed'
import { useCannotCompleteServed } from '../../cannotCompleteServed'
import { routeLabel } from '../../plainLabels'
import { codeText, MoreDetails } from '../../ehr-blue/clinical/parts/MoreDetails'

const HID_PROBLEM = 'Check the Health ID: it starts with HID-, then 6 to 32 letters and digits, and never uses 0, 1, I or O.'
/** How often Incoming is read again while the page is in view (SPEC-FINAL §13.3). */
export const INCOMING_REFRESH_MS = 120_000

/** Today in Lagos (YYYY-MM-DD), whatever the device's zone (Q181 A). */
function today(): string {
  return lagosDay()
}

/** How an order was accepted: a date of birth alone does not name the order (P4c review). */
type AcceptedWith = 'health_id' | 'date_of_birth' | 'date_of_birth_with_reference'

/** What the order is, in its card's title. */
function orderTitle(route: IncomingOrderRoute, service: ReceivingService): string {
  if (service === 'lab') return route.test?.name?.trim() || testCode(route) || 'Lab request'
  return route.medication?.display ?? 'Prescription'
}

/** The test's code with its coding system ("LOINC 718-7"), or '' when there is none. */
function testCode(route: IncomingOrderRoute): string {
  return route.test ? codeText(route.test.codeSystem, route.test.code) : ''
}

/**
 * The prescription's dose, route and frequency, as far as they were written: the route in plain words ("by mouth" for
 * PO), or as the prescriber wrote it when there is no word for it here (owner decision 33.4).
 */
function doseLine(route: IncomingOrderRoute): string | null {
  const dose = route.doseQuantity === null || route.doseQuantity === undefined || route.doseQuantity === ''
    ? null : `${String(route.doseQuantity)} ${route.doseUnit ?? ''}`.trim()
  const written = route.routeCode?.trim() ?? ''
  const parts = [dose, written ? routeLabel(written) ?? written : null, route.frequency ?? null].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/** What the card keeps under "More details": the test's code beside its name, the route code beside its plain words. */
function codeDetails(route: IncomingOrderRoute, service: ReceivingService): string[] {
  if (service === 'lab') {
    const code = testCode(route)
    return code && route.test?.name?.trim() ? [`Code: ${code}`] : []
  }
  const written = route.routeCode?.trim() ?? ''
  const plain = routeLabel(written)
  return written && plain && written.toLowerCase() !== plain ? [`Route code: ${written}`] : []
}

/** "Tunde Bello, male, born 12 Mar 1985, Health ID ending 7KQ2". */
export function patientCard(patient: { fullName: string; sex: string | null; dateOfBirth: string | null; healthIdLast4: string | null }): string {
  return [patient.fullName, patient.sex, patient.dateOfBirth ? `born ${calendarDate(patient.dateOfBirth)}` : null,
    patient.healthIdLast4 ? `Health ID ending ${patient.healthIdLast4}` : null].filter(Boolean).join(', ')
}

/**
 * Orders other facilities sent here, waiting to be accepted (Novu, P4c, SPEC-FINAL §13.3): for a laboratory scientist
 * (lab.order-route.receive) or a pharmacist (pharmacy.order-route.receive). The patient is not named until the order
 * is accepted, with their Health ID or date of birth; five wrong tries lock that order here. Read when the page opens,
 * when the window comes back into focus, and every 2 minutes while the page is in view. A backend without the route
 * (404) shows nothing.
 *
 * Each read is audited (lab.order-route.list / pharmacy.order-route.list). With `probe` (a governed facility, whose
 * type the session does not say: it may be a hospital, which never receives; or a facility that can't accept orders now,
 * shown only while some sent before still wait), the list is read once, when the page opens, and nothing is shown or read
 * again unless an order is waiting: then `onFound` says so, and the page treats the facility as receiving unless the
 * backend said it does not. With `watch` as well (a facility that can't accept orders now, but that the page expects may
 * again: one the session calls a checked laboratory or pharmacy, or one this page saw receive), nothing is shown either
 * unless an order is waiting, but it is read again every 2 minutes and on focus, as where it receives, so an order sent
 * once support lists it again shows up. Where Incoming says this facility does not receive now (`receives: false`, Novu
 * since item 4, hid-system 0089), Accept is hidden and Decline kept; what it says is remembered for the page
 * (rememberReceiving, keyed by `membershipId`) and handed to `onAnswer` with each answer, so the page goes by the newest
 * of its work list and Incoming. A Health ID typed to find a patient's orders goes in the body of the search's POST,
 * never in an address, and is sent only when Find or Refresh is pressed, or an order is acted on: never by the timer or
 * on focus, since each read is audited. `onEnded` names an order the Accepted panel ended as accepted for the wrong
 * person, so the page drops anything of it that it still shows (item 3: the receiver stops seeing the patient's details
 * at once). `closedRouteId` names an order the page ended from its work row because it couldn't be completed (D18): the
 * Accepted panel of that order closes (WB15). `cannotCompleteBeside` says where the page offers that ending: on the row
 * (`panel`, today's pages) or on the order opened from the list (`opened`).
 */
export function IncomingOrders({ service, facilityId, facilityName, membershipId, onAccepted, onEnded, probe = false, watch = false,
  onFound, onAnswer, closedRouteId = null, cannotCompleteBeside = 'panel' }: {
  service: ReceivingService; facilityId: string; facilityName: string; membershipId?: string; onAccepted: () => void
  onEnded?: (routeId: string) => void; probe?: boolean; watch?: boolean; onFound?: () => void
  /** Each answer, with the Health ID it was asked for (none: every order). */
  onAnswer?: (answer: unknown, healthId?: string) => void
  closedRouteId?: string | null; cannotCompleteBeside?: CannotCompleteBeside
}) {
  const [answer, setAnswer] = useState<IncomingOrderRoutes | null>(null)
  const [missing, setMissing] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [healthId, setHealthId] = useState(HEALTH_ID_PREFIX)
  const [filter, setFilter] = useState('')
  const [filterError, setFilterError] = useState('')
  const [accepted, setAccepted] = useState<{ title: string; reference: string | null; ordering: string; acceptedWith: AcceptedWith
    result: OrderRouteAccepted } | null>(null)
  // An order just ended as accepted for the wrong person (item 3): said until closed, in place of the Accepted panel.
  const [ended, setEnded] = useState<WrongPatientEnding | null>(null)
  const [notice, setNotice] = useState('')
  // The order of the Accepted panel was ended from its work row (D18): the panel goes, as the order did.
  useEffect(() => {
    if (closedRouteId) setAccepted(current => current?.result.route.id === closedRouteId ? null : current)
  }, [closedRouteId])
  // What was pressed goes with its message, so the keyboard goes on from the heading.
  const focus = useFocusById()
  const titleId = `${service}-incoming-title`
  const sequence = useRef(0)
  // The page's latest onAnswer, so a new one never starts a read.
  const answered = useRef(onAnswer)
  useEffect(() => { answered.current = onAnswer }, [onAnswer])

  const load = useCallback(async (forHealthId: string) => {
    const request = ++sequence.current
    setLoading(true)
    try {
      const read = await orderRoutesApi.incoming(facilityId, service, forHealthId || undefined)
      if (request !== sequence.current) return
      // What it says of this facility (item 4) is the facility's, whoever's orders were asked for.
      if (membershipId) rememberReceiving({ id: facilityId, membershipId }, service, read)
      answered.current?.(read, forHealthId || undefined)
      setAnswer({ items: Array.isArray(read?.items) ? read.items : [], crossFacilityOrders: read?.crossFacilityOrders === true,
        crossFacilityWork: read?.crossFacilityWork !== false, ...receivingAnswer(read) })
      setError(''); setMissing(false)
    } catch (caught) {
      if (request !== sequence.current) return
      const problem = incomingProblem(caught)
      if (problem === null) setMissing(true)
      else setError(problem)
    } finally { if (request === sequence.current) setLoading(false) }
  }, [facilityId, service, membershipId])

  // Read when the page opens, and once for each Health ID asked for.
  useEffect(() => {
    void load(filter)
    return () => { sequence.current += 1 }
  }, [load, filter])
  // Read again every 2 minutes and on focus: only at a facility that receives, or that the page watches, and never with a
  // Health ID.
  useEffect(() => {
    if ((probe && !watch) || filter) return
    const again = () => { if (document.visibilityState === 'visible') void load('') }
    const timer = window.setInterval(again, INCOMING_REFRESH_MS)
    window.addEventListener('focus', again)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', again) }
  }, [load, filter, probe, watch])
  const waiting = Boolean(answer && answer.items.length > 0)
  // Once a probe has shown orders, it stays in view, so declining the last one still says so.
  const [shown, setShown] = useState(false)
  useEffect(() => { if (probe && waiting) { setShown(true); onFound?.() } }, [probe, waiting, onFound])

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = normalizeHealthIdInput(healthId)
    // The field starts at HID-: with nothing after it, it asks for every order.
    if (isBlankHealthIdInput(value)) { setFilterError(''); setFilter(''); return }
    if (!isCompleteHealthId(value)) { setFilterError(HID_PROBLEM); return }
    setFilterError(''); setNotice(''); setFilter(value)
  }

  if (missing || (probe && !waiting && !shown)) return null
  const items = answer?.items ?? []
  const ordersOn = answer?.crossFacilityOrders !== false
  // Item 4: Health ID says this facility can't be sent these orders now, so it can't accept them either (C9 would refuse).
  const unlisted = answer?.receives === false
  const word = service === 'lab' ? 'lab requests' : 'prescriptions'
  return <section className="staff-section staff-incoming" aria-labelledby={`${service}-incoming-title`}><Card className="staff-card staff-stack">
    <div className="staff-row"><h2 id={titleId} tabIndex={-1}>Incoming{answer ? ` (${items.length})` : ''}</h2>
      <Button tone="secondary" size="sm" aria-disabled={loading || undefined} className={UNAVAILABLE}
        onClick={() => { if (!loading) void load(filter) }}>Refresh incoming</Button></div>
    <p className="staff-muted">{service === 'lab' ? 'Lab requests' : 'Prescriptions'} that Health ID clinicians at other facilities
      sent to {facilityName}. Accept one when the patient is with you: you need their Health ID or date of birth.</p>
    {answer && !ordersOn && <p className="staff-notice">Health ID has paused orders between facilities. You can’t accept orders now;
      you can still decline them.</p>}
    {answer && ordersOn && unlisted && items.length > 0 && <p className="staff-notice">{facilityName} can’t receive orders from
      other facilities at the moment, so these can’t be accepted here; you can still decline them.</p>}
    <form className="staff-form staff-incoming-find" onSubmit={find} role="search" aria-label={`Find incoming ${word} by Health ID`}>
      <Field label="Find by Health ID" htmlFor={`${service}-incoming-hid`} error={filterError || undefined}
        hint="Ask for the patient’s Health ID to find their order.">
        <Input id={`${service}-incoming-hid`} value={healthId} autoComplete="off" spellCheck={false} maxLength={40}
          onChange={event => setHealthId(normalizeHealthIdInput(event.target.value))} />
      </Field>
      <div className="staff-row"><Button type="submit" tone="secondary" size="sm">Find</Button>
        {filter && <Button tone="quiet" size="sm" onClick={() => { setHealthId(HEALTH_ID_PREFIX); setFilter(''); setFilterError(''); focus(`${service}-incoming-hid`, true) }}>Show all</Button>}</div>
      {filter && <p className="staff-muted">Showing the orders for {filter} only. This list is not refreshed on its own while it
        shows one patient’s orders: press Refresh incoming, or Show all.</p>}
    </form>
    <div role="status">{notice && <p className="staff-success">{notice}</p>}{loading && !answer && <p className="staff-muted">Loading incoming orders…</p>}</div>
    {ended && <WrongPatientEnded id={`${service}-wrong-patient-ended`} ending={ended} onClose={() => { setEnded(null); focus(titleId, true) }} />}
    {accepted && <AcceptedPanel key={accepted.result.route.id} service={service} facilityId={facilityId} title={accepted.title}
      reference={accepted.reference} ordering={accepted.ordering} acceptedWith={accepted.acceptedWith} result={accepted.result}
      cannotCompleteBeside={cannotCompleteBeside} onClose={() => { setAccepted(null); focus(titleId, true) }} onChanged={onAccepted}
      onEnded={ending => { setAccepted(null); setEnded(ending); onEnded?.(accepted.result.route.id); onAccepted() }} />}
    {error && <p className="staff-error" role="alert">{error}</p>}
    {answer && items.length === 0 && <p className="staff-muted">{filter ? `No order for ${filter} is waiting here.`
      : `No ${word} from other facilities are waiting.`}</p>}
    {items.length > 0 && <div className="staff-list">{items.map(route => <IncomingOrderCard key={`${route.id}-${route.version ?? 0}`}
      service={service} facilityId={facilityId} facilityName={facilityName} route={route} acceptable={ordersOn && !unlisted}
      onAccepted={(result, acceptedWith) => {
        setAccepted({ title: orderTitle(route, service), reference: route.reference,
          ordering: route.orderingFacilityName ?? 'The ordering facility', acceptedWith, result })
        setNotice('')
        onAccepted()
        // The patient's order is accepted: the list goes back to every order, without their Health ID.
        if (filter) { setHealthId(HEALTH_ID_PREFIX); setFilter('') } else void load('')
      }}
      onDeclined={() => { setNotice(`Declined. ${route.orderingFacilityName ?? 'The ordering facility'} is told.`); void load(filter) }}
      onStale={() => void load(filter)} />)}</div>}
  </Card></section>
}

/**
 * Who the patient is and what the sender wrote, once the order is accepted: the first time the receiver sees who the
 * order is for. It leads with the check that the person at the counter is that patient (item 3, C8), then "This isn't
 * the order's patient", which ends the order here before any work is done (WrongPatientForm). On 412 (something was
 * recorded on the order meanwhile) the route is read again, and the form stays open at its new version. Until the
 * backend lets the receiver end an order (hid-system 0088: the work list's cards carry the route's version), the panel
 * only asks for the check, and neither offers the button nor says to end the order (D15).
 */
function AcceptedPanel({ service, facilityId, title, reference, ordering, acceptedWith, result, onClose, onChanged, onEnded,
  cannotCompleteBeside }: {
  service: ReceivingService; facilityId: string; title: string; reference: string | null; ordering: string
  acceptedWith: AcceptedWith; result: OrderRouteAccepted; onClose: () => void; onChanged: () => void
  onEnded: (ending: WrongPatientEnding) => void; cannotCompleteBeside: CannotCompleteBeside
}) {
  const [reporting, setReporting] = useState(false)
  const [version, setVersion] = useState(result.route.version)
  const [refreshed, setRefreshed] = useState('')
  // Once the route has moved on, a dispensing may have been recorded since it was accepted.
  const [moved, setMoved] = useState(false)
  const written = service === 'lab' ? result.clinicalInformation : result.instructions
  const id = `${service}-accepted-${result.route.id}`
  const patient = result.patient?.fullName ?? null
  const served = useWrongPatientServed() === true
  // D18: once served, an order this facility just can't do is ended where cannotCompleteBeside says: its row in the work list below, or the order opened from that list (WB3).
  const cannotComplete = useCannotCompleteServed() === true && !moved
  // Cancel gives focus back to the button that opened the form, in the commit that shows it again.
  const focus = useFocusById()

  // The route moved on: read it again (C8; audited, so only now) for the version the next report is checked against.
  async function reread() {
    setRefreshed(''); setMoved(true)
    try {
      const read = await orderRoutesApi.get(facilityId, service, result.route.id)
      if (typeof read?.version === 'number' && Number.isSafeInteger(read.version)) setVersion(read.version)
      else setRefreshed('This order could not be read again. Refresh the list, then try again.')
    } catch {
      setRefreshed('This order could not be read again. Refresh the list, then try again.')
    }
    onChanged()
  }

  return <div className="staff-notice staff-stack" aria-labelledby={`${id}-title`}>
    <p role="status"><strong>{acceptedCheckText(result.patient, served)}</strong></p>
    {reporting
      ? <WrongPatientForm id={`${id}-wrong-patient`} service={service} facilityId={facilityId}
        route={{ id: result.route.id, version, reference }} patient={patient} ordering={ordering}
        dispensed={moved ? undefined : false} notice={refreshed || undefined}
        cannotComplete={cannotComplete ? cannotCompleteBeside : undefined} onStale={reread} onReload={onChanged}
        onCancel={() => { setReporting(false); focus(`${id}-wrong-patient-open`) }}
        onEnded={ended => onEnded({ service, title, reference, patient, ordering, result: ended,
          dateOfBirthOnly: acceptedWith === 'date_of_birth' })} />
      : served && <div className="staff-row"><Button id={`${id}-wrong-patient-open`} tone="secondary" size="sm" aria-expanded={false}
        onClick={() => setReporting(true)}>This isn’t the order’s patient</Button></div>}
    <div role="status" className="staff-stack">
      <strong id={`${id}-title`}>Accepted: {title}.</strong>
      {result.patient ? <p>{patientCard(result.patient)}.</p> : <p>The patient’s details are in the work list below.</p>}
      {written && <p className="staff-note-content">{service === 'lab' ? 'Clinical information' : 'Instructions'}: {written}</p>}
      <p>{licenceLine(result.orderer.licenceBody, result.orderer.licenceNumber)}.</p>
      <p>It is now in the work list below.</p>
    </div>
    <div className="staff-row"><Button tone="quiet" size="sm" onClick={onClose}>Close</Button></div>
  </div>
}

type Identifier = 'health_id' | 'date_of_birth'

function IncomingOrderCard({ service, facilityId, facilityName, route, acceptable, onAccepted, onDeclined, onStale }: {
  service: ReceivingService; facilityId: string; facilityName: string; route: IncomingOrderRoute; acceptable: boolean
  onAccepted: (result: OrderRouteAccepted, acceptedWith: AcceptedWith) => void; onDeclined: () => void; onStale: () => void
}) {
  const [mode, setMode] = useState<'none' | 'accept' | 'decline'>('none')
  const [kind, setKind] = useState<Identifier>('health_id')
  // A Health ID starts at HID-; a date of birth starts empty.
  const [value, setValue] = useState(HEALTH_ID_PREFIX)
  const [reference, setReference] = useState('')
  const [reason, setReason] = useState('')
  const [declineReason, setDeclineReason] = useState<OrderRouteDeclineReason | ''>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fieldError, setFieldError] = useState<{ identifier?: string; reason?: string; reference?: string }>({})
  const attempt = useRef<{ signature: string; key: string } | null>(null)
  const id = `incoming-${route.id}`
  const ordering = route.orderingFacilityName ?? 'The ordering facility'
  const title = orderTitle(route, service)
  const version = route.version ?? 0
  const kindWord = service === 'lab' ? 'lab_request' : 'prescription'

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError(''); setFieldError({})
    const identifier = kind === 'health_id' ? normalizeHealthIdInput(value) : value.trim()
    if (kind === 'health_id' && !isCompleteHealthId(identifier)) { setFieldError({ identifier: HID_PROBLEM }); document.getElementById(`${id}-identifier`)?.focus(); return }
    if (kind === 'date_of_birth' && !/^\d{4}-\d{2}-\d{2}$/.test(identifier)) {
      setFieldError({ identifier: 'Enter the patient’s date of birth: day, month and year.' }); document.getElementById(`${id}-identifier`)?.focus(); return
    }
    // The order's reference, from the patient's app, names the order with a date of birth (P4c review). It is never
    // filled from this card: the patient's app is what confirms it is their order.
    const ref = kind === 'date_of_birth' ? reference.trim().toUpperCase() : ''
    if (ref && !REFERENCE_PATTERN.test(ref)) {
      setFieldError({ reference: REFERENCE_PROBLEM }); document.getElementById(`${id}-reference`)?.focus(); return
    }
    const why = reason.trim()
    if (service === 'pharmacy' && (why.length < 8 || why.length > 500)) {
      setFieldError({ reason: 'Give a reason of 8 to 500 characters.' }); document.getElementById(`${id}-reason`)?.focus(); return
    }
    if (version < 1) { setError('Refresh the list before accepting this order.'); return }
    // The same details sent again after no answer are the same acceptance; changed details are a new one.
    const signature = JSON.stringify([kind, identifier, ref || null, service === 'pharmacy' ? why : null])
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    setBusy(true)
    try {
      const result = await orderRoutesApi.accept(facilityId, service, { id: route.id, version },
        { kind, value: identifier }, service === 'pharmacy' ? why : undefined, attempt.current.key, ref || undefined)
      attempt.current = null
      onAccepted(result, kind === 'health_id' ? 'health_id' : ref ? 'date_of_birth_with_reference' : 'date_of_birth')
    } catch (caught) {
      if (isHidApiError(caught) && caught.status > 0 && caught.status < 500 && caught.status !== 408) attempt.current = null
      const refusal = acceptRefusal(caught, ordering, facilityName, kind === 'health_id' || ref !== '')
      if (refusal.field) setFieldError({ [refusal.field]: refusal.text })
      else setError(refusal.text)
      if (refusal.reload) onStale()
    } finally { setBusy(false) }
  }

  async function decline(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (!declineReason) { setError('Choose why you can’t take it.'); return }
    if (version < 1) { setError('Refresh the list before declining this order.'); return }
    setBusy(true)
    try {
      await orderRoutesApi.decline(facilityId, service, { id: route.id, version }, declineReason)
      onDeclined()
    } catch (caught) {
      const refusal = declineRefusal(caught)
      setError(refusal.text)
      if (refusal.reload) onStale()
    } finally { setBusy(false) }
  }

  const dose = service === 'pharmacy' ? doseLine(route) : null
  const labLine = service === 'lab' && route.test ? [route.specimenTypeCode ? `Specimen: ${route.specimenTypeCode}` : null,
    route.priority ? priorityLabel(route.priority) : null].filter(Boolean).join(' · ') : ''
  const details = codeDetails(route, service)
  return <div className="staff-list-item staff-stack" aria-labelledby={`${id}-title`}>
    <div className="staff-row"><strong id={`${id}-title`} tabIndex={-1}>{title}</strong>
      {route.priority && route.priority !== 'routine' && <Badge tone="warning">{priorityLabel(route.priority)}</Badge>}
      {route.acceptLocked && <Badge tone="danger">Can’t be accepted here</Badge>}</div>
    <p>From {ordering}{route.orderer.name ? ` · Ordered by ${route.orderer.name}` : ''}{route.orderer.name || route.test || route.medication
      ? ` · ${licenceLine(route.orderer.licenceBody)}` : ''}</p>
    {labLine && <p className="staff-muted">{labLine}</p>}
    {dose && <p>{dose}</p>}
    {details.length > 0 && <MoreDetails about={title}>{details.map(line => <span key={line}>{line}</span>)}</MoreDetails>}
    {service === 'pharmacy' && (route.startsOn || route.endsOn) && <p className="staff-muted">{[route.startsOn && `Starts ${calendarDate(route.startsOn)}`,
      route.endsOn && `Ends ${calendarDate(route.endsOn)}`].filter(Boolean).join(' · ')}</p>}
    <p className="staff-muted">Sent {routeMoment(route.sentAt)} · Accept by {routeMoment(route.respondBy)}{route.reference ? ` · Ref ${route.reference}` : ''}</p>
    <p className="staff-muted">Patient shown after you accept.</p>
    {service === 'pharmacy' && <p className="staff-muted">{CONTROLLED_MEDICINE_CHECK}</p>}
    {route.acceptLocked && <p className="staff-notice staff-danger">Too many wrong tries: this order can’t be accepted here. {ordering} can send it again.</p>}
    {!route.acceptLocked && route.attemptsLeft !== null && route.attemptsLeft < 5 && <p className="staff-muted">{route.attemptsLeft} {route.attemptsLeft === 1 ? 'try' : 'tries'} left to confirm the patient.</p>}
    {mode === 'none' && <div className="staff-row">
      {acceptable && !route.acceptLocked && <Button id={`${id}-accept-open`} size="sm" onClick={() => { setMode('accept'); setError('') }}>Accept</Button>}
      <Button id={`${id}-decline-open`} tone="secondary" size="sm" onClick={() => { setMode('decline'); setError('') }}>Decline</Button>
    </div>}
    {mode === 'accept' && <form className="staff-form" onSubmit={event => void accept(event)} aria-label={`Accept ${title}`}>
      <fieldset className="staff-order-choices">
        <legend>Confirm who the patient is, with their</legend>
        <label className="staff-choice"><input type="radio" name={`${id}-kind`} checked={kind === 'health_id'}
          onChange={() => { setKind('health_id'); setValue(HEALTH_ID_PREFIX); setReference(''); setFieldError({}) }} /> Health ID</label>
        <label className="staff-choice"><input type="radio" name={`${id}-kind`} checked={kind === 'date_of_birth'}
          onChange={() => { setKind('date_of_birth'); setValue(''); setReference(''); setFieldError({}) }} /> Date of birth</label>
      </fieldset>
      <Field label={kind === 'health_id' ? 'Patient’s Health ID' : 'Patient’s date of birth'} htmlFor={`${id}-identifier`} error={fieldError.identifier}
        hint={kind === 'health_id' ? 'As on the patient’s Health ID card or app, for example HID-7KQ2M9.' : 'Ask the patient; check it against a document if you can.'}>
        {kind === 'health_id'
          ? <Input id={`${id}-identifier`} value={value} autoComplete="off" spellCheck={false} maxLength={40} onChange={event => setValue(normalizeHealthIdInput(event.target.value))} />
          : <Input id={`${id}-identifier`} type="date" value={value} min="1900-01-01" max={today()} onChange={event => setValue(event.target.value)} />}
      </Field>
      {kind === 'date_of_birth' && <Field label="Order reference from the patient’s app (optional)" htmlFor={`${id}-reference`}
        error={fieldError.reference} hint="Ask the patient for the reference shown with this order in their Health ID app (8 characters). It confirms this is their order. Leave it empty if they can’t show it.">
        <Input id={`${id}-reference`} value={reference} autoComplete="off" spellCheck={false} maxLength={16}
          onChange={event => setReference(event.target.value)} />
      </Field>}
      {service === 'pharmacy' && <Field label="Reason for accepting" htmlFor={`${id}-reason`} error={fieldError.reason}
        hint="8 to 500 characters, kept with the record. For example: Patient at the counter with their Health ID card.">
        <Textarea id={`${id}-reason`} value={reason} maxLength={500} onChange={event => setReason(event.target.value)} />
      </Field>}
      <p className="staff-muted">{kind === 'health_id' ? 'Five details that don’t match lock this order here.'
        : 'Five dates of birth that don’t match, given with the reference, or 20 wrong details in all, lock this order here.'}</p>
      {error && <p className="staff-error" role="alert">{error}</p>}
      <div className="staff-row"><Button id={`${id}-accept`} type="submit" size="sm" aria-disabled={busy || undefined} className={BUSY}>
        {busy ? 'Accepting…' : 'Accept order'}</Button>
        <Button tone="quiet" size="sm" onClick={() => { setMode('none'); setError(''); setFieldError({}); setValue(kind === 'health_id' ? HEALTH_ID_PREFIX : ''); setReference('') }}>Cancel</Button></div>
    </form>}
    {mode === 'decline' && <form className="staff-form" onSubmit={event => void decline(event)} aria-label={`Decline ${title}`}>
      <Field label="Why can’t you take it?" htmlFor={`${id}-decline-reason`}>
        <Select id={`${id}-decline-reason`} value={declineReason} onChange={event => setDeclineReason(event.target.value as OrderRouteDeclineReason | '')}>
          <option value="">Choose a reason</option>
          {DECLINE_REASONS.filter(item => item.kinds.includes(kindWord)).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </Select>
      </Field>
      <p className="staff-muted">{ordering} is told, and can send it elsewhere.</p>
      {error && <p className="staff-error" role="alert">{error}</p>}
      <div className="staff-row"><Button id={`${id}-decline`} type="submit" tone="secondary" size="sm" aria-disabled={busy || undefined} className={UNAVAILABLE}>
        {busy ? 'Declining…' : 'Decline'}</Button>
        <Button tone="quiet" size="sm" onClick={() => { setMode('none'); setError('') }}>Cancel</Button></div>
    </form>}
    {mode === 'none' && error && <p className="staff-error" role="alert">{error}</p>}
  </div>
}

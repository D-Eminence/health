import { cameFrom } from '../../clinical/parts/cameFrom'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { EhrButton } from '@hid/ui/ehr'
import { CircleCheck, FileText, Pill, Search, Wallet } from 'lucide-react'
import { PageState } from '../../../kasuwa/parts'
import { Alert, Button, FilterTabs, Input } from '../../../kasuwa/ui'
import { focusLost } from '../../../pageFocus'
import { staffApi, type PharmacyWorkItem } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { cannotCompleteOffered, holdsReceivePermission, receivingAnswer, routeClosedForWork, wrongPatientOffered } from '../../../staff/orderRoutes'
import { IncomingOrders } from '../../../staff/routes/IncomingOrders'
import { LateWrongPatient } from '../../../staff/routes/LateWrongPatient'
import { CannotCompleteEndings, type CannotCompleteEnding } from '../../../staff/routes/CannotComplete'
import type { WrongPatientEnding } from '../../../staff/routes/WrongPatient'
import { useCannotCompleteServed } from '../../../cannotCompleteServed'
import { useLateCorrectionServed } from '../../../lateCorrectionServed'
import { useDeptAccess } from '../parts/access'
import { DeptEmbedded } from '../parts/DeptEmbedded'
import { DeptNotice } from '../parts/DeptNotice'
import { DeptPage } from '../parts/DeptPage'
import { countText, dateText } from '../parts/format'
import { useFacilityRead } from '../parts/useFacilityRead'
import { useLearnDocumentTypesServed } from '../parts/WorkItemDocuments'
import {
  CAP_CANNOT_COMPLETE, patientLabel, readsKept, RefreshButton, RoutedWorkPaused, SaidAboveList, SaidAboveTheList,
  StandaloneWorkNote, useLearnCannotCompleteServed, useLearnLateCorrectionServed, useLearnWrongPatientServed,
  useNotCompletedEndings, useReceiving, useRowSaid, WORK_LIST_CAP, WorkListCap, WorkListSince, type Said,
} from '../parts/routedWork'
import { ChangedAfterLine, PharmacyCard, PharmacyCards } from './PharmacyQueue'
import { PaperPrescription } from './PaperPrescription'
import { PharmacyRecord } from './PharmacyRecord'
import {
  changedAfterOf, doseMissing, incomingCountText, inTab, isWithdrawn, matchesItem, PRESCRIPTIONS_EMPTY, PRESCRIPTIONS_LOAD_FAILED, PRESCRIPTIONS_REFRESH,
  pharmacyRefusalText, prescriptionsIntro, queueOrder, queueTone, routeAlert, statusOf, WITHDRAWN_WORDS, withdrawnReasonOf, type PharmacyTab,
} from './pharmacyText'
import { useStaffNameLookup } from './staffNames'
import { BillBadge } from '../commerce/BillBadge'
import type { PaymentSettings } from '../commerce/api'
import { usePointOfCareOpen, walkInQueueOpen } from '../commerce/served'
import { StockLine, usePaymentSettings } from './pointOfCare'
import { billOf, stockOf } from './pocFields'

/** The design's list shows 50 records a page. */
const PAGE_SIZE = 50
const HEADING = 'pharmacy-heading'
/** Prescriptions' address; an open one is below it (`/provider/pharmacy/prescriptions/:id`), so Back and a refresh keep the place. */
export const PRESCRIPTIONS = '/provider/pharmacy/prescriptions'

/**
 * Prescriptions, Pharmacy's second page: the prescriptions accepted at the working facility (and, at a pharmacy that
 * receives them, prescriptions other facilities send), each opened as a record to dispense or reverse. Live on today's
 * Pharmacy API with today's checks (staff/routes/Operations.tsx Pharmacy); the screens and words are the design's.
 * The list and the record are views of this page; the open record's id (never anything about the patient) is in the
 * address (pharmacy/prescriptions/:id), so Back and a refresh keep the place. A paper prescription is entered at
 * pharmacy/prescriptions/paper, then opened here to pick, pay and dispense.
 */
export function Prescriptions() {
  const { facilityId } = useDeptAccess()
  const { pathname } = useLocation()
  if (openedOf(pathname) !== 'paper') return <PrescriptionQueue />
  // Queuing a paper prescription is not served yet (BILL-13, commerce/served.ts walkInQueueOpen): anywhere but the demo
  // facilities its address is the list, so nothing is typed in only to be refused.
  return walkInQueueOpen(facilityId) ? <PaperPrescription /> : <Navigate replace to={PRESCRIPTIONS} />
}
/** The name earlier code knew this page by. */
export { Prescriptions as Pharmacy }

/** What the address holds below Prescriptions: an open prescription's id, 'paper', or null on the list itself. */
function openedOf(pathname: string): string | null {
  const below = pathname.startsWith(`${PRESCRIPTIONS}/`) ? pathname.slice(PRESCRIPTIONS.length + 1).replace(/\/+$/, '') : ''
  return below ? decodeURIComponent(below) : null
}

function PrescriptionQueue() {
  const { facilityId, permissions, facility } = useDeptAccess()
  const canRead = permissions.includes('pharmacy.work-item.read')
  const read = useFacilityRead(facilityId, canRead, useCallback((id: string) => staffApi.pharmacyWorkItems(id), []), PRESCRIPTIONS_LOAD_FAILED)
  const items = read.value ? read.value.items : null
  // Prescriptions other facilities send here (Novu, P4c): received by pharmacists (pharmacy.order-route.receive), and
  // only at a pharmacy: a hospital's or clinic's own pharmacy is never sent any (useReceiving).
  const { mounted, probe, watch, holds, receives, onFound, onAnswer } = useReceiving(facility, 'pharmacy', read)
  // Classic Overview's count of prescriptions waiting in Incoming (parity row 6a), from Incoming's own reads: only one
  // that asked for every order (never one patient's, found by Health ID), at this facility.
  const [incoming, setIncoming] = useState<{ facilityId: string; count: number; receives: boolean | undefined } | null>(null)
  const answered = useCallback((answer: unknown, healthId?: string) => {
    onAnswer(answer)
    if (healthId || !facilityId) return
    const items = (answer as { items?: unknown } | null)?.items
    setIncoming({ facilityId, count: Array.isArray(items) ? items.length : 0, receives: receivingAnswer(answer)?.receives })
  }, [onAnswer, facilityId])
  useLearnWrongPatientServed(items)
  useLearnLateCorrectionServed(read.value)
  useLearnCannotCompleteServed(read.value)
  // A work list answering `documentTypes: true` lets an open record show its prescription sheets (documentTypes.ts).
  useLearnDocumentTypesServed(read.value)
  // "Correct an order that has ended" (D17), as on the Laboratory page.
  const late = useLateCorrectionServed() === true
  const lateCorrection = late && holdsReceivePermission(facility, 'pharmacy')
  const cannotServed = useCannotCompleteServed()
  // A prescription ended as accepted for the wrong person (item 3), or an ended one withdrawn (D17): said until closed.
  const [ended, setEnded] = useState<Said | null>(null)
  // Prescriptions ended because this pharmacy couldn't complete them (D18).
  const notCompleted = useNotCompletedEndings(facilityId)
  const said = useRowSaid('pharmacy', read.value, read.refresh, (mode, route) => mode === 'wrong_patient'
    ? wrongPatientOffered(route, permissions, 'pharmacy') : cannotCompleteOffered(route, permissions, 'pharmacy', cannotServed))
  // Work Pharmacy refused to dispense (hid-system #48): known only from that refusal, kept while the work is listed.
  const [undispensable, setUndispensable] = useState<{ facilityId: string; ids: ReadonlySet<string> }>({ facilityId: '', ids: new Set() })
  const navigate = useNavigate()
  const location = useLocation()
  const openedId = openedOf(location.pathname)
  const [search, setSearch] = useState('')
  // The queue opens on what is waiting: the work of the counter.
  const [tab, setTab] = useState<PharmacyTab>('todo')
  const [page, setPage] = useState(0)
  // A dispensing or reversal being sent from the open record: Back to list waits for its outcome.
  const [recording, setRecording] = useState(false)
  const focus = useFocusById()
  // Who accepted a prescription, by name (SX-9), asked only by an open record that shows an acceptance, once per member.
  const staffName = useStaffNameLookup(facilityId ?? '')
  // The facility's payment setup (POINT_OF_CARE_SPEC §1, BILL-1), read for where payment is taken only: a record offers
  // Take payment on an owing bill where the counter takes it (2A), which never holds dispensing back. Its "pay before"
  // is not passed on, so nothing waits for payment here, as before the setup was read. Read once per facility, only
  // where billing answers here and only by a role that may read it (billing.bill.read), so no list open sends a request
  // that can only fail. Unread, nothing is offered.
  const billingHere = usePointOfCareOpen(facilityId)
  const paymentSettings = usePaymentSettings(canRead && billingHere && permissions.includes('billing.bill.read') ? facilityId : undefined)
  const setup = paymentSettings.status === 'ready' ? paymentSettings.data : null
  const settings: PaymentSettings | null = useMemo(() => setup && { ...setup, payBefore: { ...setup.payBefore, pharmacy: false } }, [setup])

  // The rows shown: an order this pharmacy couldn't complete and later withdrew as the wrong person is no longer shown.
  const visible = items ? notCompleted.shown(items) : null
  // The record open, only as the list now shows it: work that has left the list (an order ended, here or elsewhere) is
  // never shown again, even once other work is listed.
  const selected = openedId ? visible?.find(item => item.id === openedId) ?? null : null
  const gone = Boolean(openedId && visible !== null && !selected)
  /** Opens or closes a record in the address: a new history entry, so the browser's Back returns to the list. */
  const show = useCallback((id: string | null, replace = false) => {
    navigate(id ? `${PRESCRIPTIONS}/${encodeURIComponent(id)}` : PRESCRIPTIONS, { replace, state: id ? { fromQueue: true } : undefined })
  }, [navigate])
  // In the commit that removes the record, so focus is never left on the page meanwhile.
  useLayoutEffect(() => {
    if (!gone) return
    show(null, true)
    focus(HEADING, true)
  }, [gone, focus, show])
  // Focus follows the address, in the commit that shows the new view (the router's update can come a render after the
  // press): a record opened (from its card, or Next prescription) puts it on the record's title; leaving a record (its
  // Back, the browser's, or the record leaving the list) puts it back on its row, else the list's heading.
  const lastOpened = useRef(openedId)
  useLayoutEffect(() => {
    const was = lastOpened.current
    lastOpened.current = openedId
    // Lost with the page they leave: the frame gives it to the heading before this does.
    if (was && !openedId) focus([`pharmacy-${was}-name`, HEADING], !focusLost())
    else if (openedId && openedId !== was && openedId !== 'paper') focus(`pharmacy-${openedId}-title`)
  }, [openedId, focus])
  useEffect(() => {
    if (!items) return
    setUndispensable(current => {
      const kept = [...current.ids].filter(id => items.some(item => item.id === id))
      return kept.length === current.ids.size ? current : { ...current, ids: new Set(kept) }
    })
  }, [items])

  if (!facilityId || !canRead) return (
    <DeptPage title="Prescriptions">
      <div className="hid-ehr-dept-pharmacy-error">You can’t open Prescriptions here. {pharmacyRefusalText('prescriptions', facility, permissions)}</div>
    </DeptPage>
  )
  const here = facilityId
  // Withdrawn work (ORD-2) is not dispensable from the start; other work only once Pharmacy refused it.
  const withdrawnIds = new Set((visible ?? []).filter(isWithdrawn).map(item => item.id))
  const notDispensable = (id: string) => withdrawnIds.has(id) || (undispensable.facilityId === here && undispensable.ids.has(id))

  function open(item: PharmacyWorkItem) {
    show(item.id)
    focus(`pharmacy-${item.id}-title`)
  }
  function back() {
    // Focusable while a request runs, but a press does nothing: the record must stay to say how it ended.
    if (recording) return
    // Opened from another page that said where it was (Home's Today's work): Back returns there.
    const came = cameFrom(location.state)
    if (came) { navigate(came.to); return }
    const id = selected?.id
    // Opened from the list: step back in history, so the browser's Back doesn't reopen it. Else (a shared address) replace.
    if ((location.state as { fromQueue?: unknown } | null)?.fromQueue === true) navigate(-1)
    else show(null, true)
    focus(id ? [`pharmacy-${id}-name`, HEADING] : HEADING, true)
  }
  function notCompletedHere(ending: Omit<CannotCompleteEnding, 'key'>) {
    notCompleted.add(ending)
    said.clear()
    // Where its reads ended at once, nothing of it is shown again.
    if (!readsKept(ending.result) && selected?.orderRoute?.id === ending.result.route.id) show(null, true)
    void read.refresh()
  }
  function endedHere(ending: WrongPatientEnding) {
    said.clear()
    setEnded({ facilityId: here, ending })
    // The patient's details go at once: the record closes, and the list is read again.
    show(null, true)
    void read.refresh()
  }

  const routeClosed = (item: PharmacyWorkItem) => routeClosedForWork(item.orderRoute)
  const rows = queueOrder(visible ?? [], notDispensable)
  const counts = { todo: rows.filter(item => inTab('todo', item)).length, payment: rows.filter(item => inTab('payment', item)).length,
    dispensed: rows.filter(item => inTab('dispensed', item)).length, all: rows.length }
  // "Waiting for payment" only from a backend that sends bills on the work (POINT_OF_CARE_SPEC §3).
  const billed = rows.some(item => billOf(item) !== undefined)
  const matching = rows.filter(item => inTab(tab, item) && matchesItem(search, item, statusOf(item, notDispensable(item.id))))
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE))
  const current = Math.min(page, pages - 1)
  const shownRows = matching.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
  const listed = rows.length > 0
  // The next prescription waiting, after the one open: "Next prescription" on the done state keeps the counter moving.
  const nextItem = selected ? rows.find(item => item.id !== selected.id && inTab('todo', item) && !doseMissing(item)
    && !notDispensable(item.id) && !routeClosed(item)) ?? null : null
  function openNext() {
    if (!nextItem) return
    // In place of the record just done, keeping how it was reached, so Back to list still returns to the list.
    navigate(`${PRESCRIPTIONS}/${encodeURIComponent(nextItem.id)}`, { replace: true, state: location.state })
    focus(`pharmacy-${nextItem.id}-title`)
  }
  const refresh = <RefreshButton loading={read.loading} onRefresh={read.refresh}>{PRESCRIPTIONS_REFRESH}</RefreshButton>
  // As the Overview said it: where the facility receives now, "0 waiting" included; else only orders actually waiting.
  const waiting = mounted && facility && incoming?.facilityId === here && (incoming.receives === true || incoming.count > 0)
    ? incomingCountText(incoming.count, facility.name) : null
  const emptyTab = tab === 'todo'
    ? { icon: CircleCheck, title: 'Nothing waiting to dispense', description: 'New prescriptions show here as soon as Pharmacy accepts them.' }
    : tab === 'payment' ? { icon: Wallet, title: 'Nothing waiting for payment', description: 'Prescriptions with a bill still owed show here.' }
    : tab === 'dispensed' ? { icon: Pill, title: 'Nothing dispensed yet', description: 'Prescriptions you dispense move here.' }
      : { icon: Pill, title: 'No prescriptions yet', description: 'Prescriptions show here once they are accepted.' }
  // Nothing accepted at all: classic's empty list, with its Refresh.
  const emptyList = { icon: Pill, title: PRESCRIPTIONS_EMPTY.title, description: PRESCRIPTIONS_EMPTY.description,
    action: <EhrButton variant="secondary" onClick={() => void read.refresh()}>{PRESCRIPTIONS_EMPTY.retry}</EhrButton> }
  return (
    <DeptPage title={selected ? <span id={`pharmacy-${selected.id}-title`} tabIndex={-1}>{selected.medication.display}</span>
      : <span id={HEADING} tabIndex={-1}>Prescriptions</span>}
      description={selected ? undefined : prescriptionsIntro(holds)}
      onBack={selected ? back : undefined} backLabel={cameFrom(location.state)?.label ?? "Back to prescriptions"} backUnavailable={selected ? recording : undefined}
      primaryAction={!selected && walkInQueueOpen(facilityId) && permissions.includes('pharmacy.walk-in.create')
        ? <Button variant="primary" icon={FileText} to={`${PRESCRIPTIONS}/paper`}>Paper prescription</Button> : undefined}
      secondaryActions={selected ? undefined : refresh}>
      {/* Classic's list says its failure alone (Operations.tsx ListState), with no title (parity 3.3-69, Q143 B). */}
      {read.error && (listed || selected) && <Alert intent="error"
        action={<EhrButton variant="secondary" size="sm" onClick={() => void read.refresh()}>Try again</EhrButton>}>{read.error} What is shown may be out of date.</Alert>}
      <SaidAboveTheList service="pharmacy" said={ended} facilityId={here} onClose={() => { setEnded(null); focus(HEADING, true) }} />
      {notCompleted.endings.length > 0 && <DeptEmbedded><CannotCompleteEndings service="pharmacy" endings={notCompleted.endings}
        onClose={notCompleted.close} /></DeptEmbedded>}
      <div hidden={selected !== null} className="flex flex-col gap-4">
        {waiting && <p id="pharmacy-incoming-count" className="hid-ehr-dept-muted m-0">{waiting}</p>}
        <StandaloneWorkNote facility={facility} kind="pharmacy" ordersOn={read.value?.crossFacilityOrders === true} receives={receives} />
        {mounted && facility && <DeptEmbedded><IncomingOrders service="pharmacy" facilityId={here} facilityName={facility.name}
          probe={probe} watch={watch} membershipId={facility.membershipId} onFound={onFound} onAnswer={answered}
          onAccepted={() => void read.refresh()} closedRouteId={notCompleted.lastRouteId} cannotCompleteBeside="opened" /></DeptEmbedded>}
        {lateCorrection && <DeptEmbedded><LateWrongPatient service="pharmacy" facilityId={here}
          onEnded={ending => { setEnded({ facilityId: here, ending }); void read.refresh() }} onNotCompleted={notCompletedHere}
          onCorrected={correction => { notCompleted.corrected(correction); setEnded({ facilityId: here, correction }) }} /></DeptEmbedded>}
        <RoutedWorkPaused items={items} crossFacilityWork={read.value?.crossFacilityWork} receives={holds} />
        {/* hid-system #48: work whose prescription changed stays listed as accepted. */}
        <WorkListCap count={items?.length ?? 0}><DeptNotice>Work whose prescription changed after Pharmacy accepted it can’t be
          dispensed, but it stays listed and counts toward these {WORK_LIST_CAP}.</DeptNotice>
          {cannotServed === true && lateCorrection && <DeptNotice>{CAP_CANNOT_COMPLETE}</DeptNotice>}</WorkListCap>
        <SaidAboveList id="pharmacy-said" text={said.listSaid} />
        <WorkListSince since={read.value?.since} />
        <div className="flex flex-col gap-3 @3xl:flex-row @3xl:flex-wrap @3xl:items-center @3xl:justify-between">
          <FilterTabs label="Show prescriptions" value={tab} onChange={value => { setTab(value); setPage(0) }} options={[
            // A count only once the list is read: while it loads, or when it couldn't be read, "0" would say nothing is waiting.
            { value: 'todo', label: 'To dispense', count: items ? counts.todo : undefined },
            ...(billed || tab === 'payment' ? [{ value: 'payment' as const, label: 'Waiting for payment', count: items ? counts.payment : undefined }] : []),
            { value: 'dispensed', label: 'Dispensed', count: items ? counts.dispensed : undefined },
            { value: 'all', label: 'All', count: items ? counts.all : undefined },
          ]} />
          <div className="flex min-w-0 flex-wrap items-center gap-2 @3xl:w-80 @3xl:flex-nowrap">
            <label htmlFor="pharmacy-search" className="sr-only">Search Pharmacy</label>
            <Input id="pharmacy-search" type="search" icon={Search} className="min-w-[10rem] flex-1" value={search} autoComplete="off"
              placeholder="Search by drug or patient" onChange={event => { setSearch(event.target.value); setPage(0) }} />
            {search ? <EhrButton variant="secondary" onClick={() => { setSearch(''); setPage(0); focus('pharmacy-search') }}>Clear search</EhrButton> : null}
          </div>
        </div>
        {matching.length > PAGE_SIZE && <nav className="hid-ehr-dept-toolbar" aria-label="Record pages">
          <EhrButton variant="secondary" size="sm" aria-disabled={current === 0 || undefined}
            onClick={() => { if (current > 0) setPage(current - 1) }}>Previous page</EhrButton>
          <span className="hid-ehr-dept-toolbar-note">Page {current + 1} of {pages}</span>
          <EhrButton variant="secondary" size="sm" aria-disabled={current + 1 >= pages || undefined}
            onClick={() => { if (current + 1 < pages) setPage(current + 1) }}>Next page</EhrButton>
        </nav>}
        <PageState loading={read.loading} error={listed ? null : read.error || null} hasData={listed} onRetry={() => void read.refresh()}
          what="prescriptions" errorTitle={null} rows={3}
          found={{ asked: `${tab}:${search.trim()}`, words: countText(matching.length, 'prescription') }}
          empty={!listed ? emptyList : matching.length === 0 ? (search
            ? { icon: Search, title: 'No matching prescriptions', description: 'Check the spelling, or search by another drug or patient name.' }
            : emptyTab) : null}>
          <PharmacyCards label="Prescriptions">
            {shownRows.map(item => {
              const status = statusOf(item, notDispensable(item.id))
              const text = selected ? null : said.rowSaid(item.orderRoute?.id)
              const alert = routeAlert(item.orderRoute, late)
              // Withdrawn by the prescribing team (ORD-2, 0133): who withdrew it and why, said once, under the card.
              const reason = withdrawnReasonOf(item)
              const withdrawn = reason ? WITHDRAWN_WORDS[reason] : null
              // Changed by the prescribing team after it was dispensed (Q132 A, 0148): said under the card, which keeps its place.
              const changedAfter = changedAfterOf(item)
              const bill = billOf(item)
              const stock = stockOf(item)
              // Work withdrawn by the prescribing team (0133) is not waiting: no bill, stock or missing dose is said of it.
              const workable = !item.dispensing && !reason
              return <PharmacyCard key={item.id} item={item} buttonId={`pharmacy-${item.id}-name`} status={status} tone={queueTone(status)}
                badges={workable && (bill !== undefined || (stock && stock.onHand <= 0)) ? <>
                  {bill !== undefined ? <BillBadge bill={bill} /> : null}
                  {stock && stock.onHand <= 0 ? <StockLine stock={stock} className="rounded-md bg-danger-soft px-2 py-0.5 text-[0.75rem]" /> : null}
                </> : undefined}
                missing={workable && doseMissing(item)} patientFallback={patientLabel(item)} when={dateText(item.acceptedAt)}
                onOpen={() => open(item)}
                below={item.orderRoute || alert || withdrawn || changedAfter ? <>
                  {withdrawn && <small className="hid-ehr-dept-pharmacy-alert">{withdrawn}</small>}
                  {changedAfter && <ChangedAfterLine notice={changedAfter} />}
                  {text && item.orderRoute && <p id={`pharmacy-${item.id}-said`} className="hid-ehr-dept-pharmacy-said" role="alert" tabIndex={-1}>{text}</p>}
                  {item.orderRoute && <small className="hid-ehr-dept-reference">From {item.orderRoute.orderingFacilityName ?? 'the ordering facility'}</small>}
                  {alert && <small className="hid-ehr-dept-pharmacy-alert">{alert}</small>}
                </> : undefined} />
            })}
          </PharmacyCards>
        </PageState>
      </div>
      {selected && <PharmacyRecord key={selected.id} facilityId={here} item={selected} permissions={permissions}
        undispensable={notDispensable(selected.id)}
        onUndispensable={() => setUndispensable(current => ({ facilityId: here,
          ids: new Set(current.facilityId === here ? current.ids : []).add(selected.id) }))}
        said={said.rowSaid(selected.orderRoute?.id)} holds={holds} crossFacilityWork={read.value?.crossFacilityWork}
        onChanged={read.refresh} onBusy={setRecording} onEnded={endedHere} onNotCompleted={notCompletedHere} onReread={said.reread}
        next={nextItem ? nextItem.medication.display : null} onNext={openNext} onBack={back} staffName={staffName} settings={settings} />}
    </DeptPage>
  )
}

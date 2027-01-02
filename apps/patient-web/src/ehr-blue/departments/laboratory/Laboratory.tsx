import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Clock, FlaskConical, Plus, RotateCcw, Search, Wallet } from 'lucide-react'
import { PageState } from '../../../kasuwa/parts'
import { Badge, Button, Card, EmptyState, FilterTabs, Input, PageHeader, cx } from '../../../kasuwa/ui'
import { staffApi, type LabWorkItem } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { WITHDRAWN } from '../../../staff/labWithdrawal'
import { LAB_WORK, refusedWorkText } from '../../../staff/refusedWork'
import { selfServiceType } from '../../../staff/staffAccess'
import { cannotCompleteOffered, holdsReceivePermission, routeClosedForWork, wrongPatientOffered } from '../../../staff/orderRoutes'
import { IncomingOrders } from '../../../staff/routes/IncomingOrders'
import { LateWrongPatient } from '../../../staff/routes/LateWrongPatient'
import { CannotCompleteEnded, type CannotCompleteEnding } from '../../../staff/routes/CannotComplete'
import type { WrongPatientEnding } from '../../../staff/routes/WrongPatient'
import { useLateCorrectionServed } from '../../../lateCorrectionServed'
import { useCannotCompleteServed } from '../../../cannotCompleteServed'
import type { Bill, PaymentSettings, WorkItemBill } from '../commerce/api'
import { BillBadge } from '../commerce/BillBadge'
import { labCounterOpen, usePointOfCareOpen } from '../commerce/served'
import { TakePayment } from '../commerce/TakePayment'
import { useDeptAccess } from '../parts/access'
import { DeptEmbedded } from '../parts/DeptEmbedded'
import { DeptNotice } from '../parts/DeptNotice'
import { errorText } from '../parts/errors'
import { matchesSearch } from '../parts/format'
import { useFacilityRead } from '../parts/useFacilityRead'
import { isUrgent, urgencyRank } from '../parts/WorkQueue'
import { useLearnDocumentTypesServed } from '../parts/WorkItemDocuments'
import {
  CAP_CANNOT_COMPLETE, RoutedWorkLines, RoutedWorkPaused, SaidAboveList, SaidAboveTheList, StandaloneWorkNote, useLearnCannotCompleteServed,
  readsKept, useLearnLateCorrectionServed, useLearnWrongPatientServed, useNotCompletedEndings, useReceiving, useRowSaid, WorkListCap, WorkListSince, type Said,
} from '../parts/routedWork'
import { usePaymentSettings } from '../pharmacy/pointOfCare'
import { billHoldsWork, billNow, billOf, billOwing, counterTakesPayment, paysFirst, summaryOf, type TakenBill } from '../pharmacy/pocFields'
import { CALLS_PERMISSION } from './calls'
import { CallsCard } from './CallsCard'
import { liveBill, StillOnBill, type BilledTest } from './labBill'
import { LabRequest } from './LabRequest'
import { useFocusBack, useFocusOnOpened } from './listFocus'
import { OlderItem, useOlderItem } from './olderItem'
import { findAll, FindRequest } from './RequestLinks'
import { TakeSample } from './TakeSample'
import { walkInRank, walkInSays } from './walkInRow'
import {
  ageSex, askedTogether, byUrgencyThenWait, factsOfItem, listSaysStage, nextAction, personOf, requestOf, sentSameDay, stageOf, STAGE_LABEL, STAGES, waitedText, walkInOf, withdrawnItem,
  type LabStage,
} from './stage'

/** The work list's address; a request opens below it (`/work/:id`), so Back and a refresh keep the place. */
export const WORK_HREF = '/provider/laboratory/work'
const STAGE_PARAM = 'stage'

const isStage = (value: string | null): value is LabStage => value !== null && (STAGES as readonly string[]).includes(value)

/** What each stage says with nothing in it. Lab's list is not one day's work (WorkListSince says how far back it goes), so never "today". */
const EMPTY_TITLE: Readonly<Record<LabStage, string>> = {
  collect: 'No one is waiting for a sample', testing: 'No samples being tested', enter: 'No results to enter',
  check: 'No results to check', done: 'Nothing finished yet',
}

/** The request open in the address, if any. */
function openId(pathname: string): string | null {
  const match = /\/laboratory\/work\/([^/]+)\/?$/.exec(pathname)
  return match ? decodeURIComponent(match[1]!) : null
}

/** Work items asked for together (one walk-in request) and at the same stage: one card. Those withdrawn, and those ended, have their own. */
interface Group { readonly key: string; readonly items: readonly LabWorkItem[]; readonly stage: LabStage; readonly withdrawn: boolean }

function groupsOf(items: readonly LabWorkItem[]): Group[] {
  const groups = new Map<string, { items: LabWorkItem[]; stage: LabStage; withdrawn: boolean }>()
  for (const item of items) {
    const stage = stageOf(item)
    const withdrawn = withdrawnItem(item)
    const key = `${requestOf(item)?.id ?? item.id}:${withdrawn ? 'withdrawn' : item.walkIn?.ended ? 'ended' : stage}`
    const group = groups.get(key)
    if (group) group.items.push(item)
    else groups.set(key, { items: [item], stage, withdrawn })
  }
  return [...groups].map(([key, group]) => ({ key, ...group }))
}

/**
 * The lab's work list (laboratory/work): every request by stage (Waiting for sample → Testing → Enter results → Check &
 * release → Done), urgent first, then the longest waiting; each card the one next thing to do. A request opens below
 * the list (laboratory/work/:id) while the list stays mounted, so orders waiting here and a lookup in progress keep
 * their place. Orders from other facilities keep everything today's Laboratory page does with them: Incoming, the
 * wrong-patient and can't-complete endings and the late correction (staff/routes, unchanged).
 */
export function Laboratory() {
  const { facilityId, permissions, facility } = useDeptAccess()
  const canRead = permissions.includes('lab.work-item.read')
  const read = useFacilityRead(facilityId, canRead, useCallback((id: string) => staffApi.labWorkItems(id), []))
  const list = { ...read, items: read.value ? read.value.items : null }
  const location = useLocation()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const workId = openId(location.pathname)
  // A request the list may not hold: one found by its sample number, or one whose result was just withdrawn, which can end
  // an old request's place on it. It stays open here until it is left.
  const [kept, setKept] = useState<{ readonly facilityId: string; readonly item: LabWorkItem } | null>(null)
  const listed = workId ? list.items?.find(item => item.id === workId) ?? (kept?.facilityId === facilityId && kept?.item.id === workId ? kept!.item : null) : null
  const older = useOlderItem(facilityId, workId, list.items ? Boolean(listed) : undefined, read.value)
  const chosen = listed ?? older.item
  // Somebody who walked in, whose sample is still to be taken: a page of its own, for every test of the request at once. Once
  // the last one is taken it stays, with its labels, until they go on or leave.
  const [sampled, setSampled] = useState<string | null>(null)
  const atCounter = chosen && labCounterOpen(facilityId) ? walkInOf(chosen) : null
  const takesSample = chosen !== null && chosen !== undefined && atCounter !== null && !atCounter.ended && (stageOf(chosen) === 'collect' || sampled === chosen.id)
  const focus = useFocusById()
  const { mounted, probe, watch, holds, receives, onFound, onAnswer } = useReceiving(facility, 'lab', read)
  useLearnWrongPatientServed(list.items)
  useLearnLateCorrectionServed(read.value)
  useLearnCannotCompleteServed(read.value)
  // A work list answering `documentTypes: true` lets an open request show its result documents (documentTypes.ts).
  useLearnDocumentTypesServed(read.value)
  const lateCorrection = useLateCorrectionServed() === true && holdsReceivePermission(facility, 'lab')
  const cannotServed = useCannotCompleteServed()
  const [ended, setEnded] = useState<Said | null>(null)
  const notCompleted = useNotCompletedEndings(facilityId)
  // The orders this page has ended as can't complete: a request kept open is read only at once, before the list says so.
  const [endedByThisPage, setEndedByThisPage] = useState<ReadonlySet<string>>(() => new Set())
  const said = useRowSaid('lab', read.value, list.refresh, (mode, route) => mode === 'wrong_patient'
    ? wrongPatientOffered(route, permissions, 'lab') : cannotCompleteOffered(route, permissions, 'lab', cannotServed))
  const [search, setSearch] = useState('')
  // Payment setup is BILL-1's (commerce/served.ts): read only where billing shows, as Pharmacy does, so a facility where
  // billing has not answered sends no request and no test waits for payment. Read as soon as billing answers here, and
  // only by a role that may read it (billing.bill.read): a nurse or doctor reads the work list without it, and asking
  // would only be refused.
  const billingHere = usePointOfCareOpen(facilityId)
  const paymentSettings = usePaymentSettings(canRead && billingHere && permissions.includes('billing.bill.read') ? facilityId : undefined)
  const settings: PaymentSettings | null = paymentSettings.status === 'ready' ? paymentSettings.data : null
  // Take payment at the counter (2A, 3A), never in the way of the work: on a test whose bill is owing, drawn only where
  // the work item carries its bill (the Lab sends none yet, so nothing shows until it does), to a role that records
  // payments, where the payment setup the facility answered has the counter take payment. The bills paid here are kept
  // by bill, so the card and the request (and other tests on the same bill) say what the bill now is at once.
  const takes = counterTakesPayment(settings, permissions)
  const [taken, setTaken] = useState<ReadonlyMap<string, TakenBill>>(() => new Map())
  const [paying, setPaying] = useState<{ readonly bill: NonNullable<WorkItemBill>; readonly listed: NonNullable<WorkItemBill>; readonly returnTo: string } | null>(null)
  // The bill as the payment drawer saved it, until the drawer closes on its receipt.
  const paidInDrawer = useRef<Bill | null>(null)
  const takePayment = useCallback((listed: NonNullable<WorkItemBill>, returnTo: string) => {
    const bill = billNow(listed, taken)
    if (bill) setPaying({ bill, listed, returnTo })
  }, [taken])
  function closePayment() {
    const was = paying
    const next = paidInDrawer.current
    paidInDrawer.current = null
    setPaying(null)
    if (!was) return
    // Opened as a bill was made, the drawer has no button to give the keyboard back to.
    if (!next) { focus(was.returnTo, true); return }
    setTaken(current => new Map(current).set(was.listed.billId, { before: current.get(was.listed.billId)?.before ?? was.listed, after: summaryOf(next) }))
    void list.refresh()
    focus(was.returnTo, true)
  }

  // The bills this page has just put tests on, by work item, until the work list carries them.
  const [billed, setBilled] = useState<ReadonlyMap<string, NonNullable<WorkItemBill>>>(() => new Map())
  const listItems = list.items
  useLayoutEffect(() => {
    const carried = new Set(listItems?.filter(item => liveBill(billOf(item))).map(item => item.id))
    setBilled(current => [...current.keys()].some(id => carried.has(id)) ? new Map([...current].filter(([id]) => !carried.has(id))) : current)
  }, [listItems])
  function billMade(item: LabWorkItem, bill: Bill, returnTo: string) {
    const summary = summaryOf(bill)
    setBilled(current => new Map(current).set(item.id, summary))
    void list.refresh()
    if (takes && billOwing(summary)) setPaying({ bill: summary, listed: summary, returnTo })
    else focus(returnTo, true)
  }
  // The tests ended here that were on a bill as they ended, by their order: the page says so beside the ending, once the
  // bill, read after it, still has the test (labBill.tsx). Its number is on the bill alone, so only for a role that reads bills.
  const [endedBilled, setEndedBilled] = useState<ReadonlyMap<string, BilledTest>>(() => new Map())
  function keepBill(routeId: string, workItem?: LabWorkItem) {
    // One opened by its sample number may be too old for the list.
    const item = workItem ?? list.items?.find(entry => entry.orderRoute?.id === routeId) ?? (chosen?.orderRoute?.id === routeId ? chosen : undefined)
    const bill = item && (liveBill(billOf(item)) ?? billed.get(item.id))
    if (!item || !bill || !permissions.includes('billing.bill.read')) return
    setEndedBilled(current => new Map(current).set(routeId, { billId: bill.billId, workItemId: item.id }))
  }
  const stillOnBill = (routeId: string, className?: string) => {
    const test = facilityId ? endedBilled.get(routeId) : undefined
    return test ? <StillOnBill facilityId={facilityId!} test={test} className={className} /> : null
  }

  const items = list.items ? notCompleted.shown(list.items) : []
  const searched = items.filter(item => {
    const person = personOf(item)
    return matchesSearch(search, [item.testName, item.accessionNumber, person.name, requestOf(item)?.number,
      item.priority, item.orderRoute?.orderingFacilityName, item.orderRoute?.reference])
  })
  const sampleNumber = /^LAB-/i.test(search.trim()) ? search.trim().toUpperCase() : ''
  const groups = groupsOf(searched)
  const count = (stage: LabStage) => groups.filter(group => group.stage === stage).length
  // Today's work list sends nothing past the sample, so it can't tell what is finished (as on Results).
  const listsStage = items.some(listSaysStage)
  const asked = params.get(STAGE_PARAM)
  // With no stage in the address: the first with work waiting, else Waiting for sample.
  const stage: LabStage = isStage(asked) ? asked : STAGES.find(value => value !== 'done' && groupsOf(items).some(group => group.stage === value)) ?? 'collect'
  const atStage = groups.filter(group => group.stage === stage)
  /** What a walk-in's server puts first (a call, a sample to take again) stays first, in its order; then as ever. */
  const rank = (group: Group) => Math.min(...group.items.map(item => walkInRank(walkInOf(item))))
  const first = atStage.filter(group => rank(group) < 3).sort((one, other) => rank(one) - rank(other))
  const shown = [...first, ...byUrgencyThenWait(atStage.filter(group => rank(group) === 3),
    // A request is as urgent as its most urgent test: stat, then as soon as possible, then urgent.
    group => group.items.map(item => item.priority).reduce((most, priority) => urgencyRank(priority) < urgencyRank(most) ? priority : most),
    group => group.items[0]!.acceptedAt)]
  // The card each work item is reached from: focus goes back there from its record.
  const cardOf = new Map(groupsOf(items).flatMap(group => group.items.map(item => [item.id, `lab-${group.items[0]!.id}-record`] as const)))

  // Focus follows the address, in the commit that shows the new view (the router's update can come a render after the
  // press): a request opened (from its card, or another test on it) puts it on the request's title; leaving one (its
  // Back, or the browser's) puts it back on its card, once the list shows again.
  const lastWork = useRef(workId)
  /** Said above the list as its order ended: read before anything else, and its card goes with the next read. */
  const saysEnded = useRef(false)
  useFocusBack(workId, list.items, was => [...(saysEnded.current ? ['lab-wrong-patient-ended-title'] : []), cardOf.get(was) ?? `lab-${was}-record`, 'lab-work-title'])
  useLayoutEffect(() => {
    const was = lastWork.current
    lastWork.current = workId
    if (was === workId) return
    saysEnded.current = false
    if (was) setSampled(null)
    if (workId) focus('lab-record-title')
  }, [workId, focus])
  // A request named in the address that the list no longer holds (it ended, or the address is old): back to the list.
  const waits = older.looking || older.error !== null
  const listBox = useRef<HTMLDivElement>(null)
  useFocusOnOpened(chosen?.id ?? (waits ? 'waits' : undefined), listBox)
  const stale = Boolean(workId && list.items !== null && !chosen && !waits)
  useLayoutEffect(() => {
    if (stale) navigate({ pathname: WORK_HREF, search: location.search }, { replace: true })
  }, [stale, navigate, location.search])

  if (!facilityId || !canRead) return <div className="flex flex-col gap-5">
    <PageHeader title="Work list" />
    <EmptyState icon={FlaskConical} title="You can’t open the lab here" description={refusedWorkText(facility, permissions, LAB_WORK)} />
  </div>
  const workFacility = facilityId
  const listHref = `${WORK_HREF}${stage ? `?${STAGE_PARAM}=${stage}` : ''}`

  function open(item: LabWorkItem) {
    navigate(`${WORK_HREF}/${encodeURIComponent(item.id)}`, { state: { fromQueue: true } })
    focus('lab-record-title')
  }
  function closeRecord() { navigate(listHref, { replace: true }) }
  function endedHere(item: LabWorkItem, ending: WrongPatientEnding) {
    setEnded({ facilityId: workFacility, ending })
    keepBill(ending.result.route.id, item)
    said.clear()
    if (workId === item.id) { saysEnded.current = true; closeRecord() }
    void list.refresh()
  }
  function endedLate(ending: WrongPatientEnding) {
    setEnded({ facilityId: workFacility, ending })
    keepBill(ending.result.route.id)
    if (chosen?.orderRoute?.id === ending.result.route.id) { saysEnded.current = true; closeRecord() }
    void list.refresh()
  }
  function notCompletedHere(ending: Omit<CannotCompleteEnding, 'key'>) {
    notCompleted.add(ending)
    keepBill(ending.result.route.id)
    setEndedByThisPage(current => new Set(current).add(ending.result.route.id))
    said.clear()
    // As today (Operations.tsx notCompletedHere): where its reads ended at once, nothing of it is shown again; where
    // they are kept, the request stays open, read only, with the ending said above it.
    if (!readsKept(ending.result) && chosen?.orderRoute?.id === ending.result.route.id) closeRecord()
    void list.refresh()
  }
  const pick = (value: LabStage) => setParams(previous => { const next = new URLSearchParams(previous); next.set(STAGE_PARAM, value); return next }, { replace: true })
  const endingsShown = notCompleted.endings.filter(ending => !chosen || ending.result.route.id === chosen.orderRoute?.id)
  // Closing an ending takes its button away: focus goes to the next ending shown, else the heading of what is shown.
  function closeEnding(key: string) {
    notCompleted.close(key)
    focus([...endingsShown.filter(ending => ending.key !== key).map(ending => `lab-not-completed-${ending.key}-title`),
      chosen ? 'lab-record-title' : 'lab-work-title'], true)
  }

  return <div className="hid-ehr-dept-laboratory">
    {/* Mounted once, outside the hidden list, so an ending is said on the request it kept open as on the list (each
        ending takes focus as it mounts: a second copy would move it to the oldest). On a request, only that request's
        own ending shows: another order's stays mounted but hidden, and shows again on the list. */}
    {notCompleted.endings.length > 0 ? <div hidden={endingsShown.length === 0}
      className={chosen ? 'hid-ehr-dept-laboratory-said-on-request' : undefined}>
      <DeptEmbedded><div className="staff-stack">{notCompleted.endings.map(ending => <div key={ending.key} hidden={!endingsShown.includes(ending)}>
        <CannotCompleteEnded id={`lab-not-completed-${ending.key}`} ending={ending} onClose={() => closeEnding(ending.key)} />
        {stillOnBill(ending.result.route.id, 'mt-3')}
      </div>)}</div></DeptEmbedded>
    </div> : null}
    {chosen && takesSample ? <TakeSample key={atCounter!.requestId} facilityId={workFacility} item={chosen} permissions={permissions} backTo={listHref}
      bill={billNow(billOf(chosen), taken)} onTakePayment={takes ? returnTo => { const listed = billOf(chosen); if (listed) takePayment(listed, returnTo) } : undefined}
      onChanged={() => { setSampled(chosen.id); void list.refresh() }}
      onGoOn={taken => {
        setSampled(null)
        // The test opened may be the one that can't be taken: on to one that was.
        if (taken !== chosen.id) { navigate(`/provider/laboratory/work/${encodeURIComponent(taken)}`); return }
        if (stageOf(chosen) === 'collect') void list.refresh()
        focus('lab-record-title')
      }} />
      : chosen ? <LabRequest key={chosen.id} facilityId={workFacility} item={chosen} siblings={askedTogether(chosen, items)} sameDay={sentSameDay(chosen, items)} permissions={permissions} settings={settings}
      taken={taken} onTakePayment={takes ? takePayment : undefined}
      billed={billed.get(chosen.id) ?? null} onBilled={(bill, returnTo) => billMade(chosen, bill, returnTo)}
      ended={Boolean(chosen.orderRoute && endedByThisPage.has(chosen.orderRoute.id))}
      said={said.rowSaid(chosen.orderRoute?.id)} backTo={listHref} onListChanged={() => void list.refresh()}
      onWithdrawn={() => { setKept({ facilityId: workFacility, item: chosen }); void list.refresh() }}
      onEnded={ending => endedHere(chosen, ending)} onNotCompleted={notCompletedHere} onReread={said.reread} /> : null}
    {/* The list stays mounted under a record, so orders waiting here and a lookup in progress keep their place. */}
    {waits ? <OlderItem older={older} back={{ to: listHref, label: 'Back to the work list' }} /> : null}
    <div ref={listBox} hidden={Boolean(chosen) || waits} className="flex flex-col gap-5">
      <PageHeader title={<span id="lab-work-title" tabIndex={-1} className="outline-none">Work list</span>}
        actions={<>
          {/* Busy while the list is read, but never disabled: a disabled button would lose the focus it has. */}
          <Button icon={RotateCcw} aria-busy={list.loading || undefined} aria-disabled={list.loading || undefined}
            onClick={() => { if (!list.loading) void list.refresh() }}>Refresh</Button>
          <FindRequest facilityId={workFacility} typed={search}>Find a request</FindRequest>
          {/* A walk-in request is the lab counter, which no Health ID release serves yet (not part of billing release 1): offered
              only where its page is (labCounterOpen, commerce/served.ts), never at a facility only because billing answers there. */}
          {permissions.includes('lab.walk-in.create') && labCounterOpen(facilityId) ? <Button variant="primary" icon={Plus} to="/provider/laboratory/new">New request</Button> : null}
        </>} />
      <StandaloneWorkNote facility={facility} kind="laboratory" ordersOn={read.value?.crossFacilityOrders === true} receives={receives} />
      {/* Lab lists a doctor's request at this facility only to someone holding their own access to that patient (hid-system
          0086 lab.work_item_allows, a grant per member): said where the lab is part of the facility, not a lab of its own.
          The Access PIN is offered only to a role that may use it (0033: doctor, clinician and nurse). */}
      {permissions.includes('identity.patient.read') && selfServiceType(facility) !== 'laboratory' ? <DeptNotice>A doctor’s request shows here
        once you have access to that patient. <Link to="/provider/patients">Find the patient</Link>, then {permissions.includes('identity.patient-access-pin.verify')
          ? 'use their Access PIN or ask them in the Health ID app' : 'ask them to approve your access in the Health ID app'}.</DeptNotice> : null}
      {mounted && facility ? <DeptEmbedded className="hid-ehr-dept-laboratory-embedded"><IncomingOrders service="lab" facilityId={workFacility}
        facilityName={facility.name} probe={probe} watch={watch} membershipId={facility.membershipId} onFound={onFound} onAnswer={onAnswer}
        onAccepted={() => void list.refresh()} onEnded={routeId => { keepBill(routeId); void list.refresh() }} besideEnded={routeId => stillOnBill(routeId)} closedRouteId={notCompleted.lastRouteId}
        cannotCompleteBeside="opened" /></DeptEmbedded> : null}
      <SaidAboveTheList service="lab" said={ended} facilityId={workFacility} onClose={() => setEnded(null)} />
      {ended?.facilityId === workFacility ? stillOnBill((ended.correction ?? ended.ending).result.route.id) : null}
      {lateCorrection ? <DeptEmbedded><LateWrongPatient service="lab" facilityId={workFacility} onEnded={endedLate} onNotCompleted={notCompletedHere}
        onCorrected={correction => { notCompleted.corrected(correction); setEnded({ facilityId: workFacility, correction }); keepBill(correction.result.route.id) }} /></DeptEmbedded> : null}
      <RoutedWorkPaused items={list.items} crossFacilityWork={read.value?.crossFacilityWork} receives={holds} />
      <WorkListCap count={list.items?.length ?? 0}>{cannotServed === true && lateCorrection ? <DeptNotice>{CAP_CANNOT_COMPLETE}</DeptNotice> : null}</WorkListCap>
      <SaidAboveList id="lab-said" text={said.listSaid} />
      <WorkListSince since={read.value?.since} />
      {labCounterOpen(facilityId) && permissions.includes(CALLS_PERMISSION) ? <CallsCard facilityId={workFacility} again={list.items} /> : null}

      <div className="flex flex-col gap-3 @4xl:flex-row @4xl:items-center @4xl:justify-between">
        <FilterTabs<LabStage> label="Stage" value={stage} onChange={pick}
          options={STAGES.map(value => ({ value, label: STAGE_LABEL[value], count: list.items ? count(value) : undefined }))} />
        <Input icon={Search} type="search" aria-label="Search the work list" placeholder="Name, test or number" value={search}
          onChange={event => setSearch(event.target.value)} className="@4xl:w-80" />
      </div>
      {sampleNumber && (list.items !== null || !list.loading) && searched.length === 0 ? <FindBySampleNumber key={`${workFacility}:${sampleNumber}`} facilityId={workFacility} number={sampleNumber}
        onFound={item => { setKept({ facilityId: workFacility, item }); open(item) }} /> : null}
      <PageState loading={list.loading} error={list.error || null} hasData={list.items !== null} onRetry={() => void list.refresh()} what="the work list" rows={4}
        empty={shown.length === 0 ? { icon: FlaskConical,
          title: search.trim() ? 'Nothing matches' : stage === 'done' && !listsStage ? 'Finished requests aren’t listed here yet' : EMPTY_TITLE[stage],
          description: search.trim() ? 'Check the spelling, or try another stage.' : stage === 'collect' ? 'New requests show here.'
            : stage === 'done' && !listsStage ? 'For now a finished request still shows under Testing. Open it there to see its result.' : undefined,
          action: findAll(workFacility, search) } : null}>
        <ul aria-label={STAGE_LABEL[stage]} className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
          {shown.map(group => <RequestCard key={group.key} group={group} settings={settings} onOpen={open} taken={taken} counter={labCounterOpen(facilityId)}
            onTakePayment={takes ? takePayment : undefined}
            below={group.items.map(item => {
              const rowSaid = chosen ? null : said.rowSaid(item.orderRoute?.id)
              return item.orderRoute ? <div key={item.id} className="flex flex-col gap-2">
                {rowSaid ? <DeptNotice id={`lab-${item.id}-said`} tone="critical" role="alert" tabIndex={-1}>{rowSaid}</DeptNotice> : null}
                <DeptEmbedded><RoutedWorkLines route={item.orderRoute} /></DeptEmbedded>
              </div> : null
            })} />)}
        </ul>
      </PageState>
    </div>
    {/* Take payment at the counter: once the drawer closes on its receipt, the bill says what it now is, and focus stays
        by it when the button has gone. */}
    <TakePayment open={paying !== null} bill={paying?.bill ?? null} onPaid={next => { paidInDrawer.current = next }} onClose={closePayment} />
  </div>
}

/** A sample number as Lab gives it: "LAB-20261229-0000000001". */
const SAMPLE_NUMBER = /^LAB-\d{8}-\d{10}$/

/**
 * Offered where the search is for a sample number that nothing on the list has: a wrong result can come to light long after
 * its request left the list. It is asked for by its number, and only the request that has it is opened. Mounted afresh for
 * each number typed, so an answer to one typed over is dropped.
 */
function FindBySampleNumber({ facilityId, number, onFound }: {
  readonly facilityId: string; readonly number: string; readonly onFound: (item: LabWorkItem) => void
}) {
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const open = useRef(true)
  useLayoutEffect(() => { open.current = true; return () => { open.current = false } }, [])
  async function find() {
    if (busy) return
    if (!SAMPLE_NUMBER.test(number)) return setProblem('Check the number. It looks like LAB-20261229-0000000001.')
    setBusy(true); setProblem('')
    try {
      const { item, searched } = await staffApi.labWorkItemBySampleNumber(facilityId, number)
      if (!open.current) return
      if (item) onFound(item)
      else setProblem(searched ? 'This sample number was not found here. Check the number.' : 'This number isn’t on the list. Older requests can’t be looked up yet.')
    } catch (caught) {
      if (open.current) setProblem(errorText(caught, 'This number could not be looked up. Try again.'))
    } finally { if (open.current) setBusy(false) }
  }
  return <div className="flex flex-col gap-2 @4xl:items-end">
    <Button icon={Search} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={() => void find()}>Find by sample number</Button>
    {problem ? <p role="alert" className="m-0 text-[13px] font-medium text-danger-ink">{problem}</p> : null}
  </div>
}

/** One request at one stage: who, their age and sex, the tests, urgency, how long they have waited, the bill, and the one next action. */
function RequestCard({ group, settings, onOpen, below, taken, counter, onTakePayment }: {
  readonly group: Group; readonly settings: PaymentSettings | null; readonly onOpen: (item: LabWorkItem) => void; readonly below: ReactNode
  /** Bills paid here at the counter, by bill. */
  readonly taken: ReadonlyMap<string, TakenBill>
  /** People who walk in are served here: a request of theirs has one step for its samples, and its bill holds nothing up. */
  readonly counter: boolean
  /** Given where this session takes payment at the counter: opens Take payment on the bill, focus coming back to `returnTo`. */
  readonly onTakePayment?: (bill: NonNullable<WorkItemBill>, returnTo: string) => void
}) {
  const first = group.items[0]!
  const person = personOf(first)
  const urgent = group.items.some(item => isUrgent(item.priority))
  const listed = billOf(first)
  const bill = billNow(listed, taken)
  const walkIns = counter ? group.items.flatMap(item => walkInOf(item) ?? []) : []
  const owing = group.stage === 'collect' && walkIns.length === 0 && paysFirst(settings, 'lab') && billHoldsWork(bill)
  // An ended order from another facility is read only: its card names no step. Neither it nor finished work is waiting.
  const ended = group.items.every(item => routeClosedForWork(item.orderRoute) || walkInOf(item)?.ended)
  const action = ended ? 'See what was recorded' : group.withdrawn ? 'See what to do'
    : walkIns.length > 0 && group.stage === 'collect' ? walkIns.some(row => row.takeAgain) ? 'Take a new sample' : 'Take the sample' : nextAction(group.stage, factsOfItem(first), owing)
  // Beside an owing bill, unless the card's own step already leads to the payment, and never on an order from another
  // facility that has ended, or for a test that was ended. A rejected sample comes before payment first, so the button stays beside it then.
  const take = onTakePayment && listed && action !== 'Take payment' && billOwing(bill) && !ended
  const billRow = `lab-${first.id}-bill`
  const waited = ended || group.stage === 'done' ? null : waitedText(first.acceptedAt)
  const says = new Map(group.items.flatMap(item => counter ? walkInSays(walkInOf(item)) : []).map(words => [words.text, words]))
  const details = [ageSex(person), person.hidText === 'No Health ID' ? null : person.hidText].filter(Boolean).join(' · ')
  return <Card as="li" className="@container flex min-w-0 flex-col gap-3 p-4">
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
      <div className="min-w-0 flex-[1_1_10rem]">
        <p className="m-0 text-title-3 text-ink break-words">{person.name}</p>
        {details ? <p className="m-0 text-caption text-ink-2">{details}</p> : null}
      </div>
      <div className="flex max-w-full flex-wrap gap-1.5">
        {urgent ? <Badge size="sm" tone="danger">Urgent</Badge> : null}
        {bill !== undefined ? <span id={billRow} tabIndex={-1} className="inline-flex flex-wrap items-center gap-1.5 outline-none">
          <BillBadge bill={bill} />
          {take ? <Button size="sm" icon={Wallet} onClick={() => onTakePayment(listed, billRow)}>
            Take payment<span className="sr-only">: {person.name}</span></Button> : null}
        </span> : null}
      </div>
    </div>
    <p className="m-0 text-[15px] font-medium text-ink break-words">{group.items.map(item => item.testName ?? 'Lab test').join(' · ')}</p>
    {says.size > 0 ? <ul className="m-0 flex list-none flex-col gap-1 p-0">{[...says.values()].map(({ text, tone }) => <li key={text}
      className={cx('text-[14px]', tone === 'danger' ? 'font-semibold text-danger-ink' : tone === 'warn' ? 'font-medium text-warn-ink' : 'text-ink-2')}>{text}</li>)}</ul> : null}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className="inline-flex items-center gap-1.5 text-caption text-ink-3 tabular">
        <Clock className="size-3.5" aria-hidden />{waited ? `Waiting ${waited}` : group.withdrawn ? WITHDRAWN : ended ? 'Ended' : group.stage === 'done' ? 'Finished' : 'Just in'}{requestOf(first) ? ` · ${requestOf(first)!.number}` : ''}
      </span>
      <Button id={`lab-${first.id}-record`} variant="soft" onClick={() => onOpen(first)} className="whitespace-nowrap @max-xs:w-full">
        {action}<span className="sr-only">: {person.name}, {group.items.map(item => item.testName ?? 'Lab test').join(', ')}</span>
      </Button>
    </div>
    {below}
  </Card>
}

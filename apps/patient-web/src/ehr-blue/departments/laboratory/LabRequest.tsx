import { formatPhone } from '@hid/ui/display'
import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Check, Pencil, Printer, Receipt as ReceiptIcon, RotateCcw, Wallet } from 'lucide-react'
import { FormPage, PatientBanner } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, DescriptionList, cx } from '../../../kasuwa/ui'
import type { LabAccession, LabExecution, LabWorkItem } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { cannotCompleteOffered, licenceLine, routeClosedForWork, wrongPatientOffered } from '../../../staff/orderRoutes'
import { isUrgent } from '../parts/WorkQueue'
import { OrderEndingActions, type CannotCompleteEnding, type OrderEndingMode } from '../../../staff/routes/CannotComplete'
import type { WrongPatientEnding } from '../../../staff/routes/WrongPatient'
import { ImportedFromPaper, IMPORTS_PERMISSION } from '../../../staff/routes/ImportedFromPaper'
import { useCannotCompleteServed } from '../../../cannotCompleteServed'
import { commerce, type Bill, type CatalogueItem, type ListPage, type PaymentSettings, type WorkItemBill } from '../commerce/api'
import { BillBadge } from '../commerce/BillBadge'
import { useReferredBilling } from '../commerce/referredBilling'
import { pointOfCareOpen, usePointOfCareOpen } from '../commerce/served'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { DeptEmbedded } from '../parts/DeptEmbedded'
import { DeptNotice } from '../parts/DeptNotice'
import { RoutedWorkLines } from '../parts/routedWork'
import { WorkItemDocuments } from '../parts/WorkItemDocuments'
import { PaidLine, PaymentStep } from '../pharmacy/pointOfCare'
import { billHoldsWork, billNow, billOf, billOwing, outsideOf, paysFirst, type TakenBill } from '../pharmacy/pocFields'
import { BillTest, liveBill } from './labBill'
import { useLabRecord } from './labRecord'
import { Labels, usePrint } from './labPrint'
import { CheckStep, CollectStep, ResultForm, ResultHistory, ResultValue, TestingStep, type LabSubject } from './labSteps'
import { correctionWaiting, LAB_RESULTS_HIDDEN, stampText } from './labText'
import {
  ageSex, clinicalIndicationOf, factsOfItem, factsOfRecord, personOf, requestOf, stageFrom, STAGE_LABEL, STAGES, waitedText, walkInOf, type LabPerson, type LabStage,
} from './stage'

/** The Lab permissions that write on a request: taken away on work from another facility's order that has closed. */
const LAB_WRITE_PERMISSIONS: ReadonlySet<string> = new Set(['lab.accession.create', 'lab.specimen.collect', 'lab.specimen.receive',
  'lab.specimen.reject', 'lab.execution.start', 'lab.execution.complete', 'lab.result.enter', 'lab.result.correct',
  'lab.result.revise-released', 'lab.result.verify', 'lab.result.release'])

/** No bill paid here yet. */
const NONE_TAKEN: ReadonlyMap<string, TakenBill> = new Map()
/** The request's bill, where focus comes back after Take payment. */
const RECORD_BILL = 'lab-record-bill'
const ON_A_BILL = 'This test is on a bill now.'

/** The patient's banner: name, Health ID (or none), age and sex. */
export function personBanner(person: LabPerson, compact = false): ReactNode {
  const hid = person.dateOfBirth ? person.hidText : [person.hidText, person.age].filter(Boolean).join(' · ')
  return <PatientBanner compact={compact} name={person.name} hid={hid} dateOfBirth={person.dateOfBirth} sex={person.sex} />
}

export function subjectOf(item: LabWorkItem): LabSubject {
  const person = personOf(item)
  return { name: person.name, banner: personBanner(person, true), named: Boolean(item.patient || walkInOf(item)) }
}

/** The five stages as a track, the current one marked: where this request is, and how far it has to go. */
function StageTrack({ stage }: { readonly stage: LabStage }) {
  const at = STAGES.indexOf(stage)
  // Five equal steps in a row; on a narrow phone (320px) a step keeps room for its longest word and the rest wrap.
  return <ol aria-label="Progress" className="m-0 flex list-none flex-wrap gap-x-1 gap-y-2 p-0">
    {STAGES.map((step, index) => <li key={step} aria-current={index === at ? 'step' : undefined}
      className="flex min-w-[4.5rem] flex-1 basis-0 flex-col gap-1.5">
      <span aria-hidden="true" className={cx('h-1 rounded-full', index < at || stage === 'done' ? 'bg-success' : index === at ? 'bg-brand-fill' : 'bg-line-strong')} />
      <span className={cx('break-words text-[12px] leading-tight font-medium', index === at ? 'text-ink' : 'text-ink-3')}>
        {index < at || stage === 'done' ? <Check className="mr-0.5 inline size-3" aria-hidden /> : null}{STAGE_LABEL[step]}
        <span className="sr-only">{index < at || stage === 'done' ? ', done' : index === at ? ', now' : ''}</span>
      </span>
    </li>)}
  </ol>
}

/**
 * One lab request, opened from the work list: who it is for, where it is (the stage track), the one thing to do now
 * (collect, receive and test, enter results, check & release, give the result), the payment step first when payment
 * comes before the sample, and what is known of it. Work from an order another facility sent keeps its checks and
 * endings (wrong patient, can't complete), and is read only once the order has closed.
 */
export function LabRequest({ facilityId, item, siblings, permissions: granted, settings, taken = NONE_TAKEN, billed = null, onBilled, onTakePayment, said, ended = false, backTo,
  onListChanged, onEnded, onNotCompleted, onReread }: {
  readonly facilityId: string
  readonly item: LabWorkItem
  /** The other tests asked for on the same request. */
  readonly siblings: readonly LabWorkItem[]
  readonly permissions: readonly string[]
  readonly settings: PaymentSettings | null
  /** Bills paid here at the counter, by bill: the request shows its bill as the payment left it. */
  readonly taken?: ReadonlyMap<string, TakenBill>
  /** The bill this page has just put the test on, until the work list carries it. */
  readonly billed?: NonNullable<WorkItemBill> | null
  /** The test was put on this bill. */
  readonly onBilled?: (bill: Bill, returnTo: string) => void
  /**
   * Given where this session takes payment at the counter (2A): opens Take payment on the work item's bill, focus coming
   * back to `returnTo`. Without it, the bill is shown and nothing is offered.
   */
  readonly onTakePayment?: (bill: NonNullable<WorkItemBill>, returnTo: string) => void
  /** What an ending's refusal said, kept when the list read again no longer offers the form. */
  readonly said: string | null
  /** This page has just ended the order as can't complete, keeping its reads: read only now, before the list says so. */
  readonly ended?: boolean
  readonly backTo: string
  readonly onListChanged: () => void
  readonly onEnded: (ending: WrongPatientEnding) => void
  readonly onNotCompleted: (ending: Omit<CannotCompleteEnding, 'key'>) => void
  readonly onReread: (routeId: string, mode: OrderEndingMode, said?: string) => Promise<void>
}) {
  const route = item.orderRoute
  const closed = ended || routeClosedForWork(route)
  const permissions = useMemo(() => closed ? granted.filter(permission => !LAB_WRITE_PERMISSIONS.has(permission)) : granted, [closed, granted])
  const person = personOf(item)
  const subject = useMemo(() => subjectOf(item), [item])
  const walkIn = walkInOf(item)
  const outside = outsideOf(item)
  const test = item.testName ?? 'Lab test'
  // An accession made here before the list says so.
  const [made, setMade] = useState<LabAccession | null>(null)
  const accessionId = item.accessionId || made?.id || null
  const record = useLabRecord(facilityId, accessionId, permissions.includes('lab.accession.read'), permissions.includes('lab.execution.read'))
  const accession = record.accession ?? (made?.id === accessionId ? made : null)
  const facts = accession ? factsOfRecord(accession, record.executions, item.status) : factsOfItem(item)
  const stage = stageFrom(facts)
  // Payment first (POINT_OF_CARE_SPEC §3): collecting waits for the bill to be paid or set to follow.
  const [cleared, setCleared] = useState<NonNullable<WorkItemBill> | null>(null)
  const onList = billOf(item)
  // A cancelled bill the list still names bills nothing: one made here since takes its place.
  const listed = liveBill(onList) ?? billed ?? onList
  const bill = cleared ?? billNow(listed, taken)
  const collects = permissions.includes('lab.accession.create') || permissions.includes('lab.specimen.collect')
  const waitsForPayment = stage === 'collect' && collects && !closed && paysFirst(settings, 'lab') && billHoldsWork(bill)
  // Take payment beside an owing bill (2A, 3A), never in the way of the work: not while payment first already leads to
  // it, nor on an order from another facility that has ended. Drawn only where the work item carries its bill.
  const takeHere = onTakePayment && listed && !cleared && !waitsForPayment && !closed && billOwing(bill)
  // A test another facility referred here is billed as it is accepted, where the price list has it (0184). One that is on no
  // bill, or on one cancelled since, is put on one here, once a bill read here has said that Health ID bills such tests.
  const billsReferred = useReferredBilling()
  const [billing, setBilling] = useState<'open' | 'lost' | null>(null)
  const couldBill = Boolean(onBilled && route) && !closed && !liveBill(listed)
    && permissions.includes('billing.bill.create') && permissions.includes('billing.catalogue.read')
  const billHere = couldBill && billsReferred === true
  // No lab answer says so, so where nothing has yet, the newest bills are read once for it (api.ts learns it from them).
  const billingHere = usePointOfCareOpen(facilityId)
  useCommerceRead(couldBill && billsReferred === null && billingHere && permissions.includes('billing.bill.read') ? `referred-billing:${facilityId}` : null,
    signal => commerce.bills(facilityId, {}, signal))
  // The price list's sample for this test ("Blood, EDTA tube"), as the first guess at collection. The price list is
  // BILL-1's, so it is read only where billing has answered (commerce/served.ts).
  const guesses = stage === 'collect' && !accessionId && pointOfCareOpen(facilityId)
  const catalogue = useCommerceRead<ListPage<CatalogueItem>>(guesses ? `lab-test:${facilityId}:${test}` : null,
    signal => commerce.catalogueItems(facilityId, { kind: 'lab_test', q: test }, signal))
  const sampleGuess = catalogue.data?.items.find(entry => entry.name.toLowerCase() === test.toLowerCase())?.packSize ?? null
  const [notice, setNotice] = useState('')
  const [waitingFor, setWaitingFor] = useState<number | null>(null)
  const [correcting, setCorrecting] = useState<string | null>(null)
  const focus = useFocusById()
  const { print, area } = usePrint()
  const cannotServed = useCannotCompleteServed()
  // Nobody knew if the bill was made, and the work list read since shows one.
  const found = billing === 'lost' && Boolean(liveBill(listed))
  useLayoutEffect(() => {
    if (!found) return
    setBilling(null); setNotice(ON_A_BILL); focus(RECORD_BILL, true)
  }, [found, focus])
  const cannotComplete = cannotCompleteOffered(route, permissions, 'lab', cannotServed)

  // After a step, focus goes to the stage heading once the record has been read again, so it names the new stage.
  useLayoutEffect(() => {
    if (waitingFor === null || record.reads <= waitingFor || record.loading) return
    setWaitingFor(null)
    focus(['lab-label-print', 'lab-stage-title'], true)
  }, [waitingFor, record.reads, record.loading, focus])

  function done(message: string) {
    setNotice(message)
    setWaitingFor(record.reads)
    record.reload()
    onListChanged()
  }

  const labels = (accession?.specimens ?? []).map(specimen => ({
    key: specimen.id, name: person.name, ageSex: ageSex(person), test: `${test} · ${specimen.specimenType}`,
    requestNumber: accession?.accessionNumber ?? requestOf(item)?.number ?? '', date: stampText(null),
  }))
  const bySpecimen = (id: string) => record.executions.filter(execution => execution.specimenId === id)
  const toEnter = record.executions.filter(execution => execution.status === 'completed' && !execution.result)
  const toCheck = record.executions.filter(execution => execution.result?.status === 'entered_unverified' || execution.result?.status === 'verified_not_released')
  const released = record.executions.filter(execution => execution.result?.status === 'released')
  // Lab carries the One-person lab switch on each result, not on the execution; a first entry reads it from a sibling.
  const facilityOnePerson = record.executions.map(execution => execution.result?.onePersonLab).find(value => typeof value === 'boolean')
  const canCorrect = (execution: LabExecution) => Boolean(execution.result) && permissions.includes('lab.result.correct')
    && (execution.result!.currentReleasedVersion !== execution.result!.currentVersion || permissions.includes('lab.result.revise-released'))
  const step = { facilityId, permissions, subject, routed: Boolean(route), onDone: done, onRefused: record.recheck }
  // How long it has waited, only while it waits: a finished request, or an ended order, is not waiting.
  const waited = stage === 'done' || closed ? null : waitedText(item.acceptedAt)

  return <FormPage wide back={{ to: backTo, label: 'Back to the work list' }}
    title={<span id="lab-record-title" tabIndex={-1} className="outline-none">{test}</span>}
    description={[isUrgent(item.priority) ? 'Urgent' : null, waited ? `waiting ${waited}` : null].filter(Boolean).join(' · ') || undefined}>
    {personBanner(person)}
    {/* With its results hidden the stage can't be told, so no track claims one. */}
    {record.hidden ? null : <StageTrack stage={stage} />}
    {/* Focusable, so focus can be put on what a refused ending said once its form is gone. */}
    {said && route ? <DeptNotice id={`lab-${item.id}-said`} tone="critical" role="alert" tabIndex={-1}>{said}</DeptNotice> : null}
    {route ? <DeptEmbedded className="hid-ehr-dept-laboratory-routed"><RoutedWorkLines route={route} /></DeptEmbedded> : null}
    {/* Not announced while the page says the ending this page has just made, with focus on it. */}
    {closed ? <Alert intent="warning" live={!ended}>This order from another facility has ended, so nothing more can be recorded on it. You can still read what was recorded.</Alert> : null}
    <div role="status" aria-live="polite">{notice ? <p className="m-0 inline-flex items-center gap-2 text-[15px] font-medium text-success-ink">
      <Check className="size-4" aria-hidden />{notice}</p> : null}</div>

    {waitsForPayment && bill && settings ? <PaymentStep facilityId={facilityId} summary={bill} settings={settings} permissions={permissions}
      subject={subject.banner} verb="take the sample" headingId="lab-payment-title"
      onCleared={summary => { setCleared(summary); focus('lab-stage-title', true) }} /> : null}
    {cleared ? <PaidLine summary={cleared} /> : null}

    <Card>
      <CardHeader as="h2" title={<span id="lab-stage-title" tabIndex={-1} className="outline-none">{STAGE_LABEL[stage]}</span>}
        actions={labels.length > 0 ? <Button id="lab-label-print" icon={Printer} onClick={() => print('label', <Labels labels={labels} />)}>
          {labels.length > 1 ? 'Print labels' : 'Print label'}</Button> : undefined} />
      <div className="flex flex-col gap-4 p-5">
        {record.error ? <Alert intent="error" title="Couldn’t load this request" action={<Button size="sm" icon={RotateCcw} onClick={record.reload}>Try again</Button>}>{record.error}</Alert> : null}
        {record.hidden ? <Alert intent="warning" action={<Button size="sm" icon={RotateCcw} onClick={record.reload}>Refresh</Button>}>{LAB_RESULTS_HIDDEN[record.hidden]}</Alert> : null}
        {record.loading && !accession && accessionId ? <p role="status" className="m-0 text-[14px] text-ink-3">Loading…</p> : null}
        {/* On an ended order the alert above says why nothing can be recorded: the step would blame the role instead. */}
        {stage === 'collect' && !closed && !waitsForPayment && !(accessionId && !accession) ? <CollectStep {...step} item={item} accession={accession}
          defaultType={sampleGuess} onRegistered={value => setMade(value)} onListChanged={onListChanged} /> : null}
        {stage === 'collect' && waitsForPayment ? <p className="m-0 text-[15px] text-ink-2">Take payment above, then collect the sample.</p> : null}
        {closed && stage !== 'done' ? <p className="m-0 text-[15px] text-ink-2">Nothing more can be done on this order.</p> : null}
        {/* Results hidden (their read was refused or could not be checked): no step is offered on what can't be seen. A sample
            still waiting beside one taken keeps its step, since each sample is collected on its own. On an ended order no
            step is offered at any stage, as at Waiting for sample: Lab refuses every write on it (ORDER_ROUTE_CLOSED). */}
        {stage === 'testing' && accession && !record.hidden && !closed ? accession.specimens.filter(specimen => specimen.status === 'required' || specimen.status === 'collected'
          || specimen.status === 'received').map(specimen => <TestingStep key={`${specimen.id}-${specimen.version}`} {...step} specimen={specimen}
            accessionId={accession.id} test={test} executions={bySpecimen(specimen.id)} executionsRead={record.executionsRead} />) : null}
        {stage === 'enter' && !record.hidden && !closed ? (permissions.includes('lab.result.enter')
          ? toEnter.map(execution => <ResultForm key={execution.id} {...step} execution={execution} result={null} facilityOnePerson={facilityOnePerson} />)
          : <p className="m-0 text-[15px] text-ink-2">Waiting for someone who can enter results.</p>) : null}
        {/* A result waiting to be checked can be corrected first (a new version, checked in its turn), as on today's page
            (Operations.tsx ExecutionCard): whoever spots a mistake before release fixes it instead of checking it. A
            correction of a released result says, above its check, that the clinician still sees the earlier one. On an ended
            order the result is only shown, as never released: no one can check or release it. */}
        {stage === 'check' && !record.hidden ? toCheck.map(execution => <div key={`${execution.id}-${execution.result?.currentVersion}-${execution.result?.status}`} className="flex flex-col gap-3">
          {correctionWaiting(execution.result) ? <Alert intent="warning" size="sm">{closed
            ? 'This corrects a result that was already released. The clinician still sees the earlier result.'
            : <>This corrects a result that was already released. Until this one is released, the clinician still sees the earlier result.</>}</Alert> : null}
          {closed ? <div className="flex flex-col gap-1">
            <p className="m-0 text-title-3 text-ink break-words">{execution.test.name}</p>
            <ResultValue result={execution.result!} />
            <p className="m-0 text-caption text-ink-3">Never released.</p>
          </div> : <CheckStep {...step} execution={execution} />}
          {canCorrect(execution) && correcting !== execution.id ? <Button variant="ghost" icon={Pencil} className="self-start" onClick={() => setCorrecting(execution.id)}>
            Correct<span className="sr-only">: {execution.test.name}</span></Button> : null}
          {correcting === execution.id ? <ResultForm {...step} execution={execution} result={execution.result} onCancel={() => setCorrecting(null)}
            onDone={message => { setCorrecting(null); done(message) }} /> : null}
        </div>) : null}
        {stage === 'done' && !record.hidden ? <>
          {released.length > 0 ? <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {released.map(execution => <li key={execution.id} className="flex flex-col gap-3 py-3 first:pt-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-[1_1_12rem]"><p className="m-0 text-title-3 text-ink break-words">{execution.test.name}</p><ResultValue result={execution.result!} /></div>
                {canCorrect(execution) && correcting !== execution.id ? <Button variant="ghost" icon={Pencil} onClick={() => setCorrecting(execution.id)}>Correct<span className="sr-only">: {execution.test.name}</span></Button> : null}
              </div>
              {correcting === execution.id ? <ResultForm {...step} execution={execution} result={execution.result} onCancel={() => setCorrecting(null)}
                onDone={message => { setCorrecting(null); done(message) }} /> : null}
            </li>)}
          </ul> : null}
          <div className="flex flex-col gap-2 @md:flex-row @md:justify-end">
            <Button variant="primary" size="lg" iconRight={ArrowRight} to={`/provider/laboratory/results/${encodeURIComponent(item.id)}`}>Give result</Button>
          </div>
        </> : null}
      </div>
    </Card>

    {/* Every version of each result is kept: read when asked, as on today's Laboratory page. Like there, it is offered
        only with lab.result.released.read: the server refuses the read without it, so a role without it would get only a
        failing request. Nothing is shown in its place, as there. */}
    {permissions.includes('lab.result.released.read') ? record.executions.filter(execution => execution.result).map(execution =>
      <ResultHistory key={execution.id} facilityId={facilityId} execution={execution} onRefused={record.recheck} />) : null}

    <Card>
      <CardHeader as="h2" title="Request" actions={bill !== undefined || billHere ? <span id={RECORD_BILL} tabIndex={-1} className="inline-flex flex-wrap items-center gap-2 outline-none">
        {bill !== undefined ? <BillBadge bill={bill} /> : null}
        {takeHere ? <Button size="sm" icon={Wallet} onClick={() => onTakePayment(listed, RECORD_BILL)}>Take payment</Button> : null}
        {billHere ? <Button size="sm" icon={ReceiptIcon} onClick={() => setBilling('open')}>Put on a bill</Button> : null}
      </span> : undefined} />
      <DescriptionList items={[
        ['Test', test],
        // Why the test was asked for, as written on the request (once Lab sends it).
        clinicalIndicationOf(item) ? ['Clinical information', <span className="whitespace-pre-line break-words">{clinicalIndicationOf(item)}</span>] : null,
        // Stat, as soon as possible and urgent requests are all marked Urgent, as the work list sorts them first.
        ['Priority', isUrgent(item.priority) ? <Badge size="sm" tone="warn">Urgent</Badge> : 'Routine'],
        requestOf(item) ? ['Request', requestOf(item)!.number] : null,
        accession ? ['Sample number', accession.accessionNumber] : item.accessionNumber ? ['Sample number', item.accessionNumber] : null,
        person.phone ? ['Phone', formatPhone(person.phone)] : null,
        walkIn?.clinicalNote ? ['Clinical note', walkIn.clinicalNote] : null,
        outside ? ['Referred by', [outside.prescriberName, outside.facilityName].filter(Boolean).join(', ')] : null,
        route?.ordererName ? ['Ordered by', route.ordererName + (route.ordererLicence ? ` · ${licenceLine(route.ordererLicence.body, route.ordererLicence.number)}` : '')] : null,
        stage === 'done' || closed ? null : ['Waiting', waited ?? 'Not known'],
      ]} />
    </Card>

    {billing && onBilled ? <BillTest facilityId={facilityId} workItemId={item.id} test={test} onClose={() => { setBilling(null); focus(RECORD_BILL, true) }} onLost={() => setBilling('lost')}
      onAlready={() => { setBilling(null); setNotice(ON_A_BILL); focus(RECORD_BILL, true); onListChanged() }}
      onListChanged={onListChanged} onMade={made => {
        setBilling(null)
        setNotice(`${made.merged ? 'The test is on the bill the patient already has' : 'Bill made'}: ${made.number}.`)
        onBilled(made, RECORD_BILL)
      }} /> : null}

    {/* Its result documents, beside what is known of the request, once the backend serves them (dormant until then):
        never written once its order from another facility has closed. */}
    <WorkItemDocuments kind="lab" facilityId={facilityId} workItemId={item.id} patientId={item.patientId} permissions={permissions}
      writable={!closed} />

    {/* The patient's lab results imported from paper, read only for a role that may read them. */}
    {permissions.includes(IMPORTS_PERMISSION.lab)
      ? <ImportedFromPaper key={`${facilityId}:${item.patientId}`} kind="lab" facilityId={facilityId} patientId={item.patientId} /> : null}

    {siblings.length > 0 ? <Card>
      <CardHeader as="h2" title="Also on this request" />
      <ul className="m-0 list-none divide-y divide-line p-0">
        {siblings.map(other => <li key={other.id}>
          <Link to={`/provider/laboratory/work/${encodeURIComponent(other.id)}`} className="flex min-h-11 items-center justify-between gap-3 px-5 py-3 text-ink no-underline hover:bg-subtle">
            <span className="text-[15px] font-medium">{other.testName ?? 'Lab test'}</span>
            <span className="text-[13px] text-ink-3">{STAGE_LABEL[stageFrom(factsOfItem(other))]}</span>
          </Link>
        </li>)}
      </ul>
    </Card> : null}

    {!ended && route && wrongPatientOffered(route, permissions, 'lab') ? <DeptEmbedded className="hid-ehr-dept-laboratory-endings">
      <OrderEndingActions base={`lab-${item.id}`} service="lab" facilityId={facilityId}
        route={{ id: route.id, version: route.version, reference: route.reference }} title={test}
        patient={item.patient?.fullName ?? null} ordering={route.orderingFacilityName ?? 'The ordering facility'}
        cannotComplete={cannotComplete ? { priority: item.priority ?? null, accession: Boolean(item.accessionId), acceptedAt: item.acceptedAt ?? null,
          specimenStatuses: Array.isArray(item.specimenStatuses) ? item.specimenStatuses : [] } : null}
        onReread={(mode, text) => onReread(route.id, mode, text)}
        onWrongPatientEnded={result => onEnded({ service: 'lab', title: test, reference: route.reference,
          patient: item.patient?.fullName ?? null, ordering: route.orderingFacilityName ?? 'The ordering facility', result, dateOfBirthOnly: false })}
        onNotCompleted={(result, reason) => onNotCompleted({ service: 'lab', title: test, reference: route.reference,
          patient: item.patient?.fullName ?? null, ordering: route.orderingFacilityName ?? 'The ordering facility', reason, priority: item.priority ?? null, result })} />
    </DeptEmbedded> : null}
    {area}
  </FormPage>
}

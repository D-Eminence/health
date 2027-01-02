import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatDate } from '@hid/ui/display'
import { isHidApiError } from '@hid/http'
import { Link } from 'react-router-dom'
import { ArrowRight, Ban, Check, Pencil, Phone, Printer, Receipt as ReceiptIcon, RotateCcw, Wallet } from 'lucide-react'
import { FormPage, PatientBanner } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, DescriptionList, cx } from '../../../kasuwa/ui'
import { staffApi, type LabAccession, type LabExecution, type LabResult, type LabWorkItem } from '../../../staff/api'
import { ageOf, ageText, type WalkInRequest } from '../../../staff/labWalkIns'
import { useFocusById } from '../../../staff/focus'
import { isWithdrawn, savedOverWithdrawn, WITHDRAW_PERMISSION, type WithdrawReason } from '../../../staff/labWithdrawal'
import { cannotCompleteOffered, licenceLine, routeClosedForWork, wrongPatientOffered } from '../../../staff/orderRoutes'
import { isUrgent } from '../parts/WorkQueue'
import { OrderEndingActions, type CannotCompleteEnding, type OrderEndingMode } from '../../../staff/routes/CannotComplete'
import type { WrongPatientEnding } from '../../../staff/routes/WrongPatient'
import { ImportedFromPaper, IMPORTS_PERMISSION } from '../../../staff/routes/ImportedFromPaper'
import { useCannotCompleteServed } from '../../../cannotCompleteServed'
import { commerce, type Bill, type CatalogueItem, type ListPage, type PaymentSettings, type WorkItemBill } from '../commerce/api'
import { BillBadge } from '../commerce/BillBadge'
import { useReferredBilling } from '../commerce/referredBilling'
import { labCounterOpen, pointOfCareOpen, usePointOfCareOpen } from '../commerce/served'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { DeptEmbedded } from '../parts/DeptEmbedded'
import { DeptNotice } from '../parts/DeptNotice'
import { errorText } from '../parts/errors'
import { RoutedWorkLines } from '../parts/routedWork'
import { WorkItemDocuments } from '../parts/WorkItemDocuments'
import { PaidLine, PaymentStep } from '../pharmacy/pointOfCare'
import { billHoldsWork, billNow, billOf, billOwing, outsideOf, paysFirst, type TakenBill } from '../pharmacy/pocFields'
import { BillTest, liveBill } from './labBill'
import { useLabRecord } from './labRecord'
import { Labels, usePrint } from './labPrint'
import { RequestLink } from './RequestLinks'
import { useWhoseSample, WhoseSampleLink } from './MaySwapped'
import { WrongPersonLink } from './WrongPersonLink'
import { SampleNoGood } from './SampleNoGood'
import { numberToCall, tubeLabels, tubeOf, useWalkInRequest } from './walkInRequest'
import { callText, MAY_BE_SWAPPED, walkInSays } from './walkInRow'
import { callAddress, callNext, callWord } from './calls'
import { CheckStep, CollectStep, ResultForm, ResultHistory, ResultValue, TestingStep, type LabStepOn, type LabSubject } from './labSteps'
import { asShown, CHANGED_FIRST, changedMeanwhile, correctionWaiting, LAB_RESULTS_HIDDEN, labResultsReadDoubt, MOVED_ON, TYPED_BEFORE, stampText } from './labText'
import {
  ageSex, clinicalIndicationOf, factsOfItem, factsOfRecord, personOf, requestOf, stageFrom, STAGE_LABEL, STAGES, stageText, waitedText, walkInOf, withdrawnItem, sexWord, yearsOf,
  type LabPerson, type LabStage,
} from './stage'
import {
  criticalWarning, executionWithdrawn, isMixUp, RESULT_CHANGED, WithdrawnCard, withdrawnTitleId, withdrawProblem, WithdrawWindow, type WithdrawnHere, type WithdrawProblem,
} from './WithdrawResult'

/** The Lab permissions that write on a request: taken away on work from another facility's order that has closed. */
const LAB_WRITE_PERMISSIONS: ReadonlySet<string> = new Set(['lab.accession.create', 'lab.specimen.collect', 'lab.specimen.receive',
  'lab.specimen.reject', 'lab.execution.start', 'lab.execution.complete', 'lab.result.enter', 'lab.result.correct',
  'lab.result.revise-released', 'lab.result.verify', 'lab.result.release', WITHDRAW_PERMISSION])

/** No bill paid here yet. */
const NONE_TAKEN: ReadonlyMap<string, TakenBill> = new Map()
/** The request's bill, where focus comes back after Take payment. */
const RECORD_BILL = 'lab-record-bill'
const ON_A_BILL = 'This test is on a bill now.'

/** The patient's banner: name, Health ID (or none), age and sex. */
export function personBanner(person: LabPerson, compact = false): ReactNode {
  // The banner counts in whole years: a baby would read "(0)", where the age is what tells two people apart.
  const born = person.dateOfBirth && person.age && !person.age.endsWith(' y') ? `born ${formatDate(person.dateOfBirth)} (${person.age})` : null
  const hid = person.dateOfBirth && !born ? person.hidText : [person.hidText, born ?? person.age].filter(Boolean).join(' · ')
  return <PatientBanner compact={compact} name={person.name} hid={hid} dateOfBirth={born ? null : person.dateOfBirth} sex={person.sex} />
}

/** As the request itself has them: read again while a page is open, where the row on the list is not. */
export function requestBanner(details: WalkInRequest['details'], compact = false): ReactNode {
  const age = ageOf(details)
  return personBanner({ name: details.name, age: age ? ageText(age) : null, sex: sexWord(details.sex), dateOfBirth: details.dateOfBirth ?? null, hidText: 'No Health ID' }, compact)
}

export function subjectOf(item: LabWorkItem): LabSubject {
  const person = personOf(item)
  return { name: person.name, banner: personBanner(person, true), named: Boolean(item.patient?.fullName.trim()) }
}

/** The request's bill in a word, with Take payment where it may be taken here. */
export function RequestBill({ bill, onTake, onBill }: { readonly bill: WorkItemBill | undefined; readonly onTake?: (returnTo: string) => void; readonly onBill?: () => void }) {
  return <span id={RECORD_BILL} tabIndex={-1} className="inline-flex flex-wrap items-center gap-2 outline-none">
    {bill !== undefined ? <BillBadge bill={bill} /> : null}
    {onTake ? <Button size="sm" icon={Wallet} onClick={() => onTake(RECORD_BILL)}>Take payment</Button> : null}
    {onBill ? <Button size="sm" icon={ReceiptIcon} onClick={onBill}>Put on a bill</Button> : null}
  </span>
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

/** Refused because the page doesn't have the request as the laboratory's server has it, or doesn't have it at all. */
const asksAnew = (caught: unknown) => isHidApiError(caught) && (caught.code === 'DETAILS_CHANGED' || caught.code === 'CRITICAL_ANSWER_NEEDED')
/** A result as it is shown: a correction of it is open only while it stays the same. */
const resultShown = (execution: LabExecution) => `${execution.id}-${execution.result?.currentVersion}-${execution.result?.status}`

/** A request as it is shown, with its samples, tests and results: another person's step changes it. */
const requestShown = (accession: LabAccession | null, executions: readonly LabExecution[]): string =>
  JSON.stringify([accession?.id, accession?.specimens.map(asShown), executions.map(asShown)])

/**
 * One lab request, opened from the work list: who it is for, where it is (the stage track), the one thing to do now
 * (collect, receive and test, enter results, check & release, give the result), the payment step first when payment
 * comes before the sample, and what is known of it. Work from an order another facility sent keeps its checks and
 * endings (wrong patient, can't complete), and is read only once the order has closed.
 */
export function LabRequest({ facilityId, item, siblings, sameDay, permissions: granted, settings, taken = NONE_TAKEN, billed = null, onBilled, onTakePayment, said, ended = false, backTo,
  onListChanged, onWithdrawn, onEnded, onNotCompleted, onReread }: {
  readonly facilityId: string
  readonly item: LabWorkItem
  /** The other tests asked for on the same request. */
  readonly siblings: readonly LabWorkItem[]
  /** The patient's other tests sent to the lab that day: shown only after a mix-up. */
  readonly sameDay: readonly LabWorkItem[]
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
  /** Its result was withdrawn here: the page stays on this request, also once the list no longer holds it. */
  readonly onWithdrawn: () => void
  readonly onEnded: (ending: WrongPatientEnding) => void
  readonly onNotCompleted: (ending: Omit<CannotCompleteEnding, 'key'>) => void
  readonly onReread: (routeId: string, mode: OrderEndingMode, said?: string) => Promise<void>
}) {
  const route = item.orderRoute
  const walkIn = walkInOf(item)
  const atCounter = walkIn !== null
  const closed = ended || routeClosedForWork(route) || Boolean(walkIn?.ended)
  // A walk-in's sample that can't be used has its own step (Sample no good), which the server takes in place of Reject.
  const permissions = useMemo(() => granted.filter(permission => closed ? !LAB_WRITE_PERMISSIONS.has(permission) : !atCounter || permission !== 'lab.specimen.reject'), [closed, atCounter, granted])
  const person = personOf(item)
  const subject = useMemo(() => subjectOf(item), [item])
  const counterRead = useWalkInRequest(facilityId, walkIn && labCounterOpen(facilityId) ? walkIn.requestId : null)
  const counter = counterRead.data
  const outside = counter?.request.outside ?? outsideOf(item)
  // Only the request says that no doctor asked: until it is read, nobody is told so.
  const asked = { walkIn: atCounter, doctor: walkIn === null || outside !== null ? true : counter ? false : null, adult: (yearsOf(item) ?? 0) >= 18 }
  const toWhoseSample = useWhoseSample()
  const test = item.testName ?? 'Lab test'
  // An accession made here before the list says so.
  const [made, setMade] = useState<LabAccession | null>(null)
  const accessionId = item.accessionId || made?.id || null
  const record = useLabRecord(facilityId, accessionId, permissions.includes('lab.accession.read'), permissions.includes('lab.execution.read'))
  const accession = record.accession ?? (made?.id === accessionId ? made : null)
  // Results withdrawn here, by result: each is so from the answer on, before the record is read again and also where it can't be.
  const [withdrawnHere, setWithdrawnHere] = useState<ReadonlyMap<string, WithdrawnHere>>(() => new Map())
  const executions = useMemo(() => {
    const read = record.executions.map(execution => {
      const here = execution.result && !isWithdrawn(execution.result) ? withdrawnHere.get(execution.result.id) : undefined
      return here ? executionWithdrawn({ ...here, execution }) : execution
    })
    return [...read, ...[...withdrawnHere.values()].filter(here => !read.some(execution => execution.id === here.execution.id)).map(executionWithdrawn)]
  }, [record.executions, withdrawnHere])
  // What whoever is on this page said needs a doctor now, by the version they looked at: it counts here until the list says so too,
  // as that may be read late, or not at all.
  const [urgent, setUrgent] = useState<ReadonlyMap<string, { readonly version: number; readonly listed: boolean }>>(() => new Map())
  /** `anew`: said just now. What was known before stands as it was, and a call that the list has done with doesn't come back. */
  const onSaid = ({ id, currentVersion }: LabResult, needsDoctor: boolean, anew = true) => setUrgent(current => {
    const before = current.get(id), next = new Map(current)
    if (!needsDoctor) next.delete(id)
    else if (anew || !before) next.set(id, { version: currentVersion, listed: !anew })
    return next
  })
  const listSays = walkIn?.call?.about === 'critical'
  useLayoutEffect(() => {
    if (listSays && [...urgent.values()].some(said => !said.listed)) setUrgent(new Map([...urgent].map(([id, said]) => [id, { ...said, listed: true }])))
  }, [listSays, urgent])
  const unlisted = executions.find(({ result }) => { const said = result && !isWithdrawn(result) ? urgent.get(result.id) : undefined; return said && !said.listed && said.version === result!.currentVersion })?.result
  // The list may not say yet that the sample may be someone else's, nor the request.
  const swap = walkIn?.swap ?? (counter?.swap ? 'asked' : null)
  const inDoubt = swap !== null
  const row = walkIn && unlisted && !walkIn.ended
    ? { ...walkIn, swap, call: { about: 'critical', state: unlisted.status === 'released' ? 'needed' : unlisted.status === 'verified_not_released' ? 'release_first' : 'check_first' } } : walkIn && { ...walkIn, swap }
  const call = row && callNext(row, permissions)
  const facts = accession ? factsOfRecord(accession, executions, item.status) : factsOfItem(item)
  const stage = stageFrom(facts)
  // Payment first (POINT_OF_CARE_SPEC §3): collecting waits for the bill to be paid or set to follow.
  const [cleared, setCleared] = useState<NonNullable<WorkItemBill> | null>(null)
  const onList = billOf(item)
  // A cancelled bill the list still names bills nothing: one made here since takes its place.
  const listed = liveBill(onList) ?? billed ?? onList
  const bill = cleared ?? billNow(listed, taken)
  const collects = permissions.includes('lab.accession.create') || permissions.includes('lab.specimen.collect')
  const waitsForPayment = stage === 'collect' && collects && !closed && !atCounter && paysFirst(settings, 'lab') && billHoldsWork(bill)
  // Take payment beside an owing bill (2A, 3A), never in the way of the work: not while payment first already leads to
  // it, nor on an order from another facility that has ended. Drawn only where the work item carries its bill.
  const takeHere = onTakePayment && listed && !cleared && !waitsForPayment && !closed && billOwing(bill)
  // A test another facility referred here is billed as it is accepted, where the price list has it (0186). One that is on no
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
  // The request as it was when a step on it was refused because it had moved on, or got no clear answer; what was read
  // since is compared with it.
  const [movedFrom, setMovedFrom] = useState<string | null>(null)
  // Whether it may be this person's own step that changed it, as of the last refusal.
  const [perhapsOwn, setPerhapsOwn] = useState(false)
  // The samples and tests, as they were shown, on which a step of this person's own was recorded or got no answer. Its
  // button is there until they have been read again, and a second press is refused because of the first. '' to register.
  const own = useRef(new Set<string>())
  // What was typed for a result and not saved, by its test, once its form is gone: kept until a step on that test is recorded.
  const [lost, setLost] = useState<ReadonlyMap<string, readonly string[]>>(new Map())
  const asRead = requestShown(accession, executions)
  const movedOn = movedFrom !== null && movedFrom !== asRead && !record.loading && !record.hidden && !record.error && !closed
  // The test whose last step was refused because its result was withdrawn meanwhile.
  const [notKept, setNotKept] = useState('')
  // Never for a withdrawn result: no value stands beside it.
  const typedBefore = record.hidden || record.error ? [] : executions
    .filter(execution => lost.has(execution.id) && execution.id !== notKept && !(execution.result && isWithdrawn(execution.result)))
  const [waitingFor, setWaitingFor] = useState<number | null>(null)
  const [correcting, setCorrecting] = useState<string | null>(null)
  const focus = useFocusById()
  const { print, notPrinted, area } = usePrint()
  const cannotServed = useCannotCompleteServed()
  // Nobody knew if the bill was made, and the work list read since shows one.
  const found = billing === 'lost' && Boolean(liveBill(listed))
  useLayoutEffect(() => {
    if (!found) return
    setBilling(null); setNotice(ON_A_BILL); focus(RECORD_BILL, true)
  }, [found, focus])
  const cannotComplete = cannotCompleteOffered(route, permissions, 'lab', cannotServed)

  const withdrawn = executions.filter(execution => execution.result && isWithdrawn(execution.result))
  const firstWithdrawn = (withdrawn.find(execution => execution.id === notKept) ?? withdrawn[0])?.result?.id
  const mixedUp = !route && withdrawn.some(({ result }) => isMixUp(result!.withdrawal, withdrawnHere.get(result!.id)?.asked))
  const alsoDoubted = mixedUp ? sameDay.filter(other => !siblings.some(sibling => sibling.id === other.id)) : []
  const others = alsoDoubted.length > 0 ? [...siblings, ...alsoDoubted] : siblings
  const recordSaid = <>
    {record.error ? <Alert intent="error" title="Couldn’t load this request" action={<Button size="sm" icon={RotateCcw} onClick={record.reload}>Try again</Button>}>{record.error}</Alert> : null}
    {record.hidden ? <Alert intent="warning" action={<Button size="sm" icon={RotateCcw} onClick={record.reload}>Refresh</Button>}>{LAB_RESULTS_HIDDEN[record.hidden]}</Alert> : null}
  </>
  // A step refused because the result was withdrawn meanwhile: said above the page's cards, as its form goes with what is read again.
  const [refused, setRefused] = useState('')

  // After a step, focus goes to the stage heading once the record has been read again, so it names the new stage.
  useLayoutEffect(() => {
    if (waitingFor === null || record.reads <= waitingFor || record.loading) return
    setWaitingFor(null)
    focus([...(refused && firstWithdrawn ? [withdrawnTitleId(firstWithdrawn)] : []), 'lab-label-print', 'lab-stage-title', 'lab-record-title'], true)
  }, [waitingFor, record.reads, record.loading, focus, refused, firstWithdrawn])
  // An order that has ended takes its step away, also when only the list says so later: focus goes to the stage then.
  const wasClosed = useRef(closed)
  useLayoutEffect(() => {
    if (closed && !wasClosed.current && !ended) focus('lab-stage-title', true)
    wasClosed.current = closed
  }, [closed, ended, focus])

  // Withdrawing a result (WithdrawResult.tsx): the test whose window is open, what the last press that didn't do it said, and
  // the key each request goes with, kept while no answer came, so that pressing again can't do it twice.
  const [withdrawing, setWithdrawing] = useState<LabExecution | null>(null)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<(WithdrawProblem & { readonly executionId: string; readonly version: number; readonly critical: string | null }) | null>(null)
  const keys = useRef(new Map<string, string>())
  const open = useRef(true)
  useLayoutEffect(() => { open.current = true; return () => { open.current = false } }, [])

  /** Whose sample it is may be settled since, which the request says as well as the list. */
  const settledSince = () => { if (counter?.swap) counterRead.reload() }
  const readListAgain = () => { settledSince(); onListChanged() }

  async function withdraw(execution: LabExecution, reason: WithdrawReason, critical?: boolean) {
    if (sending || !subject.named) return
    const result = execution.result!
    const request = `${result.id}:${result.currentVersion}:${reason}${critical === undefined ? '' : `:${String(critical)}`}`
    const key = keys.current.get(request) ?? crypto.randomUUID()
    keys.current.set(request, key)
    // A colleague may have said so at its check, which only the list tells. “No” is about this version alone: what was said of another stands.
    const before = urgent.get(result.id)
    const marked = critical === true || listSays || (before !== undefined && (critical === undefined || before.version !== result.currentVersion))
    setSending(true); setProblem(null); setNotice(''); setRefused(''); setMovedFrom(null)
    try {
      const answer = await (critical === undefined ? staffApi.withdrawLabResult(facilityId, result, reason, key) : staffApi.withdrawLabResult(facilityId, result, reason, key, critical))
      onWithdrawn()
      if (!open.current) return
      settledSince()
      onSaid(result, marked, critical === true)
      own.current.add(asShown(execution))
      setWithdrawnHere(current => new Map(current).set(result.id, { execution, answer, asked: reason, critical }))
      setWithdrawing(null)
      focus(withdrawnTitleId(result.id))
      record.reload()
    } catch (caught) {
      const said = withdrawProblem(caught, asked, result.currentReleasedVersion != null)
      if (!said.unknown) keys.current.delete(request)
      if (!open.current) return
      if (said.unknown) own.current.add(asShown(execution))
      if (said.unknown) onSaid(result, marked, critical === true)
      if (asksAnew(caught)) counterRead.reload()
      setProblem({ ...said, executionId: execution.id, version: result.currentVersion, critical: said.unknown ? criticalWarning(result, asked, marked) : null })
      // It may be withdrawn, or not what this page shows any more.
      if (said.unknown || said.changed) { record.reload(); readListAgain() }
    } finally { if (open.current) setSending(false) }
  }
  // What the last read shows of the test whose window is open. Withdrawn by then, by this press or by a colleague: the window
  // closes on what the page now says.
  const target = withdrawing && (executions.find(execution => execution.id === withdrawing.id) ?? withdrawing)
  const targetGone = target?.result && isWithdrawn(target.result) ? target.result.id : null
  useLayoutEffect(() => {
    if (!targetGone) return
    setWithdrawing(null); setProblem(null)
    focus(withdrawnTitleId(targetGone))
  }, [targetGone, focus])

  // Said no more once the result shows as withdrawn.
  const about = problem && executions.find(execution => execution.id === problem.executionId)
  const kept = problem && !(about?.result && isWithdrawn(about.result)) ? problem : null
  // With another value there by now, nothing was withdrawn, and the same press again would take back what nobody has looked at.
  const stands = kept?.unknown && about?.result && about.result.currentVersion !== kept.version ? { ...kept, text: RESULT_CHANGED, critical: criticalWarning(about.result, asked) } : kept

  /**
   * A step `on` a sample or a test was refused, or its answer never came: the record is read again where that leaves access
   * in doubt, or where the request moved on. One refused because the result was withdrawn meanwhile says that alone: a
   * value typed for it is not shown again.
   */
  function onRefused(caught: unknown, on: LabStepOn) {
    setProblem(null)
    if (isHidApiError(caught) && caught.code === 'LAB_RESULT_WITHDRAWN') {
      setRefused(errorText(caught, ''))
      if (on) setNotKept(on.id)
      setNotice(''); setMovedFrom(null)
      // Only its own form: a correction of another test stays as it was typed.
      setCorrecting(current => on && 'test' in on && current === resultShown(on) ? null : current)
      setWaitingFor(record.reads)
      record.reload()
      readListAgain()
      return
    }
    setRefused('')
    record.recheck(caught)
    const moved = changedMeanwhile(caught)
    if (asksAnew(caught)) counterRead.reload()
    const doubt = labResultsReadDoubt(caught)
    if (!moved && !doubt) { setMovedFrom(null); return }
    // The step's form goes with its words once the request is no longer as it was, so the page says it then.
    const pressed = on ? asShown(on) : ''
    if (doubt === 'unverified') own.current.add(pressed)
    setNotice(''); setMovedFrom(asRead); setWaitingFor(record.reads); setPerhapsOwn(own.current.has(pressed))
    // Its row on the work list moved on too. Registering, with no accession yet, asks for the list itself.
    if ((moved || (doubt === 'unverified' && atCounter)) && accessionId) readListAgain()
  }

  /** A step was recorded `on` a sample or a test. */
  function done(message: string, on: LabStepOn) {
    own.current.add(on ? asShown(on) : '')
    setProblem(null); setRefused('')
    setNotice(message); setMovedFrom(null)
    if (on) setLost(previous => new Map([...previous].filter(([test]) => test !== on.id)))
    setWaitingFor(record.reads)
    record.reload()
    readListAgain()
  }

  // A label names every test in its tube, also when it is printed again from one of them.
  const labels = counter && !walkIn?.ended ? tubeLabels(counter, person, tubeOf(counter.tests, item.id)) : atCounter && !counter && counterRead.status !== 'off' ? [] : (accession?.specimens ?? []).map(specimen => ({
    key: specimen.id, name: person.name, ageSex: ageSex(person), test: `${test} · ${specimen.specimenType}`,
    // When it was taken; before that, now.
    requestNumber: accession?.accessionNumber ?? requestOf(item)?.number ?? '', date: stampText(specimen.collectedAt),
  }))
  const bySpecimen = (id: string) => executions.filter(execution => execution.specimenId === id)
  const toEnter = executions.filter(execution => execution.status === 'completed' && !execution.result)
  const toCheck = executions.filter(execution => execution.result?.status === 'entered_unverified' || execution.result?.status === 'verified_not_released')
  const released = executions.filter(execution => execution.result?.status === 'released')
  // Lab carries the One-person lab switch on each result, not on the execution; a first entry reads it from a sibling.
  const facilityOnePerson = executions.map(execution => execution.result?.onePersonLab).find(value => typeof value === 'boolean')
  // Lab takes nothing more on a result once a version of it was withdrawn, but to withdraw a newer one too. A result on an
  // order from another facility keeps its own way.
  const overWithdrawn = (execution: LabExecution) => !route && Boolean(execution.result) && savedOverWithdrawn(execution.result!)
  const canCorrect = (execution: LabExecution) => Boolean(execution.result) && !overWithdrawn(execution) && permissions.includes('lab.result.correct')
    && (execution.result!.currentReleasedVersion !== execution.result!.currentVersion || permissions.includes('lab.result.revise-released'))
  const isCorrecting = (execution: LabExecution) => canCorrect(execution) && correcting === resultShown(execution)
  const canWithdraw = !route && !closed && permissions.includes(WITHDRAW_PERMISSION)
  // Without the name nobody can tell whose result it is, so a true one could be withdrawn.
  const withdrawButton = (execution: LabExecution) => !canWithdraw ? null : !subject.named
    ? <p className="m-0 text-[14px] text-ink-2">The patient’s name isn’t shown, so this can’t be withdrawn here. Phone the {asked.doctor ? 'clinician' : 'clinical lead'} now.</p>
    : <Button variant="ghost" icon={Ban} onClick={() => setWithdrawing(execution)}>Withdraw result<span className="sr-only">: {execution.test.name}</span></Button>
  /** The sample's number, with the tube where the request has several. */
  const sampleOf = (execution: LabExecution) => {
    const tube = (accession?.specimens.length ?? 0) > 1 ? accession?.specimens.find(specimen => specimen.id === execution.specimenId) : undefined
    return [accession?.accessionNumber ?? item.accessionNumber, tube && `${tube.specimenType}, tube ${tube.specimenIdentifier}`].filter(Boolean).join(' · ')
  }
  /** What the last press that didn't withdraw it said, beside the button, once its window is closed. */
  const withdrawSaid = (execution: LabExecution) => canWithdraw && stands?.executionId === execution.id && !withdrawing
    ? <Alert intent="error" size="sm" live={false} title={stands.critical}>{stands.text}</Alert> : null
  // Released results while another sample of the request is still in work: shown so that a wrong one can be withdrawn at once.
  const besideWork = canWithdraw && !record.hidden && stage !== 'done' ? released : []
  // Every result withdrawn and nothing left to do: there is no stage, no step and nothing to print or give.
  // A role that can't read the tests is told so by the list: it would be offered to start the test again, which Lab refuses.
  const listedWithdrawn = withdrawnItem(item) && !permissions.includes('lab.execution.read')
  const nothingLeft = listedWithdrawn || (stage === 'done' && withdrawn.length > 0 && released.length === 0)
  // Whoever checks a walk-in's result looks at the person as the request has them, which the row on the list may not yet.
  const checkedFor = !atCounter || !labCounterOpen(facilityId) || counterRead.status === 'off' ? undefined
    : counter && { name: counter.details.name, banner: requestBanner(counter.details, true), detailsVersion: counter.detailsVersion,
      urgent: callText({ about: 'critical', state: 'release_first' }, inDoubt) + (inDoubt ? ' Settle first whose sample it is.' : '') }
  const step = { facilityId, permissions, subject, routed: Boolean(route), onDone: done, onRefused }
  /** The form of one test's result. */
  const formOf = ({ id }: LabExecution) => ({ ...step,
    onLeft: (typed: string) => setLost(previous => new Map(previous).set(id, [...(previous.get(id) ?? []).filter(words => words !== typed), typed])) })
  // How long it has waited, only while it waits: a finished request, or an ended order, is not waiting.
  const waited = stage === 'done' || closed ? null : waitedText(item.acceptedAt)

  return <FormPage wide back={{ to: backTo, label: 'Back to the work list' }}
    title={<span id="lab-record-title" tabIndex={-1} className="outline-none">{test}</span>}
    description={[isUrgent(item.priority) ? 'Urgent' : null, waited ? `waiting ${waited}` : null].filter(Boolean).join(' · ') || undefined}>
    {personBanner(person)}
    {/* With its results hidden the stage can't be told, so no track claims one. */}
    {record.hidden || nothingLeft ? null : <StageTrack stage={stage} />}
    {/* Focusable, so focus can be put on what a refused ending said once its form is gone. */}
    {said && route ? <DeptNotice id={`lab-${item.id}-said`} tone="critical" role="alert" tabIndex={-1}>{said}</DeptNotice> : null}
    {route ? <DeptEmbedded className="hid-ehr-dept-laboratory-routed"><RoutedWorkLines route={route} /></DeptEmbedded> : null}
    {/* Not announced while the page says the ending this page has just made, with focus on it. */}
    {closed ? <Alert intent="warning" live={!ended}>{walkIn?.ended ? 'This test was cancelled or ended' : 'This order from another facility has ended'}, so nothing more can be recorded on it. You can still read what was recorded.</Alert> : null}
    {walkInSays(row).filter(({ tone }) => tone !== 'neutral').map(({ text, tone }, at) => <Alert key={text} intent={tone === 'danger' ? 'error' : 'warning'} live={false}
      action={text === MAY_BE_SWAPPED ? <WhoseSampleLink requestId={walkIn!.requestId} from="Back to the test" />
        : at === 0 && call ? <Button size="sm" icon={Phone} to={callAddress({ workItemId: item.id, about: call.about })}>{callWord(row!)}</Button> : undefined}>{text}</Alert>)}
    <div role="status" aria-live="polite">{notice ? <p className="m-0 inline-flex items-center gap-2 text-[15px] font-medium text-success-ink">
      <Check className="size-4" aria-hidden />{notice}</p> : null}</div>
    {refused ? <Alert intent="error">{refused}</Alert> : null}
    {/* No answer came and the record can't be read since, so the button it stood beside is gone: still said. */}
    {stands && !about && !withdrawing ? <Alert intent="error" live={false} title={stands.critical}>{stands.text}</Alert> : null}
    {movedOn || typedBefore.length > 0 ? <Alert intent="warning">{!movedOn ? TYPED_BEFORE : perhapsOwn ? MOVED_ON : CHANGED_FIRST}
      {/* It stands at the top too, where a screen reader isn't told of it. */}
      {movedOn && row?.call?.about === 'critical' ? <span className="sr-only"> {walkInSays(row)[0]!.text}</span> : null}
      {typedBefore.map(execution => <span key={execution.id} className="mt-1 block break-words whitespace-pre-line">
        {record.executions.length > 1 ? `${execution.test.name}\n` : ''}{lost.get(execution.id)?.join('\n')}</span>)}</Alert> : null}
    {listedWithdrawn ? <Alert intent="info" live={false}>The lab withdrew this result. If this patient still needs the test, {asked.walkIn ? 'make' : 'ask the doctor for'} a new request.</Alert> : null}
    {withdrawn.map(execution => <WithdrawnCard key={execution.id} execution={execution} here={withdrawnHere.get(execution.result!.id)} routed={Boolean(route)} asked={asked}
      needsDoctor={urgent.has(execution.result!.id)} />)}

    {waitsForPayment && bill && settings ? <PaymentStep facilityId={facilityId} summary={bill} settings={settings} permissions={permissions}
      subject={subject.banner} verb="take the sample" headingId="lab-payment-title"
      onCleared={summary => { setCleared(summary); focus('lab-stage-title', true) }} /> : null}
    {cleared ? <PaidLine summary={cleared} /> : null}

    {besideWork.length > 0 ? <Card>
      <CardHeader as="h2" title="Already released" />
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-5">
        {besideWork.map(execution => <li key={execution.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-[1_1_12rem]"><p className="m-0 text-title-3 text-ink break-words">{execution.test.name}</p><ResultValue result={execution.result!} /></div>
            {withdrawButton(execution)}
          </div>
          {withdrawSaid(execution)}
        </li>)}
      </ul>
    </Card> : null}
    {nothingLeft ? recordSaid : <Card>
      <CardHeader as="h2" title={<span id="lab-stage-title" tabIndex={-1} className="outline-none">{STAGE_LABEL[stage]}</span>}
        actions={labels.length > 0 ? <Button id="lab-label-print" icon={Printer} onClick={() => print('label', <Labels labels={labels} />)}>
          {labels.length > 1 ? 'Print labels' : 'Print label'}</Button> : undefined} />
      <div className="flex flex-col gap-4 p-5">
        {labels.length > 0 ? notPrinted : null}
        {recordSaid}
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
          ? toEnter.map(execution => <ResultForm key={execution.id} {...formOf(execution)} execution={execution} result={null} facilityOnePerson={facilityOnePerson} />)
          : <p className="m-0 text-[15px] text-ink-2">Waiting for someone who can enter results.</p>) : null}
        {/* A result waiting to be checked can be corrected first (a new version, checked in its turn), as on today's page
            (Operations.tsx ExecutionCard): whoever spots a mistake before release fixes it instead of checking it. A
            correction of a released result says, above its check, that the clinician still sees the earlier one. On an ended
            order the result is only shown, as never released: no one can check or release it. */}
        {stage === 'check' && !record.hidden ? toCheck.map(execution => <div key={resultShown(execution)} className="flex flex-col gap-3">
          {correctionWaiting(execution.result) ? <Alert intent="warning" size="sm">{closed
            ? 'This corrects a result that was already released. The clinician still sees the earlier result.'
            : <>This corrects a result that was already released. Until this one is released, the clinician still sees the earlier result.</>}</Alert> : null}
          {closed ? <div className="flex flex-col gap-1">
            <p className="m-0 text-title-3 text-ink break-words">{execution.test.name}</p>
            <ResultValue result={execution.result!} />
            <p className="m-0 text-caption text-ink-3">Never released.</p>
          </div> : overWithdrawn(execution) ? <>
            <Alert intent="warning" size="sm" live={false}>An earlier version of this result was withdrawn, so this one can’t be checked or released. Withdraw it too.</Alert>
            <div className="flex flex-col gap-1"><p className="m-0 text-title-3 text-ink break-words">{execution.test.name}</p><ResultValue result={execution.result!} /></div>
          </> : <CheckStep {...step} execution={execution} counter={checkedFor} onSaid={onSaid}
            // Once a critical result is released somebody has to call: said with it, as the row's own words above are read out to nobody.
            onDone={(message, on) => done(row?.call?.about === 'critical' && execution.result?.status === 'verified_not_released' ? `${message} ${callText({ ...row.call, state: 'needed' })}` : message, on)} />}
          {!isCorrecting(execution) ? <div className="flex flex-wrap gap-2 empty:hidden">
            {canCorrect(execution) ? <Button variant="ghost" icon={Pencil} onClick={() => setCorrecting(resultShown(execution))}>
              Correct<span className="sr-only">: {execution.test.name}</span></Button> : null}
            {withdrawButton(execution)}
          </div> : null}
          {withdrawSaid(execution)}
          {isCorrecting(execution) ? <ResultForm {...formOf(execution)} execution={execution} result={execution.result} onCancel={() => setCorrecting(null)}
            onDone={(message, on) => { setCorrecting(null); done(message, on) }} /> : null}
        </div>) : null}
        {counter && (stage === 'testing' || stage === 'enter') && !closed && !record.hidden && granted.includes('lab.specimen.reject') && accession && executions.every(execution => !execution.result)
          ? <div className="flex flex-wrap border-t border-line pt-4"><SampleNoGood facilityId={facilityId} requestId={counter.request.id} tests={counter.tests.filter(other => other.workItemId === item.id)}
            known={counter.tests} subject={subject.banner} onSaved={(ids, swap) => {
              if (swap && toWhoseSample(counter.request.id)) { onListChanged(); return }
              if (ids.length > 0) setNotice('Marked as no good. A new sample is needed.')
              focus('lab-record-title', true); counterRead.reload(); record.reload(); onListChanged()
            }} /></div> : null}
        {stage === 'done' && !record.hidden ? <>
          {released.length > 0 ? <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {released.map(execution => <li key={execution.id} className="flex flex-col gap-3 py-3 first:pt-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-[1_1_12rem]"><p className="m-0 text-title-3 text-ink break-words">{execution.test.name}</p><ResultValue result={execution.result!} /></div>
                {!isCorrecting(execution) ? <div className="flex flex-wrap gap-2 empty:hidden">
                  {canCorrect(execution) ? <Button variant="ghost" icon={Pencil} onClick={() => setCorrecting(resultShown(execution))}>Correct<span className="sr-only">: {execution.test.name}</span></Button> : null}
                  {withdrawButton(execution)}
                </div> : null}
              </div>
              {overWithdrawn(execution) ? <Alert intent="warning" size="sm" live={false}>An earlier version of this result was withdrawn, so this one can’t be corrected. If it is wrong too, withdraw it.</Alert> : null}
              {withdrawSaid(execution)}
              {isCorrecting(execution) ? <ResultForm {...formOf(execution)} execution={execution} result={execution.result} onCancel={() => setCorrecting(null)}
                onDone={(message, on) => { setCorrecting(null); done(message, on) }} /> : null}
            </li>)}
          </ul> : null}
          <div className="flex flex-col gap-2 @md:flex-row @md:justify-end">
            <Button variant="primary" size="lg" iconRight={ArrowRight} to={`/provider/laboratory/results/${encodeURIComponent(item.id)}`}>Give result</Button>
          </div>
        </> : null}
      </div>
    </Card>}

    {/* Every version of each result is kept: read when asked, as on today's Laboratory page. Like there, it is offered
        only with lab.result.released.read: the server refuses the read without it, so a role without it would get only a
        failing request. Nothing is shown in its place, as there. */}
    {permissions.includes('lab.result.released.read') ? executions.filter(execution => execution.result && !record.hidden).map(execution =>
      <ResultHistory key={execution.id} facilityId={facilityId} execution={execution} showWithdrawn={granted.includes(WITHDRAW_PERMISSION)} onRefused={record.recheck} />) : null}

    {counterRead.error ? <Alert intent="warning" title="Couldn’t load the number on the request" action={<Button size="sm" icon={RotateCcw} onClick={counterRead.reload}>Try again</Button>}>
      Who to call, and whether a doctor asked for it, isn’t shown until then, and no label can be printed.</Alert> : null}
    <Card>
      <CardHeader as="h2" title="Request" actions={bill !== undefined || billHere ? <RequestBill bill={bill} onTake={takeHere ? returnTo => onTakePayment(listed, returnTo) : undefined}
        onBill={billHere ? () => setBilling('open') : undefined} /> : undefined} />
      <DescriptionList items={[
        ['Test', test],
        // Why the test was asked for, as written on the request (once Lab sends it).
        clinicalIndicationOf(item) ? ['Clinical information', <span className="whitespace-pre-line break-words">{clinicalIndicationOf(item)}</span>] : null,
        // Stat, as soon as possible and urgent requests are all marked Urgent, as the work list sorts them first.
        ['Priority', isUrgent(item.priority) ? <Badge size="sm" tone="warn">Urgent</Badge> : 'Routine'],
        requestOf(item) ? ['Request', walkIn && labCounterOpen(facilityId) ? <RequestLink requestId={walkIn.requestId} number={walkIn.number} /> : requestOf(item)!.number] : null,
        accession ? ['Sample number', accession.accessionNumber] : item.accessionNumber ? ['Sample number', item.accessionNumber] : null,
        counter ? ['Phone', numberToCall(counter) ?? 'None'] : null,
        counter?.details.guardian ? ['Adult', `${counter.details.guardian.name} (${counter.details.guardian.relation})`] : null,
        counter?.request.clinicalNote ? ['Clinical note', counter.request.clinicalNote] : null,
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
    {item.patientId ? <WorkItemDocuments kind="lab" facilityId={facilityId} workItemId={item.id} patientId={item.patientId} permissions={permissions}
      writable={!closed} /> : null}

    {/* The patient's lab results imported from paper, read only for a role that may read them. */}
    {item.patientId && permissions.includes(IMPORTS_PERMISSION.lab)
      ? <ImportedFromPaper key={`${facilityId}:${item.patientId}`} kind="lab" facilityId={facilityId} patientId={item.patientId} /> : null}

    {others.length > 0 ? <Card>
      <CardHeader as="h2" title={others === siblings ? 'Also on this request' : 'Sent to the lab the same day'} />
      {mixedUp ? <p className="m-0 px-5 pb-1 pt-4 text-[15px] font-medium text-ink">These may be wrong too. Check each one.</p> : null}
      <ul className="m-0 list-none divide-y divide-line p-0">
        {others.map(other => <li key={other.id}>
          <Link to={`/provider/laboratory/work/${encodeURIComponent(other.id)}`} className="flex min-h-11 items-center justify-between gap-3 px-5 py-3 text-ink no-underline hover:bg-subtle">
            <span className="text-[15px] font-medium">{other.testName ?? 'Lab test'}</span>
            <span className="text-[13px] text-ink-3">{stageText(other)}</span>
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
    {target?.result && subject.named ? <WithdrawWindow key={target.result.id} execution={target} sample={sampleOf(target)} hidden={record.hidden ?? (record.error ? 'unverified' : null)} subject={subject} asked={asked}
      problem={stands?.executionId === target.id ? stands : null} busy={sending}
      checking={Boolean(stands?.changed) && record.loading} canCorrect={canCorrect(target) && !besideWork.some(execution => execution.id === target.id)}
      onCorrect={() => { setWithdrawing(null); setCorrecting(resultShown(target)); focus(`lab-value-${target.id}`) }}
      onClose={() => setWithdrawing(null)} onWithdraw={(reason, critical) => void withdraw(target, reason, critical)}
      wrongPerson={checkedFor && counter ? <WrongPersonLink requestId={counter.request.id} from="Back to the test" /> : undefined}
      marked={listSays || urgent.has(target.result.id)} askCritical={checkedFor !== undefined && target.result.status === 'entered_unverified'} /> : null}
    {area}
  </FormPage>
}

import { formatTime, formatTimeOrDateTime, lagosDay } from '@hid/ui/display'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, PackageCheck, Printer, ReceiptText, RotateCcw, Search, Wallet } from 'lucide-react'
import { ConfirmSheet, FormActions, PageState } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Field, FilterTabs, Input, PageHeader, Select, Textarea, cx, type Tone } from '../../../kasuwa/ui'
import { useToast } from '../../../kasuwa/toast'
import { useBluePage } from '../../frame/pageContext'
import {
  commerce, dayTills, METHOD_LABEL, billName, healthIdEnding, voidTakesTill,
  type Bill, type ListPage, type Payment, type PaymentSettings, type ReceiptData, type Till,
} from '../commerce/api'
import { useAttemptKey } from '../commerce/attemptKey'
import { billCleared, keptPaymentId, onlyWaiting, paymentsHref, refundedSale, waitingForCheckKobo, WAITING_FOR_CHECK } from '../commerce/billState'
import { NotKnownNote, RefundedNote, WaitingNote } from '../commerce/ConfirmNote'
import { namesField } from '../commerce/limits'
import { naira } from '../commerce/money'
import { BILLING_OFF, NotSwitchedOn } from '../commerce/NotSwitchedOn'
import { Receipt } from '../commerce/Receipt'
import { reasonOf, useStillUnsure } from '../commerce/stillUnsure'
import { TakePayment } from '../commerce/TakePayment'
import { readBill, useNotKnownYet } from '../commerce/unanswered'
import { useBillRead } from '../commerce/useBillRead'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { useFocusById } from '../../../staff/focus'
import { useDeptAccess } from '../parts/access'
import { countText } from '../parts/format'
import { useAskBeforeNext } from './newHealthId'
import { GiveHealthId, SALE_CHANGED, SALE_MOVED } from './saleAfter'
import { useNotPrinted } from '../../../print/notPrinted'
import { printReceipt } from '../../../print/printPaper'

const LIST = '/provider/pharmacy/sales'
type When = 'today' | 'all'

/** The facility's day, as `GET bills?date=` takes it: today in Lagos, whatever the device's zone (BILL-1, Q181 A). */
const localDay = () => lagosDay()
/** "14:05", Lagos time: the list shows today's sales only by default, and "All" sales show their date and time (below). */
const clock = (iso: string) => formatTime(iso)

/**
 * A cancelled payment that was a refund: money given back, sent as "Refund: " and the reason (BILL-4). Any other was
 * cancelled as recorded by mistake (Payments' "Recorded by mistake", or a waiver cancelled): no money went back.
 */
const isRefund = (payment: Payment) => payment.voided && /^Refund:/i.test(payment.voidReason ?? '')
/** Money given back on a sale: its refunds only. */
const refundedOf = (bill: Bill) => bill.payments.filter(isRefund).reduce((sum, payment) => sum + payment.amountKobo, 0)

/** Some items were cancelled off a sale, so part of it was kept: what is due is for that part, and is owed. */
const partKept = (bill: Bill) => bill.lines.some(line => line.cancelled)

/** A sale's state in a word: Paid, Waiting for check, Unpaid ₦x, Part paid, Bill follows, Refunded. */
function saleState(bill: Bill): { word: string; tone: Tone } {
  if (onlyWaiting(bill)) return { word: bill.dueKobo > 0 ? `${WAITING_FOR_CHECK} · ${naira(bill.dueKobo)} due` : WAITING_FOR_CHECK, tone: 'info' }
  if (bill.status !== 'void' && refundedOf(bill) > 0 && bill.paidKobo === 0 && !partKept(bill)) return { word: 'Refunded', tone: 'neutral' }
  switch (bill.status) {
    case 'paid': return { word: 'Paid', tone: 'success' }
    case 'part_paid': return { word: `Part paid · ${naira(bill.dueKobo)} due`, tone: 'warn' }
    case 'deferred': return { word: 'Bill follows', tone: 'info' }
    case 'void': return { word: 'Cancelled', tone: 'neutral' }
    default: return { word: `Unpaid · ${naira(bill.dueKobo)}`, tone: 'warn' }
  }
}

/**
 * Sales & receipts (POINT_OF_CARE_SPEC §3): the pharmacy's bills, today's first, as cards; search by name, bill or
 * receipt number; a sale opens (pharmacy/sales/:billId) to print its receipt again, take what is still due, give a refund
 * (a payment taken back with the reason) or give the customer a Health ID. The list's tab and search live on while a sale
 * is open.
 */
export function Sales() {
  const { rest } = useBluePage()
  const billId = decodeURIComponent(rest.replace(/\/+$/, ''))
  const [when, setWhen] = useState<When>('today')
  const [query, setQuery] = useState('')
  return billId ? <SaleRecord key={billId} billId={billId} /> : <SalesList when={when} onWhen={setWhen} query={query} onQuery={setQuery} />
}

function SalesList({ when, onWhen, query, onQuery }: {
  readonly when: When; readonly onWhen: (next: When) => void; readonly query: string; readonly onQuery: (next: string) => void
}) {
  const { facilityId, permissions } = useDeptAccess()
  const canRead = permissions.includes('billing.bill.read')
  const [q, setQ] = useState(query.trim())
  useEffect(() => { const timer = setTimeout(() => setQ(query.trim()), 250); return () => clearTimeout(timer) }, [query])
  const date = when === 'today' ? localDay() : undefined
  // 25 sales a page (BILL-1 GET bills), newest first: Show more reads the next, and keeps those read before it.
  const [page, setPage] = useState(1)
  const [earlier, setEarlier] = useState<readonly Bill[]>([])
  const [listed, setListed] = useState(`${date ?? ''}:${q}`)
  if (listed !== `${date ?? ''}:${q}`) { setListed(`${date ?? ''}:${q}`); setPage(1); setEarlier([]) }
  const read = useCommerceRead<ListPage<Bill>>(facilityId && canRead ? `sales:${facilityId}:${date ?? ''}:${q}:${page}` : null,
    signal => commerce.bills(facilityId!, { source: 'pharmacy', date, q, page }, signal))
  const bills = useMemo(() => {
    const seen = new Set<string>()
    return [...earlier, ...(read.data?.items ?? [])].filter(bill => !seen.has(bill.id) && Boolean(seen.add(bill.id)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }, [earlier, read.data])
  const more = Boolean(read.data?.nextPage)
  const taken = bills.reduce((sum, bill) => sum + bill.paidKobo, 0)
  const waiting = bills.reduce((sum, bill) => sum + waitingForCheckKobo(bill), 0)
  // A transfer nobody has confirmed is not taken yet: said apart.
  const notYet = waiting > 0 ? <> · <span className="font-medium text-ink tabular">{naira(waiting)}</span> waiting for check</> : null

  if (!facilityId || !canRead) return <div className="flex flex-col gap-6">
    <PageHeader title="Sales & receipts" />
    <Alert intent="info" title="You can’t see sales here">Your role here does not include bills. Ask a billing officer or administrator.</Alert>
  </div>

  return <div className="flex flex-col gap-5">
    {/* Today's count and takings once every page of today is read; until then, only the sales shown, said as such. */}
    <PageHeader title="Sales & receipts" description={when === 'today' && read.status === 'ready' && !q
      ? more ? <>Newest <span className="tabular">{bills.length}</span> {bills.length === 1 ? 'sale' : 'sales'} today shown · <span className="font-medium text-ink tabular">{naira(taken)}</span> taken in them{notYet}</>
        : <><span className="tabular">{bills.length}</span> {bills.length === 1 ? 'sale' : 'sales'} today · <span className="font-medium text-ink tabular">{naira(taken)}</span> taken{notYet}</> : undefined} />
    <div className="flex flex-col gap-3 @3xl:flex-row @3xl:flex-wrap @3xl:items-center @3xl:justify-between">
      <FilterTabs<When> label="Which sales" value={when} onChange={onWhen} options={[{ value: 'today', label: 'Today' }, { value: 'all', label: 'All' }]} />
      <div className="relative min-w-0 @3xl:w-80">
        <label htmlFor="sales-search" className="sr-only">Search sales</label>
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
        <Input id="sales-search" type="search" value={query} autoComplete="off" placeholder="Name, bill or receipt number" className="h-11"
          style={{ paddingLeft: '2.5rem' }} onChange={event => onQuery(event.target.value)} />
      </div>
    </div>
    {read.status === 'error' && bills.length > 0 ? <Alert intent="error" size="sm" title="Couldn’t refresh sales"
      action={<Button size="sm" onClick={read.reload}>Try again</Button>}>{read.error}</Alert> : null}
    {read.status === 'off' ? <NotSwitchedOn message={BILLING_OFF} /> : null}
    <PageState loading={read.status === 'loading' && bills.length === 0} error={bills.length ? null : read.error} hasData={bills.length > 0} onRetry={read.reload}
      what="sales" rows={4} found={{ asked: `${when}:${q}`, words: read.status === 'ready' ? `${countText(bills.length, 'sale')}${more ? ' shown' : ''}` : null }} empty={read.status !== 'loading' && read.status !== 'off' && bills.length === 0 ? (q
        ? { icon: Search, title: 'No sale matches that', description: 'Try the bill number as on the slip (B-000412), or part of the name.' }
        : { icon: ReceiptText, title: when === 'today' ? 'No sales yet today' : 'No sales yet', description: 'Sales from the counter and prescriptions show here.' }) : null}>
      <ul aria-label="Sales" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
        {bills.map(bill => <SaleCard key={bill.id} bill={bill} today={when === 'today'} />)}
      </ul>
    </PageState>
    {more ? <Button className="self-center" loading={read.status === 'loading'}
      onClick={() => { setEarlier(bills); setPage(read.data!.nextPage!) }}>Show more sales</Button> : null}
  </div>
}

function SaleCard({ bill, today }: { readonly bill: Bill; readonly today: boolean }) {
  const state = saleState(bill)
  const what = bill.lines.filter(line => !line.cancelled).map(line => line.quantity > 1 ? `${line.quantity} × ${line.name}` : line.name).join(', ')
  return <li className="min-w-0">
    <Link to={`${LIST}/${encodeURIComponent(bill.id)}`}
      className="flex w-full items-start gap-3 rounded-2xl bg-surface p-4 text-left text-ink no-underline shadow-[var(--shadow-card)] ring-1 ring-line transition-colors hover:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring-color)]">
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 flex-[1_1_10rem]">
            <span className="block text-[1.0625rem] font-semibold text-ink break-words">{billName(bill)}</span>
            <span className="block text-[0.8125rem] font-normal text-ink-3">
              <span className="tabular">{bill.receiptNumber ?? bill.number}</span> · {today ? clock(bill.createdAt) : formatTimeOrDateTime(bill.createdAt)}
              {healthIdEnding(bill.patient) ? <> · <span className="whitespace-nowrap">{healthIdEnding(bill.patient)}</span></> : null}
            </span>
          </span>
          <span className="shrink-0 text-[1.1875rem] font-semibold text-ink tabular">{naira(bill.totalKobo)}</span>
        </span>
        <span className="line-clamp-2 text-[0.875rem] font-normal text-ink-2">{what || 'No items'}</span>
        <span><Badge size="sm" tone={state.tone}>{state.word}</Badge></span>
      </span>
      <ChevronRight className="mt-1 size-5 shrink-0 text-ink-3" aria-hidden />
    </Link>
  </li>
}

/** One sale: its receipt, Print, Take payment while owed, Refund, and "Give them a Health ID". */
function SaleRecord({ billId }: { readonly billId: string }) {
  const { facilityId, facility, permissions } = useDeptAccess()
  const back = { to: LIST, label: 'Back to sales' }
  const read = useBillRead(facilityId ? `bill:${facilityId}:${billId}` : null, signal => readBill(facilityId!, billId, signal))
  const bill = read.data
  const { tell, notPrinted } = useNotPrinted()
  const receipt = useCommerceRead<ReceiptData>(facilityId && bill?.receiptNumber ? `receipt:${facilityId}:${billId}:${bill.version}` : null,
    signal => commerce.receipt(facilityId!, billId, signal, keptPaymentId(bill!)))
  const settings = useCommerceRead<PaymentSettings>(facilityId ? `settings:${facilityId}` : null, signal => commerce.paymentSettings(facilityId!, signal))
  const [paying, setPaying] = useState(false)
  const notKnown = useNotKnownYet(facilityId, billId)
  /** The payment being refunded. The sheet goes when that payment is refunded, and never turns to another one by itself. */
  const [refunding, setRefunding] = useState<string | null>(null)
  /** The hand over: `lost` is the version of the sale it was sent on while nobody knows if it was recorded. */
  const [handing, setHanding] = useState<{ busy: boolean; error: string; lost: number | null }>({ busy: false, error: '', lost: null })
  const keyFor = useAttemptKey()
  const stillUnsure = useStillUnsure()
  const toast = useToast()
  const focus = useFocusById()
  const { sheet, onUnfinished } = useAskBeforeNext()

  if (!facilityId || !permissions.includes('billing.bill.read')) return <div className="flex flex-col gap-6">
    <PageHeader title="Sale" back={back} />
    <Alert intent="info" title="You can’t see sales here">Your role here does not include bills. Ask a billing officer or administrator.</Alert>
    {sheet}
  </div>
  // What was started on it can still be unfinished: the ways to another page ask, so the question is here too.
  if (!bill) return <div className="flex flex-col gap-6">
    <PageHeader title="Sale" back={back} />
    <PageState loading={read.status === 'loading'} error={read.status === 'error' ? read.error : null} hasData={false} onRetry={read.reload} what="the sale"
      empty={null}>{read.status === 'off' ? <NotSwitchedOn message={BILLING_OFF} /> : null}</PageState>
    {sheet}
  </div>

  // A refunded sale is not asked for again; a payment cancelled as recorded by mistake leaves the sale owed.
  // Part of a refunded sale that was kept (the other items cancelled) is owed.
  const owed = (bill.status === 'unpaid' || bill.status === 'part_paid') && bill.dueKobo > 0 && !refundedSale(bill)
    && (refundedOf(bill) === 0 || partKept(bill))
  const canPay = owed && permissions.includes('billing.payment.record')
  // A counter sale paid but not yet handed over: finish it here. A counter sale is always paid first (BILL-1 §8), and a
  // transfer nobody has confirmed is not paid: the items stay until it is.
  const toHandOver = bill.counter !== false && bill.source === 'pharmacy' && !bill.handedOverAt && billCleared(bill) && permissions.includes('pharmacy.dispensing.create')
  // Not known only while the sale is as it was sent: read again changed and not handed over, that one was not recorded.
  const handLost = handing.lost !== null && handing.lost === bill.version
  const handError = handing.lost === null || handLost ? handing.error : ''
  async function handOver() {
    if (!bill || !facilityId || handing.busy) return
    const key = keyFor(String(bill.version))
    setHanding(handLost ? { ...handing, busy: true } : { busy: true, error: '', lost: null })
    const result = await commerce.handOverSale(facilityId, bill.id, key, bill.version)
    if (result.ok) { read.replace(result.data.bill); setHanding({ busy: false, error: '', lost: null }); toast.success({ title: 'Handed over', message: `Bill ${bill.number}` }); focus('sale-title', true); return }
    if (stillUnsure(key, result)) {
      // It may be recorded: the sale, read again, says. Changed since, but not handed over, it is a new request.
      const now = await readAgain()
      const moved = now !== null && now.version !== bill.version
      setHanding({ busy: false, error: now?.handedOverAt ? '' : moved ? SALE_CHANGED : reasonOf(result), lost: moved ? null : bill.version })
      return
    }
    // Refused because the sale is not as it was read (nothing was recorded): it is read again.
    const changed = !result.notAvailable && SALE_MOVED.has(result.code ?? '')
    if (changed) read.reload()
    setHanding({ busy: false, error: changed && !result.code?.startsWith('PAYMENT') ? SALE_CHANGED : reasonOf(result), lost: null })
  }
  /** Reads the sale again, done once it is on the page: the newest known. Null when it can't be read. */
  async function readAgain(): Promise<Bill | null> {
    const now = await readBill(facilityId!, billId).catch(() => null)
    if (now?.ok) return read.replace(now.data)
    read.reload()
    return null
  }
  // Only money taken is given back: a waiver took none (it is cancelled on the bill in Payments, never refunded).
  const refundable = bill.payments.filter(payment => !payment.voided && voidTakesTill(payment))
  const canRefund = refundable.length > 0 && permissions.includes('billing.payment.void')
  const state = saleState(bill)
  const canConfirm = permissions.includes('billing.payment.confirm')
  const canCancel = permissions.includes('billing.bill.adjust')
  const openInPayments = <Button size="sm" to={paymentsHref(permissions, bill.id)}>Open in Payments</Button>
  const cancelled = bill.payments.filter(payment => payment.voided)

  return <div data-layout="column" className="mx-auto flex w-full max-w-2xl flex-col gap-5">
    <PageHeader back={back} title={<span id="sale-title" tabIndex={-1} className="outline-none">{billName(bill)}</span>}
      description={<><span className="tabular">Bill {bill.number}</span> · {formatTimeOrDateTime(bill.createdAt)} · <Badge size="sm" tone={state.tone}>{state.word}</Badge></>} />
    <WaitingNote bill={bill} action={canConfirm ? openInPayments : undefined} />
    {refundedSale(bill) ? <RefundedNote canCancel={canCancel} action={canCancel ? openInPayments : undefined} /> : null}
    <Receipt bill={bill} receipt={receipt.data} facilityName={facility?.name} hmos={settings.data?.hmos} footer={settings.data?.receiptFooter} />
    {cancelled.length > 0 ? <ul aria-label={cancelled.every(isRefund) ? 'Refunds' : cancelled.some(isRefund) ? 'Refunds and cancelled payments' : 'Cancelled payments'}
      className="m-0 flex list-none flex-col gap-1 p-0 text-[0.875rem] text-ink-2">
      {cancelled.map(payment => <li key={payment.id}>
        {isRefund(payment) ? 'Refunded' : 'Cancelled'} <span className="font-medium text-ink tabular">{naira(payment.amountKobo)}</span> ({METHOD_LABEL[payment.method] ?? 'Payment'}){payment.voidReason ? `: ${payment.voidReason.replace(/^Refund:\s*/i, '')}` : ''}{payment.voidedBy ? ` · ${payment.voidedBy}` : ''}</li>)}
    </ul> : null}
    {toHandOver ? <Alert intent="warning" title={handLost ? 'We don’t know yet if this was recorded' : 'Not handed over yet'}
      action={<Button size="sm" icon={PackageCheck} aria-busy={handing.busy || undefined} aria-disabled={handing.busy || undefined} onClick={() => void handOver()}>
        {handing.busy ? 'Recording…' : 'Handed over'}</Button>}>{handError ? `${handError}${handLost ? ' Press Handed over again: it won’t be done twice.' : ''}` : 'Give the customer their items, then record it.'}</Alert> : null}
    <GiveHealthId idBase="sale-hid" facilityId={facilityId} bill={bill} closeTo="sale-title" onAttached={read.replace} onUnfinished={onUnfinished} />
    {canPay && notKnown ? <NotKnownNote /> : null}
    <FormActions>
      {notPrinted}
      {canRefund ? <Button variant="danger" icon={RotateCcw} onClick={() => setRefunding(refundable[0]!.id)}>Refund</Button> : null}
      <Button variant={canPay ? 'secondary' : 'primary'} size={canPay ? 'md' : 'lg'} icon={Printer} onClick={event => printReceipt(event.currentTarget, 'receipt', tell())}>Print receipt</Button>
      {canPay ? <Button variant="primary" size="lg" icon={Wallet} onClick={() => setPaying(true)}>Take payment <span className="tabular">{naira(bill.dueKobo)}</span></Button> : null}
    </FormActions>
    <TakePayment open={paying} bill={bill} onPaid={read.replace} onClose={() => { setPaying(false); focus('sale-title', true) }} />
    {refunding && refundable.some(payment => payment.id === refunding) ? <RefundSheet picked={refunding} onPick={setRefunding} facilityId={facilityId} bill={bill} payments={refundable} tills={dayTills(settings.data)} onClose={() => setRefunding(null)} onStale={readAgain}
      onRefunded={next => { read.replace(next); setRefunding(null); focus('sale-title', true) }} /> : null}
    {sheet}
  </div>
}

/** A refund refused because the sale changed: it is read again at once, and the next press is a new request. */
const REFUND_CHANGED = 'Someone else changed this sale meanwhile. It has been read again: check it, then press Refund again.'
/** Refusals that say the sale is not as it was read. */
const STALE: ReadonlySet<string> = new Set(['VERSION_CONFLICT', 'PRECONDITION_FAILED', 'PAYMENT_ALREADY_VOIDED', 'IDEMPOTENCY_KEY_REUSED'])

/**
 * Refund: one payment on the sale taken back, with the reason (POST …/payments/:paymentId/void, billing.payment.void, as
 * POINT_OF_CARE_SPEC §3 has no refund of its own). Give the money back the way it came; with a day per till, from a till,
 * whose day records it.
 */
function RefundSheet({ picked, onPick, facilityId, bill, payments, tills, onClose, onStale, onRefunded }: {
  readonly picked: string; readonly onPick: (paymentId: string) => void
  readonly facilityId: string; readonly bill: Bill; readonly payments: readonly Payment[]; readonly tills: readonly Till[]
  readonly onClose: () => void
  /** The sale is not as it was read, or the answer was lost: read it again. */
  readonly onStale: () => Promise<Bill | null>
  readonly onRefunded: (bill: Bill) => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [tillPicked, setTillPicked] = useState('')
  const [tillError, setTillError] = useState('')
  const [busy, setBusy] = useState(false)
  const keyFor = useAttemptKey()
  const [problem, setProblem] = useState('')
  /** The answer was lost and the sale can't be read: nobody knows if the refund was saved. */
  const [notKnown, setNotKnown] = useState(false)
  const stillUnsure = useStillUnsure()
  const toast = useToast()
  const payment = payments.find(entry => entry.id === picked)!
  const tillShown = voidTakesTill(payment) && tills.length > 0
  const till = tillShown ? tills.find(entry => entry.id === tillPicked) ?? (tills.length === 1 ? tills[0]! : null) : null

  async function refund() {
    if (busy) return
    if (reason.trim().length < 8) { setError('Say why (at least 8 characters): it is kept with the sale.'); document.getElementById('refund-reason')?.focus(); return }
    if (tillShown && !till) { setTillError('Choose the till the money is given back from.'); document.getElementById('refund-till')?.focus(); return }
    setBusy(true); setError(''); setProblem('')
    const why = `Refund: ${reason.trim()}`
    const key = keyFor(JSON.stringify([payment.id, why, bill.version, till?.id ?? null]))
    const result = await commerce.voidPayment(facilityId, bill.id, payment.id, why, bill.version, key, till?.id)
    // Read again before the next press, which goes on the version read.
    const unsure = stillUnsure(key, result)
    const now = unsure || (!result.ok && !result.notAvailable && STALE.has(result.code ?? '')) ? await onStale() : null
    setBusy(false)
    const undone = now?.payments.find(entry => entry.id === payment.id && entry.voided)
    if (undone) {
      toast.success({ title: unsure && undone.voidReason === why ? 'The refund was saved' : isRefund(undone) ? 'Already refunded' : 'Already cancelled', message: `${naira(payment.amountKobo)} · Bill ${bill.number}` })
      onRefunded(now!)
      return
    }
    setNotKnown(unsure && !now)
    if (result.ok) { toast.success({ title: 'Refund recorded', message: `${naira(payment.amountKobo)} · Bill ${bill.number}` }); onRefunded(result.data); return }
    if (unsure || result.notAvailable) { setProblem(reasonOf(result)); return }
    if (result.code === 'VERSION_CONFLICT' || result.code === 'PRECONDITION_FAILED') { setProblem(REFUND_CHANGED); return }
    if (namesField(result, 'reason')) { setError('This wasn’t accepted. Say why in other words.'); document.getElementById('refund-reason')?.focus(); return }
    if (namesField(result, 'tillId')) { setTillError('Choose the till again.'); document.getElementById('refund-till')?.focus(); return }
    setProblem(result.error)
  }

  return <ConfirmSheet open onClose={onClose} title="Refund" destructive busy={busy} confirmLabel={`Refund ${naira(payment.amountKobo)}`} onConfirm={() => void refund()}
    subject={<p className="m-0 text-[0.875rem] text-ink-2">{billName(bill)} · Bill {bill.number}</p>}
    effect={payment.status === 'pending_check'
      ? <>This transfer of <strong className="tabular">{naira(payment.amountKobo)}</strong> was never confirmed. Give money back only if it reached the bank account.</>
      : <>Give back <strong className="tabular">{naira(payment.amountKobo)}</strong> paid by {METHOD_LABEL[payment.method] ?? 'payment'}.</>}
    undo="A refund can’t be undone. The sale shows it, with your name and the reason. Another member of staff must record it, not the person who took the payment.">
    {payments.length > 1 ? <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 p-0 text-[0.8125rem] font-medium text-ink-2">Which payment?</legend>
      {payments.map(entry => <label key={entry.id} className={cx('flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ring-1 ring-inset',
        entry.id === payment.id ? 'bg-brand-soft ring-brand-line' : 'ring-line-strong hover:bg-subtle')}>
        <input type="radio" name="refund-payment" checked={entry.id === payment.id} onChange={() => onPick(entry.id)} className="m-0 size-5 shrink-0 accent-[var(--color-brand)]" />
        <span className="text-[0.9375rem] text-ink">{METHOD_LABEL[entry.method] ?? 'Payment'} · <span className="tabular">{naira(entry.amountKobo)}</span></span>
      </label>)}
    </fieldset> : null}
    <Field label="Why?" htmlFor="refund-reason" error={error || undefined} errorId="refund-reason-error">
      <Textarea id="refund-reason" rows={2} value={reason} maxLength={490} aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'refund-reason-error' : undefined} onChange={event => { setReason(event.target.value); setError('') }} />
    </Field>
    {tillShown ? <Field label="Till" htmlFor="refund-till" error={tillError || undefined} errorId="refund-till-error" hint="The till the money is given back from.">
      <Select id="refund-till" value={till?.id ?? ''} aria-invalid={tillError ? true : undefined} aria-describedby={tillError ? 'refund-till-error' : undefined}
        onChange={event => { setTillPicked(event.target.value); setTillError('') }}>
        {tills.length > 1 ? <option value="">Choose the till</option> : null}
        {tills.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </Select>
    </Field> : null}
    {!problem ? null : notKnown ? <Alert intent="warning" size="sm" title="We don’t know yet if the refund was saved">
      {problem} Press Refund again: it won’t be done twice.</Alert> : <Alert intent="error" size="sm" title="Not refunded">{problem}</Alert>}
  </ConfirmSheet>
}

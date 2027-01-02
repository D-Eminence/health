import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { BadgeCheck, Building2, Hourglass, Receipt as ReceiptIcon, Search, ShieldCheck, Undo2, UserRound, Wallet } from 'lucide-react'
import { formatTimeOrDateTime } from '@hid/ui/display'
import { Alert, Badge, Button, Card, CardHeader, FilterTabs, Input, PageHeader, Select } from '../../../kasuwa/ui'
import { LoadingRows, PageState } from '../../../kasuwa/parts'
import { Drawer, Segmented } from '../../../kasuwa/interactive'
import { useFocusById } from '../../../staff/focus'
import { useDeptAccess } from '../parts/access'
import {
  commerce, DEFERRED_LABEL, SOURCE_LABEL, billName, healthIdEnding, searchTextRefused, BILLING_WORDS,
  type Bill, type BillSource, type HmoOwes, type ListPage, type OutstandingPage, type Payment, type PaymentSettings, type ReceiptData,
} from './api'
import { BillActions } from './BillActions'
import { BillBadge } from './BillBadge'
import { billCleared, DONT_ASK_AGAIN, onlyWaiting, refundedSale, waitingForCheckKobo, WAITING_FOR_CHECK } from './billState'
import { NotKnownNote } from './ConfirmNote'
import { naira } from './money'
import { BILLING_OFF, NotSwitchedOn } from './NotSwitchedOn'
import { Receipt } from './Receipt'
import { TakePayment } from './TakePayment'
import { byPayer, rowsOf, stillOwing, type OwingRow } from './outstandingByPayer'
import { otherPayer } from './payer'
import { readBill, useNotKnownYet } from './unanswered'
import { useCommerceRead } from './useCommerceRead'

type View = 'to_pay' | 'checking' | 'follows' | 'paid'
type Area = 'bills' | 'outstanding'
type SourceFilter = 'all' | BillSource

const inView: Readonly<Record<View, (bill: Bill) => boolean>> = {
  to_pay: bill => (bill.status === 'unpaid' || bill.status === 'part_paid') && bill.dueKobo > 0,
  checking: bill => waitingForCheckKobo(bill) > 0,
  follows: bill => bill.status === 'deferred',
  // A bill whose transfer nobody has confirmed is not paid: it is on Waiting for check only.
  paid: billCleared,
}
/**
 * What each tab asks the server for (BILL-1 GET bills `status`), so its pages are the facility's bills of that kind and
 * not only the newest 25 of every kind: To pay reads `open` (unpaid, part paid or deferred; a deferred bill is left to
 * Bill follows), Bill follows `deferred`, Paid `paid`. A transfer waiting for its check can be on a bill of any of these
 * (a fully paid one is `paid`), so Waiting for check reads every bill.
 */
const STATUS_OF: Readonly<Record<View, 'open' | 'deferred' | 'paid' | undefined>> = {
  to_pay: 'open', checking: undefined, follows: 'deferred', paid: 'paid',
}
const EMPTY_TITLE: Readonly<Record<View, string>> = {
  to_pay: 'Nothing to pay right now', checking: 'No transfers waiting', follows: 'No bills to follow', paid: 'No paid bills yet',
}

const daysWord = (days: number) => days === 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`

/**
 * The words over a bill's big number: what is due, or on a paid bill what the patient paid. HMO cover is owed by the HMO
 * and a waiver is no charge (BILL-8), so a bill they settled with nothing paid says "Nothing due", never "Paid ₦0.00".
 */
function amountWord(bill: Bill): string {
  if (refundedSale(bill)) return 'Nothing to pay'
  if (onlyWaiting(bill) && bill.dueKobo === 0) return WAITING_FOR_CHECK
  if (bill.status === 'deferred') return 'To follow'
  if (bill.status !== 'paid') return 'Due'
  return bill.paidKobo > 0 ? 'Paid' : 'Nothing due'
}
/** The bill's big number, under those words. */
function amountShown(bill: Bill): number {
  if (refundedSale(bill)) return 0
  if (onlyWaiting(bill) && bill.dueKobo === 0) return waitingForCheckKobo(bill)
  return bill.status === 'paid' ? bill.paidKobo : bill.dueKobo
}
/** Whether money can be asked for on this bill: something is due, and it is not a sale whose money was given back. */
const canBePaid = (bill: Bill) => bill.dueKobo > 0 && bill.status !== 'void' && !refundedSale(bill)

/**
 * Payments: the cashier's queue (hid-system BILL-1 bills, on docs/POINT_OF_CARE_SPEC.md §3). Bills to pay come first;
 * each card says who (the name and the last four of the Health ID, never the whole one), the bill number, what it is
 * for, the amount due, what an HMO is to pay, and Take payment. Transfers waiting for a check, bills that follow
 * (emergency, unknown patient) and paid bills sit behind their own tabs; a source filter (Visit, Pharmacy, Lab) and a
 * search by bill number, receipt number or name (never a Health ID or NIN) narrow it. A bill opens with what can be done
 * to it (BillActions). For billing officers, Outstanding balances: patients who owe and HMOs that owe.
 *
 * `takePayment`: the Take payment page, the same list opened on To pay with the search ready for the bill number,
 * receipt number or name; Take payment on the bill then opens the same drawer.
 */
export function Payments({ takePayment = false }: { readonly takePayment?: boolean } = {}) {
  const { facilityId, permissions } = useDeptAccess()
  const [area, setArea] = useState<Area>('bills')
  const canReport = permissions.includes('billing.report.read') && !takePayment
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={<span id="payments-title" tabIndex={-1} className="outline-none">{takePayment ? 'Take payment' : 'Payments'}</span>} description={takePayment ? 'Find the bill by its number, receipt number or the patient’s name, then select Take payment.'
        : area === 'bills' ? 'Bills waiting to be paid.' : 'Money still owed, oldest first.'} />
      {canReport ? <Segmented<Area> ariaLabel="Show" value={area} onChange={setArea} className="self-start"
        options={[{ value: 'bills', label: 'Bills' }, { value: 'outstanding', label: 'Outstanding balances' }]} /> : null}
      {facilityId ? area === 'outstanding' && canReport ? <Outstanding facilityId={facilityId} /> : <Bills facilityId={facilityId} focusSearch={takePayment} /> : null}
    </div>
  )
}

function Bills({ facilityId, focusSearch = false }: { readonly facilityId: string; readonly focusSearch?: boolean }) {
  const { facility, permissions } = useDeptAccess()
  const [view, setView] = useState<View>('to_pay')
  // Take payment: the search is where the cashier starts, in the commit that shows the page.
  const search = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { if (focusSearch) search.current?.focus() }, [focusSearch])
  const [source, setSource] = useState<SourceFilter>('all')
  const [query, setQuery] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const timer = setTimeout(() => setQ(query.trim()), 250); return () => clearTimeout(timer) }, [query])
  // A Health ID or NIN is never searched for: said here, and nothing is sent.
  const refused = searchTextRefused(query)
  const searched = q.length >= 2 && !refused ? q : ''
  const [page, setPage] = useState(1)
  const [earlier, setEarlier] = useState<readonly Bill[]>([])
  useEffect(() => { setPage(1); setEarlier([]) }, [source, searched])
  const status = STATUS_OF[view]
  const read = useCommerceRead<ListPage<Bill>>(`bills:${facilityId}:${view}:${source}:${searched}:${page}`,
    signal => commerce.bills(facilityId, { ...(status ? { status } : {}), ...(source === 'all' ? {} : { source }), ...(searched ? { q: searched } : {}), page }, signal))
  const settings = useCommerceRead<PaymentSettings>(`settings:${facilityId}`, signal => commerce.paymentSettings(facilityId, signal))
  const [paying, setPaying] = useState<Bill | null>(null)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [saved, setSaved] = useState<ReadonlyMap<string, Bill>>(new Map())

  // A bill paid in full leaves To pay, and the button pressed with it.
  const focus = useFocusById()
  const canTake = permissions.includes('billing.payment.record')
  // The tab's list as read (with the pages before it), with each bill saved here since put in its place, so a card
  // changes the moment it is paid; a copy read since that is newer wins.
  const all = useMemo(() => {
    const seen = new Set<string>()
    return [...earlier, ...(read.data?.items ?? [])].filter(bill => !seen.has(bill.id) && Boolean(seen.add(bill.id)))
      .map(bill => { const mine = saved.get(bill.id); return mine && mine.version >= bill.version ? mine : bill })
  }, [earlier, read.data, saved])
  const shown = all.filter(inView[view])
  const more = Boolean(read.data?.nextPage)
  // A tab's count is said only once every page of it is read: a count of the pages read so far would be too few.
  // A refunded sale is on the To pay list so it can be cancelled, but is not one to pay.
  const count = (tab: View) => tab === view && read.data && !more ? shown.filter(bill => tab !== 'to_pay' || !refundedSale(bill)).length : undefined
  // A bill read late never takes the place of a newer one.
  const remember = (bill: Bill) => setSaved(previous => (previous.get(bill.id)?.version ?? 0) > bill.version ? previous : new Map(previous).set(bill.id, bill))
  const viewing = viewingId ? all.find(bill => bill.id === viewingId) ?? saved.get(viewingId) ?? null : null

  // A link to one bill (?bill=, from a sale's page) opens it, whichever tab it would be on, once.
  const [params, setParams] = useSearchParams()
  const linked = params.get('bill')
  const linkedBill = useCommerceRead<Bill>(linked ? `bill-link:${facilityId}:${linked}` : null, signal => readBill(facilityId, linked!, signal))
  useEffect(() => {
    if (!linked || !linkedBill.data || linkedBill.data.id !== linked) return
    remember(linkedBill.data); setViewingId(linked)
    setParams(previous => { const next = new URLSearchParams(previous); next.delete('bill'); return next }, { replace: true })
  }, [linked, linkedBill.data, setParams])

  if (read.status === 'off') return <NotSwitchedOn message={BILLING_OFF} />
  return <>
    {linked && linkedBill.status === 'error' ? <Alert intent="error" title="Couldn’t open that bill"
      action={<Button size="sm" onClick={linkedBill.reload}>Try again</Button>}>{linkedBill.error}</Alert> : null}
    <div className="flex flex-col gap-3 @3xl:flex-row @3xl:flex-wrap @3xl:items-center @3xl:justify-between">
      <FilterTabs<View> label="Bills" value={view} onChange={next => { setView(next); setPage(1); setEarlier([]) }} options={[
        { value: 'to_pay', label: 'To pay', count: count('to_pay') },
        { value: 'checking', label: 'Waiting for check', count: count('checking') },
        { value: 'follows', label: 'Bill follows', count: count('follows') },
        { value: 'paid', label: 'Paid', count: count('paid') },
      ]} />
      <div className="flex flex-wrap gap-2">
        <Select aria-label="From" value={source} onChange={event => setSource(event.target.value as SourceFilter)} className="w-40">
          <option value="all">Every source</option>
          <option value="visit">{SOURCE_LABEL.visit}</option>
          <option value="pharmacy">{SOURCE_LABEL.pharmacy}</option>
          <option value="lab">{SOURCE_LABEL.lab}</option>
        </Select>
        <Input ref={search} icon={Search} type="search" aria-label="Search by bill number, receipt number or name" placeholder="Bill, receipt or name"
          value={query} onChange={event => setQuery(event.target.value)} className="@3xl:w-72"
          aria-invalid={refused || undefined} aria-describedby={refused ? 'payments-search-refused' : undefined} />
      </div>
    </div>
    {refused ? <p id="payments-search-refused" role="alert" className="m-0 text-[13px] font-medium text-danger-ink">{BILLING_WORDS.BILLING_SEARCH_TEXT_NOT_ALLOWED}</p> : null}
    <PageState loading={read.status === 'loading' && all.length === 0} error={read.status === 'error' && all.length === 0 ? read.error : null}
      hasData={all.length > 0 || read.data !== null} onRetry={read.reload} what="bills" rows={4}
      empty={shown.length === 0 ? more ? {
        // Older bills are still to be read: "nothing" would not be true.
        icon: ReceiptIcon, title: 'None among the newest bills', description: 'Show older bills to look further back.',
      } : {
        icon: ReceiptIcon,
        title: searched ? 'No bill matches that' : EMPTY_TITLE[view],
        description: searched ? 'Try the bill number, as on the slip (B-000412), the receipt number, or the start of the name.'
          : view === 'to_pay' ? 'Bills from check-in, the pharmacy and the lab show here as they are made.' : undefined,
      } : null}>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
        {shown.map(bill => (
          <BillCard key={bill.id} facilityId={facilityId} bill={bill}
            onPay={canTake && canBePaid(bill) && view !== 'checking' ? () => setPaying(bill) : null}
            onView={() => setViewingId(bill.id)} />
        ))}
      </ul>
    </PageState>
    {read.status === 'error' && all.length > 0 ? <p role="alert" className="m-0 text-[13px] text-danger-ink">{read.error}</p> : null}
    {read.data?.nextPage ? <Button className="self-center" loading={read.status === 'loading'}
      onClick={() => { setEarlier(all); setPage(read.data!.nextPage!) }}>Show older bills</Button> : null}

    <TakePayment open={paying !== null} bill={paying} onPaid={remember}
      onClose={() => { setPaying(null); focus('payments-title', true) }} />
    <BillDrawer facilityId={facilityId} bill={viewing} facilityName={facility?.name} settings={settings.data} onSettingsStale={settings.reload}
      onChanged={remember} onClose={() => setViewingId(null)} onPay={canTake ? bill => { setViewingId(null); setPaying(bill) } : null} />
  </>
}

/**
 * One bill: the receipt-shaped bill, what can be done to it, and a payment's receipt to print. The list's copy shows at
 * once; the bill is read again as it opens (the pharmacy, the lab or another cashier may have changed it since the list
 * was read), after an action is refused because it changed and after one's answer was lost, and the copy read is put in
 * the list's place.
 */
function BillDrawer({ facilityId, bill, facilityName, settings, onSettingsStale, onChanged, onClose, onPay }: {
  readonly facilityId: string; readonly bill: Bill | null; readonly facilityName?: string; readonly settings: PaymentSettings | null; readonly onSettingsStale: () => void
  readonly onChanged: (bill: Bill) => void; readonly onClose: () => void; readonly onPay: ((bill: Bill) => void) | null
}) {
  const [printing, setPrinting] = useState<Payment | null>(null)
  const receipt = useCommerceRead<ReceiptData>(bill && printing ? `receipt:${facilityId}:${bill.id}:${printing.id}` : null,
    signal => commerce.receipt(facilityId, bill!.id, signal, printing!.id))
  const billId = bill?.id
  useEffect(() => { setPrinting(null) }, [billId])
  const fresh = useCommerceRead<Bill>(billId ? `bill-open:${facilityId}:${billId}` : null, signal => readBill(facilityId, billId!, signal))
  const changed = useRef(onChanged)
  useEffect(() => { changed.current = onChanged })
  // Only a newer copy than the one shown is put in place: a bill reopened shows its last read for a moment, which may be
  // older than a payment saved since.
  const shownVersion = bill?.version
  useEffect(() => {
    if (fresh.data && fresh.data.id === billId && (shownVersion === undefined || fresh.data.version > shownVersion)) changed.current(fresh.data)
  }, [fresh.data])
  if (!bill) return null
  async function readAgain(): Promise<Bill | null> {
    const now = await readBill(facilityId, billId!).catch(() => null)
    if (!now?.ok) return null
    changed.current(now.data)
    return now.data
  }
  return <Drawer open onClose={onClose} title={`Bill ${bill.number}`} description={[billName(bill), healthIdEnding(bill.patient)].filter(Boolean).join(' · ')}
    footer={<>
      {onPay && canBePaid(bill) ? <Button variant="soft" icon={Wallet} onClick={() => onPay(bill)}>Take payment</Button> : null}
      <Button variant="primary" onClick={onClose}>Done</Button>
    </>}>
    <div className="flex flex-col gap-6">
      {printing ? receipt.status === 'loading' ? <LoadingRows rows={3} label="Loading the receipt" />
        : <>
          {receipt.status === 'error' ? <p role="alert" className="m-0 text-sm text-danger-ink">{receipt.error}</p> : null}
          <Receipt bill={bill} receipt={receipt.data} facilityName={facilityName} hmos={settings?.hmos} footer={settings?.receiptFooter} onDone={() => setPrinting(null)} />
        </>
        : <Receipt bill={bill} facilityName={facilityName} hmos={settings?.hmos} footer={settings?.receiptFooter} />}
      <BillActions key={bill.id} bill={bill} settings={settings} onSettingsStale={onSettingsStale} onChanged={onChanged} onPrint={setPrinting} onStale={readAgain} />
    </div>
  </Drawer>
}

function BillCard({ facilityId, bill, onPay, onView }: {
  readonly facilityId: string; readonly bill: Bill; readonly onPay: (() => void) | null; readonly onView: () => void
}) {
  const lines = bill.lines.filter(line => !line.cancelled)
  const what = lines.map(line => line.quantity > 1 ? `${line.quantity} × ${line.name}` : line.name).join(', ')
  const waiting = waitingForCheckKobo(bill)
  const refunded = refundedSale(bill)
  const ending = healthIdEnding(bill.patient)
  const notKnown = useNotKnownYet(facilityId, bill.id)
  return (
    <Card as="li" className="flex min-w-0 flex-col">
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
          <div className="min-w-0 flex-[1_1_10rem]">
            <p className="m-0 text-title-3 text-ink break-words">{billName(bill)}</p>
            <p className="m-0 text-caption text-ink-3">
              <span className="tabular">{bill.number}</span>
              {ending ? <> · <span className="whitespace-nowrap">{ending}</span></> : null}
              {' · '}{formatTimeOrDateTime(bill.createdAt)}
            </p>
          </div>
          <Badge size="sm" tone="neutral" className="max-w-full">{SOURCE_LABEL[bill.source] ?? 'Bill'}</Badge>
        </div>
        <p className="m-0 line-clamp-2 text-[13px] text-ink-2">{what || 'No items'}</p>
        {otherPayer(bill) ? <p className="m-0 break-words text-[13px] text-ink-2"><Building2 className="mr-1 inline size-4 align-[-3px] text-ink-3" aria-hidden />
          Who pays: <span className="font-medium text-ink">{otherPayer(bill)}</span></p> : null}
        {(bill.hmoCoveredKobo ?? 0) > 0 ? <p className="m-0 text-[13px] text-ink-2"><ShieldCheck className="mr-1 inline size-4 align-[-3px] text-ink-3" aria-hidden />
          HMO to pay <span className="font-medium text-ink tabular">{naira(bill.hmoCoveredKobo!)}</span></p> : null}
        {(bill.waivedKobo ?? 0) > 0 ? <p className="m-0 text-[13px] text-ink-2"><BadgeCheck className="mr-1 inline size-4 align-[-3px] text-ink-3" aria-hidden />
          Waived <span className="font-medium text-ink tabular">{naira(bill.waivedKobo!)}</span></p> : null}
        {waiting > 0 && amountWord(bill) !== WAITING_FOR_CHECK ? <p className="m-0 text-[13px] text-ink-2"><Hourglass className="mr-1 inline size-4 align-[-3px] text-ink-3" aria-hidden />
          Transfer not confirmed <span className="font-medium text-ink tabular">{naira(waiting)}</span></p> : null}
        {refunded ? <p className="m-0 text-[13px] text-ink-2">{DONT_ASK_AGAIN} Open the bill to cancel it.</p> : null}
        {onPay && notKnown ? <NotKnownNote /> : null}
        <div className="mt-auto flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="m-0 text-caption text-ink-3">{amountWord(bill)}</p>
            <p className="m-0 text-[22px] leading-8 font-semibold tracking-[-0.01em] text-ink tabular">{naira(amountShown(bill))}</p>
          </div>
          {refunded ? <Badge size="sm" tone="neutral" icon={Undo2}>Refunded</Badge>
            : waiting > 0 ? <Badge size="sm" tone="info" icon={Hourglass}>{WAITING_FOR_CHECK}</Badge>
            : bill.deferred ? <Badge size="sm" tone="info">Bill follows · {DEFERRED_LABEL[bill.deferred.reason] ?? 'Later'}</Badge>
              : <BillBadge bill={{ billId: bill.id, status: bill.status, dueKobo: bill.dueKobo, receiptNumber: bill.receiptNumber ?? null,
                dispensingReversed: (bill.refundDueKobo ?? 0) > 0, refundDueKobo: bill.refundDueKobo ?? 0 }} />}
        </div>
      </div>
      <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3 [&>*]:flex-[1_1_auto] [&>*]:whitespace-nowrap">
        <Button onClick={onView}>Open bill</Button>
        {onPay ? <Button variant="soft" icon={Wallet} onClick={onPay}>Take payment</Button> : null}
      </div>
    </Card>
  )
}

/**
 * Outstanding balances (BILL-1 §5): "Patients who owe" and "HMOs that owe" (HMO cover). Where the answer says who pays each
 * bill (hid-system 0186), the first lists only what the patients pay, and what facilities and HMOs pay stands apart.
 */
function Outstanding({ facilityId }: { readonly facilityId: string }) {
  // 25 patients a page, oldest first; the pages read before stay listed as the next one is read (Show more).
  const [page, setPage] = useState(1)
  const [earlier, setEarlier] = useState<readonly OutstandingPage['items'][number][]>([])
  const patients = useCommerceRead<OutstandingPage>(`outstanding:${facilityId}:${page}`, signal => commerce.outstanding(facilityId, { page }, signal))
  const hmos = useCommerceRead<{ items: HmoOwes[] }>(`hmo-owes:${facilityId}`, signal => commerce.hmoReceivables(facilityId, signal))
  const owing = stillOwing([...earlier, ...(patients.data?.items ?? [])])
  const split = byPayer(owing)
  const rows: readonly OwingRow[] = split ? split.patients : owing.flatMap((entry, index) => rowsOf(entry, index).map(row => row.nobody ? { ...row, key: `${row.key}-${index}` } : row))
  // Pages are left also while the next one is read, and where it couldn't be: a part is never shown as the whole.
  const more = patients.status !== 'ready' || Boolean(patients.data.nextPage)
  const rest = (where = '') => patients.status === 'loading' ? 'The rest is being read.'
    : `Choose ${patients.status === 'error' ? 'Try again' : 'Show more'}${where} to read the rest.`
  const [total, setTotal] = useState<number | null>(null)
  useEffect(() => { if (patients.data) setTotal(patients.data.totalDueKobo) }, [patients.data])
  if (patients.status === 'off' || hmos.status === 'off') return <NotSwitchedOn message={BILLING_OFF} />
  return <div className="flex flex-col gap-5">
    {split && total !== null ? <p className="m-0 text-sm text-ink-2">Still owed on all open bills, whoever pays: <span className="font-semibold text-ink tabular">{naira(total)}</span>. HMO cover is not counted.</p> : null}
    <Card>
      <CardHeader as="h2" title="Patients who owe" icon={UserRound}
        description={split ? 'Only bills the patient or customer pays.' : total !== null ? <>Total still owed: <span className="font-semibold text-ink tabular">{naira(total)}</span></> : undefined} />
      <PageState loading={patients.status === 'loading' && owing.length === 0} error={patients.status === 'error' && owing.length === 0 ? patients.error : null}
        hasData={owing.length > 0 || patients.data !== null} onRetry={patients.reload} what="what patients owe" rows={3}
        empty={patients.data && rows.length === 0 && !more ? { icon: UserRound, title: split ? 'No patient owes anything' : 'Nobody owes anything' } : null}>
        <div className="overflow-x-auto px-5 pb-4">
          {rows.length > 0 ? <OwingTable who="Patient" rows={rows} short={split !== null} />
            : <p className="m-0 py-2 text-sm text-ink-2">No patient owes on the bills read so far. {rest()}</p>}
          {patients.status === 'error' && owing.length > 0 ? <Alert size="sm" intent="error" className="mt-3"
            action={<Button size="sm" onClick={patients.reload}>Try again</Button>}>{patients.error}</Alert> : null}
          {patients.data?.nextPage ? <Button className="mt-3" loading={patients.status === 'loading'}
            onClick={() => { setEarlier([...earlier, ...patients.data!.items]); setPage(patients.data!.nextPage!) }}>Show more</Button> : null}
          {rows.some(row => row.nobody === 'sales') ? <p className="m-0 mt-3 text-[13px] text-ink-2">Counter sales here can include refunded ones. Don’t ask for that money again: open the bill in Bills and choose Cancel bill.</p> : null}
          {rows.some(row => row.nobody === 'closed') ? <p className="m-0 mt-3 text-[13px] text-ink-2">{CLOSED_REFERRALS}</p> : null}
        </div>
      </PageState>
    </Card>
    {split && split.others.length > 0 ? <Card>
      <CardHeader as="h2" title="Facilities and HMOs that pay a bill" icon={Building2} description="Don’t ask the patient for this money. HMO cover is listed on its own below." />
      <div className="overflow-x-auto px-5 pb-4">
        <OwingTable who="Who pays" rows={split.others} short />
        {more ? <p className="m-0 mt-3 text-[13px] text-ink-2">This counts only the bills read so far. {rest(' under Patients who owe')}</p> : null}
      </div>
    </Card> : null}
    <Card>
      <CardHeader as="h2" title="HMOs that owe" icon={ShieldCheck} description="HMO cover waiting for a claim. Not money received." />
      <PageState loading={hmos.status === 'loading'} error={hmos.status === 'error' ? hmos.error : null} hasData={hmos.data !== null}
        onRetry={hmos.reload} what="what HMOs owe" rows={2}
        empty={hmos.data && hmos.data.items.length === 0 ? { icon: ShieldCheck, title: 'No HMO owes anything' } : null}>
        <div className="overflow-x-auto px-5 pb-4">
          <table className="w-full min-w-[28rem] border-collapse text-left text-sm">
            <thead><tr className="text-caption text-ink-3">
              <th scope="col" className="py-2 pr-3 font-medium">HMO</th><th scope="col" className="py-2 pr-3 font-medium">Covers</th>
              <th scope="col" className="py-2 pr-3 font-medium">Oldest</th><th scope="col" className="py-2 text-right font-medium">Owed</th>
            </tr></thead>
            <tbody>
              {hmos.data?.items.map(entry => <tr key={entry.hmoId} className="border-t border-line">
                <td className="py-2.5 pr-3 text-ink">{entry.hmoName}</td>
                <td className="py-2.5 pr-3 text-ink-2 tabular">{entry.count}</td>
                <td className="py-2.5 pr-3 text-ink-2 tabular">{daysWord(entry.oldestDays)}</td>
                <td className="py-2.5 text-right font-semibold text-ink tabular">{naira(entry.amountKobo)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </PageState>
    </Card>
  </div>
}

/** Said under the list: such a bill is a debt still, and once it is cancelled its test can't be put on another. */
const CLOSED_REFERRALS = 'Closed referrals: the patient isn’t named here any more, but this money can still be owed. Don’t cancel a bill because it has no name: its test can’t be billed again. Find it in Bills by its number, under To pay or Bill follows.'
/** Who owes, on which bills, since when and how much. `short`: a long list of bill numbers opens a part at a time. */
function OwingTable({ who, rows, short }: { readonly who: string; readonly rows: readonly OwingRow[]; readonly short: boolean }) {
  // On a phone the two last columns would be off the screen: how much and since when stand under the name there.
  const wide = 'hidden @xl:table-cell'
  return <table className="w-full border-collapse text-left text-sm">
    <thead><tr className="text-caption text-ink-3">
      <th scope="col" className="w-1/2 py-2 pr-3 font-medium @xl:w-auto">{who}</th><th scope="col" className="py-2 pr-3 font-medium">Bills</th>
      <th scope="col" className={`${wide} py-2 pr-3 font-medium`}>Oldest</th><th scope="col" className={`${wide} py-2 text-right font-medium`}>Owed</th>
    </tr></thead>
    <tbody>
      {rows.map(row => <tr key={row.key} className="border-t border-line align-top">
        <td className="py-2.5 pr-3 text-ink">{row.name}
          {row.detail ? <span className="block text-caption text-ink-3">{row.detail}</span> : null}
          <span className="block @xl:hidden"><span className="font-semibold tabular">{naira(row.dueKobo)}</span> <span className="text-caption text-ink-2">· {daysWord(row.oldestDays)}</span></span></td>
        <td className="py-2.5 pr-3 text-ink-2">{short ? <BillNumbers of={row.name} numbers={row.bills.map(bill => bill.number)} /> : <Numbers of={row.bills.map(bill => bill.number)} />}
          {row.bills.some(bill => bill.deferred) ? <span className="block text-caption text-ink-3">Bill follows</span> : null}</td>
        <td className={`${wide} whitespace-nowrap py-2.5 pr-3 text-ink-2 tabular`}>{daysWord(row.oldestDays)}</td>
        <td className={`${wide} py-2.5 text-right font-semibold text-ink tabular`}>{naira(row.dueKobo)}</td>
      </tr>)}
    </tbody>
  </table>
}

/** Bill numbers one after another, none broken over two lines. */
const Numbers = ({ of }: { readonly of: readonly string[] }) => <>{of.map((number, index) =>
  <Fragment key={number}><span className="whitespace-nowrap">{number}{index < of.length - 1 ? ',' : ''}</span>{' '}</Fragment>)}</>

const FIRST_BILLS = 10
/** The bills that name no patient come all at once, thousands at a busy facility: the oldest first, then ten times as many at each press. */
function BillNumbers({ of, numbers }: { readonly of: string; readonly numbers: readonly string[] }) {
  const [shown, setShown] = useState(FIRST_BILLS)
  const left = numbers.length - shown
  // The last press takes the button away: the keyboard then stays on the numbers.
  const list = useRef<HTMLSpanElement>(null)
  return <><span ref={list} tabIndex={-1} className="outline-none"><Numbers of={numbers.slice(0, shown)} /></span>
    {left > 0 ? <span className="mt-1 block"><Button size="sm" onClick={() => { if (shown * 10 >= numbers.length) list.current?.focus(); setShown(shown * 10) }}>
      Show more bills<span className="sr-only">: {of}</span></Button> <span className="text-caption text-ink-3 tabular">{left.toLocaleString('en-NG')} more</span></span> : null}
  </>
}

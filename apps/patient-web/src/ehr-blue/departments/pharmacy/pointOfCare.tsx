import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, Clock, Hourglass, PackageX, RotateCcw, Wallet } from 'lucide-react'
import { ConfirmSheet, FormActions } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, cx } from '../../../kasuwa/ui'
import { commerce, type Bill, type PaymentSettings, type WorkItemBill } from '../commerce/api'
import { BillBadge } from '../commerce/BillBadge'
import { billCleared, KEEP_THE_ITEMS, waitingForCheckKobo, WAITING_FOR_CHECK, WHO_CONFIRMS } from '../commerce/billState'
import { naira } from '../commerce/money'
import { NotKnownNote, NotThereNote } from '../commerce/ConfirmNote'
import { NOT_SWITCHED_ON, NotSwitchedOn } from '../commerce/NotSwitchedOn'
import { TakePayment } from '../commerce/TakePayment'
import { notShownYet, readBill, unansweredOn, useNotKnownYet, useStillLookedFor } from '../commerce/unanswered'
import { useBillRead } from '../commerce/useBillRead'
import { PAYER_NOT_KNOWN, payerNote } from '../commerce/payer'
import { usePayerUnsure } from '../commerce/payerUnsure'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { useFocusById } from '../../../staff/focus'
import { DrugTile } from './DrugTile'
import type { DrugForm } from './drugForm'
import { summaryOf, type WorkItemStock } from './pocFields'

/*
 * Point of care in the pharmacy and lab flows (docs/POINT_OF_CARE_SPEC.md): what a work item carries of its bill and
 * stock, the facility's payment setup, a drug's picture, and the payment step that stands where Dispense (or Collect
 * sample) would be until the bill is paid or set to follow. The routes are BILL-1's; where billing is not switched on
 * they answer 404, which says so, and nothing pretends.
 */

/** The facility's payment setup (§1), read once per facility. `off` (404): payments aren't on, and nothing is gated. */
export function usePaymentSettings(facilityId: string | undefined) {
  return useCommerceRead<PaymentSettings>(facilityId ? `settings:${facilityId}` : null, signal => commerce.paymentSettings(facilityId!, signal))
}

/** A drug's picture when the price list has one, else its form drawn. Decorative: the name is beside it. */
export function ItemCover({ imageUrl, form, size = 'md' }: { readonly imageUrl?: string | null; readonly form: DrugForm; readonly size?: 'md' | 'lg' }) {
  const [broken, setBroken] = useState(false)
  if (!imageUrl || broken) return <DrugTile form={form} size={size} />
  return <img src={imageUrl} alt="" loading="lazy" onError={() => setBroken(true)}
    className={cx('shrink-0 rounded-xl bg-white object-contain ring-1 ring-inset ring-line', size === 'lg' ? 'size-24' : 'size-[72px]')} />
}

/** Stock on hand in words with an icon: "In stock: 240 capsules", "Only 4 packs left", "Out of stock". */
export function StockLine({ stock, low = 5, className }: { readonly stock: WorkItemStock; readonly low?: number; readonly className?: string }) {
  const out = stock.onHand <= 0
  const few = !out && stock.onHand <= low
  return <span className={cx('inline-flex items-center gap-1.5 text-[13px] font-medium tabular', out ? 'text-danger-ink' : few ? 'text-warn-ink' : 'text-ink-2', className)}>
    {out ? <PackageX className="size-4 shrink-0" aria-hidden /> : null}
    {out ? 'Out of stock' : few ? `Only ${stock.onHand} ${stock.unit} left` : `In stock: ${stock.onHand} ${stock.unit}`}
  </span>
}

const REASON_WORD: Readonly<Record<'emergency' | 'inpatient', string>> = { emergency: 'Emergency', inpatient: 'Inpatient (on the ward)' }

/**
 * The payment step, in place of Dispense or Collect sample while the bill is owed and payment comes first:
 * - where the counter takes payment (counter or both), "Take payment" opens the payment drawer;
 * - where a cashier does (cashier or both), "Send to cashier" with the bill's number and amount, and "Check again";
 * - "Bill follows" serves an emergency or inpatient now and bills afterwards, with billing.bill.defer, confirmed with
 *   the reason.
 * A transfer nobody has confirmed is not paid: the step then says what waits and who confirms it, takes no more money, and
 * "Check again" goes on once it is confirmed.
 * Once the bill is paid or set to follow, `onCleared` hears its summary, and the bill as it now stands (a payment changes
 * its version, which a hand-over sends), and the work goes on. `onBill` hears the bill each time a payment or a check
 * brings it, also when it is not cleared, so a page that shows the bill itself shows what was recorded; such a page
 * gives its own copy as `held`, and the newer of the two is used here. A check that answers once this step is gone (the
 * next customer's sale is open) or is on another bill is dropped, and one older than the bill shown changes nothing. One
 * that answers while a drawer or a sheet is open over this step only puts its bill in place: the work goes on once that is
 * closed, so the change to give stays on screen. While a payment whose answer was lost is still looked for (one said as not
 * saved may land late), Check again opens the payment drawer, which says whose it is and what change to give; the work
 * never goes on before that.
 */
export function PaymentStep({ facilityId, summary, settings, permissions, subject, verb, headingId, onCleared, onBill, held = null, counterSale = false, onLater }: {
  readonly facilityId: string
  readonly summary: NonNullable<WorkItemBill>
  readonly settings: PaymentSettings
  readonly permissions: readonly string[]
  /** Who the bill is for (the compact patient banner), for the Bill follows confirm. */
  readonly subject: ReactNode
  /** What waits for payment, as a verb: "dispense", "take the sample". */
  readonly verb: string
  readonly headingId: string
  readonly onCleared: (summary: NonNullable<WorkItemBill>, bill: Bill) => void
  readonly onBill?: (bill: Bill) => void
  readonly held?: Bill | null
  /** A counter sale: always paid first, whatever pay-before says, and never "Bill follows" (BILL-1 §8). */
  readonly counterSale?: boolean
  /** Given where the work never waits for its payment (a laboratory's walk-in): the step says so, and Pay later goes on. */
  readonly onLater?: () => void
}) {
  const read = useBillRead(`bill:${facilityId}:${summary.billId}`, signal => readBill(facilityId, summary.billId, signal))
  const bill = held && (!read.data || held.version > read.data.version) ? held : read.data
  const notKnown = useNotKnownYet(facilityId, summary.billId)
  const lookedFor = useStillLookedFor(facilityId, summary.billId)
  const [paying, setPaying] = useState(false)
  const [checking, setChecking] = useState(false)
  const [said, setSaid] = useState('')
  const [deferring, setDeferring] = useState(false)
  const [deferBusy, setDeferBusy] = useState(false)
  const [deferError, setDeferError] = useState('')
  const [deferOff, setDeferOff] = useState(false)
  // Inpatient billing is not available yet (DEFERRAL_REASON_NOT_AVAILABLE until the Inpatient department ships).
  const allowedReasons = counterSale || onLater ? [] : settings.allowDeferredFor.filter(option => option === 'emergency')
  const [reason, setReason] = useState<'emergency' | 'inpatient' | ''>('')
  // One key per Bill follows sheet opened: a retry after a lost answer sends the same request again.
  const deferKey = useRef('')
  /** The bill this step is on now, and as it shows it: what a check that answers late is held against. */
  const open = paying || deferring
  const now = useRef<{ billId: string | null; bill: Bill | null; open: boolean }>({ billId: null, bill: null, open: false })
  useEffect(() => { now.current = { billId: summary.billId, bill, open }; return () => { now.current = { billId: null, bill: null, open: false } } }, [summary.billId, bill, open])
  const focus = useFocusById()
  // The bill as the payment drawer saved it, or as a late check found it, until what is open over this step closes.
  const paid = useRef<Bill | null>(null)
  /** Puts a bill in place behind what is open: the newest one heard of. */
  function keep(next: Bill) {
    if (!paid.current || next.version >= paid.current.version) paid.current = next
    read.replace(paid.current)
  }
  /** What was open is closed: the work goes on from the bill kept meanwhile. */
  function goOn() {
    const next = paid.current
    paid.current = null
    if (next && !notShownYet(facilityId, next)) cleared(next)
  }

  const counter = settings.wherePaid !== 'cashier'
  const cashier = settings.wherePaid !== 'counter'
  const canTake = counter && permissions.includes('billing.payment.record')
  const canDefer = allowedReasons.length > 0 && permissions.includes('billing.bill.defer')
  const due = bill?.dueKobo ?? summary.dueKobo
  const number = bill?.number
  /** Said in place of asking the patient, on a bill a facility or an HMO pays. */
  const payer = bill ? payerNote(bill) : null
  const unsure = usePayerUnsure(facilityId, summary.billId)
  const note = unsure ? `${PAYER_NOT_KNOWN}. Don’t take any money before you check the bill.` : payer?.words
  /** Recorded in full, with a transfer still to be confirmed. */
  const waiting = due <= 0 ? waitingForCheckKobo(bill ?? summary) : 0

  function cleared(next: Bill) {
    onBill?.(next)
    if (billCleared(next) || (!counterSale && (next.status === 'deferred' || next.status === 'void'))) onCleared(summaryOf(next), next)
    else if (next.dueKobo <= 0) setSaid('Not confirmed yet.')
    else setSaid(next.status === 'part_paid' ? `Part paid. ${naira(next.dueKobo)} still due.` : `Not paid yet. ${naira(next.dueKobo)} still due.`)
  }

  async function checkAgain() {
    if (checking) return
    setSaid('')
    // The payment drawer looks for one whose answer was lost, and says whose it is and what change to give.
    if (canTake && unansweredOn(facilityId, summary.billId).length > 0) { setPaying(true); return }
    setChecking(true)
    const asked = summary.billId
    const result = await readBill(facilityId, asked)
    setChecking(false)
    if (now.current.billId !== asked) return
    if (result.ok) {
      const shown = now.current.bill
      const newest = shown && shown.version > result.data.version ? shown : result.data
      // Never past a payment whose answer was lost since: the drawer shows it first.
      if (notShownYet(facilityId, newest)) return
      if (now.current.open) { keep(newest); return }
      read.replace(newest); cleared(newest)
      // What was pressed goes where the step turns to a transfer waiting for its check.
      focus(headingId, true)
    }
    else if (result.notAvailable) setSaid(NOT_SWITCHED_ON)
    else setSaid(result.error)
  }

  function openDefer() {
    deferKey.current = crypto.randomUUID()
    setReason(allowedReasons.length === 1 ? allowedReasons[0]! : '')
    setDeferError(''); setDeferring(true)
  }
  async function defer() {
    if (deferBusy) return
    if (!reason) { setDeferError('Choose why it is served now.'); return }
    setDeferBusy(true); setDeferError('')
    const result = await commerce.deferBill(facilityId, summary.billId, reason, deferKey.current)
    setDeferBusy(false)
    if (result.ok) { paid.current = null; setDeferring(false); read.replace(result.data); onCleared(summaryOf(result.data), result.data); return }
    if (result.notAvailable) { setDeferring(false); setDeferOff(true); goOn(); return }
    setDeferError(result.error)
  }

  const heading = (words: string) => <span id={headingId} tabIndex={-1} className="outline-none">{words}</span>
  // A bill that answers 404 is shown from the work item's summary; an action then says what is wrong.
  const take = canTake ? <Button variant="primary" size="lg" icon={Wallet} onClick={() => { setSaid(''); setPaying(true) }}>Take payment</Button> : null
  const check = cashier || !canTake ? <Button variant={take ? 'secondary' : 'primary'} size={take ? 'md' : 'lg'} icon={RotateCcw}
    aria-busy={checking || undefined} aria-disabled={checking || undefined} onClick={() => void checkAgain()}>{checking ? 'Checking…' : 'Check again'}</Button> : null
  const noWait = `You can ${verb} now: it doesn’t wait for the payment.`
  const follows = onLater ? <Button onClick={onLater}>Pay later</Button> : canDefer && !deferOff ? <Button icon={Clock} onClick={openDefer}>Bill follows</Button> : null

  if (waiting > 0 && !open) return <Card>
    <CardHeader as="h2" title={heading(WAITING_FOR_CHECK)} icon={Hourglass} iconTone="warn"
      description={onLater ? noWait : `The transfer must be confirmed first, then ${verb}.`} />
    <div className="flex flex-col gap-4 p-5">
      <div>
        <p className="m-0 text-[13px] font-medium text-ink-3">Transfer not confirmed yet</p>
        <p className="m-0 text-[28px] font-semibold leading-tight text-ink tabular">{naira(waiting)}</p>
      </div>
      <p className="m-0 text-[14px] text-ink-2">{counterSale ? <strong className="font-semibold text-ink">{KEEP_THE_ITEMS} </strong> : null}{WHO_CONFIRMS}</p>
      <div role="status" aria-live="polite">{said ? <p className="m-0 text-[14px] font-medium text-warn-ink">{said}</p> : null}</div>
      <FormActions sticky={false}>{onLater ? follows : null}<Button variant="primary" size="lg" icon={RotateCcw} aria-busy={checking || undefined} aria-disabled={checking || undefined}
        onClick={() => void checkAgain()}>{checking ? 'Checking…' : 'Check again'}</Button></FormActions>
    </div>
  </Card>

  return <Card>
    <CardHeader as="h2" title={heading(onLater ? 'Payment' : 'Payment first')} icon={Wallet} iconTone="warn"
      description={onLater ? noWait : `Paid bills only. Take payment, then ${verb}.`} actions={<BillBadge bill={summary} />} />
    <div className="flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 text-[13px] font-medium text-ink-3">Amount due</p>
          <p className="m-0 text-[28px] font-semibold leading-tight text-ink tabular">{naira(due)}</p>
        </div>
        {number && !cashier ? <p className="m-0 text-[15px] font-medium text-ink-2 tabular">Bill {number}</p> : null}
      </div>
      {read.status === 'error' && !bill ? <Alert intent="error" title="Couldn’t load the bill" size="sm"
        action={<Button size="sm" icon={RotateCcw} onClick={read.reload}>Try again</Button>}>{read.error}</Alert> : null}
      {/* Before "Take payment" is pressed: it stands right below the amount, which the patient would else be asked for. */}
      {note && !cashier ? <p className="m-0 text-[15px] font-medium text-ink">{note}</p> : null}
      {cashier ? <div className="rounded-lg bg-subtle px-4 py-3 ring-1 ring-inset ring-line">
        <p className="m-0 text-[12px] font-semibold tracking-[.06em] text-ink-3 uppercase">{take ? 'Or send to cashier' : 'Send to cashier'}</p>
        <p className="m-0 mt-1 text-[19px] font-semibold text-ink tabular">Bill {number ?? '…'} · {naira(due)}</p>
        <p className="m-0 mt-1 text-[14px] text-ink-2">{unsure ? note : payer ? `${payer.words} Give the cashier this bill number. Then check again.`
          : 'Ask the patient to pay at the cashier with this bill number. Then check again.'}</p>
      </div> : null}
      {!canTake ? null : notKnown ? <NotKnownNote newSale={counterSale} /> : lookedFor ? <NotThereNote /> : null}
      {!counter || canTake ? null : <p className="m-0 text-[14px] text-ink-2">Your role can’t take payments. Ask a colleague who can, then check again.</p>}
      {deferOff ? <NotSwitchedOn compact /> : null}
      <div role="status" aria-live="polite">{said ? <p className="m-0 text-[14px] font-medium text-warn-ink">{said}</p> : null}</div>
      <FormActions sticky={false}>{follows}{take ? check : null}{take ?? check}</FormActions>
    </div>
    {/* The drawer shows the receipt after saving: the work goes on once it is closed (Done), not under it. */}
    <TakePayment open={paying} bill={bill ?? summary} onPaid={keep}
      onClose={() => { setPaying(false); goOn(); focus(headingId, true) }} />
    <ConfirmSheet open={deferring} onClose={() => { setDeferring(false); goOn() }} title="Serve now, bill follows" subject={subject}
      effect={<>Serve now and bill afterwards? Bill {number ?? ''} for <strong className="tabular">{naira(due)}</strong> stays open.</>}
      undo={`The bill stays ${note ? 'open' : 'on the patient’s account'} and shows under Bill follows until it is paid.`}
      confirmLabel="Serve now" busy={deferBusy} onConfirm={() => void defer()}>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" aria-describedby={deferError ? 'poc-defer-error' : undefined}>
        <legend className="mb-1 p-0 text-[13px] font-medium text-ink-2">Why now?</legend>
        {allowedReasons.map(option => <label key={option} className={cx('flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ring-1 ring-inset',
          reason === option ? 'bg-brand-soft ring-brand-line' : 'ring-line-strong hover:bg-subtle')}>
          <input type="radio" name="poc-defer-reason" value={option} checked={reason === option} onChange={() => { setReason(option); setDeferError('') }}
            className="m-0 size-5 shrink-0 accent-[var(--color-brand)]" />
          <span className="text-[15px] text-ink">{REASON_WORD[option]}</span>
        </label>)}
        {deferError ? <p id="poc-defer-error" role="alert" className="m-0 text-[13px] font-medium text-danger-ink">{deferError}</p> : null}
      </fieldset>
    </ConfirmSheet>
  </Card>
}

/** After the payment step: said once, where the step stood. */
export function PaidLine({ summary }: { readonly summary: NonNullable<WorkItemBill> }) {
  return <p className="m-0 inline-flex items-center gap-2 text-[14px] font-medium text-success-ink">
    <CircleCheck className="size-4" aria-hidden />
    {summary.status === 'deferred' ? 'Bill follows. You can go on.' : `Paid${summary.receiptNumber ? `, receipt ${summary.receiptNumber}` : ''}. You can go on.`}
  </p>
}

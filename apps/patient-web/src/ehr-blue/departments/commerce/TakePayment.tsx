import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { Banknote, BadgeCheck, CreditCard, Landmark, Printer, ShieldCheck, Wallet } from 'lucide-react'
import { Drawer } from '../../../kasuwa/interactive'
import { Alert, Button, Field, Input, Select, Textarea, cx, type Icon } from '../../../kasuwa/ui'
import { LoadingRows } from '../../../kasuwa/parts'
import { useToast } from '../../../kasuwa/toast'
import { focusLost } from '../../../pageFocus'
import { useFocusById } from '../../../staff/focus'
import { staffSessionGeneration } from '../../../staff/session'
import { useDeptAccess } from '../parts/access'
import { commerce, dayTills, isLostAnswer, lineLeftKobo, METHOD_LABEL, SOURCE_LABEL, billName, type Bill, type BillLine, type CatalogueItem, type PaymentInput, type Payment, type PaymentMethod, type PaymentSettings, type ReceiptData, type WorkItemBill } from './api'
import { amountWords, naira, parseNaira } from './money'
import { useAttemptKey } from './attemptKey'
import { WhoPaysSheet } from './BillActions'
import { refundedSale, waitingForCheckKobo } from './billState'
import { CancelledNote, RefundedNote, WaitingNote } from './ConfirmNote'
import { LIMITS, NOT_ACCEPTED } from './limits'
import { NotSaved } from './NotSaved'
import { canChoosePayer, choosePayerFirst, NO_PATIENT_NAME, otherPayer, PAYER_NOT_KNOWN, payerNote, payerOf } from './payer'
import { payerLosses, payerUnsure, settlePayer, usePayerUnsure } from './payerUnsure'
import { NotSwitchedOn } from './NotSwitchedOn'
import { billingOnly } from './served'
import { ignorePressesBehind } from './pressesBehind'
import { Receipt } from './Receipt'
import { billReadSince, findPayment, findSent, forgetUnanswered, holdUnanswered, notShownYet, unansweredOn, type Attempt } from './unanswered'
import { useBillRead } from './useBillRead'
import { useCommerceRead } from './useCommerceRead'
import { useNotPrinted } from '../../../print/notPrinted'
import { printReceipt } from '../../../print/printPaper'

const METHOD_ICON: Readonly<Record<PaymentMethod, Icon>> = {
  cash: Banknote, pos: CreditCard, transfer: Landmark, hmo: ShieldCheck, waiver: BadgeCheck,
}
const METHOD_HINT: Readonly<Record<PaymentMethod, string>> = {
  cash: 'Notes and coins', pos: 'Card on the terminal', transfer: 'To the facility’s account', hmo: 'Owed by the HMO', waiver: 'No charge, with a reason',
}

/**
 * What the chosen HMO's price for the chosen line's item comes to, from the price list: a guide for the cashier (BILL-15:
 * release 1 bills every line at the cash price). Null until read, with no line chosen, or when the item has no price for
 * that HMO.
 */
function useHmoGuide(facilityId: string | null | undefined, bill: Bill | null, hmoId: string | null, line: BillLine | null): number | null {
  const ids = (bill?.lines ?? []).filter(line => !line.cancelled && line.catalogueItemId).map(line => line.catalogueItemId!)
  const read = useCommerceRead<CatalogueItem[]>(facilityId && hmoId && ids.length ? `hmo-guide:${facilityId}:${bill!.id}` : null, async signal => {
    const items: CatalogueItem[] = []
    for (let page = 1; page <= 10; page += 1) {
      const result = await commerce.catalogueItems(facilityId!, { page }, signal)
      if (!result.ok) return result
      items.push(...result.data.items)
      if (!result.data.nextPage || ids.every(itemId => items.some(item => item.id === itemId))) break
    }
    return { ok: true, data: items }
  })
  if (!bill || !hmoId || !line || !read.data) return null
  const price = read.data.find(item => item.id === line.catalogueItemId)?.prices.hmo?.find(entry => entry.hmoId === hmoId)
  return price ? price.amountKobo * line.quantity : null
}

/** A line as the line picker names it: how many, the item, and what is left on it for a cover or waiver. */
function lineOption(line: BillLine, gone: boolean): string {
  const left = lineLeftKobo(line)
  const item = `${line.quantity} × ${line.name}`
  return gone ? `${item}: no longer on this bill` : left > 0 ? `${item}: ${naira(left)} left` : `${item}: nothing left, already covered or waived`
}

/**
 * Where a payment refused for want of an open day (TILL_DAY_NOT_OPEN, "Open your day first.") sends the person to open
 * one: the pharmacy's or the lab's own Till when the drawer was opened there by its own staff (the page their menu
 * lists), else End of day, which Finance lists (to a cashier or billing officer always). Null for a role that can open
 * no day (billing.shift.own; End of day also opens with billing.shift.manage), so no link leads to a refusal.
 */
export function tillPageFor(pathname: string, permissions: readonly string[]): string | null {
  const own = permissions.includes('billing.shift.own')
  for (const department of billingOnly(permissions) ? [] : ['pharmacy', 'laboratory']) {
    const base = `/provider/${department}`
    if (own && (pathname === base || pathname.startsWith(`${base}/`))) return `${base}/till`
  }
  return own || permissions.includes('billing.shift.manage') ? '/provider/end-of-day' : null
}

/** A full bill, or the summary a pharmacy or lab work item carries (then the bill is read). */
export type TakePaymentBill = Bill | NonNullable<WorkItemBill>
const billIdOf = (bill: TakePaymentBill) => 'billId' in bill ? bill.billId : bill.id
const knownOn = (bill: Bill): ReadonlySet<string> => new Set([...bill.payments, ...(bill.hmoCovers ?? [])].map(entry => entry.id))
/** Whether a bill says something else than the work item's summary the drawer was given (a summary has no version). */
const saysOtherwise = (summary: NonNullable<WorkItemBill>, bill: Bill) => summary.status !== bill.status || summary.dueKobo !== bill.dueKobo
  || waitingForCheckKobo({ status: summary.status, pendingCheckKobo: summary.pendingCheckKobo ?? 0 }) !== waitingForCheckKobo(bill)
/** Refused because the bill is not as it was read, so it is read again before anything else is sent. */
const BILL_MOVED: ReadonlySet<string> = new Set(['VERSION_CONFLICT', 'PRECONDITION_FAILED', 'IDEMPOTENCY_KEY_REUSED', 'OVERPAYMENT', 'BILL_VOID'])
/** A payment whose answer was lost was saved, and cancelled or refunded before the bill was read again. */
const SAVED_THEN_UNDONE = 'SAVED_THEN_UNDONE'
/** A payment's answer was lost and the bill couldn't be read since. */
const NOT_KNOWN = 'NOT_KNOWN'
/** How long Paid stays before Done, Close and Print work: a second press on Take payment lands on what takes its place. */
const READ_FIRST_MS = 800
const CHANGED_MEANWHILE = 'This bill changed meanwhile. It has been read again: check what is due, then take the payment.'
const PAYER_CHANGED_MEANWHILE = 'Who pays this bill changed meanwhile. It has been read again: check who pays and what is due, then take the payment.'
type Box = 'line' | 'amount' | 'given' | 'hmo' | 'reference' | 'reason' | 'till' | 'paper'
/** The box each request field is typed in, for a refusal that names one. */
const BOX_OF: Readonly<Record<string, Box>> = {
  amountKobo: 'amount', reference: 'reference', hmoId: 'hmo', reason: 'reason', tillId: 'till', paperReceiptNumber: 'paper', billLineId: 'line',
}
const realName = (name: string | null | undefined) => name?.trim() === 'Staff member' ? '' : name?.trim() ?? ''
/**
 * Who took a payment, by its receipt: `receivedBy` is who took it and `issuedBy` who asked for the receipt, and the server
 * makes both names the same way (the staff register's), so they are equal when it is this person's own. The name signed in
 * with is not compared: staff can change it, or have none. Not known without a receipt, or where a name is missing (the
 * server then says "Staff member").
 */
function takerOf(receipt: ReceiptData | null, made: Payment): 'you' | 'other' | 'unknown' {
  const took = realName(receipt?.payment?.receivedBy)
  const asked = realName(receipt?.issuedBy)
  if (!took || !asked || receipt?.payment?.id !== made.id) return 'unknown'
  return took === asked ? 'you' : 'other'
}
/** The ways to pay in the order they are offered. */
const PAYMENT_ORDER: readonly PaymentMethod[] = ['cash', 'pos', 'transfer', 'hmo', 'waiver']

/**
 * Take payment (docs/POINT_OF_CARE_SPEC.md §3): a drawer that records cash (with the change to give), POS (the reference
 * on the slip), transfer (shows the facility's account, asks for the reference; "Waiting for check" until confirmed),
 * HMO (which HMO, the approval code and the line it covers) or a waiver (a reason, the line it waives, and
 * billing.payment.waive), only the methods this facility's payment setup allows. An HMO cover or a waiver is for one
 * live line of the bill (owner, 26 November 2026, item 8): at most what is left on that line (its total less its cover
 * and waivers), and never more than the bill's due. Once saved, Paid with the change to give shows at once, and the
 * receipt loads inside it, with Print once it is there. A 404 says payments aren't switched on, and nothing pretends to
 * save. Health ID records the payment; it never moves money.
 *
 * Money a transfer brought is never called paid before someone else confirms it. A payment whose answer was lost is
 * looked for on the bill, read again, before anything more can be sent: found, it is shown as recorded; not found, the
 * same payment goes again with the same key, and another amount on the version read, so it can't be taken twice. That is
 * remembered when the drawer is closed (unanswered.ts): opened again, it reads the bill before it asks for anything. Only
 * while a payment is being sent, its change to give can't be shown yet, or Paid has only just appeared, can the drawer not
 * be closed; a reading that ends after it is closed changes nothing.
 *
 * `onPaid` hears the bill as saved (the queue can show "Paid" at once), and a bill that turned out newer than the one
 * given, at the latest as the drawer closes; `onClose` closes the drawer (Done, Cancel, Esc).
 */
export function TakePayment({ bill, onPaid, onClose, open }: {
  readonly bill: TakePaymentBill | null
  readonly onPaid?: (bill: Bill) => void
  readonly onClose: () => void
  readonly open: boolean
}) {
  if (!open || !bill) return null
  return <TakePaymentDrawer key={billIdOf(bill)} bill={bill} onPaid={onPaid} onClose={onClose} />
}

type Stage =
  | { kind: 'form' }
  /** A payment's answer, or a choice of who pays, was lost and the bill can't be read: nothing more is sent until it is. */
  | { kind: 'unknown' }
  | { kind: 'receipt'; bill: Bill; receipt: ReceiptData | null; method: PaymentMethod; pending: boolean; change: number | null
    /** The cash that change is from. */
    given: number | null
    /** The payment whose receipt it is, where the answer names it. */
    paymentId: string | undefined
    reading: 'loading' | 'failed' | 'done'
    /** The payment as sent, while no bill read since holds it: its change to give is not known until the receipt's does. */
    awaits: Attempt | null
    /** The receipt was read and doesn't hold it either: the drawer can be closed, and says that the change isn't known. */
    noChange: boolean
    /** The payment was found on the bill after its answer was lost. */
    found: number | null
    /** Whose the one found is (takerOf), and the name on it. */
    taker: 'you' | 'other' | 'unknown'; by: string | null }
  | { kind: 'off' }

function TakePaymentDrawer({ bill: given, onPaid, onClose }: {
  readonly bill: TakePaymentBill; readonly onPaid?: (bill: Bill) => void; readonly onClose: () => void
}) {
  const { facilityId, facility, permissions } = useDeptAccess()
  const billId = billIdOf(given)
  const settings = useCommerceRead<PaymentSettings>(facilityId ? `settings:${facilityId}` : null,
    signal => commerce.paymentSettings(facilityId!, signal))
  // A summary is read in full; a full bill is read again so the amount due is today's.
  const read = useBillRead(facilityId ? `bill:${facilityId}:${billId}` : null, signal => commerce.bill(facilityId!, billId, signal), 'billId' in given ? null : given)
  const bill: Bill | null = read.data ?? ('billId' in given ? null : given)
  const [stage, setStage] = useState<Stage>(() => facilityId && (unansweredOn(facilityId, billId).length > 0 || payerUnsure(facilityId, billId)) ? { kind: 'unknown' } : { kind: 'form' })
  const { tell: tellPrint, notPrinted } = useNotPrinted()
  const [saving, setSaving] = useState(false)
  /** The payment is on its way; the readings after it (`saving` too) are only readings. */
  const [sending, setSending] = useState(false)
  const shown = useRef(true)
  useEffect(() => { shown.current = true; return () => { shown.current = false } }, [])
  const [problem, setProblem] = useState<string | null>(null)
  const [problemCode, setProblemCode] = useState<string | null>(null)
  /** How the last payment sent from here, or looked for, was to be paid, once it is known that it was not saved. */
  const [unsaved, setUnsaved] = useState<PaymentMethod | null>(null)
  const [tried, setTried] = useState(false)
  const keyFor = useAttemptKey()
  /** The version of the bill the page behind this drawer holds; null when it holds a summary only. */
  const told = useRef<number | null>('billId' in given ? null : given.version)
  /** The box the server refused, by its field, until it is typed in again. */
  const [refusedBox, setRefusedBox] = useState<Box | null>(null)
  const toast = useToast()

  const canWaive = permissions.includes('billing.payment.waive')
  // Refused because no day is open (TILL_DAY_NOT_OPEN): where to open one, from where the drawer was opened.
  const tillPage = tillPageFor(useLocation().pathname, permissions)
  // Only the ways this facility takes (as built), a waiver only for those who may waive, and never paying online, which
  // is built but switched off (BILL-14).
  const allowed = useMemo(() => (settings.data?.methods ?? []).filter(method => PAYMENT_ORDER.includes(method) && (method !== 'waiver' || canWaive)), [settings.data, canWaive])
  const [picked, setPicked] = useState<PaymentMethod | null>(null)
  const method: PaymentMethod | null = picked && allowed.includes(picked) ? picked : allowed[0] ?? null

  const due = bill?.dueKobo ?? 0
  const [amountText, setAmountText] = useState('')
  const [givenText, setGivenText] = useState('')
  const [reference, setReference] = useState('')
  const [hmoId, setHmoId] = useState('')
  const [reason, setReason] = useState('')
  const [paperNumber, setPaperNumber] = useState('')
  const [tillPicked, setTillPicked] = useState('')
  const [linePicked, setLinePicked] = useState('')
  /** The lines the server said are gone: never chosen again, and once one is gone no line is chosen for the cashier. */
  const [goneLines, setGoneLines] = useState<readonly string[]>([])
  /** A refusal from the server about the chosen line, shown at the line picker (or at the HMO amount). */
  const [lineRefusal, setLineRefusal] = useState<{ at: 'line' | 'amount'; words: string } | null>(null)
  // An HMO cover or a waiver is for one live line with something left on it; one such line is chosen for the cashier.
  const needsLine = method === 'hmo' || method === 'waiver'
  const liveLines = (bill?.lines ?? []).filter(line => !line.cancelled)
  const openLines = liveLines.filter(line => lineLeftKobo(line) > 0 && !goneLines.includes(line.id))
  // After a line was refused as gone the cashier chooses again, so the bill as read again never picks one unasked.
  const lineAuto = goneLines.length === 0 && openLines.length === 1
  const chosenLine = needsLine ? openLines.find(line => line.id === linePicked) ?? (lineAuto ? openLines[0]! : null) : null
  const lineLeft = chosenLine ? lineLeftKobo(chosenLine) : 0
  /** What an HMO cover or a waiver of the chosen line comes to at most: what is left on it, capped by the bill's due. */
  const lineCap = chosenLine ? Math.min(lineLeft, due) : due
  const typed = amountText.trim() === '' ? (method === 'hmo' ? lineCap : due) : parseNaira(amountText)
  // A waiver waives what is left on its line (up to the due); it has no amount field.
  const amount = method === 'waiver' ? (chosenLine ? lineCap : 0) : typed
  const cashGiven = givenText.trim() === '' ? null : parseNaira(givenText)
  const hmos = (settings.data?.hmos ?? []).filter(entry => entry.active !== false)
  // The HMO that pays the bill is the one meant, until another is chosen.
  const chosenHmo = hmos.find(entry => entry.id === hmoId) ?? hmos.find(entry => entry.id === payerOf(bill)?.hmo?.id) ?? (hmos.length === 1 ? hmos[0]! : null)
  const guide = useHmoGuide(facilityId, bill, method === 'hmo' ? chosenHmo?.id ?? null : null, chosenLine)
  // With a day per till, a payment is taken in the open day of the till it is taken at (a waiver and HMO cover need none).
  const tills = dayTills(settings.data)
  const till = tills.find(entry => entry.id === tillPicked) ?? (tills.length === 1 ? tills[0]! : null)
  const needsTill = tills.length > 0 && (method === 'cash' || method === 'pos' || method === 'transfer')

  /** Whose phone a transfer comes from: the patient's, unless somebody else pays the bill. */
  const from = bill && otherPayer(bill) ? 'payer’s' : 'patient’s'
  const ids = useId()
  const errors = {
    line: needsLine && !chosenLine ? openLines.length === 0 ? 'Nothing is left to cover or waive on any line of this bill.' : 'Choose the line this is for.' : null,
    amount: method === 'waiver' ? null
      : amount === null ? amountWords(amountText, 'Type an amount like 12,500 or 12500.00.')
        : amount <= 0 ? 'The amount must be more than ₦0.00.'
          : amount > due ? `That is more than the ${naira(due)} due.`
            : amount > LIMITS.paymentKobo ? `One payment is at most ${naira(LIMITS.paymentKobo)}.`
            : method === 'hmo' && chosenLine && amount > lineLeft ? `That is more than is left on this line. Left on this line: ${naira(lineLeft)}.` : null,
    given: method === 'cash' && cashGiven !== null && amount !== null && cashGiven < amount ? `That is ${naira(amount - cashGiven)} short.`
      : method === 'cash' && givenText.trim() !== '' && cashGiven === null ? amountWords(givenText, 'Type an amount like 5,000.') : null,
    reference: method === 'pos' && !/^[A-Za-z0-9]{6,20}$/.test(reference.trim()) ? 'Type the reference (RRN) printed on the POS slip: 6 to 20 letters and digits.'
      : method === 'transfer' && (reference.trim().length < 4 || reference.trim().length > 60) ? `Type the transfer reference from the bank alert or the ${from} phone (4 to 60 characters).`
        : method === 'hmo' && (reference.trim().length < 3 || reference.trim().length > 60) ? 'Type the approval code the HMO gave (3 to 60 characters).' : null,
    hmo: method === 'hmo' && !chosenHmo ? 'Choose the HMO.' : null,
    reason: method === 'waiver' && (reason.trim().length < 8 || reason.trim().length > 500) ? 'Say why this is waived (8 to 500 characters).' : null,
    paper: paperNumber.trim().length > 30 ? 'The paper receipt number is at most 30 characters.' : null,
    till: needsTill && !till ? 'Choose the till this is taken at.' : null,
  }
  const blocked = Object.values(errors).some(Boolean)
  // What the line picker and the amount say: the server's refusal about the line first, else the check (after a try).
  const refusedAt = (box: Box) => refusedBox === box ? NOT_ACCEPTED : null
  const lineError = lineRefusal?.at === 'line' ? lineRefusal.words : tried ? errors.line : null
  const amountError = lineRefusal?.at === 'amount' ? lineRefusal.words : (tried || amountText ? errors.amount : null) ?? refusedAt('amount')
  const hmoError = (tried ? errors.hmo : null) ?? refusedAt('hmo')
  const referenceError = (tried ? errors.reference : null) ?? refusedAt('reference')
  const reasonError = (tried ? errors.reason : null) ?? refusedAt('reason')
  const tillError = (tried ? errors.till : null) ?? refusedAt('till')
  const paperError = errors.paper ?? refusedAt('paper')
  const focus = useFocusById()
  /** The fields in the order the form shows them: a payment held back takes the user to the first one to fix. */
  const fieldOrder: readonly [keyof typeof errors, string][] = [
    ['line', `${ids}-line`], ['amount', `${ids}-amount`], ['given', `${ids}-given`], ['hmo', `${ids}-hmo`], ['reference', `${ids}-ref`], ['reason', `${ids}-reason`],
    ['till', `${ids}-till`], ['paper', `${ids}-paper`],
  ]

  // The receipt's heading takes focus as it replaces the form, so a screen reader hears it and a key lands in it.
  const receiptRef = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { if (stage.kind === 'receipt') receiptRef.current?.focus() }, [stage.kind])
  /** Closing waits for the change to give, where only the receipt can say it. */
  const changeToCome = stage.kind === 'receipt' && stage.awaits !== null
  const shownAt = useRef(0)
  useLayoutEffect(() => { if (stage.kind === 'receipt') shownAt.current = performance.now() }, [stage.kind, changeToCome])

  /** Paid, or its change, has only just appeared: a press now was meant for what stood there before. */
  const justShown = () => stage.kind === 'receipt' && performance.now() - shownAt.current < READ_FIRST_MS

  const lastRead = useRef<Bill | null>(null)
  /** The bill as it now stands, in this drawer and on the page behind it; null when it can't be read. */
  async function readAgain(): Promise<Bill | null> {
    const asked = payerLosses()
    const result = await commerce.bill(facilityId!, billId).catch(() => null)
    if (!result?.ok) return null
    settlePayer(facilityId!, billId, asked)
    lastRead.current = read.replace(result.data)
    return lastRead.current
  }
  /** Passes a bill on to the page when it is newer than the one the page holds. */
  function tell(now: Bill) {
    if (told.current === null ? 'billId' in given && !saysOtherwise(given, now) : now.version <= told.current) return
    told.current = now.version
    onPaid?.(now)
  }
  function close() {
    // Not a payment this drawer hasn’t shown: a page must not go on before it has.
    if (read.data && !notShownYet(facilityId!, read.data)) tell(read.data)
    ignorePressesBehind()
    onClose()
  }
  /** Done, Close, Escape and a press beside the drawer. */
  function leave() {
    if (sending || changeToCome || justShown()) return
    close()
  }
  /** Nothing was kept of the payment sent: it was saved, and is cancelled or refunded on `now`. */
  function sayUndone(now: Bill, made: Payment | null) {
    forgetUnanswered(facilityId!, billId)
    setSaving(false); setStage({ kind: 'form' })
    setProblem(`${made?.voidedBy ?? 'Someone'} has cancelled or refunded it since. Ask them before you take the money again.`)
    setProblemCode(SAVED_THEN_UNDONE); setUnsaved(null)
    tell(read.replace(now))
  }
  const readReceipt = (paymentId: string | undefined) => commerce.receipt(facilityId!, billId, undefined, paymentId).catch(() => null)
  /** The receipt of the payment on screen, read behind it. */
  async function loadReceipt(paymentId: string | undefined, awaits: Attempt | null) {
    const answer = await readReceipt(paymentId)
    const receipt = answer?.ok ? answer.data : null
    if (receipt && awaits && !findPayment(receipt.bill, awaits)) {
      const undone = findPayment(receipt.bill, awaits, true)
      if (undone) { if (shown.current) sayUndone(receipt.bill, undone.made); return }
      setStage(now => now.kind === 'receipt' ? { ...now, receipt, reading: 'done', awaits: null, noChange: true } : now)
      return
    }
    setStage(now => now.kind !== 'receipt' ? now : !receipt ? { ...now, reading: 'failed' }
      : { ...now, receipt, reading: 'done', change: awaits ? awaits.change : now.change, awaits: null })
  }
  async function finish(saved: Bill, sent: Attempt, made: Payment | null, found: boolean) {
    // Sent again, a payment the server knows is answered with the bill as it is now: it may have been given back since.
    const undone = found || findPayment(saved, sent) ? null : findPayment(saved, sent, true)
    if (undone) { sayUndone(saved, undone.made); return }
    // HMO cover is owed by the HMO, not paid: it has no receipt (BILL-8). A payment's own receipt otherwise.
    const { method: way, amountKobo } = sent.payment
    // Whose a payment found is, its receipt says: read first. One just answered is this person's, and shows at once.
    const receipt = found && way !== 'hmo' ? await readReceipt(made?.id) : null
    // Closed before it was shown: kept, so the next look shows whose it is and the change to give.
    if (found && !shown.current) return
    told.current = saved.version; onPaid?.(saved); forgetUnanswered(facilityId!, billId)
    setSaving(false)
    const taker = found && made ? takerOf(receipt?.ok ? receipt.data : null, made) : 'you'
    const loads = !found && way !== 'hmo'
    // The change is for the amount sent, so it is known once the bill as answered holds that payment.
    const awaits = !found && sent.change !== null && !findPayment(saved, sent) ? sent : null
    setStage({ kind: 'receipt', bill: saved, receipt: receipt?.ok ? receipt.data : null, method: way, found: found ? amountKobo : null, taker, by: realName(made?.receivedBy) || null,
      paymentId: made?.id, reading: loads ? 'loading' : 'done', change: awaits ? null : sent.change, given: sent.given, awaits, noChange: false,
      pending: way === 'transfer' && (made ? made.status === 'pending_check' : waitingForCheckKobo(saved) > 0) })
    if (loads) void loadReceipt(made?.id, awaits)
    // Not over the next customer's drawer, once this one was closed.
    if (taker === 'you' && shown.current) toast.success({ title: way === 'transfer' ? 'Transfer recorded' : way === 'waiver' ? 'Waiver recorded' : way === 'hmo' ? 'HMO cover recorded' : 'Payment recorded',
      message: `Bill ${saved.number}${way === 'transfer' ? '. It shows “Waiting for check” until someone else confirms the money arrived.'
        : way === 'hmo' ? '. Recorded as owed by the HMO, not paid.' : ''}` })
  }
  /**
   * Reads the bill again before anything more is sent, and looks on it for the payments whose answer never came. 'shown'
   * when one was found (it is shown as recorded), or when one is open and the bill can't be read (nothing can be sent
   * until it is), or was saved and cancelled since (which is said), or when the drawer was closed meanwhile; else whether
   * the bill was read.
   */
  async function lookAgain(): Promise<'shown' | 'read' | 'unread'> {
    // As they are now: the page behind may read the bill too, and settle them first.
    const unanswered = unansweredOn(facilityId!, billId)
    const now = await readAgain()
    if (!shown.current) return 'shown'
    if (!now) {
      if (unanswered.length === 0 && !payerUnsure(facilityId!, billId)) return 'unread'
      setSaving(false); setStage({ kind: 'unknown' })
      return 'shown'
    }
    const found = findSent(now, unanswered)
    if (found) { await finish(now, found.sent, found.made, true); return 'shown' }
    const undone = findSent(now, unanswered, true)
    if (undone) { sayUndone(now, undone.made); return 'shown' }
    tell(now)
    billReadSince(facilityId!, now)
    return 'read'
  }
  async function checkAgain() {
    if (!facilityId || saving) return
    // Also one looked for before: whoever opens this again asks what became of it.
    const unsure = unansweredOn(facilityId, billId).at(-1)
    setSaving(true)
    if (await lookAgain() === 'shown') return
    setSaving(false); setStage({ kind: 'form' })
    setProblemCode(null)
    if (unsure) { setProblem('It was not saved. The payment is not on the bill. Send it again: it can’t be taken twice.'); setUnsaved(unsure.payment.method) }
  }

  // Opened again on a payment nobody knows the end of: the bill is read before anything is asked for.
  useEffect(() => { if (stage.kind === 'unknown') void checkAgain() }, [])

  async function save() {
    if (saving) return
    setTried(true)
    if (blocked) {
      const first = fieldOrder.find(([field]) => errors[field])
      if (first) focus(first[1])
      return
    }
    if (!facilityId || !bill || !method || amount === null) return
    setSaving(true); setProblem(null); setProblemCode(null); setLineRefusal(null); setRefusedBox(null)
    const line = needsLine ? chosenLine : null
    const payment: PaymentInput = {
      method, amountKobo: amount,
      // Only an HMO cover or a waiver names its line: the server refuses a line with any other way to pay.
      ...(line ? { billLineId: line.id } : {}),
      ...(method === 'pos' || method === 'transfer' || method === 'hmo' ? { reference: reference.trim() } : {}),
      ...(method === 'hmo' && chosenHmo ? { hmoId: chosenHmo.id } : {}),
      ...(method === 'waiver' ? { reason: reason.trim() } : {}),
      ...(needsTill && till ? { tillId: till.id } : {}),
      ...(paperNumber.trim() && method !== 'hmo' ? { paperReceiptNumber: paperNumber.trim() } : {}),
      expectedVersion: bill.version,
    }
    // The same payment as one whose answer was lost, also before the drawer was closed, goes with the key it had.
    const signature = JSON.stringify(payment)
    const key = unansweredOn(facilityId, billId).find(entry => JSON.stringify(entry.payment) === signature)?.key ?? keyFor(signature)
    const sent: Attempt = { payment, key, known: knownOn(bill), given: method === 'cash' ? cashGiven : null,
      change: method === 'cash' && cashGiven !== null && cashGiven > amount ? cashGiven - amount : null }
    const sentIn = staffSessionGeneration()
    setSending(true)
    const result = await commerce.recordPayment(facilityId, bill.id, payment, key)
    setSending(false)
    if (!result.ok) {
      if (result.notAvailable) { setSaving(false); setStage({ kind: 'off' }); return }
      // A refusal about the line is said at the line picker (an HMO amount too much for it, at the amount). A line that is
      // gone (cancelled meanwhile) or has less left than read has the bill read again, so the choice is made afresh.
      const lineRefused = result.code === 'VALIDATION_FAILED' && result.field === 'billLineId'
        || Boolean(line) && (result.code === 'BILL_NOT_FOUND' || result.code === 'OVERPAYMENT')
      const lost = isLostAnswer(result)
      if (lost) holdUnanswered(facilityId, billId, sent, sentIn)
      const moved = BILL_MOVED.has(result.code ?? '') && !lineRefused
      // Never a second payment: before anything else can be sent, the bill says whether an unanswered one was saved.
      const looked = lost || moved || unansweredOn(facilityId, billId).length > 0 ? await lookAgain() : null
      if (looked === 'shown') return
      setSaving(false)
      const unsure = lost && looked !== 'read'
      if (!unsure) setUnsaved(method)
      if (needsLine && lineRefused) {
        const at = result.code === 'OVERPAYMENT' && method === 'hmo' ? 'amount' : 'line'
        if (result.code === 'BILL_NOT_FOUND' && line) { setLinePicked(''); setGoneLines(gone => [...gone, line.id]) }
        if (result.code !== 'VALIDATION_FAILED' && looked === null) read.reload()
        setLineRefusal({ at, words: result.error })
        focus(at === 'amount' ? `${ids}-amount` : `${ids}-line`)
        return
      }
      const box = result.code === 'VALIDATION_FAILED' && result.field && Object.hasOwn(BOX_OF, result.field) ? BOX_OF[result.field]! : null
      if (box) {
        setRefusedBox(box)
        focus(fieldOrder.find(([field]) => field === box)![1])
      }
      setProblem(lost && !unsure ? `It was not saved. ${result.error}`
        : looked === 'read' && (result.code === 'VERSION_CONFLICT' || result.code === 'PRECONDITION_FAILED')
          ? otherPayer(lastRead.current) === otherPayer(bill) ? CHANGED_MEANWHILE : PAYER_CHANGED_MEANWHILE : result.error)
      setProblemCode(unsure ? NOT_KNOWN : result.code ?? null)
      return
    }
    await finish(result.data, sent, findPayment(result.data, sent)?.made ?? result.data.payments.find(entry => !sent.known.has(entry.id)) ?? null, false)
  }

  const off = stage.kind === 'off' || settings.status === 'off' || read.status === 'off'
  const loading = !off && (settings.status === 'loading' || (!bill && read.status === 'loading'))
  const readError = settings.status === 'error' && !settings.data ? settings.error : !bill && read.status === 'error' ? read.error : null
  // HMO cover is owed by the HMO, not paid, and a waiver is no charge: neither is "Paid" (BILL-8).
  // Nor is a transfer nobody has confirmed, or a bill that still waits for one.
  const waiting = stage.kind === 'receipt' ? waitingForCheckKobo(stage.bill) : 0
  const title = stage.kind !== 'receipt' ? 'Take payment' : stage.method === 'hmo' ? 'HMO cover recorded' : stage.method === 'waiver' ? 'Waiver recorded'
    : stage.pending ? 'Waiting for check' : waiting > 0 || stage.bill.dueKobo > 0 ? 'Payment recorded' : 'Paid'
  const refunded = bill !== null && refundedSale(bill)
  // Who pays (payer.ts): said above the payment button where it is not the patient, and before the first payment on a
  // referred test. One place for both, so who was chosen is seen where it was asked for, and can be changed again.
  const payer = bill ? payerNote(bill) : null
  const chooseFirst = bill ? choosePayerFirst(bill) : null
  const payerNotKnown = usePayerUnsure(facilityId, billId)
  const referred = Boolean(bill?.referral)
  const [choosing, setChoosing] = useState(false)
  /** Who pays was saved though its answer was lost: said until the drawer closes. */
  const [payerFound, setPayerFound] = useState(false)
  const nothingToTake = bill !== null && (bill.status === 'void' || refunded || due <= 0)
  const description = bill ? `${billName(bill)} · Bill ${bill.number}` : undefined

  // The button pressed can be gone with the form it stood under, and a second press while it is unavailable lands on the
  // page behind: the keyboard goes to what is said instead, else to the title. Not left on Take payment where the payment
  // was given back: a second Enter would take the money again.
  const noteRef = useRef<HTMLDivElement>(null)
  const payerRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (stage.kind === 'receipt' || choosing) return
    const at = document.activeElement
    if (focusLost() || !titleRef.current?.closest('[role="dialog"]')?.contains(at) || (problemCode === SAVED_THEN_UNDONE && at?.id === `${ids}-send`))
      (noteRef.current ?? payerRef.current ?? titleRef.current)?.focus()
  }, [stage.kind, problem, problemCode, nothingToTake, loading, choosing, ids])

  async function receiptAgain() {
    if (stage.kind !== 'receipt' || stage.reading === 'loading') return
    setStage({ ...stage, reading: 'loading' })
    // Try again goes: the heading over the receipt takes the focus it had.
    receiptRef.current?.focus()
    await loadReceipt(stage.paymentId, stage.awaits)
  }

  // Three places in each, the first for what stands above the buttons: so one button takes over from another, and keeps the keyboard.
  let footer
  if (stage.kind === 'receipt') footer = <>
    {notPrinted}
    {stage.method === 'hmo' || stage.reading !== 'done' ? null : <Button icon={Printer} onClick={event => { if (!justShown()) printReceipt(event.currentTarget, 'receipt', tellPrint()) }}>Print</Button>}
    <Button variant="primary" onClick={leave} disabled={changeToCome}>Done</Button>
  </>
  else if (stage.kind === 'unknown') footer = <>
    {null}
    <Button onClick={close}>Close</Button>
    <Button id={`${ids}-send`} variant="primary" aria-busy={saving || undefined} aria-disabled={saving || undefined} onClick={() => { void checkAgain() }}>Check the bill again</Button>
  </>
  else if (off || loading || readError || !bill || !method || nothingToTake) footer = <Button onClick={close}>Close</Button>
  else footer = <>
    {/* In the footer, so it stands above the button however far the form is scrolled. */}
    {chooseFirst || payer ? <div ref={payerRef} tabIndex={-1} className="outline-none sm:basis-full"><Alert size="sm" intent={chooseFirst || payer?.check ? 'warning' : 'info'} live={false}
      action={canChoosePayer(bill, permissions) ? <Button size="sm" disabled={saving} onClick={() => { setPayerFound(false); setChoosing(true) }}>{chooseFirst ? 'Choose who pays' : 'Change who pays'}</Button> : undefined}>{chooseFirst ?? payer?.words}</Alert></div> : null}
    {/* Once the payment is sent, nothing here cancels it. */}
    <Button onClick={close} disabled={sending}>{saving && !sending ? 'Close' : 'Cancel'}</Button>
    {/* Unavailable while it is sent, not disabled: a disabled button loses the keyboard to the top of the page. */}
    <Button id={`${ids}-send`} variant="primary" aria-busy={saving || undefined} aria-disabled={saving || undefined} onClick={() => { void save() }}>
      {method === 'waiver' ? chosenLine ? <>Record waiver <span className="tabular">{naira(lineCap)}</span></> : 'Record waiver' : method === 'hmo' ? 'Record HMO cover'
        : amount !== null && amount > 0 ? <>Take payment <span className="tabular">{naira(amount)}</span></> : 'Take payment'}
    </Button>
  </>

  const problemNote = !problem ? null : problemCode === NOT_KNOWN ? <NotSaved lost unknown="We don’t know yet if this payment was saved" again="Don’t take the money again before you check the bill.">{problem}</NotSaved>
    : <Alert intent={problemCode === SAVED_THEN_UNDONE ? 'warning' : 'error'} title={problemCode === SAVED_THEN_UNDONE ? 'The payment was saved' : 'Not saved'}
      action={problemCode === 'TILL_DAY_NOT_OPEN' && tillPage ? <Button size="sm" to={tillPage}>Open your till</Button> : undefined}>{problem}</Alert>
  const note = (what: ReactNode) => <div ref={noteRef} tabIndex={-1} className="flex flex-col gap-3 outline-none">{what}</div>

  return (
    <Drawer open onClose={leave} title={title} titleRef={titleRef} description={description}
      icon={<span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-subtle text-ink-2 ring-1 ring-line"><Wallet className="size-5" /></span>}
      footer={footer}>
      {off ? <NotSwitchedOn />
        : stage.kind === 'unknown' ? note(
          payerNotKnown && unansweredOn(facilityId!, billId).length === 0
            ? <Alert intent="warning" title={PAYER_NOT_KNOWN}>Health ID didn’t answer. Don’t take any money before you check the bill.</Alert>
            : <Alert intent="warning" title="We don’t know yet if this payment was saved">
              Health ID didn’t answer. Don’t take the money again and don’t type another amount: check the bill first.
            </Alert>,
        ) : loading ? <LoadingRows rows={3} label="Loading the bill" />
          : readError ? <Alert intent="error" title="Couldn’t load the bill" action={<Button size="sm" onClick={() => { settings.reload(); read.reload() }}>Try again</Button>}>{readError}</Alert>
            : !bill ? null
              : stage.kind === 'receipt' ? (
                <div className="flex flex-col gap-4">
                  <h3 ref={receiptRef} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none">
                    {waiting > 0 && stage.bill.dueKobo <= 0 ? <>Not paid yet: <span className="tabular">{naira(waiting)}</span> is waiting for check</>
                      : stage.bill.status === 'paid' ? stage.method === 'hmo' || stage.method === 'waiver' ? 'Nothing more to pay' : 'Paid in full'
                      : stage.bill.dueKobo > 0 ? <>Recorded. <span className="tabular">{naira(stage.bill.dueKobo)}</span> still to pay.</> : 'Recorded'}
                  </h3>
                  {stage.found !== null ? stage.taker !== 'you' ? <Alert size="sm" intent="warning" title={<>A payment of <span className="tabular">{naira(stage.found)}</span> was recorded{stage.by ? ` by ${stage.by}` : ''}</>}>
                    {foundWords(stage.method, stage.taker, stage.bill.dueKobo > 0, stage.change, stage.given)}</Alert> : <Alert size="sm" intent="success" title="The payment was saved">
                    The answer was lost on the way, but <span className="tabular">{naira(stage.found)}</span> is on the bill. Don’t take it again.</Alert> : null}
                  <WaitingNote bill={stage.bill} />
                  {stage.method === 'hmo' ? <Alert size="sm" intent="info" title="Recorded as owed by the HMO, not paid">
                    It waits for the HMO’s claim, and is not part of today’s cash. There is no receipt for HMO cover.</Alert> : null}
                  {stage.change !== null && stage.taker === 'you'
                    ? <p className="m-0 rounded-lg bg-subtle px-4 py-3 text-title-3 text-ink ring-1 ring-inset ring-line">Change to give: <span className="tabular">{naira(stage.change)}</span>
                      {stage.given !== null ? <span className="text-sm font-normal text-ink-2"> (from <span className="tabular">{naira(stage.given)}</span>)</span> : null}</p> : null}
                  {stage.noChange ? <Alert size="sm" intent="warning">We can’t show the change to give. Work it out from the cash you were given.</Alert> : null}
                  {/* HMO cover has no receipt: the bill as it now stands instead, with what the HMO is to pay. */}
                  {stage.method === 'hmo' ? <BillSummary bill={stage.bill} /> : null}
                  <div role="status" className="empty:hidden">{stage.reading === 'loading' ? <p className="m-0 text-[14px] text-ink-2">
                    {changeToCome ? 'Loading the receipt. Wait here: it says how much change to give.' : 'Loading the receipt…'}</p> : null}</div>
                  {stage.reading === 'failed' ? <Alert size="sm" intent="warning" title="Couldn’t load the receipt" action={<Button size="sm" onClick={() => { void receiptAgain() }}>Try again</Button>}>
                    {stage.method === 'waiver' ? 'The waiver is saved. Don’t record it again.' : 'The payment is saved. Don’t take it again.'}{changeToCome ? ' The receipt says how much change to give.' : ''}</Alert> : null}
                  {stage.method === 'hmo' || stage.reading !== 'done' ? null
                    : <Receipt bill={stage.bill} receipt={stage.receipt} facilityName={facility?.name} hmos={hmos} footer={settings.data?.receiptFooter} />}
                </div>
              ) : (
                <div className="flex flex-col gap-5">
                  <BillSummary bill={bill} />
                  {payerFound ? <Alert size="sm" intent="success" title="Who pays is saved">The answer was lost on the way, but it was saved. Don’t do it again.</Alert> : null}
                  {nothingToTake ? note(<>
                    {unsaved ? <UnsavedNote method={unsaved} paid={bill.status !== 'void' && !refunded && waitingForCheckKobo(bill) <= 0} /> : null}
                    {bill.status === 'void' ? <CancelledNote /> : refunded ? <RefundedNote canCancel={permissions.includes('billing.bill.adjust')} /> : <>
                      {problemCode === SAVED_THEN_UNDONE ? problemNote : null}
                      {waitingForCheckKobo(bill) > 0 ? <WaitingNote bill={bill} /> : unsaved ? null : <Alert intent="success" title="Nothing to pay">This bill is already paid.</Alert>}
                    </>}
                  </>)
                    : allowed.length === 0 ? <Alert intent="info" title="No way to pay is set up">Choose how people pay here in Payment setup.</Alert>
                      : <>
                        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                          <legend className="mb-2 text-[13px] font-medium text-ink-2">How are they paying?</legend>
                          <div role="radiogroup" aria-label="How are they paying?" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] gap-2">
                            {allowed.map(option => {
                              const I = METHOD_ICON[option]
                              const on = option === method
                              return (
                                <button key={option} type="button" role="radio" aria-checked={on} data-autofocus={on ? '' : undefined}
                                  onClick={() => { setPicked(option); setTried(false); setProblem(null); setLineRefusal(null); setRefusedBox(null) }}
                                  className={cx('flex min-h-[64px] cursor-pointer flex-col items-start justify-center gap-0.5 rounded-lg border-0 px-3 py-2.5 text-left ring-1 ring-inset transition-shadow',
                                    on ? 'bg-surface text-ink ring-2 ring-brand shadow-[var(--shadow-xs)]' : 'bg-surface text-ink-2 ring-line hover:ring-line-strong')}>
                                  <span className="flex items-center gap-2 text-sm font-semibold"><I className={cx('size-[18px]', on ? 'text-brand' : 'text-ink-3')} aria-hidden />{METHOD_LABEL[option]}</span>
                                  <span className="text-[12px] text-ink-3">{METHOD_HINT[option]}</span>
                                </button>
                              )
                            })}
                          </div>
                        </fieldset>

                        {needsLine ? (
                          <Field label={method === 'hmo' ? 'Which line does the HMO cover?' : 'Which line is waived?'} htmlFor={`${ids}-line`}
                            error={lineError} errorId={`${ids}-line-error`} hintId={`${ids}-line-hint`}
                            hint={method === 'hmo' ? 'An HMO cover is recorded against one line of the bill.' : 'A waiver is recorded against one line of the bill.'}>
                            <Select id={`${ids}-line`} value={chosenLine?.id ?? ''} aria-invalid={Boolean(lineError)}
                              aria-describedby={lineError ? `${ids}-line-error` : `${ids}-line-hint`}
                              onChange={event => { setLinePicked(event.target.value); setLineRefusal(null) }}>
                              {lineAuto ? null : <option value="">Choose the line</option>}
                              {/* A line with nothing left (or gone, until the bill is read again) stays in the list, turned off, saying why. */}
                              {liveLines.map(line => {
                                const gone = goneLines.includes(line.id)
                                return <option key={line.id} value={line.id} disabled={gone || lineLeftKobo(line) <= 0}>{lineOption(line, gone)}</option>
                              })}
                            </Select>
                          </Field>
                        ) : null}

                        {method && method !== 'waiver' ? (
                          <Field label={method === 'hmo' ? 'Amount the HMO is to pay' : 'Amount to pay'} htmlFor={`${ids}-amount`} errorId={`${ids}-amount-error`}
                            error={amountError} hintId={`${ids}-amount-hint`}
                            hint={method !== 'hmo' ? `Due: ${naira(due)}. Less is a part payment.`
                              : chosenLine ? `Left on this line: ${naira(lineLeft)}. Due on the bill: ${naira(due)}. Less leaves the rest ${payer ? 'to pay' : 'for the patient to pay'}.`
                                : `Due: ${naira(due)}. Less leaves the rest ${payer ? 'to pay' : 'for the patient to pay'}.`}>
                            <Input id={`${ids}-amount`} prefix="₦" inputMode="decimal" autoComplete="off" className="tabular"
                              placeholder={((method === 'hmo' ? lineCap : due) / 100).toFixed(2)} value={amountText}
                              onChange={event => { setAmountText(event.target.value); setLineRefusal(null); setRefusedBox(null) }}
                              aria-invalid={Boolean(amountError)} aria-describedby={amountError ? `${ids}-amount-error` : `${ids}-amount-hint`} />
                          </Field>
                        ) : null}

                        {method === 'cash' ? <>
                          <Field label="Amount given" optional htmlFor={`${ids}-given`} error={errors.given} errorId={`${ids}-given-error`} hint={`${bill && otherPayer(bill) ? 'What was' : 'What the patient'} handed over, to work out the change.`}>
                            <Input id={`${ids}-given`} prefix="₦" inputMode="decimal" autoComplete="off" value={givenText} onChange={event => setGivenText(event.target.value)}
                              aria-invalid={Boolean(errors.given)} aria-describedby={errors.given ? `${ids}-given-error` : undefined} />
                          </Field>
                          {cashGiven !== null && amount !== null && cashGiven >= amount
                            ? <p aria-live="polite" className="m-0 rounded-lg bg-subtle px-4 py-3 text-title-3 text-ink ring-1 ring-inset ring-line">
                              {cashGiven === amount ? 'No change to give' : <>Change to give: <span className="tabular">{naira(cashGiven - amount)}</span></>}
                            </p> : null}
                        </> : null}

                        {method === 'pos' ? (
                          <Field label="Reference on the POS slip (RRN)" htmlFor={`${ids}-ref`} error={referenceError} errorId={`${ids}-ref-error`}
                            hint="Printed on the customer’s slip, usually 12 digits.">
                            <Input id={`${ids}-ref`} inputMode="numeric" autoComplete="off" maxLength={LIMITS.posReference} value={reference} onChange={event => { setReference(event.target.value); setRefusedBox(null) }}
                              aria-invalid={Boolean(referenceError)} aria-describedby={referenceError ? `${ids}-ref-error` : undefined} />
                          </Field>
                        ) : null}

                        {method === 'transfer' ? <>
                          {settings.data?.transferAccount ? (
                            <div className="rounded-lg bg-subtle px-4 py-3 ring-1 ring-inset ring-line">
                              <p className="m-0 text-caption text-ink-3">Pay into</p>
                              <p className="m-0 text-title-2 text-ink tabular tracking-[.04em]">{settings.data.transferAccount.accountNumber}</p>
                              <p className="m-0 text-sm text-ink">{settings.data.transferAccount.accountName}</p>
                              <p className="m-0 text-[13px] text-ink-2">{settings.data.transferAccount.bankName}</p>
                            </div>
                          ) : <Alert size="sm" intent="info">No account is set up for transfers yet. Add it in Payment setup.</Alert>}
                          <Field label="Transfer reference" htmlFor={`${ids}-ref`} error={referenceError} errorId={`${ids}-ref-error`} hintId={`${ids}-ref-hint`}
                            hint={`From the bank alert or the ${from} banking app.`}>
                            <Input id={`${ids}-ref`} autoComplete="off" maxLength={LIMITS.reference} value={reference} onChange={event => { setReference(event.target.value); setRefusedBox(null) }}
                              aria-invalid={Boolean(referenceError)} aria-describedby={`${referred ? `${ids}-ref-name ` : ''}${ids}-ref-${referenceError ? 'error' : 'hint'}`} />
                            {referred ? <NoPatientName id={`${ids}-ref-name`} /> : null}
                          </Field>
                          <p className="m-0 text-[13px] text-ink-2">It will show “Waiting for check” until someone confirms the money arrived.</p>
                        </> : null}

                        {method === 'hmo' ? <>
                          <Alert size="sm" intent="info">Recorded as owed by the HMO, not paid. The HMO pays it after its claim is accepted.</Alert>
                          {hmos.length === 0 ? <Alert size="sm" intent="info">No HMOs are set up yet. Add them in Payment setup.</Alert>
                            : <Field label="HMO" htmlFor={`${ids}-hmo`} error={hmoError} errorId={`${ids}-hmo-error`}>
                              <Select id={`${ids}-hmo`} value={chosenHmo?.id ?? ''} onChange={event => { setHmoId(event.target.value); setRefusedBox(null) }} aria-invalid={Boolean(hmoError)}
                                aria-describedby={hmoError ? `${ids}-hmo-error` : undefined}>
                                {hmos.length > 1 ? <option value="">Choose the HMO</option> : null}
                                {hmos.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                              </Select>
                            </Field>}
                          <Field label="Approval code" htmlFor={`${ids}-ref`} error={referenceError} errorId={`${ids}-ref-error`} hint="The code the HMO gave for this visit.">
                            <Input id={`${ids}-ref`} autoComplete="off" maxLength={LIMITS.reference} value={reference} onChange={event => { setReference(event.target.value); setRefusedBox(null) }}
                              aria-invalid={Boolean(referenceError)} aria-describedby={referenceError ? `${ids}-ref-error` : undefined} />
                          </Field>
                          {guide !== null && chosenHmo ? <p className="m-0 text-[13px] text-ink-2">Guide: {chosenHmo.name}’s price for this line comes to <span className="font-semibold text-ink tabular">{naira(guide)}</span>. The bill is at the cash price.</p> : null}
                        </> : null}

                        {method === 'waiver' ? <>
                          <p className="m-0 text-sm text-ink">{chosenLine
                            ? <>Waives <span className="font-semibold tabular">{naira(lineCap)}</span>: what is left on this line, never more than the <span className="tabular">{naira(due)}</span> due on the bill. It is recorded with your name.</>
                            : <>Waives what is left on the line you choose, never more than the <span className="tabular">{naira(due)}</span> due on the bill. It is recorded with your name.</>}</p>
                          <Field label="Why is this waived?" htmlFor={`${ids}-reason`} error={reasonError} errorId={`${ids}-reason-error`}>
                            <Textarea id={`${ids}-reason`} rows={3} maxLength={LIMITS.reason} value={reason} onChange={event => { setReason(event.target.value); setRefusedBox(null) }}
                              aria-invalid={Boolean(reasonError)} aria-describedby={reasonError ? `${ids}-reason-error` : undefined} />
                          </Field>
                        </> : null}

                        {needsTill ? (
                          <Field label="Till" htmlFor={`${ids}-till`} error={tillError} errorId={`${ids}-till-error`}>
                            <Select id={`${ids}-till`} value={till?.id ?? ''} onChange={event => { setTillPicked(event.target.value); setRefusedBox(null) }} aria-invalid={Boolean(tillError)}
                              aria-describedby={tillError ? `${ids}-till-error` : undefined}>
                              {tills.length > 1 ? <option value="">Choose the till</option> : null}
                              {tills.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                            </Select>
                          </Field>
                        ) : null}

                        {method && method !== 'hmo' ? (
                          <Field label="Paper receipt number" optional htmlFor={`${ids}-paper`} error={paperError} errorId={`${ids}-paper-error`} hintId={`${ids}-paper-hint`}
                            hint="Only for a payment written in the paper receipt book while Health ID was down.">
                            <Input id={`${ids}-paper`} autoComplete="off" maxLength={LIMITS.paperReceipt} value={paperNumber} onChange={event => { setPaperNumber(event.target.value); setRefusedBox(null) }}
                              aria-invalid={Boolean(paperError)} aria-describedby={`${referred ? `${ids}-paper-name ` : ''}${ids}-paper-${paperError ? 'error' : 'hint'}`} />
                            {referred ? <NoPatientName id={`${ids}-paper-name`} /> : null}
                          </Field>
                        ) : null}

                        {problemNote ? note(problemNote) : null}
                      </>}
                </div>
              )}
      {choosing && bill ? <WhoPaysSheet bill={bill} settings={settings.data} onSettingsStale={settings.reload} onStale={readAgain} onClose={() => {
        setChoosing(false)
        // A choice nobody knows the end of: the bill is read before any money is asked for.
        if (facilityId && payerUnsure(facilityId, billId)) { setStage({ kind: 'unknown' }); void checkAgain() }
      }}
        onDone={next => { setChoosing(false); read.replace(next) }} onFound={() => { setChoosing(false); setPayerFound(true) }} /> : null}
    </Drawer>
  )
}

/** Under a box of free text on a bill with a referred test, also while the box shows what is wrong with it. */
function NoPatientName({ id }: { readonly id: string }) {
  return <p id={id} className="m-0 text-xs text-ink-3">{NO_PATIENT_NAME}</p>
}

/** A payment that was not saved, on a bill that takes no more: what was taken for it can't be recorded, so it goes back. */
function UnsavedNote({ method, paid }: { readonly method: PaymentMethod; readonly paid: boolean }) {
  const what = method === 'waiver' ? 'waiver' : method === 'hmo' ? 'HMO cover' : 'payment'
  return <Alert intent="warning" title={`Your ${what} was not saved`}>
    {paid ? 'This bill is already paid. ' : ''}{what === 'payment' ? `If you took money for it${paid ? ' too' : ''}, give it back.` : 'Don’t record it again.'}
  </Alert>
}

/**
 * What to do about a payment found on the bill after a lost answer that may be (`unknown`), or is (`other`), a colleague's.
 * With the same reference it is the same money, whoever recorded it. Cash a colleague's payment left no room for goes back.
 */
function foundWords(method: PaymentMethod, taker: 'other' | 'unknown', due: boolean, change: number | null, given: number | null): string {
  if (method === 'pos' || method === 'transfer') return 'It has the reference you typed, so it is the same payment. Don’t take it again.'
  const waiver = method === 'waiver'
  const yours = waiver ? 'If that is the waiver you recorded, don’t record it again.'
    : `If that is the payment you took, don’t take it again${change === null ? '' : `, and give ${naira(change)} change${given === null ? '' : ` (from ${naira(given)})`}`}.`
  if (!due) {
    const back = waiver ? 'Nothing more is due. Don’t record it again.' : 'Give the cash back. Don’t take it again: nothing more is due.'
    return taker === 'other' ? `Yours was not saved. ${back}` : `${yours} If it isn’t, yours was not saved. ${back}`
  }
  const next = `choose Done, then ${waiver ? 'record' : 'take'} it again`
  return taker === 'other' ? `Yours was not saved: ${next}.` : `${yours} If it isn’t, yours was not saved: ${next}.`
}

/** The bill in short: what for, its lines with how many of each (one too), and the amount due as the screen's one large number. */
export function BillSummary({ bill }: { readonly bill: Bill }) {
  // Nobody pays a refunded sale or a cancelled bill, whatever the server still counts as due on it.
  const over = refundedSale(bill) ? 'Refunded. Nothing to pay' : bill.status === 'void' ? 'Cancelled. Nothing to pay' : null
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface p-4 ring-1 ring-line">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] text-ink-2">{SOURCE_LABEL[bill.source] ?? 'Bill'} · {bill.lines.filter(line => !line.cancelled).length} {bill.lines.filter(line => !line.cancelled).length === 1 ? 'item' : 'items'}</span>
        <span className="text-caption text-ink-3 tabular">{bill.number}</span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {bill.lines.filter(line => !line.cancelled).map(line => (
          <li key={line.id} className="flex flex-col text-[13px]">
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 break-words text-ink"><span className="tabular">{line.quantity} ×</span> {line.name}{line.checkQuantity ? <span className="text-warn-ink"> · check quantity</span> : null}{line.dispensingReversed ? <span className="text-warn-ink"> · dispensing reversed</span> : null}</span>
              <span className="shrink-0 text-ink-2 tabular">{naira(line.totalKobo)}</span>
            </span>
            {/* Each HMO cover and waiver is for one line (item 8): what is on this one. */}
            {(line.hmoCoveredKobo ?? 0) > 0 || (line.waivedKobo ?? 0) > 0 ? <span className="text-caption text-ink-3">
              {(line.hmoCoveredKobo ?? 0) > 0 ? <>HMO to pay <span className="tabular">{naira(line.hmoCoveredKobo!)}</span></> : null}
              {(line.hmoCoveredKobo ?? 0) > 0 && (line.waivedKobo ?? 0) > 0 ? ' · ' : null}
              {(line.waivedKobo ?? 0) > 0 ? <>Waived <span className="tabular">{naira(line.waivedKobo!)}</span></> : null}
            </span> : null}
          </li>
        ))}
      </ul>
      {(bill.hmoCoveredKobo ?? 0) > 0 || (bill.pendingCheckKobo ?? 0) > 0 || (bill.waivedKobo ?? 0) > 0 ? (
        <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 border-t border-line pt-3 text-[13px]">
          {bill.paidKobo > 0 ? <><dt className="text-ink-2">Paid</dt><dd className="m-0 text-right text-ink-2 tabular">{naira(bill.paidKobo)}</dd></> : null}
          {(bill.pendingCheckKobo ?? 0) > 0 ? <><dt className="text-ink-2">Transfer waiting for check</dt><dd className="m-0 text-right text-ink-2 tabular">{naira(bill.pendingCheckKobo!)}</dd></> : null}
          {(bill.waivedKobo ?? 0) > 0 ? <><dt className="text-ink-2">Waived</dt><dd className="m-0 text-right text-ink-2 tabular">{naira(bill.waivedKobo!)}</dd></> : null}
          {(bill.hmoCoveredKobo ?? 0) > 0 ? <><dt className="text-ink-2">HMO to pay</dt><dd className="m-0 text-right text-ink-2 tabular">{naira(bill.hmoCoveredKobo!)}</dd></> : null}
        </dl>
      ) : null}
      <div className="flex items-baseline justify-between gap-3 border-t border-line pt-3">
        <span className="text-sm text-ink-2">{over ?? (bill.paidKobo > 0 ? <>Due <span className="text-caption text-ink-3">(of <span className="tabular">{naira(bill.totalKobo)}</span>)</span></> : 'Amount due')}</span>
        <span className="text-[22px] leading-8 font-semibold tracking-[-0.01em] text-ink tabular">{naira(over ? 0 : bill.dueKobo)}</span>
      </div>
    </div>
  )
}
